/**
 * Statement export (WP-58): CSV for the accounting tool and a one-page PDF for people. Pure: no
 * platform, clock or I/O. A statement is not an invoice; the e-Fatura is issued from it elsewhere.
 */

export interface StatementLine {
  item: string;
  quantity: number;
  unit_minor: number;
  amount_minor: number;
}
export interface StatementDoc {
  id: string;
  period: string;
  currency: string;
  billing: 'invoice' | 'internal' | 'free' | 'self';
  lines: StatementLine[];
  total_minor: number;
  finalised_at: number;
  customer: { id: string; name: string };
  operator: Record<string, string | null>;
  /** Display names of document types, by code. */
  documentNames: Record<string, string>;
}

/** The sum of the lines; an export whose lines do not add up to the stored total is refused. */
export const linesTotal = (lines: readonly StatementLine[]): number =>
  lines.reduce((a, l) => a + l.amount_minor, 0);

const ITEM_TR: Record<string, string> = {
  plan_fee: 'Aylık plan ücreti',
  sessions_included: 'Plana dahil doğrulama oturumu',
  session_overage: 'Ek doğrulama oturumu',
  'session_overage:layer1': 'Ek doğrulama oturumu, katman 1 (yüz)',
  'session_overage:layer2': 'Ek doğrulama oturumu, katman 2 (yüz ve kimlik kartı)',
  'session_overage:layer3': 'Ek doğrulama oturumu, katman 3 (belgeler ve elle onay)',
  managed_review: 'İşletmeci incelemesi',
};
export function itemLabel(item: string, documentNames: Record<string, string>): string {
  if (item.startsWith('document:')) {
    const code = item.slice('document:'.length);
    return `Belge doğrulama: ${documentNames[code] ?? code}`;
  }
  return ITEM_TR[item] ?? item;
}

/** 123456 → "1.234,56" (Turkish grouping). Minor units are whole kuruş. */
export function money(minor: number): string {
  const neg = minor < 0;
  const a = Math.abs(minor);
  const whole = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${neg ? '-' : ''}${whole},${String(a % 100).padStart(2, '0')}`;
}
/** 123456 → "1234.56": for machines. */
const plain = (minor: number) =>
  `${minor < 0 ? '-' : ''}${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, '0')}`;

const BOM = String.fromCharCode(0xfeff);

const csvCell = (v: string | number): string => {
  const s = String(v);
  // Quotes always for text, and a leading quote mark against formula injection in spreadsheets.
  const safe = /^[=+\-@\t\r]/.test(s) && typeof v === 'string' ? `'${s}` : s;
  return typeof v === 'number' ? s : `"${safe.replaceAll('"', '""')}"`;
};

/** RFC 4180, UTF-8 with BOM, comma-separated, one row per line plus a total row. */
export function statementCsv(d: StatementDoc): string {
  const head = [
    'statement_id',
    'period',
    'customer_id',
    'customer_name',
    'currency',
    'billing',
    'item',
    'description',
    'quantity',
    'unit_minor',
    'amount_minor',
    'unit',
    'amount',
  ];
  const row = (l: StatementLine) => [
    d.id,
    d.period,
    d.customer.id,
    d.customer.name,
    d.currency,
    d.billing,
    l.item,
    itemLabel(l.item, d.documentNames),
    l.quantity,
    l.unit_minor,
    l.amount_minor,
    plain(l.unit_minor),
    plain(l.amount_minor),
  ];
  const total = [
    d.id,
    d.period,
    d.customer.id,
    d.customer.name,
    d.currency,
    d.billing,
    'total',
    'Toplam',
    '',
    '',
    d.total_minor,
    '',
    plain(d.total_minor),
  ];
  const rows = [head, ...d.lines.map(row), total].map((r) =>
    r.map((c) => (c === '' ? '' : csvCell(c))).join(','),
  );
  // A byte-order mark so spreadsheet programs read the file as UTF-8.
  return `${BOM}${rows.join('\r\n')}\r\n`;
}

// ── PDF ──────────────────────────────────────────────────────────────────────────────────────
// Helvetica (a standard font: nothing embedded) with WinAnsi plus six Turkish letters placed in
// unused codes through /Differences. Characters outside that set print as "?".
const TR_CODES: Record<string, number> = { Ğ: 128, ğ: 129, İ: 130, ı: 131, Ş: 132, ş: 133 };
const WIN_ANSI_EXTRA = new Set('ÇçÖöÜüÂâÎîÛûÉéÈèÀàÄäß°§«»·'.split(''));

function pdfText(s: string): string {
  let out = '';
  for (const ch of s.normalize('NFC')) {
    const tr = TR_CODES[ch];
    let code: number;
    if (tr !== undefined) code = tr;
    else if (ch === '₺') {
      out += 'TL';
      continue;
    } else {
      const c = ch.codePointAt(0) ?? 63;
      code = (c >= 32 && c < 127) || WIN_ANSI_EXTRA.has(ch) ? c : 63;
    }
    if (code === 40 || code === 41 || code === 92) out += `\\${String.fromCharCode(code)}`;
    else if (code < 32 || code > 126) out += `\\${code.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(code);
  }
  return out;
}

const date = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);

/** One A4 page; a statement has a handful of lines. */
export function statementPdf(d: StatementDoc): Uint8Array {
  const ops: string[] = [];
  let y = 800;
  const text = (x: number, size: number, s: string, bold = false) =>
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x} ${y} Td (${pdfText(s)}) Tj ET`);
  const right = (xEnd: number, size: number, s: string, bold = false) => {
    // Helvetica digits are 0.556 em; close enough to right-align numbers and short headings.
    ops.push(
      `BT /${bold ? 'F2' : 'F1'} ${size} Tf ${(xEnd - s.length * size * 0.556).toFixed(1)} ${y} Td (${pdfText(s)}) Tj ET`,
    );
  };
  const rule = () => ops.push(`0.5 w 50 ${y - 4} m 545 ${y - 4} l S`);
  const o = d.operator;

  text(50, 16, 'Hesap Dökümü', true);
  y -= 18;
  text(50, 9, 'Statement · fatura değildir / not an invoice');
  y -= 26;
  text(50, 10, o.name ?? '', true);
  for (const line of [
    o.address,
    [o.tax_office && `Vergi dairesi: ${o.tax_office}`, o.tax_no && `Vergi no: ${o.tax_no}`]
      .filter(Boolean)
      .join(' · '),
    o.mersis_no && `MERSİS: ${o.mersis_no}`,
    o.kep && `KEP: ${o.kep}`,
  ]) {
    if (!line) continue;
    y -= 13;
    text(50, 9, line);
  }
  y -= 26;
  text(50, 10, `Müşteri: ${d.customer.name}`, true);
  y -= 13;
  text(50, 9, `Müşteri kimliği: ${d.customer.id}`);
  y -= 13;
  text(50, 9, `Dönem: ${d.period}   Döküm no: ${d.id}   Kesinleşme: ${date(d.finalised_at)}`);
  y -= 26;
  text(50, 9, 'Kalem', true);
  right(355, 9, 'Adet', true);
  right(445, 9, 'Birim', true);
  right(545, 9, 'Tutar', true);
  rule();
  for (const l of d.lines) {
    y -= 16;
    text(50, 9, itemLabel(l.item, d.documentNames));
    right(355, 9, String(l.quantity));
    right(445, 9, money(l.unit_minor));
    right(545, 9, money(l.amount_minor));
  }
  rule();
  y -= 18;
  text(390, 10, `Toplam (${d.currency})`, true);
  right(545, 10, money(d.total_minor));
  if (d.billing === 'internal') {
    y -= 24;
    text(50, 9, 'İç kullanım: liste fiyatları gösterilir, tutar ücretlendirilmez.');
  }
  y = 60;
  text(
    50,
    8,
    'Bu döküm fatura değildir. Fatura, işletmecinin muhasebe yazılımından ayrıca düzenlenir.',
  );

  const content = ops.join('\n');
  const font = (name: string) =>
    `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [128 /Gbreve /gbreve /Idotaccent /dotlessi /Scedilla /scedilla] >> >>`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    font('Helvetica'),
    font('Helvetica-Bold'),
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    `<< /Title (${pdfText(`Hesap Dökümü ${d.period} ${d.customer.name}`)}) /Producer (2earl KYC) >>`,
  ];
  // Every byte above is 0..255 (pdfText escapes the rest), so string length is byte length.
  let pdf = '%PDF-1.4\n%âãÏÓ\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 0xff;
  return bytes;
}
