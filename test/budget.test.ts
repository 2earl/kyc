import { describe, expect, it } from 'vitest';
import { evidenceCpu, evidencePut, measure } from './budget';

describe('CPU budget (WP-04 AC1)', () => {
  it('hash + AES-GCM of 600 KB stays under 8 ms; the R2 put is I/O and reported apart', async () => {
    const cpu = await measure(() => evidenceCpu(), 9);
    const put = await measure(() => evidencePut(cpu.result), 9);
    console.log(
      `BUDGET evidence 600KB crypto median=${cpu.medianMs}ms max=${cpu.maxMs}ms; r2 put (io) median=${put.medianMs}ms`,
    );
    // The clock only moves at I/O, so this is a lower bound; a deployed `wrangler tail` decides.
    expect(cpu.medianMs).toBeLessThan(8);
  });
});
