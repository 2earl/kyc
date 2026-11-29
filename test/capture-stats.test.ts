import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { deviceClass, gapBand, stepBand, traceTiming } from '../src/domain/capture-stats';
import { HOST, j } from './flow';
import { bearer, seedStaff, seedTenant } from './helpers';
import { passingTrace } from './fixtures/trace';

// Capture quality counts (CCR-21, CONTRACTS §29).
describe('capture quality figures', () => {
  it('times a trace and bands it, so no exact figure is kept', () => {
    const tr = passingTrace('turn_left'); // a reading every 75 ms
    expect(traceTiming(tr)).toMatchObject({ samples: 20, median_ms: 75, max_gap_ms: 75 });
    expect(traceTiming(tr).max_step_deg).toBeLessThan(10);
    const jump = tr.map((x, i) => (i === 12 ? { ...x, pitch: x.pitch + 40 } : x));
    expect(stepBand(traceTiming(jump).max_step_deg)).toBe('25+');
    const slow = tr.map((s, i) => ({ ...s, t: i === 10 ? s.t + 400 : i > 10 ? s.t + 400 : s.t }));
    expect(traceTiming(slow).max_gap_ms).toBe(475);
    expect([50, 150, 300, 301, 800, 1500].map(gapBand)).toEqual([
      '<100',
      '100-200',
      '200-300',
      '300-500',
      '500-1000',
      '1000+',
    ]);
    expect(traceTiming([])).toEqual({ samples: 0, median_ms: 0, max_gap_ms: 0, max_step_deg: 0 });
  });

  it('names a device by browser family and system only', () => {
    expect(
      deviceClass(
        'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36',
      ),
    ).toBe('chrome_android');
    expect(
      deviceClass(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1',
      ),
    ).toBe('safari_ios');
    expect(
      deviceClass(
        'Mozilla/5.0 (Linux; Android 14; SM-A145F) AppleWebKit/537.36 SamsungBrowser/26.0 Chrome/122.0 Mobile Safari/537.36',
      ),
    ).toBe('samsung_android');
    expect(deviceClass('')).toBe('other_desktop');
  });

  it('admin reads the counts by device and gap; other people cannot', async () => {
    await env.DB.prepare('DELETE FROM capture_stats').run();
    const today = new Date().toISOString().slice(0, 10);
    const add = (outcome: string, device: string, gap: string, n: number) =>
      env.DB.prepare(
        `INSERT INTO capture_stats (day, challenge, outcome, device, median_band, gap_band, step_band, n)
         VALUES (?, 'turn_left', ?, ?, '100-200', ?, '<5', ?)`,
      )
        .bind(today, outcome, device, gap, n)
        .run();
    await add('accepted', 'chrome_android', '100-200', 8);
    await add('LIVENESS_DISCONTINUOUS', 'chrome_android', '300-500', 2);
    await add('accepted', 'safari_ios', '<100', 5);
    const adm = await seedStaff(`cq${Math.random().toString(36).slice(2, 8)}`, ['support']);
    const r = await j<{
      by_device: { k: string; total: number; accepted: number; discontinuous: number }[];
      by_gap: { k: string; total: number }[];
    }>(await exports.default.fetch(`${HOST}/admin/v1/capture-stats?days=7`, { headers: adm }));
    expect(r.by_device).toEqual([
      { k: 'chrome_android', total: 10, accepted: 8, discontinuous: 2 },
      { k: 'safari_ios', total: 5, accepted: 5, discontinuous: 0 },
    ]);
    expect(r.by_gap.find((x) => x.k === '300-500')?.total).toBe(2);
    const t = await seedTenant();
    const refused = await exports.default.fetch(`${HOST}/admin/v1/capture-stats`, {
      headers: bearer(t.client),
    });
    expect(refused.status).toBeGreaterThanOrEqual(401);
    expect(
      (await exports.default.fetch(`${HOST}/admin/v1/capture-stats?days=365`, { headers: adm }))
        .status,
    ).toBe(422);
  });
});
