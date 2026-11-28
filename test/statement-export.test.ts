import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { periodBounds, periodOf } from '../src/domain/billing';
import { money, statementCsv, statementPdf, type StatementDoc } from '../src/domain/statement-doc';
import { bearer, seedStaff, seedTenant } from './helpers';

const HOST = 'https://kyc.2earl.com';
const rnd = () => Math.random().toString(36).slice(2, 10);
const now = () => Math.floor(Date.now() / 1000);
const call = (path: string, headers: object, method = 'GET', body?: unknown) =>
  exports.default.fetch(`${HOST}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const code = async (r: Response) => ((await r.json()) as { code: string }).code;
const latin1 = (b: Uint8Array) => String.fromCharCode(...b);

const doc: StatementDoc = {
  id: 'stm_x',
  period: '2026-10',
  currency: 'TRY',
  billing: 'invoice',
  lines: [
    { item: 'plan_fee', quantity: 1, unit_minor: 99900, amount_minor: 99900 },
    { item: 'document:residence', quantity: 3, unit_minor: 15000, amount_minor: 45000 },
  ],
  total_minor: 144900,
  finalised_at: 1795000000,
  customer: { id: 'acme', name: '=HYPERLINK("x") Ağaç' },
  operator: { name: 'Örnek Şirket İnşaat' },
  documentNames: { residence: 'Yerleşim Yeri Belgesi' },
};

describe('statement export (WP-58, pure)', () => {
  it('formats kuruş in Turkish grouping', () => {
    expect(money(0)).toBe('0,00');
    expect(money(123456789)).toBe('1.234.567,89');
    expect(money(5)).toBe('0,05');
  });

  it('writes a CSV whose total row equals the stored total, safe to open in a spreadsheet', () => {
    const csv = statementCsv(doc);
    expect(csv.startsWith('﻿"statement_id"')).toBe(true);
    const rows = csv.trim().split('\r\n');
    expect(rows).toHaveLength(4);
    expect(rows[3]).toContain(',144900,');
    expect(rows[3]).toContain('"1449.00"');
    // A cell that starts like a formula is neutralised.
    expect(csv).toContain(`"'=HYPERLINK(""x"") Ağaç"`);
    expect(rows[2]).toContain('"Belge doğrulama: Yerleşim Yeri Belgesi"');
  });

  it('writes a one-page PDF with the Turkish letters in its own encoding', () => {
    const pdf = latin1(statementPdf(doc));
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(pdf).toContain(
      '/Differences [128 /Gbreve /gbreve /Idotaccent /dotlessi /Scedilla /scedilla]',
    );
    // "Şirket İnşaat": Ş → \204, İ → \202, ş → \205.
    expect(pdf).toContain('\\204irket \\202n\\205aat');
    expect(pdf).toContain('1.449,00');
    // The xref offsets point at the objects.
    const start = Number(/startxref\n(\d+)/.exec(pdf)?.[1]);
    expect(pdf.slice(start, start + 4)).toBe('xref');
    const first = Number(/xref\n0 \d+\n0000000000 65535 f \n(\d{10})/.exec(pdf)?.[1]);
    expect(pdf.slice(first, first + 7)).toBe('1 0 obj');
  });
});

describe('statement export (WP-58)', () => {
  it('exports a final statement as it was at finalisation; totals equal to the kuruş', async () => {
    const fin = await seedStaff(`fin${rnd()}`, ['finance']);
    const admin = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const setLegal = (name: string) =>
      call('/admin/v1/settings/legal_entity', admin, 'PUT', { name, address: 'Işık Sk. 1' });
    const t = await seedTenant({ plan: { included: 1, fee: 5000, prices: { session: 700 } } });
    const last = periodOf(now() - 40 * 86400);
    const at = (periodBounds(last)?.from ?? 0) + 86400;
    for (let i = 0; i < 3; i++)
      await env.DB.prepare(
        "INSERT INTO usage_events (id, tenant_id, session_id, mode, kind, item, at) VALUES (?, ?, 'ses_x', 'live', 'session_completed', NULL, ?)",
      )
        .bind(`u_${rnd()}${i}`, t.tenant, at)
        .run();
    const s = (await (
      await call('/admin/v1/statements', fin, 'POST', { tenant_id: t.tenant, period: last })
    ).json()) as { id: string; total_minor: number };

    // A draft is not exported: 409 for finance, invisible to the customer.
    expect(await code(await call(`/admin/v1/statements/${s.id}/export`, fin))).toBe(
      'statement_not_final',
    );
    expect((await call(`/v1/statements/${s.id}/export?format=pdf`, bearer(t.client))).status).toBe(
      404,
    );

    // A final statement names the operator, so the operator must be on file first.
    expect(await code(await call(`/admin/v1/statements/${s.id}/finalise`, fin, 'POST', {}))).toBe(
      'operator_not_configured',
    );
    await setLegal('Eski Unvan A.Ş.');
    expect((await call(`/admin/v1/statements/${s.id}/finalise`, fin, 'POST', {})).status).toBe(200);
    await setLegal('Yeni Unvan A.Ş.'); // a later change must not rewrite the statement
    await env.DB.prepare("UPDATE tenants SET display_name = 'Renamed' WHERE id = ?")
      .bind(t.tenant)
      .run();

    const csv = await call(`/v1/statements/${s.id}/export`, bearer(t.client));
    expect(csv.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    const text = await csv.text();
    const totalRow = text.trim().split('\r\n').at(-1) ?? '';
    expect(totalRow).toContain(`,${s.total_minor},`);
    expect(s.total_minor).toBe(5000 + 2 * 700);
    expect(text).toContain('"Test Bank"');
    expect(text).not.toContain('Renamed');

    const pdf = await call(`/admin/v1/statements/${s.id}/export?format=pdf`, fin);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    const body = latin1(new Uint8Array(await pdf.arrayBuffer()));
    expect(body).toContain('Eski Unvan A.\\204.');
    expect(body).not.toContain('Yeni Unvan');

    // Another customer cannot read it.
    const other = await seedTenant();
    expect((await call(`/v1/statements/${s.id}/export`, bearer(other.client))).status).toBe(404);
    expect(await code(await call(`/admin/v1/statements/${s.id}/export?format=xml`, fin))).toBe(
      'invalid_field',
    );
  });
});
