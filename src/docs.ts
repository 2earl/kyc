/**
 * The public API reference at /docs and its machine-readable twin at /openapi.json (CCR-16).
 * Server-rendered on the front page's stylesheet, zero script (strict CSP). Turkish by default,
 * English beside it; code, field names and error codes are the same in both, as CONTRACTS.md has them.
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
    lead: 'Türkiye için kimlik doğrulamayı kurumsal düzeyde ürününüze bağlayın: OAuth 2.0 ile belirteç alın, oturum açın, idempotency ve imzalı webhook’larla kararları güvenli biçimde işleyin, ES256 tutanağı çevrimdışı doğrulayın.',
    toc: 'İçindekiler',
    overview: 'Genel bakış ve ortamlar',
    overview_p:
      'Tüm uçlar UTF-8 JSON konuşur. Hatalar RFC 9457 biçimindedir (<code>application/problem+json</code>): <code>{ "type", "title", "status", "code", "request_id" }</code>. Programınız <code>code</code> alanına bakar; destek taleplerinde <code>request_id</code> (veya <code>X-Request-Id</code> başlığı) paylaşılır. Kişisel veri hiçbir zaman URL’de ya da webhook gövdesinde yer almaz.',
    overview_callout:
      'Test (<code>sandbox</code>) ve canlı (<code>live</code>) ortamları ayrı API anahtarlarıyla seçilir; aynı API taban adresi kullanılır, veriler ve kullanım sayaçları hiçbir zaman karışmaz.',
    auth: 'Kimlik doğrulama ve izinler',
    auth_p:
      'Sunucunuz login.2earl.com’dan 15 dakikalık bir erişim belirteci alır (OAuth 2.0) ve her istekte <code>Authorization: Bearer …</code> gönderir. Anahtarları panelde <strong>Geliştiriciler</strong> bölümünde oluşturursunuz. İlk iki yöntemde 2earl hiçbir gizli bilgi saklamaz.',
    auth_key: 'Açık anahtarla (önerilen, RFC 7523)',
    auth_key_p:
      'Özel anahtarınızla kısa bir JWT imzalayın: <code>iss</code> ve <code>sub</code> istemci kimliğiniz, <code>aud</code> belirteç adresi, tek kullanımlık <code>jti</code>, en çok 5 dakikalık <code>exp</code>.',
    auth_fed: 'Birleşik kimlikle: hiç gizli bilgi yok (RFC 8693)',
    auth_fed_p:
      'GitHub Actions, GitLab CI, Google Cloud ya da Kubernetes iş yükünüze bir OIDC belirteci verir; onu 2earl belirteciyle takas edin.',
    auth_secret: 'Gizli anahtarla',
    auth_secret_p:
      'En basiti; sızabileceği için yalnız denemelerde ya da başka yol yoksa kullanın. Bir anahtarın aynı anda iki gizli anahtarı olabilir: kesintisiz değiştirmek için.',
    scopes: 'İzinler (Scopes)',
    idempotency: 'Idempotency, izleme ve hız sınırları',
    idempotency_p:
      '<code>POST /v1/sessions</code> isteklerinde <code>Idempotency-Key</code> başlığı (8–128 yazdırılabilir ASCII karakter) gönderin. Aynı anahtar ve aynı gövdeyle tekrarlanan istekler yeni oturum açmaz, ilk yanıtı <code>Idempotency-Replayed: true</code> başlığıyla döner; farklı gövde <code>409 idempotency_conflict</code> verir.',
    workflows: 'Doğrulama katmanları ve iş akışları',
    workflows_p:
      'Her iş akışı bir doğrulama katmanı seçer (CONTRACTS §26). Katman 1–2 sonuçları sunucu tarafından anında verilir ve <em>callback</em> adresine gönderilir; Katman 3 (e-Devlet belgeleri) operatör arka ofisi tarafından SLA içinde incelenir ve sonuç <em>webhook</em> adresine gönderilir.',
    sessions: 'Oturumlar, kimlik ve kanıt',
    sessions_p:
      'Bir oturum, bir kişinin bir kez doğrulanmasıdır. Dönen <code>url</code>’yi kişiye gönderin; telefonun tarayıcısında açılır, uygulama gerekmez. Bilgisayarda açılırsa telefonla taranacak bir QR kod gösterir.',
    webhooks: 'Webhook’lar, test ve yeniden deneme',
    webhooks_p:
      'Sonuçlar imzalı <code>POST</code> JSON olarak gelir. Gövdeyi ayrıştırmadan önce ham gövde üzerinde <code>X-2earl-Signature</code> (<code>t=&lt;unix&gt;,v1=&lt;hmac&gt;</code>) doğrulayın ve aynı <code>id</code>’yi iki kez işlemeyin. Gizli anahtar değişiminde başlıkta bir süre iki <code>v1</code> değeri bulunur; herhangi biri tutarsa kabul edin. <code>POST /v1/webhook-endpoints/{id}/test</code> ile anında imzalı test olayı (<code>webhook.test</code>) gönderebilirsiniz.',
    attestation: 'Tutanağı doğrulamak',
    attestation_p:
      'Onaylanan ya da reddedilen her oturumla bir tutanak (JWS, ES256, <code>typ: kyc-attestation+jwt</code>) gelir. Onu kendi sunucunuzda, 2earl’a sormadan doğrulayabilirsiniz: genel anahtarlar <code>/.well-known/jwks.json</code> adresindedir.',
    sandbox: 'Test (sandbox)',
    sandbox_p:
      'Test anahtarıyla açılan oturumlar ücretsizdir, kamera istemez, kanıt ya da kimlik saklamaz. Sonucu <code>subject_ref</code> seçer:',
    errors: 'Hatalar ve sorun giderme',
    errors_p: 'Tüm hatalar RFC 9457 <code>application/problem+json</code> döner:',
    deletion: 'KVKK veri silme',
    deletion_p:
      'Bir oturumun ya da bir kişinin tüm kişisel verisini istediğiniz an silebilirsiniz; imzalı tutanak ve kişisel olmayan durum/sonuç kayıtları kalır.',
    openapi: 'Makinece okunur tanım: <a href="/openapi.json">/openapi.json</a> (OpenAPI 3.1).',
    console: 'Panele git',
    other_lang: 'English',
  },
  en: {
    title: '2earl KYC API reference',
    lead: 'Integrate enterprise-grade identity verification for Türkiye: authenticate with OAuth 2.0, create idempotent sessions, process signed webhooks reliably, and verify ES256 attestations offline.',
    toc: 'Contents',
    overview: 'Overview & environments',
    overview_p:
      'Every endpoint speaks UTF-8 JSON. Errors follow RFC 9457 (<code>application/problem+json</code>): <code>{ "type", "title", "status", "code", "request_id" }</code>. Your integration inspects <code>code</code>; include <code>request_id</code> (or the <code>X-Request-Id</code> header) when contacting support. Personal data never appears in URLs or webhook payloads.',
    overview_callout:
      'Test (<code>sandbox</code>) and production (<code>live</code>) modes are selected by API key. Both use the same base URL, while data, attestations, and usage meters stay strictly isolated.',
    auth: 'Authentication & scopes',
    auth_p:
      'Your server fetches a 15-minute access token from login.2earl.com (OAuth 2.0) and sends <code>Authorization: Bearer …</code> on every request. Create keys in the console under <strong>Developers</strong>. With the first two methods, 2earl stores no secret at all.',
    auth_key: 'Private key JWT (recommended, RFC 7523)',
    auth_key_p:
      'Sign a short-lived JWT with your private key: <code>iss</code> and <code>sub</code> set to your client ID, <code>aud</code> set to the token endpoint, a single-use <code>jti</code>, and <code>exp</code> at most 5 minutes ahead.',
    auth_fed: 'Federated identity: zero secrets (RFC 8693)',
    auth_fed_p:
      'GitHub Actions, GitLab CI, Google Cloud or Kubernetes issues your workload an OIDC token; exchange it for a 2earl token.',
    auth_secret: 'Client secret',
    auth_secret_p:
      'Simplest setup; use for trials or when asymmetric keys are unavailable. A key can hold two secrets simultaneously for zero-downtime rotation.',
    scopes: 'Scopes',
    idempotency: 'Idempotency, tracing & rate limits',
    idempotency_p:
      'Send an <code>Idempotency-Key</code> header (8–128 printable ASCII chars) on <code>POST /v1/sessions</code>. Retrying with the same key and payload returns the original response with <code>Idempotency-Replayed: true</code>; reusing a key with a different payload returns <code>409 idempotency_conflict</code>.',
    workflows: 'Verification layers & workflows',
    workflows_p:
      'Each workflow selects a verification layer (CONTRACTS §26). Layers 1–2 are decided immediately by the server and delivered to your <em>callback</em> endpoint; Layer 3 (e-Devlet documents) is reviewed by the operator back office within SLA and delivered to your <em>webhook</em> endpoint.',
    sessions: 'Sessions, identity & evidence',
    sessions_p:
      'A session represents one verification of one person. Send the returned <code>url</code> to the person; it opens in their mobile browser with no app install. Opened on desktop, it renders a QR code for phone hand-off.',
    webhooks: 'Webhooks, testing & retries',
    webhooks_p:
      'Deliveries arrive as signed <code>POST</code> JSON requests. Verify <code>X-2earl-Signature</code> (<code>t=&lt;unix&gt;,v1=&lt;hmac&gt;</code>) against the raw body before parsing, and deduplicate on <code>id</code>. During secret rotation the header includes two <code>v1</code> signatures; accept if either matches. Use <code>POST /v1/webhook-endpoints/{id}/test</code> to send an immediate signed <code>webhook.test</code> ping.',
    attestation: 'Verifying attestations',
    attestation_p:
      'Every approved or declined session includes a signed JWS (ES256, <code>typ: kyc-attestation+jwt</code>). Verify it offline on your own server using the public keys at <code>/.well-known/jwks.json</code>.',
    sandbox: 'Sandbox testing',
    sandbox_p:
      'Sessions created with a sandbox key are free, require no camera, and store no evidence or identity data. <code>subject_ref</code> selects the simulated outcome:',
    errors: 'Errors & troubleshooting',
    errors_p: 'All errors return RFC 9457 <code>application/problem+json</code>:',
    deletion: 'KVKK data erasure',
    deletion_p:
      'Erase all personal data for a session or subject at any time; the signed attestation and non-personal audit/status records remain.',
    openapi: 'Machine-readable: <a href="/openapi.json">/openapi.json</a> (OpenAPI 3.1).',
    console: 'Open the console',
    other_lang: 'Türkçe',
  },
} as const;

const code = (s: string) => `<pre class="code" tabindex="0"><code>${esc(s)}</code></pre>`;

let tabSeq = 0;
function codeTabs(items: [string, string][]): string {
  const name = `dt_${++tabSeq}`;
  const radios = items
    .map(
      (_, i) => `<input type="radio" name="${name}" id="${name}_${i}"${i === 0 ? ' checked' : ''}>`,
    )
    .join('');
  const labels = items
    .map(([label], i) => `<label for="${name}_${i}">${esc(label)}</label>`)
    .join('');
  const panels = items.map(([, src]) => `<div class="docs-tab-panel">${code(src)}</div>`).join('');
  return `<div class="docs-tabs">${radios}<div class="docs-tab-bar">${labels}</div>${panels}</div>`;
}

function endpointCard(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  scope: string,
  bodyHtml: string,
): string {
  return `<div class="endpoint-card"><div class="endpoint-head"><span class="method method-${method.toLowerCase()}">${method}</span><span class="endpoint-path">${esc(path)}</span><span class="scope-pill">${esc(scope)}</span></div><div class="endpoint-body">${bodyHtml}</div></div>`;
}

export function docsHtml(
  lang: Lang,
  origin: string,
  loginOrigin: string,
  resource: string,
  draft = DRAFT,
): string {
  tabSeq = 0;
  const t = T[lang];
  const token = `${loginOrigin}/oauth/token`;
  const tr = lang === 'tr';

  const sections: [string, string, string][] = [
    [
      'overview',
      t.overview,
      `<p>${t.overview_p}</p>
      <div class="docs-callout">${t.overview_callout}</div>
      <dl class="docs-facts">
        <dt>API Base</dt><dd><code>${esc(origin)}/v1</code></dd>
        <dt>Token Endpoint</dt><dd><code>${esc(token)}</code></dd>
        <dt>Resource URI</dt><dd><code>${esc(resource)}</code></dd>
        <dt>JWKS</dt><dd><code>${esc(origin)}/.well-known/jwks.json</code></dd>
        <dt>OpenAPI 3.1</dt><dd><a href="/openapi.json"><code>${esc(origin)}/openapi.json</code></a></dd>
      </dl>`,
    ],
    [
      'auth',
      t.auth,
      `<p>${t.auth_p}</p>
      <h3>${t.auth_key}</h3>
      <p>${t.auth_key_p}</p>` +
        codeTabs([
          [
            'Node.js (jose)',
            `import { SignJWT, importPKCS8 } from 'jose';

const key = await importPKCS8(process.env.KYC_PRIVATE_KEY!, 'ES256');
const jwt = await new SignJWT({})
  .setProtectedHeader({ alg: 'ES256' })
  .setIssuer(process.env.KYC_CLIENT_ID!)
  .setSubject(process.env.KYC_CLIENT_ID!)
  .setAudience('${token}')
  .setJti(crypto.randomUUID())
  .setIssuedAt()
  .setExpirationTime('2m')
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
const { access_token, expires_in } = await res.json();`,
          ],
          [
            'Python (PyJWT)',
            `import os, time, uuid, jwt, requests

now = int(time.time())
assertion = jwt.encode(
    {
        "iss": os.environ["KYC_CLIENT_ID"],
        "sub": os.environ["KYC_CLIENT_ID"],
        "aud": "${token}",
        "jti": str(uuid.uuid4()),
        "iat": now,
        "exp": now + 120,
    },
    os.environ["KYC_PRIVATE_KEY"],
    algorithm="ES256",
)
r = requests.post("${token}", data={
    "grant_type": "client_credentials",
    "client_assertion_type": "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
    "client_assertion": assertion,
    "resource": "${resource}",
}, timeout=10)
token = r.json()["access_token"]`,
          ],
          [
            'cURL (secret)',
            `curl -sS -X POST '${token}' \\
  -u "$KYC_CLIENT_ID:$KYC_SECRET" \\
  -d grant_type=client_credentials \\
  -d resource='${resource}'`,
          ],
        ]) +
        `<h3>${t.auth_fed}</h3><p>${t.auth_fed_p}</p>` +
        code(`# GitHub Actions (OIDC token exchange, RFC 8693)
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
        `<div class="docs-callout">${
          tr
            ? '<strong>STS Yetki Devri (RFC 8693 / 9068) ve DPoP (RFC 9449):</strong> Mikroservisleriniz login.2earl.com STS üzerinden kapsamı daraltılmış veya <em>On-Behalf-Of</em> (<code>act</code> zincirli) JWT erişim belirteçleri alabilir. Anahtara bağlı (<code>DPoP</code>) belirteçlerde <code>Authorization: DPoP …</code> ve <code>DPoP</code> kanıt başlığı birlikte doğrulanır.'
            : '<strong>STS Delegation (RFC 8693 / 9068) &amp; DPoP (RFC 9449):</strong> Workloads can exchange tokens at login.2earl.com for downscoped or <em>On-Behalf-Of</em> (<code>act</code>-chained) JWTs. Sender-constrained tokens sent with <code>Authorization: DPoP …</code> and a <code>DPoP</code> proof header are verified live.'
        }</div>` +
        `<h3>${t.scopes}</h3><table><tbody>${[
          [
            'kyc:sessions.write',
            tr
              ? 'POST /v1/sessions, iptal, belge bağlantıları'
              : 'POST /v1/sessions, cancel, document links',
          ],
          ['kyc:sessions.read', 'GET /v1/sessions, GET /v1/sessions/{id}'],
          ['kyc:identity.read', 'GET /v1/sessions/{id}/identity'],
          ['kyc:evidence.read', 'GET /v1/sessions/{id}/evidence/{eid}'],
          ['kyc:data.delete', 'DELETE /v1/sessions/{id}/data, /v1/subjects/{ref}'],
          [
            'kyc:config.write',
            tr
              ? 'iş akışları (/v1/workflows), webhook uçları (/v1/webhook-endpoints)'
              : 'workflows (/v1/workflows), webhook endpoints (/v1/webhook-endpoints)',
          ],
          [
            'kyc:usage.read',
            tr ? 'GET /v1/usage, plan, ekstreler' : 'GET /v1/usage, plan, statements',
          ],
        ]
          .map(
            ([s, d]) => `<tr><th scope="row"><code>${s}</code></th><td>${esc(d ?? '')}</td></tr>`,
          )
          .join('')}</tbody></table>`,
    ],
    [
      'idempotency',
      t.idempotency,
      `<p>${t.idempotency_p}</p>
      <table><tbody>
        <tr><th scope="row"><code>Idempotency-Key</code></th><td>${tr ? 'İstek başlığı (POST /v1/sessions). 8–128 yazdırılabilir ASCII karakter.' : 'Request header (POST /v1/sessions). 8–128 printable ASCII characters.'}</td></tr>
        <tr><th scope="row"><code>Idempotency-Replayed</code></th><td>${tr ? 'Yanıt başlığı; önbellekten dönen tekrar isteklerde <code>true</code>.' : 'Response header; set to <code>true</code> when returning a cached response.'}</td></tr>
        <tr><th scope="row"><code>X-Request-Id</code></th><td>${tr ? 'Her yanıtta benzersiz izleme kimliği (<code>req_…</code>).' : 'Unique trace ID on every response (<code>req_…</code>).'}</td></tr>
        <tr><th scope="row"><code>Retry-After</code></th><td>${tr ? '429 veya 503 yanıtlarında saniye cinsinden bekleme süresi.' : 'Seconds to wait before retrying on 429 or 503 responses.'}</td></tr>
      </tbody></table>`,
    ],
    [
      'workflows',
      t.workflows,
      `<p>${t.workflows_p}</p>
      <table><tbody>
        <tr><th scope="row">Layer 1</th><td>${tr ? 'Onay + canlı yüz doğrulama · Anında karar · Callback' : 'Consent + liveness · Instant server decision · Callback'}</td></tr>
        <tr><th scope="row">Layer 2</th><td>${tr ? 'Katman 1 + T.C. Kimlik Kartı (ön/arka) · Anında karar · Callback' : 'Layer 1 + Turkish ID card (front/back) · Instant server decision · Callback'}</td></tr>
        <tr><th scope="row">Layer 3</th><td>${tr ? 'Katman 2 + e-Devlet karekodlu belgeler · Arka ofis SLA · Webhook' : 'Layer 2 + e-Devlet QR documents · Back-office SLA · Webhook'}</td></tr>
      </tbody></table>` +
        endpointCard(
          'POST',
          '/v1/workflows',
          'kyc:config.write',
          `<p>${tr ? 'Katman 1, 2 veya 3 iş akışı oluşturun. Tüm uçlar: <code>GET /v1/workflows</code>, <code>POST /v1/workflows</code>, <code>PATCH /v1/workflows/{id}</code>, <code>DELETE /v1/workflows/{id}</code>.' : 'Create a Layer 1, 2, or 3 workflow. Full CRUD: <code>GET /v1/workflows</code>, <code>POST /v1/workflows</code>, <code>PATCH /v1/workflows/{id}</code>, <code>DELETE /v1/workflows/{id}</code>.'}</p>` +
            code(`{
  "name": "Onboarding L3",
  "layer": 3,
  "documents": ["residence", "criminal_record"],
  "retention": "standard",
  "min_age": 18
}`),
        ),
    ],
    [
      'sessions',
      t.sessions,
      `<p>${t.sessions_p}</p>` +
        endpointCard(
          'POST',
          '/v1/sessions',
          'kyc:sessions.write',
          codeTabs([
            [
              'cURL',
              `curl -sS -X POST '${origin}/v1/sessions' \\
  -H "Authorization: Bearer $ACCESS_TOKEN" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: $(uuidgen)" \\
  -d '{
    "subject_ref": "customer-1042",
    "workflow_id": "wfl_01...",
    "locale": "tr",
    "return_url": "https://app.example.com/done",
    "metadata": { "order": "A-77" }
  }'`,
            ],
            [
              'TypeScript',
              `const res = await fetch('${origin}/v1/sessions', {
  method: 'POST',
  headers: {
    authorization: \`Bearer \${accessToken}\`,
    'content-type': 'application/json',
    'idempotency-key': crypto.randomUUID(),
  },
  body: JSON.stringify({
    subject_ref: 'customer-1042',
    locale: 'tr',
    return_url: 'https://app.example.com/done',
    metadata: { order: 'A-77' },
  }),
});
const session = await res.json();
// Send session.url to the user`,
            ],
            [
              'Python',
              `import uuid, requests

r = requests.post(
    "${origin}/v1/sessions",
    headers={
        "Authorization": f"Bearer {token}",
        "Idempotency-Key": str(uuid.uuid4()),
    },
    json={
        "subject_ref": "customer-1042",
        "locale": "tr",
        "return_url": "https://app.example.com/done",
        "metadata": {"order": "A-77"},
    },
    timeout=10,
)
session = r.json()`,
            ],
          ]) +
            code(`201 Created
{
  "id": "ses_01...",
  "mode": "live",
  "state": "created",
  "workflow_id": "wfl_01...",
  "layer": 2,
  "subject_ref": "customer-1042",
  "url": "${origin}/s/...",
  "expires_at": "2026-12-01T16:30:00.000Z",
  "decision": null,
  "assurance_level": null,
  "checks": []
}`),
        ) +
        `<table><tbody>${[
          [
            'GET /v1/sessions/{id}',
            tr
              ? 'durum, karar, güvence düzeyi, kontroller, tutanak (kyc:sessions.read)'
              : 'state, decision, assurance_level, checks, attestation (kyc:sessions.read)',
          ],
          [
            'GET /v1/sessions?subject_ref=&state=&cursor=',
            tr ? 'sayfalanmış liste (kyc:sessions.read)' : 'paginated list (kyc:sessions.read)',
          ],
          [
            'POST /v1/sessions/{id}/cancel',
            tr
              ? 'açık bir oturumu iptal et (kyc:sessions.write)'
              : 'cancel an open session (kyc:sessions.write)',
          ],
          [
            'POST /v1/sessions/{id}/document-link',
            tr
              ? 'eksik/uygunsuz e-Devlet belgesi için tek kullanımlık takip bağlantısı üret (kyc:sessions.write)'
              : 'issue a one-time follow-up link for missing/rejected e-Devlet documents (kyc:sessions.write)',
          ],
          [
            'GET /v1/sessions/{id}/identity',
            tr
              ? 'doğrulanmış kimlik alanları; her okuma denetim günlüğüne yazılır (kyc:identity.read)'
              : 'verified identity fields; every read is audit-logged (kyc:identity.read)',
          ],
          [
            'GET /v1/sessions/{id}/evidence/{eid}',
            tr
              ? 'şifresi çözülmüş kanıt görseli (image/jpeg) (kyc:evidence.read)'
              : 'decrypted evidence image (image/jpeg) (kyc:evidence.read)',
          ],
          [
            'GET /v1/usage?month=YYYY-MM',
            tr
              ? 'ölçülen kullanım; test ve canlı ayrı (kyc:usage.read)'
              : 'metered usage, sandbox and live apart (kyc:usage.read)',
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
        endpointCard(
          'POST',
          '/v1/webhook-endpoints/{id}/test',
          'kyc:config.write',
          `<p>${tr ? 'Uç noktanıza anında imzalı bir <code>webhook.test</code> olayı gönderir ve HTTP durum kodunu ile gecikmeyi (ms) döner.' : 'Sends an immediate signed <code>webhook.test</code> ping to your endpoint and returns the HTTP status code and latency.'}</p>`,
        ) +
        codeTabs([
          [
            'Node.js',
            `import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyWebhook(header: string, rawBody: string, secret: string): boolean {
  const parts = header.split(',').map((p) => p.split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  if (!t || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const id = JSON.parse(rawBody).id;
  const mac = createHmac('sha256', secret).update(\`\${t}.\${id}.\${rawBody}\`).digest('hex');
  return parts.some(([k, v]) => k === 'v1' && v?.length === mac.length &&
    timingSafeEqual(Buffer.from(mac), Buffer.from(v)));
}`,
          ],
          [
            'Python',
            `import hashlib, hmac, json, time

def verify_webhook(header: str, raw_body: bytes, secret: str) -> bool:
    parts = [p.split("=", 1) for p in header.split(",") if "=" in p]
    ts = next((v for k, v in parts if k == "t"), None)
    if not ts or abs(time.time() - int(ts)) > 300:
        return False
    event_id = json.loads(raw_body)["id"]
    signed = f"{ts}.{event_id}.".encode() + raw_body
    mac = hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    return any(k == "v1" and hmac.compare_digest(mac, v) for k, v in parts)`,
          ],
          [
            'Payload',
            `X-2earl-Signature: t=1795900000,v1=5f2b…
X-2earl-Delivery: whd_01...

{
  "id": "whd_01...",
  "type": "session.completed",
  "created_at": "2026-12-01T15:30:00.000Z",
  "data": {
    "session": {
      "id": "ses_01...",
      "decision": "approved",
      "assurance_level": "AL2",
      "reviewed": false,
      "attestation": "eyJ..."
    }
  }
}
// types: session.completed, session.review_required, session.expired, session.data_deleted,
//        session.retry_requested, session.gate_approved, session.cancelled, webhook.test`,
          ],
        ]),
    ],
    [
      'attestation',
      t.attestation,
      `<p>${t.attestation_p}</p>` +
        codeTabs([
          [
            'Node.js (jose)',
            `import { createRemoteJWKSet, jwtVerify } from 'jose';

const keys = createRemoteJWKSet(new URL('${origin}/.well-known/jwks.json'));
const { payload } = await jwtVerify(session.attestation, keys, {
  issuer: '${origin}',
  audience: process.env.KYC_ORG_ID!,
  algorithms: ['ES256'],
  typ: 'kyc-attestation+jwt',
});`,
          ],
          [
            'Python (PyJWT)',
            `import jwt
from jwt import PyJWKClient

jwks = PyJWKClient("${origin}/.well-known/jwks.json")
signing_key = jwks.get_signing_key_from_jwt(attestation)
payload = jwt.decode(
    attestation,
    signing_key.key,
    algorithms=["ES256"],
    issuer="${origin}",
    audience=os.environ["KYC_ORG_ID"],
)`,
          ],
        ]),
    ],
    [
      'sandbox',
      t.sandbox,
      `<p>${t.sandbox_p}</p><table><tbody>${[
        ['sandbox_approve', tr ? 'onaylandı, imzalı tutanak' : 'approved, signed attestation'],
        [
          'sandbox_review',
          tr ? 'inceleme: kararı bir inceleyici verir' : 'review: a human reviewer decides',
        ],
        [
          'sandbox_decline_<REASON>',
          tr
            ? 'belirtilen kesin red koduyla reddedildi (ör. sandbox_decline_UNDERAGE)'
            : 'declined with the specified hard reason code (e.g. sandbox_decline_UNDERAGE)',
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
        ['400 invalid_json', tr ? 'geçersiz JSON gövdesi' : 'malformed JSON body'],
        [
          '401 missing_token / invalid_token',
          tr ? 'yeni bir OAuth erişim belirteci alın' : 'fetch a fresh OAuth access token',
        ],
        [
          '403 insufficient_scope',
          tr ? 'anahtarda gerekli izin (scope) yok' : 'the key lacks the required scope',
        ],
        [
          '402 no_subscription, quota_exceeded',
          tr ? 'abonelik veya kota' : 'subscription or quota',
        ],
        [
          '402 plan_paid_in_test_mode',
          tr
            ? 'test ödemesi: yalnız sandbox anahtarları kullanılabilir'
            : 'paid with test money: sandbox keys only',
        ],
        [
          '409 idempotency_conflict',
          tr
            ? 'aynı Idempotency-Key farklı gövdeyle kullanıldı'
            : 'Idempotency-Key reused with a different request body',
        ],
        [
          '409 workflow_not_in_plan',
          tr
            ? 'iş akışı planın kapsamından fazlasını istiyor'
            : 'workflow exceeds the active plan features',
        ],
        ['410 data_deleted', tr ? 'kişisel veri silinmiş' : 'personal data has been erased'],
        [
          '422 invalid_field / unknown_field',
          tr
            ? 'istek alanı doğrulama hatası (detail alanı gösterir)'
            : 'validation error (see detail)',
        ],
        [
          '429 subject_rate_limited, tenant_rate_limited',
          tr
            ? 'hız sınırı aşıldı; Retry-After başlığını bekleyin'
            : 'rate limited; honour Retry-After',
        ],
        [
          '503 capacity, backoffice_full',
          tr
            ? 'geçici kapasite sınırı; Retry-After'
            : 'temporary capacity limit; honour Retry-After',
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
        endpointCard(
          'DELETE',
          '/v1/sessions/{id}/data',
          'kyc:data.delete',
          code(`DELETE /v1/sessions/{id}/data\nDELETE /v1/subjects/{subject_ref}`),
        ),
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
  const workflow = { $ref: '#/components/schemas/Workflow' };
  const endpoint = { $ref: '#/components/schemas/WebhookEndpoint' };
  const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
  const webhookPayload = {
    type: 'object',
    properties: {
      id: { type: 'string' },
      type: {
        enum: [
          'session.completed',
          'session.review_required',
          'session.expired',
          'session.data_deleted',
          'session.retry_requested',
          'session.gate_approved',
          'session.cancelled',
          'webhook.test',
        ],
      },
      created_at: { type: 'string', format: 'date-time' },
      data: { type: 'object' },
    },
  };
  const webhookEvent = (summary: string) => ({
    post: {
      summary,
      parameters: [
        { name: 'X-2earl-Signature', in: 'header', required: true, schema: { type: 'string' } },
        { name: 'X-2earl-Delivery', in: 'header', required: true, schema: { type: 'string' } },
      ],
      requestBody: { content: { 'application/json': { schema: webhookPayload } } },
      responses: { '200': { description: 'Received' } },
    },
  });

  return {
    openapi: '3.1.0',
    info: {
      title: '2earl KYC API',
      version: '1',
      description:
        'Enterprise identity verification for Türkiye: liveness, the Turkish ID card, and e-Devlet QR documents.',
      contact: { name: '2earl Support', email: 'support@2earl.com', url: `${origin}/docs` },
    },
    externalDocs: { description: 'API Reference', url: `${origin}/docs` },
    servers: [{ url: `${origin}/v1` }],
    tags: [
      { name: 'Sessions', description: 'Create, inspect, and manage verification sessions' },
      { name: 'Identity & Evidence', description: 'Read verified identity fields and evidence' },
      { name: 'Workflows', description: 'Configure verification layers and e-Devlet documents' },
      {
        name: 'Webhooks',
        description: 'Manage callback/webhook endpoints, secrets, and deliveries',
      },
      { name: 'Data Erasure', description: 'KVKK personal data erasure' },
      { name: 'Usage & Billing', description: 'Metered usage, active plan, and statements' },
    ],
    security: [{ login: [] }],
    components: {
      securitySchemes: {
        login: {
          type: 'oauth2',
          description:
            'A login.2earl.com service account: private_key_jwt (RFC 7523), token exchange (RFC 8693), or client secret. resource=' +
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
      parameters: {
        IdempotencyKey: {
          name: 'Idempotency-Key',
          in: 'header',
          required: false,
          description: '8–128 printable ASCII characters to make session creation idempotent.',
          schema: { type: 'string', minLength: 8, maxLength: 128 },
        },
      },
      responses: {
        Problem: {
          description: 'RFC 9457 problem',
          content: {
            'application/problem+json': {
              schema: {
                type: 'object',
                required: ['type', 'title', 'status', 'code', 'request_id'],
                properties: {
                  type: { type: 'string', format: 'uri' },
                  title: { type: 'string' },
                  status: { type: 'integer' },
                  code: { type: 'string' },
                  detail: { type: 'string' },
                  request_id: { type: 'string' },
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
            workflow_id: { type: 'string', pattern: '^wfl_[0-9a-z]{26}$' },
            locale: { enum: ['tr', 'en'] },
            return_url: { type: 'string', format: 'uri' },
            expect: {
              type: 'object',
              properties: {
                tckn: { type: 'string', pattern: '^[1-9][0-9]{10}$' },
                birth_date: { type: 'string', format: 'date' },
                surname: { type: 'string', maxLength: 100 },
                given_names: { type: 'string', maxLength: 100 },
              },
            },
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
        DocumentLink: {
          type: 'object',
          properties: {
            url: { type: 'string', format: 'uri' },
            expires_at: { type: 'string', format: 'date-time' },
            missing: { type: 'array', items: { type: 'string' } },
          },
        },
        Workflow: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            is_default: { type: 'boolean' },
            layer: { enum: [1, 2, 3] },
            required_level: { enum: ['AL1', 'AL2', 'AL3', 'AL4'] },
            review_policy: { enum: ['always', 'auto'] },
            review_mode: { enum: ['auto', 'tenant', 'managed'] },
            documents: { type: 'array', items: { type: 'string' } },
            retention: { enum: ['standard', 'short', 'zero'] },
            four_eyes: { type: 'boolean' },
            min_age: { type: 'integer', minimum: 16, maximum: 100 },
          },
        },
        CreateWorkflow: {
          type: 'object',
          required: ['name'],
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 80 },
            layer: { enum: [1, 2, 3] },
            documents: { type: 'array', items: { type: 'string' }, maxItems: 10 },
            retention: { enum: ['standard', 'short', 'zero'] },
            min_age: { type: 'integer', minimum: 16, maximum: 100 },
            four_eyes: { type: 'boolean' },
          },
        },
        WebhookEndpoint: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            url: { type: 'string', format: 'uri' },
            events: { type: 'array', items: { type: 'string' } },
            purpose: { enum: ['callback', 'webhook', 'any'] },
            previous_secret_until: { type: ['string', 'null'], format: 'date-time' },
            status: { enum: ['active', 'deleted'] },
            created_at: { type: 'string', format: 'date-time' },
          },
        },
        CreateWebhookEndpoint: {
          type: 'object',
          required: ['url'],
          properties: {
            url: { type: 'string', format: 'uri' },
            purpose: { enum: ['callback', 'webhook', 'any'] },
            events: {
              type: 'array',
              items: {
                enum: [
                  'session.completed',
                  'session.review_required',
                  'session.expired',
                  'session.data_deleted',
                  'session.retry_requested',
                  'session.gate_approved',
                  'session.cancelled',
                ],
              },
            },
          },
        },
      },
    },
    paths: {
      '/sessions': {
        post: {
          tags: ['Sessions'],
          summary: 'Start a verification',
          security: [{ login: ['kyc:sessions.write'] }],
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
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
          tags: ['Sessions'],
          summary: 'List verifications',
          security: [{ login: ['kyc:sessions.read'] }],
          parameters: ['subject_ref', 'state', 'cursor'].map((name) => ({
            name,
            in: 'query',
            schema: { type: 'string' },
          })),
          responses: {
            '200': {
              description: 'A page of sessions',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      data: { type: 'array', items: session },
                      next_cursor: { type: ['string', 'null'] },
                    },
                  },
                },
              },
            },
            default: problem,
          },
        },
      },
      '/sessions/{id}': {
        get: {
          tags: ['Sessions'],
          summary: 'Get a verification and its result',
          security: [{ login: ['kyc:sessions.read'] }],
          parameters: [idParam],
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
          tags: ['Sessions'],
          summary: 'Cancel an open verification',
          security: [{ login: ['kyc:sessions.write'] }],
          parameters: [idParam],
          responses: { '200': { description: 'Cancelled' }, default: problem },
        },
      },
      '/sessions/{id}/document-link': {
        post: {
          tags: ['Sessions'],
          summary: 'Issue a one-time e-Devlet document upload link',
          security: [{ login: ['kyc:sessions.write'] }],
          parameters: [idParam],
          responses: {
            '201': {
              description: 'Follow-up link created',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/DocumentLink' } },
              },
            },
            default: problem,
          },
        },
      },
      '/sessions/{id}/identity': {
        get: {
          tags: ['Identity & Evidence'],
          summary: 'Read verified identity fields (audit logged)',
          security: [{ login: ['kyc:identity.read'] }],
          parameters: [idParam],
          responses: { '200': { description: 'Unsealed identity object' }, default: problem },
        },
      },
      '/sessions/{id}/evidence/{eid}': {
        get: {
          tags: ['Identity & Evidence'],
          summary: 'Fetch decrypted evidence image (audit logged)',
          security: [{ login: ['kyc:evidence.read'] }],
          parameters: [
            idParam,
            { name: 'eid', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: 'JPEG image', content: { 'image/jpeg': {} } },
            default: problem,
          },
        },
      },
      '/sessions/{id}/data': {
        delete: {
          tags: ['Data Erasure'],
          summary: 'Delete a verification’s personal data',
          security: [{ login: ['kyc:data.delete'] }],
          parameters: [idParam],
          responses: { '200': { description: 'Deleted' }, default: problem },
        },
      },
      '/subjects/{subject_ref}': {
        delete: {
          tags: ['Data Erasure'],
          summary: 'Delete everything about one person',
          security: [{ login: ['kyc:data.delete'] }],
          parameters: [
            { name: 'subject_ref', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: { '200': { description: 'Deleted' }, default: problem },
        },
      },
      '/workflows': {
        get: {
          tags: ['Workflows'],
          summary: 'List workflows',
          security: [{ login: ['kyc:config.write'] }],
          responses: {
            '200': {
              description: 'Workflows',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { type: 'array', items: workflow } },
                  },
                },
              },
            },
            default: problem,
          },
        },
        post: {
          tags: ['Workflows'],
          summary: 'Create a workflow',
          security: [{ login: ['kyc:config.write'] }],
          requestBody: {
            required: true,
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/CreateWorkflow' } },
            },
          },
          responses: {
            '201': {
              description: 'Created',
              content: { 'application/json': { schema: workflow } },
            },
            default: problem,
          },
        },
      },
      '/workflows/{id}': {
        patch: {
          tags: ['Workflows'],
          summary: 'Update a workflow',
          security: [{ login: ['kyc:config.write'] }],
          parameters: [idParam],
          responses: {
            '200': {
              description: 'Updated',
              content: { 'application/json': { schema: workflow } },
            },
            default: problem,
          },
        },
        delete: {
          tags: ['Workflows'],
          summary: 'Delete a workflow',
          security: [{ login: ['kyc:config.write'] }],
          parameters: [idParam],
          responses: { '204': { description: 'Deleted' }, default: problem },
        },
      },
      '/webhook-endpoints': {
        get: {
          tags: ['Webhooks'],
          summary: 'List webhook and callback endpoints',
          security: [{ login: ['kyc:config.write'] }],
          responses: {
            '200': {
              description: 'Endpoints',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { type: 'array', items: endpoint } },
                  },
                },
              },
            },
            default: problem,
          },
        },
        post: {
          tags: ['Webhooks'],
          summary: 'Register a webhook or callback endpoint',
          security: [{ login: ['kyc:config.write'] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateWebhookEndpoint' },
              },
            },
          },
          responses: { '201': { description: 'Created (secret shown once)' }, default: problem },
        },
      },
      '/webhook-endpoints/{id}': {
        delete: {
          tags: ['Webhooks'],
          summary: 'Delete a webhook endpoint',
          security: [{ login: ['kyc:config.write'] }],
          parameters: [idParam],
          responses: { '204': { description: 'Deleted' }, default: problem },
        },
      },
      '/webhook-endpoints/{id}/rotate-secret': {
        post: {
          tags: ['Webhooks'],
          summary: 'Rotate an endpoint signing secret (24h dual-signature overlap)',
          security: [{ login: ['kyc:config.write'] }],
          parameters: [idParam],
          responses: { '200': { description: 'New secret (shown once)' }, default: problem },
        },
      },
      '/webhook-endpoints/{id}/test': {
        post: {
          tags: ['Webhooks'],
          summary: 'Send a signed webhook.test ping immediately',
          security: [{ login: ['kyc:config.write'] }],
          parameters: [idParam],
          responses: { '200': { description: 'Test delivery result' }, default: problem },
        },
      },
      '/webhook-endpoints/{id}/deliveries': {
        get: {
          tags: ['Webhooks'],
          summary: 'List recent deliveries for an endpoint',
          security: [{ login: ['kyc:config.write'] }],
          parameters: [idParam],
          responses: { '200': { description: 'Deliveries' }, default: problem },
        },
      },
      '/webhook-endpoints/{id}/deliveries/{did}/retry': {
        post: {
          tags: ['Webhooks'],
          summary: 'Retry a failed or pending delivery',
          security: [{ login: ['kyc:config.write'] }],
          parameters: [
            idParam,
            { name: 'did', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: { '200': { description: 'Retry outcome' }, default: problem },
        },
      },
      '/usage': {
        get: {
          tags: ['Usage & Billing'],
          summary: 'Metered use in a month',
          security: [{ login: ['kyc:usage.read'] }],
          parameters: [
            { name: 'month', in: 'query', schema: { type: 'string', pattern: '^\\d{4}-\\d{2}$' } },
          ],
          responses: { '200': { description: 'Usage summary' }, default: problem },
        },
      },
      '/usage/plan': {
        get: {
          tags: ['Usage & Billing'],
          summary: 'Active subscription plan and included features',
          security: [{ login: ['kyc:usage.read'] }],
          responses: { '200': { description: 'Plan' }, default: problem },
        },
      },
      '/usage/statements': {
        get: {
          tags: ['Usage & Billing'],
          summary: 'List monthly billing statements',
          security: [{ login: ['kyc:usage.read'] }],
          responses: { '200': { description: 'Statements' }, default: problem },
        },
      },
    },
    webhooks: {
      'session.completed': webhookEvent('A verification ended with a decision'),
      'session.review_required': webhookEvent('A verification needs human review'),
      'session.expired': webhookEvent('A verification expired before completion'),
      'session.data_deleted': webhookEvent('Personal data for a verification was erased'),
      'webhook.test': webhookEvent('A manual test ping from /webhook-endpoints/{id}/test'),
    },
  };
}
