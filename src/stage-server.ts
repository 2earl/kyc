import { DRAFT, type LaunchState } from './stage';

export type { LaunchState };

export async function launchState(db: D1Database): Promise<LaunchState> {
  if (!DRAFT) return { status: 'live', published_at: null, published_by: null, note: null };
  const r = await db
    .prepare(
      "SELECT value FROM platform_settings WHERE key = 'launch' ORDER BY version DESC LIMIT 1",
    )
    .first<{ value: string }>();
  if (!r) return { status: 'draft', published_at: null, published_by: null, note: null };
  try {
    const v = JSON.parse(r.value) as Partial<LaunchState>;
    return {
      status: v.status === 'live' ? 'live' : 'draft',
      published_at: typeof v.published_at === 'string' ? v.published_at : null,
      published_by: typeof v.published_by === 'string' ? v.published_by : null,
      note: typeof v.note === 'string' ? v.note : null,
    };
  } catch {
    return { status: 'draft', published_at: null, published_by: null, note: null };
  }
}

export async function isDraft(db: D1Database): Promise<boolean> {
  return (await launchState(db)).status !== 'live';
}
