import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { CardReaderError, claudeCardReader } from '../src/adapters/card-reader';
import { completeFront } from '../src/domain/card-read';
import { checkDocument } from '../src/domain/document';
import { parseTd1 } from '../src/domain/mrz';
import { CARD_BACK_JPEG_B64, CARD_FRONT_JPEG_B64 } from './fixtures/card-images';
import { person } from './fixtures/people';

// The real Claude API reading photo-like images of a SYNTHETIC card (CCR-22). Runs only with
// LIVE_ANTHROPIC_API_KEY set: the deploy runs it with the production key after pushing it, so a
// key, a model or a prompt that cannot read a T.C. ID card fails the deploy visibly.
const live = env as unknown as { LIVE_ANTHROPIC_API_KEY: string; LIVE_CARD_READER_MODEL: string };
const bytes = (b64: string) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));

describe.skipIf(!live.LIVE_ANTHROPIC_API_KEY)('live card reader', () => {
  it('reads the synthetic card, and every server check passes on what it read', async () => {
    const reader = claudeCardReader(
      { ANTHROPIC_API_KEY: live.LIVE_ANTHROPIC_API_KEY } as unknown as Env,
      fetch,
      { enabled: true, model: live.LIVE_CARD_READER_MODEL || null },
    );
    const read = await reader!
      .read(bytes(CARD_FRONT_JPEG_B64), bytes(CARD_BACK_JPEG_B64))
      .catch((e: unknown) => {
        // Surface the API's reason (a refused parameter, a bad key) in the deploy log.
        if (e instanceof CardReaderError)
          throw new Error(`${e.message} (${e.detail ?? 'no detail'})`);
        throw e;
      });
    const p = person(3);
    // What went wrong, without anything about a real person (the card is synthetic).
    const report = JSON.stringify({ ...read, model: reader!.model });
    expect(read.is_turkish_national_id, report).toBe(true);
    const front = completeFront(read.front);
    expect(front, report).not.toBeNull();
    expect(read.mrz, report).not.toBeNull();
    const mrz = parseTd1(read.mrz!, '2026-11-29');
    expect(mrz, report).toMatchObject({ ok: true });
    if (!mrz.ok || !front) return;
    const v = checkDocument(mrz.value, front, {
      today: '2026-11-29',
      min_age: 18,
      expiry_margin_days: 0,
    });
    expect(
      v.checks.filter((c) => c.status === 'fail'),
      report,
    ).toEqual([]);
    expect(v.identity).toMatchObject({ tckn: p.tckn, birth_date: p.birth_date });
    // CCR-23: the second, MRZ-only reading must be accepted by the API and pass on its own.
    const lines = await reader!.readMrz(bytes(CARD_BACK_JPEG_B64)).catch((e: unknown) => {
      if (e instanceof CardReaderError)
        throw new Error(`${e.message} (${e.detail ?? 'no detail'})`);
      throw e;
    });
    expect(lines, report).not.toBeNull();
    expect(parseTd1(lines!, '2026-11-29'), JSON.stringify(lines)).toMatchObject({ ok: true });
  }, 150_000);
});
