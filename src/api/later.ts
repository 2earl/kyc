import { Hono, type MiddlewareHandler } from 'hono';
import { systemClock } from '../adapters/system';
import { resolveDocumentLink, revokeDocumentLink } from '../doc-links';
import {
  acceptDocument,
  openDocumentTasks,
  requiredDocuments,
  syncDocumentsCheck,
} from '../documents';
import { type AppEnv, problem } from '../http';
import { LIMITS, hit, ipKey } from '../limits';
import { sessionStub } from '../session-do';

/**
 * The follow-up link for documents (WP-56): `Authorization: Later <link>`. It reaches only these
 * three routes: the list of documents still needed, an upload, and "I'm done". No camera, no
 * identity data, nothing about the decision.
 */
const MAX_BODY = 700 * 1024;

const requireLater: MiddlewareHandler<AppEnv> = async (c, next) => {
  const ip = c.req.header('cf-connecting-ip');
  const now = systemClock.now();
  if (ip) {
    const l = LIMITS.laterPerIp;
    if ((await hit(c.env.DB, await ipKey('later', ip), l.windowS, now)) > l.max)
      return problem(c, 429, 'rate_limited');
  }
  const m = /^Later (\S{1,200})$/.exec(c.req.header('authorization') ?? '');
  const found = m ? await resolveDocumentLink(c.env, m[1] ?? '', now) : null;
  if (!found) return problem(c, 404, 'not_found');
  // Only while a person still has to decide: an approved or declined session takes nothing more.
  const sum = await sessionStub(c.env, found.sessionId).summary();
  if (sum?.state !== 'review') return problem(c, 410, 'link_closed');
  c.set('tenantId', found.tenantId);
  c.set('sessionId', found.sessionId);
  await next();
};

export const later = new Hono<AppEnv>();
later.use('*', requireLater);

later.get('/documents', async (c) => {
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const required = await requiredDocuments(c.env.DB, tenantId, sessionId);
  const [types, rows] = await c.env.DB.batch([
    c.env.DB.prepare(
      'SELECT code, name_tr, name_en, source_url, sensitive, max_age_days FROM document_types',
    ),
    c.env.DB.prepare(
      'SELECT type, status FROM document_requests WHERE tenant_id = ? AND session_id = ?',
    ).bind(tenantId, sessionId),
  ]);
  const t = (types?.results ?? []) as { code: string; sensitive: number }[];
  const r = (rows?.results ?? []) as { type: string; status: string }[];
  return c.json({
    data: required.map((code) => {
      const status = r.find((x) => x.type === code)?.status ?? null;
      return {
        ...t.find((x) => x.code === code),
        code,
        sensitive: t.find((x) => x.code === code)?.sensitive === 1,
        // "uploaded" means nothing more is needed from the person for this document now.
        uploaded: status === 'uploaded' || status === 'verified' || status === 'rejected',
      };
    }),
  });
});

later.put('/documents/:type', async (c) => {
  if (Number(c.req.header('content-length') ?? '0') > MAX_BODY)
    return problem(c, 413, 'payload_too_large');
  const body = new Uint8Array(await c.req.raw.arrayBuffer());
  if (body.length > MAX_BODY) return problem(c, 413, 'payload_too_large');
  const out = await acceptDocument(c.env, {
    tenantId: c.get('tenantId'),
    sessionId: c.get('sessionId'),
    type: c.req.param('type'),
    contentType: c.req.header('content-type') ?? null,
    consent: c.req.header('x-document-consent') ?? null,
    qr: c.req.header('x-document-qr') ?? null,
    body,
    stateOk: true,
  });
  return 'error' in out ? problem(c, out.status, out.error) : c.json(out.body, out.status);
});

/** The person is done: the documents check and the back-office tasks are brought up to date. */
later.post('/submit', async (c) => {
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const now = systemClock.now();
  const check = await syncDocumentsCheck(c.env, tenantId, sessionId, now);
  const tasks = await openDocumentTasks(c.env, tenantId, sessionId, now);
  const complete = !check?.reasons.includes('SUPP_DOC_MISSING');
  // Nothing left to bring: the link has done its job.
  if (complete) await revokeDocumentLink(c.env, sessionId);
  return c.json({ complete, new_tasks: tasks });
});
