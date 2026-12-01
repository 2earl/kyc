/**
 * The public API reference at /docs and its machine-readable twin at /openapi.json (CCR-16).
 * Server-rendered on the front page's stylesheet, no script. Turkish by default, English beside
 * it; code, field names and error codes are the same in both, as CONTRACTS.md has them.
 */
import { DRAFT, DRAFT_TEXT } from './stage';
import { type Lang, sealSvg } from './landing';

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (ch) =>
    ch === '&'
      ? '&amp;'
      : ch === '<'
        ? '&lt;'
        : ch === '>'
          ? '&gt;'
          : ch === '"'
            ? '&quot;'
            : '&#39;',
  );

const T = {
  tr: {
    title: '2earl KYC API belgeleri',
    lead: 'Türkiye için kimlik doğrulamayı kendi ürününüze bağlayın: bir oturum açın, kişiyi bağlantıya gönderin, kararı imzalı bir webhook ve doğrulanabilir bir tutanakla alın.',
    toc: 'İçindekiler',
    overview: 'Genel bakış',
    overview_p:
      'Tüm uçlar JSON konuşur. Hatalar RFC 9457 biçimindedir: <code>{ "type", "title", "status", "code" }</code>; programınız <code>code</code> alanına bakar. Kişisel veri hiçbir zaman URL’de ya da webhook’ta yer almaz.',
    auth: 'Kimlik doğrulama',
    auth_p:
      'Sunucunuz login.2earl.com’dan 15 dakikalık bir erişim belirteci alır (OAuth 2.0) ve her istekte <code>Authorization: Bearer …</code> gönderir. Anahtarları panelde <strong>Geliştiriciler</strong> bölümünde oluşturursunuz. Üç yol var; ilk ikisinde 2earl hiçbir gizli bilgi saklamaz.',
    auth_key: 'Açık anahtarla (önerilen, RFC 7523)',
    auth_key_p:
      'Özel anahtarınızla kısa bir JWT imzalayın: <code>iss</code> ve <code>sub</code> istemci kimliğiniz, <code>aud</code> belirteç adresi, tek kullanımlık <code>jti</code>, en çok 5 dakikalık <code>exp</code>.',
    auth_fed: 'Birleşik kimlikle: hiç gizli bilgi yok (RFC 8693)',
    auth_fed_p:
      'GitHub Actions, GitLab CI, Google Cloud ya da Kubernetes iş yükünüze bir OIDC belirteci verir; onu 2earl belirteciyle takas edin. Anahtarda yayıncıyı, konuyu (<code>sub</code>) ve hedef kitleyi tanımlarsınız.',
    auth_secret: 'Gizli anahtarla',
    auth_secret_p:
      'En basiti; sızabileceği için yalnız denemelerde ya da başka yol yoksa kullanın. Bir anahtarın aynı anda iki gizli anahtarı olabilir: kesintisiz değiştirmek için.',
    scopes: 'İzinler',
    sessions: 'Oturumlar',
    sessions_p:
      'Bir oturum, bir kişinin bir kez doğrulanmasıdır. Dönen <code>url</code>’yi kişiye gönderin (SMS, e-posta ya da uygulamanız); telefonun tarayıcısında açılır, uygulama gerekmez. Bilgisayarda açılırsa sayfa telefonla taranacak bir QR kod gösterir. Ne doğrulanacağını iş akışının katmanı belirler (1: yüz, 2: yüz ve kimlik kartı, 3: ve e-Devlet belgeleri, arka ofis onayıyla).',
    webhooks: 'Webhook’lar',
    webhooks_p:
      'Sonuçlar, panelde tanımladığınız adrese imzalı olarak gelir: katman 1–2 sonuçları <em>callback</em> adresine hemen, katman 3 sonuçları arka ofis kararından sonra <em>webhook</em> adresine. Gövdeyi işlemeden önce imzayı doğrulayın ve aynı <code>id</code>’yi iki kez işlemeyin. Gizli anahtarı değiştirdikten sonra bir süre başlıkta iki <code>v1</code> olur; herhangi biri tutarsa kabul edin.',
    attestation: 'Tutanağı doğrulamak',
    attestation_p:
      'Onaylanan ya da reddedilen her oturumla bir tutanak (JWS, ES256) gelir. Onu kendi sunucunuzda, 2earl’a sormadan doğrulayabilirsiniz: anahtarlar <code>/.well-known/jwks.json</code> adresindedir.',
    sandbox: 'Test (sandbox)',
    sandbox_p:
      'Test anahtarıyla açılan oturumlar ücretsizdir, kamera istemez, kanıt ya da kimlik saklamaz. Sonucu <code>subject_ref</code> seçer:',
    errors: 'Hatalar ve sınırlar',
    errors_p: 'Sık karşılaşılan kodlar:',
    deletion: 'Silme',
    deletion_p:
      'Bir oturumun ya da bir kişinin tüm verisini istediğiniz an silebilirsiniz; tutanak ve kişisel olmayan sonuçlar kalır.',
    openapi: 'Makinece okunur tanım: <a href="/openapi.json">/openapi.json</a> (OpenAPI 3.1).',
    console: 'Panele git',
    other_lang: 'English',
  },
  en: {
    title: '2earl KYC API reference',
    lead: 'Connect identity verification for Türkiye to your own product: open a session, send the person to its link, receive the decision by a signed webhook with a record you can verify.',
    toc: 'Contents',
    overview: 'Overview',
    overview_p:
      'Every endpoint speaks JSON. Errors are RFC 9457 problems: <code>{ "type", "title", "status", "code" }</code>; your program reads <code>code</code>. Personal data never appears in a URL or a webhook.',
    auth: 'Authentication',
    auth_p:
      'Your server gets a 15-minute access token from login.2earl.com (OAuth 2.0) and sends <code>Authorization: Bearer …</code> with every request. You create keys in the console under <strong>Developers</strong>. There are three ways; with the first two 2earl stores no secret at all.',
    auth_key: 'With a public key (recommended, RFC 7523)',
    auth_key_p:
      'Sign a short JWT with your private key: <code>iss</code> and <code>sub</code> your client ID, <code>aud</code> the token endpoint, a single-use <code>jti</code>, <code>exp</code> at most 5 minutes ahead.',
    auth_fed: 'With federated identity: no secret anywhere (RFC 8693)',
    auth_fed_p:
      'GitHub Actions, GitLab CI, Google Cloud or Kubernetes gives your workload an OIDC token; exchange it for a 2earl token. The key names the issuer, the subject (<code>sub</code>) and the audience.',
    auth_secret: 'With a secret',
    auth_secret_p:
      'The simplest; because it can leak, use it for trials or when nothing else works. A key may hold two secrets at once, to rotate without downtime.',
    scopes: 'Permissions',
    sessions: 'Sessions',
    sessions_p:
      'A session is one verification of one person. Send the person the <code>url</code> it returns (text, email or your app); it opens in the phone’s browser, no app needed. Opened on a computer, the page shows a QR code to scan with the phone. The workflow’s layer sets what is verified (1: face, 2: face and ID card, 3: and e-Devlet documents, approved by the back office).',
    webhooks: 'Webhooks',
    webhooks_p:
      'Results arrive, signed, at the endpoints you set in the console: layer 1–2 results at once to the <em>callback</em>, layer 3 results after the back office decides to the <em>webhook</em>. Verify the signature before you act on the body, and don’t process the same <code>id</code> twice. After you rotate the secret the header carries two <code>v1</code> values for a while; accept the delivery if either matches.',
    attestation: 'Verifying the record',
    attestation_p:
      'Every approved or declined session carries a record (JWS, ES256). Verify it on your own server without asking 2earl: the keys are at <code>/.well-known/jwks.json</code>.',
    sandbox: 'Test (sandbox)',
    sandbox_p:
      'Sessions made with a test key are free, need no camera and store no evidence or identity. <code>subject_ref</code> chooses the outcome:',
    errors: 'Errors and limits',
    errors_p: 'Codes you will meet:',
    deletion: 'Deletion',
    deletion_p:
      'Delete a session’s or a person’s data whenever you want; the record and non-personal results remain.',
    openapi: 'Machine-readable: <a href="/openapi.json">/openapi.json</a> (OpenAPI 3.1).',
    console: 'Open the console',
    other_lang: 'Türkçe',
  },
} as const;

const code = (s: string) => `<pre class="code" tabindex="0"><code>${esc(s)}</code></pre>`;

export function docsHtml(
  lang: Lang,
  origin: string,
  loginOrigin: string,
  resource: string,
  draft = DRAFT,
): string {
  const t = T[lang];
  const token = `${loginOrigin}/oauth/token`;
  const sections: [string, string, string][] = [
    [
      'overview',
      t.overview,
      `<p>${t.overview_p}</p><dl class="docs-facts"><dt>API</dt><dd><code>${esc(origin)}/v1</code></dd><dt>Token</dt><dd><code>${esc(token)}</code></dd><dt>Resource</dt><dd><code>${esc(resource)}</code></dd></dl>`,
    ],
    [
      'auth',
      t.auth,
      `<p>${t.auth_p}</p><h3>${t.auth_key}</h3><p>${t.auth_key_p}</p>` +
        code(`// Node.js (jose)
import { SignJWT, importPKCS8 } from 'jose';
const key = await importPKCS8(process.env.KYC_PRIVATE_KEY, 'ES256');
const jwt = await new SignJWT({})
  .setProtectedHeader({ alg: 'ES256' })
  .setIssuer(CLIENT_ID).setSubject(CLIENT_ID)
  .setAudience('${token}')
  .setJti(crypto.randomUUID()).setIssuedAt().setExpirationTime('2m')
  .sign(key);
const res = await fetch('${token}', {
  method: 'POST',
  body: new URLSearchParams({
    grant_type: 'client_credentials',
    client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    client_assertion: jwt,
    resource: '${resource}',
  }),
});
const { access_token, expires_in } = await res.json();`) +
        `<h3>${t.auth_fed}</h3><p>${t.auth_fed_p}</p>` +
        code(`# GitHub Actions
permissions:
  id-token: write
steps:
  - run: |
      OIDC=$(curl -sH "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \\
        "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=${loginOrigin}" | jq -r .value)
      curl -s ${token} \\
        -d grant_type=urn:ietf:params:oauth:grant-type:token-exchange \\
        -d subject_token_type=urn:ietf:params:oauth:token-type:jwt \\
        -d subject_token=$OIDC \\
        -d client_id=$KYC_CLIENT_ID \\
        -d resource=${resource}`) +
        `<h3>${t.auth_secret}</h3><p>${t.auth_secret_p}</p>` +
        code(`curl ${token} \\
  -u $KYC_CLIENT_ID:$KYC_SECRET \\
  -d grant_type=client_credentials \\
  -d resource=${resource}`) +
        `<h3>${t.scopes}</h3><table><tbody>${[
          [
            'kyc:sessions.write',
            lang === 'tr'
              ? 'POST /v1/sessions, iptal, belge bağlantıları'
              : 'POST /v1/sessions, cancel, document links',
          ],
          ['kyc:sessions.read', 'GET /v1/sessions…'],
          ['kyc:identity.read', 'GET /v1/sessions/{id}/identity'],
          ['kyc:evidence.read', 'GET /v1/sessions/{id}/evidence…'],
          ['kyc:data.delete', 'DELETE /v1/sessions/{id}/data, /v1/subjects/{ref}'],
          [
            'kyc:config.write',
            lang === 'tr' ? 'iş akışları, webhook adresleri' : 'workflows, webhook endpoints',
          ],
          [
            'kyc:usage.read',
            lang === 'tr' ? 'GET /v1/usage, plan, ekstreler' : 'GET /v1/usage, plan, statements',
          ],
        ]
          .map(
            ([s, d]) => `<tr><th scope="row"><code>${s}</code></th><td>${esc(d ?? '')}</td></tr>`,
          )
          .join('')}</tbody></table>`,
    ],
    [
      'sessions',
      t.sessions,
      `<p>${t.sessions_p}</p>` +
        code(`POST /v1/sessions
Authorization: Bearer $ACCESS_TOKEN
Content-Type: application/json

{
  "subject_ref": "customer-1042",          // your id for the person; never personal data
  "workflow_id": "wfl_…",                  // optional: your default workflow
  "locale": "tr",                          // or "en"
  "return_url": "https://app.example.com/done",
  "metadata": { "order": "A-77" }          // ≤ 10 keys, returned as-is
}

201 Created
{ "id": "ses_…", "mode": "live", "state": "created", "url": "${origin}/s/…",
  "expires_at": "…", "decision": null, "assurance_level": null, "checks": [] }`) +
        `<table><tbody>${[
          [
            'GET /v1/sessions/{id}',
            lang === 'tr'
              ? 'durum, karar, güvence düzeyi, kontroller, tutanak'
              : 'state, decision, assurance_level, checks, attestation',
          ],
          ['GET /v1/sessions?subject_ref=&state=&cursor=', lang === 'tr' ? 'liste' : 'list'],
          [
            'POST /v1/sessions/{id}/cancel',
            lang === 'tr' ? 'açık bir oturumu iptal et' : 'cancel an open session',
          ],
          [
            'POST /v1/sessions/{id}/document-link',
            lang === 'tr'
              ? 'sonradan bir e-Devlet belgesi iste'
              : 'ask for an e-Devlet document later',
          ],
          [
            'GET /v1/sessions/{id}/identity',
            lang === 'tr'
              ? 'kimlik alanları (kyc:identity.read)'
              : 'identity fields (kyc:identity.read)',
          ],
          [
            'GET /v1/usage?month=',
            lang === 'tr'
              ? 'ölçülen kullanım; test ve canlı ayrı'
              : 'metered use, test and live apart',
          ],
        ]
          .map(
            ([r, d]) =>
              `<tr><th scope="row"><code>${esc(r ?? '')}</code></th><td>${esc(d ?? '')}</td></tr>`,
          )
          .join('')}</tbody></table>`,
    ],
    [
      'webhooks',
      t.webhooks,
      `<p>${t.webhooks_p}</p>` +
        code(`X-2earl-Signature: t=1795900000,v1=5f2b…   (hex HMAC-SHA256(secret, t + "." + id + "." + body))

{ "id": "whd_…", "type": "session.completed", "created_at": "…",
  "data": { "session": { "id": "ses_…", "decision": "approved",
    "assurance_level": "AL1", "reviewed": true, "attestation": "eyJ…" } } }

// types: session.completed, session.review_required, session.expired, session.data_deleted

// Node.js
import { createHmac, timingSafeEqual } from 'node:crypto';
function verify(header, rawBody, secret) {
  // After a secret rotation the header carries two v1 values for a while: accept either.
  const parts = header.split(',').map((p) => p.split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  if (!t || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const id = JSON.parse(rawBody).id;
  const mac = createHmac('sha256', secret).update(\`\${t}.\${id}.\${rawBody}\`).digest('hex');
  return parts.some(([k, v]) => k === 'v1' && v.length === mac.length &&
    timingSafeEqual(Buffer.from(mac), Buffer.from(v)));
}`),
    ],
    [
      'attestation',
      t.attestation,
      `<p>${t.attestation_p}</p>` +
        code(`import { createRemoteJWKSet, jwtVerify } from 'jose';
const keys = createRemoteJWKSet(new URL('${origin}/.well-known/jwks.json'));
const { payload } = await jwtVerify(session.attestation, keys, {
  issuer: '${origin}',
  audience: ORGANIZATION_ID,   // shown in the console under Developers
  typ: 'kyc-attestation+jwt',
});
// payload: { sub: subject_ref, jti: session id, decision, assurance_level, reviewed,
//            document_type: 'tr_id_card', checks: [{ kind, status, source }], identity_hash }`),
    ],
    [
      'sandbox',
      t.sandbox,
      `<p>${t.sandbox_p}</p><table><tbody>${[
        [
          'sandbox_approve',
          lang === 'tr' ? 'onaylandı, imzalı tutanak' : 'approved, signed record',
        ],
        [
          'sandbox_review',
          lang === 'tr' ? 'inceleme: kararı bir inceleyici verir' : 'review: a reviewer decides',
        ],
        [
          'sandbox_decline_<REASON>',
          lang === 'tr' ? 'bu kesin red koduyla reddedildi' : 'declined with that hard reason code',
        ],
      ]
        .map(
          ([r, d]) =>
            `<tr><th scope="row"><code>${esc(r ?? '')}</code></th><td>${esc(d ?? '')}</td></tr>`,
        )
        .join('')}</tbody></table>`,
    ],
    [
      'errors',
      t.errors,
      `<p>${t.errors_p}</p><table><tbody>${[
        [
          '401 missing_token / invalid_token',
          lang === 'tr' ? 'yeni bir belirteç alın' : 'get a new token',
        ],
        [
          '403 insufficient_scope',
          lang === 'tr' ? 'anahtarda bu izin yok' : 'the key lacks the permission',
        ],
        ['402 no_subscription, quota_exceeded', lang === 'tr' ? 'plan' : 'plan'],
        [
          '402 plan_paid_in_test_mode',
          lang === 'tr'
            ? 'test parasıyla ödendi: yalnız test anahtarları'
            : 'paid with test money: test keys only',
        ],
        [
          '409 workflow_not_in_plan',
          lang === 'tr'
            ? 'iş akışı planın kapsamından fazlasını istiyor'
            : 'the workflow asks for more than the plan has',
        ],
        [
          '429 subject_rate_limited, tenant_rate_limited',
          lang === 'tr' ? 'yavaşlayın; Retry-After' : 'slow down; Retry-After',
        ],
        [
          '503 capacity, backoffice_full',
          lang === 'tr' ? 'sonra yeniden deneyin; Retry-After' : 'try again later; Retry-After',
        ],
      ]
        .map(
          ([r, d]) =>
            `<tr><th scope="row"><code>${esc(r ?? '')}</code></th><td>${esc(d ?? '')}</td></tr>`,
        )
        .join('')}</tbody></table>`,
    ],
    [
      'deletion',
      t.deletion,
      `<p>${t.deletion_p}</p>` +
        code(`DELETE /v1/sessions/{id}/data\nDELETE /v1/subjects/{subject_ref}`),
    ],
  ];
  const other = lang === 'tr' ? 'en' : 'tr';
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(t.title)}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/site/site.css">
</head>
<body class="docs">
${draft ? `<p class="draft-strip" role="note">${esc(DRAFT_TEXT[lang])}</p>` : ''}
<header class="top"><div class="wrap bar">
<a class="brand" href="/?lang=${lang}">${sealSvg('brand-mark')}<span class="brand-name">2earl <span>KYC</span></span></a>
<div class="actions"><a class="lang" href="/docs?lang=${other}" hreflang="${other}" lang="${other}">${t.other_lang}</a><a class="btn action" href="/console">${t.console}</a></div>
</div></header>
<main id="main" class="wrap docs-grid">
<nav class="docs-toc" aria-label="${esc(t.toc)}"><p class="eyebrow-dark">${esc(t.toc)}</p><ol>${sections
    .map(([id, title]) => `<li><a href="#${id}">${esc(title)}</a></li>`)
    .join('')}</ol><p class="fine">${t.openapi}</p></nav>
<article class="docs-body">
<h1>${esc(t.title)}</h1>
<p class="section-lede">${esc(t.lead)}</p>
${sections.map(([id, title, body]) => `<section id="${id}"><h2>${esc(title)}</h2>${body}</section>`).join('\n')}
</article>
</main>
</body>
</html>`;
}

/** OpenAPI 3.1 of `/v1` (CONTRACTS §7). */
export function openApi(origin: string, loginOrigin: string, resource: string): object {
  const problem = { $ref: '#/components/responses/Problem' };
  const session = { $ref: '#/components/schemas/Session' };
  return {
    openapi: '3.1.0',
    info: {
      title: '2earl KYC API',
      version: '1',
      description:
        'Identity verification for Türkiye: liveness, the Turkish ID card and e-Devlet documents.',
    },
    servers: [{ url: `${origin}/v1` }],
    security: [{ login: [] }],
    components: {
      securitySchemes: {
        login: {
          type: 'oauth2',
          description:
            'A login.2earl.com service account: private_key_jwt, token exchange (RFC 8693) or a secret. resource=' +
            resource,
          flows: {
            clientCredentials: {
              tokenUrl: `${loginOrigin}/oauth/token`,
              scopes: {
                'kyc:sessions.write': 'Start verifications',
                'kyc:sessions.read': 'Read verification status',
                'kyc:identity.read': 'Read verified identities',
                'kyc:evidence.read': 'Read evidence',
                'kyc:data.delete': 'Delete data',
                'kyc:config.write': 'Workflows and webhooks',
                'kyc:usage.read': 'Usage, plan, statements',
              },
            },
          },
        },
      },
      responses: {
        Problem: {
          description: 'RFC 9457 problem',
          content: {
            'application/problem+json': {
              schema: {
                type: 'object',
                properties: {
                  type: { type: 'string' },
                  title: { type: 'string' },
                  status: { type: 'integer' },
                  code: { type: 'string' },
                },
              },
            },
          },
        },
      },
      schemas: {
        CreateSession: {
          type: 'object',
          required: ['subject_ref'],
          properties: {
            subject_ref: { type: 'string', minLength: 1, maxLength: 128 },
            workflow_id: { type: 'string' },
            locale: { enum: ['tr', 'en'] },
            return_url: { type: 'string', format: 'uri' },
            metadata: {
              type: 'object',
              additionalProperties: { type: 'string', maxLength: 200 },
              maxProperties: 10,
            },
          },
        },
        Session: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            mode: { enum: ['live', 'sandbox'] },
            state: { type: 'string' },
            workflow_id: { type: 'string' },
            layer: { enum: [1, 2, 3], description: 'Verification layer of the workflow (§26)' },
            subject_ref: { type: 'string' },
            url: { type: 'string', format: 'uri' },
            created_at: { type: 'string', format: 'date-time' },
            expires_at: { type: 'string', format: 'date-time' },
            completed_at: { type: ['string', 'null'], format: 'date-time' },
            decision: { enum: ['approved', 'declined', 'review', null] },
            assurance_level: { type: ['string', 'null'] },
            reviewed: { type: 'boolean' },
            checks: { type: 'array', items: { type: 'object' } },
            attestation: {
              type: ['string', 'null'],
              description: 'Compact JWS (ES256), keys at /.well-known/jwks.json',
            },
            metadata: { type: 'object', additionalProperties: { type: 'string' } },
          },
        },
      },
    },
    paths: {
      '/sessions': {
        post: {
          summary: 'Start a verification',
          security: [{ login: ['kyc:sessions.write'] }],
          requestBody: {
            required: true,
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/CreateSession' } },
            },
          },
          responses: {
            '201': { description: 'Created', content: { 'application/json': { schema: session } } },
            default: problem,
          },
        },
        get: {
          summary: 'List verifications',
          security: [{ login: ['kyc:sessions.read'] }],
          parameters: ['subject_ref', 'state', 'cursor'].map((name) => ({
            name,
            in: 'query',
            schema: { type: 'string' },
          })),
          responses: { '200': { description: 'A page' }, default: problem },
        },
      },
      '/sessions/{id}': {
        get: {
          summary: 'A verification and its result',
          security: [{ login: ['kyc:sessions.read'] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': {
              description: 'The session',
              content: { 'application/json': { schema: session } },
            },
            default: problem,
          },
        },
      },
      '/sessions/{id}/cancel': {
        post: {
          summary: 'Cancel an open verification',
          security: [{ login: ['kyc:sessions.write'] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Cancelled' }, default: problem },
        },
      },
      '/sessions/{id}/data': {
        delete: {
          summary: 'Delete a verification’s personal data',
          security: [{ login: ['kyc:data.delete'] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Deleted' }, default: problem },
        },
      },
      '/subjects/{subject_ref}': {
        delete: {
          summary: 'Delete everything about one person',
          security: [{ login: ['kyc:data.delete'] }],
          parameters: [
            { name: 'subject_ref', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: { '200': { description: 'Deleted' }, default: problem },
        },
      },
      '/usage': {
        get: {
          summary: 'Metered use in a month',
          security: [{ login: ['kyc:usage.read'] }],
          parameters: [
            { name: 'month', in: 'query', schema: { type: 'string', pattern: '^\\d{4}-\\d{2}$' } },
          ],
          responses: { '200': { description: 'Usage' }, default: problem },
        },
      },
    },
    webhooks: {
      'session.completed': {
        post: {
          summary: 'A verification ended with a decision',
          parameters: [
            { name: 'X-2earl-Signature', in: 'header', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    type: {
                      enum: [
                        'session.completed',
                        'session.review_required',
                        'session.expired',
                        'session.data_deleted',
                      ],
                    },
                    created_at: { type: 'string', format: 'date-time' },
                    data: { type: 'object', properties: { session } },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Received' } },
        },
      },
    },
  };
}
