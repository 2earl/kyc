import { CircleCheck, Circle, Copy, KeyRound, Plus } from 'lucide';
import { ApiProblem } from './api';
import type { DashCtx } from './dashboard';
import { h } from './dom';
import {
  badge,
  button,
  card,
  drawer,
  emptyState,
  field,
  icon,
  linkButton,
  menu,
  toast,
} from './ui';

/**
 * The developer area's API keys (CCR-16): login service accounts of the customer for KYC, made,
 * rotated, moved between test and live, and shown with a quick start that uses their own client
 * ID. A change needs a second factor within 15 minutes; the page sends the person to confirm one
 * and brings them back.
 */
interface Credential {
  id: string;
  kind: 'secret' | 'public_key' | 'jwks_uri' | 'federated';
  label: string;
  secretHint: string | null;
  kid: string | null;
  jwksUri: string | null;
  issuer: string | null;
  subject: string | null;
  audience: string | null;
  expiresAt: number | null;
  lastUsedAt: number | null;
}
interface Key {
  id: string;
  name: string;
  status: 'active' | 'disabled';
  scopes: string[];
  networks: string[];
  environment: 'sandbox' | 'live';
  lastUsedAt: number | null;
  credentials: Credential[];
}
export interface Keys {
  data: Key[];
  scopes: string[];
  token_endpoint: string;
  resource: string;
  api_base: string;
  /** The attestation's `aud`. */
  organization_id: string;
  step_up_until: number | null;
}

const PRESETS = [
  ['https://token.actions.githubusercontent.com', 'GitHub Actions'],
  ['https://gitlab.com', 'GitLab CI/CD'],
  ['https://accounts.google.com', 'Google Cloud'],
] as const;
const READ_ONLY = ['kyc:sessions.read', 'kyc:usage.read'];
const day = (s: number | null) =>
  s === null ? '–' : new Date(s * 1000).toISOString().slice(0, 10);

/** Sends the person to confirm a second factor, then back to this page. */
export function stepUp(): void {
  try {
    sessionStorage.setItem('kyc_return', location.hash);
  } catch {
    /* storage off: they come back to the console's start */
  }
  location.assign('/console/login?area=tenant&aal2=1&next=/console');
}

function copyable(t: DashCtx['t'], value: string): HTMLElement {
  const b = button(t('copy'), { kind: 'ghost', icon: Copy });
  b.addEventListener('click', () => {
    void navigator.clipboard.writeText(value).then(() => toast(t('copied')));
  });
  return h('span', { class: 'copy-line' }, h('code', { class: 'mono' }, value), b);
}

/** The credential fields of a drawer, and a reader that turns them into the API's body. */
function credentialForm(t: DashCtx['t']) {
  const kind = h(
    'select',
    { name: 'credential_kind' },
    h('option', { value: 'public_key' }, t('dv_kind_public_key')),
    h('option', { value: 'jwks_uri' }, t('dv_kind_jwks_uri')),
    h('option', { value: 'federated' }, t('dv_kind_federated')),
    h('option', { value: 'secret' }, t('dv_kind_secret')),
  );
  const key = h('textarea', {
    name: 'key',
    rows: '5',
    spellcheck: 'false',
    placeholder: '-----BEGIN PUBLIC KEY-----\n…\n-----END PUBLIC KEY-----',
  });
  const uri = h('input', {
    type: 'url',
    name: 'uri',
    placeholder: 'https://api.example.com/.well-known/jwks.json',
  });
  const issuer = h(
    'select',
    { name: 'issuer' },
    ...PRESETS.map(([v, l]) => h('option', { value: v }, l)),
  );
  const subject = h('input', {
    type: 'text',
    name: 'subject',
    spellcheck: 'false',
    placeholder: 'repo:acme/payments:ref:refs/heads/main',
  });
  const audience = h('input', {
    type: 'text',
    name: 'audience',
    spellcheck: 'false',
    placeholder: 'https://login.2earl.com',
  });
  const expires = h('input', { type: 'date', name: 'expires' });
  const groups = {
    public_key: field(t('dv_public_key'), key, t('dv_public_key_hint')),
    jwks_uri: field(t('dv_jwks_uri'), uri, t('dv_jwks_uri_hint')),
    federated: h(
      'div',
      { class: 'stack' },
      field(t('dv_issuer'), issuer),
      field(t('dv_subject'), subject, t('dv_subject_hint')),
      field(t('dv_audience'), audience, t('dv_audience_hint')),
    ),
  } as const;
  const sync = () => {
    for (const [k, el] of Object.entries(groups)) el.hidden = k !== kind.value;
  };
  kind.addEventListener('change', sync);
  sync();
  const nodes = [
    field(t('dv_kind'), kind, t('dv_kind_hint')),
    groups.public_key,
    groups.jwks_uri,
    groups.federated,
    field(t('dv_expires'), expires, t('dv_expires_hint')),
  ];
  const read = (): Record<string, string> => ({
    kind: kind.value,
    ...(kind.value === 'public_key' ? { key: key.value } : {}),
    ...(kind.value === 'jwks_uri' ? { uri: uri.value.trim() } : {}),
    ...(kind.value === 'federated'
      ? { issuer: issuer.value, subject: subject.value.trim(), audience: audience.value.trim() }
      : {}),
    ...(expires.value ? { expires: expires.value } : {}),
  });
  return { nodes, read };
}

/** An API refusal as words; a missing second factor offers to confirm one. */
function refusal(ctx: DashCtx, e: unknown): string {
  const { t } = ctx;
  const code = e instanceof ApiProblem ? e.code : 'error';
  if (code === 'second_factor_required') {
    toast(t('dv_step_up_needed'));
    setTimeout(stepUp, 1200);
  }
  const k = `pe_${code}`;
  return t(k) === k ? `${t('failed')}: ${code}` : t(k);
}

function secretOnce(ctx: DashCtx, id: string, secret: string): void {
  const { t } = ctx;
  drawer({
    title: t('dv_secret_title'),
    description: t('dv_secret_hint'),
    body: [field(t('dv_client_id'), copyable(t, id)), field(t('dv_secret'), copyable(t, secret))],
    cancelLabel: t('close'),
  });
}

function credentialLine(
  ctx: DashCtx,
  base: string,
  key: Key,
  c: Credential,
  redraw: () => void,
): HTMLElement {
  const { t, api } = ctx;
  const what =
    c.kind === 'secret'
      ? `…${c.secretHint ?? ''}`
      : c.kind === 'public_key'
        ? `kid ${c.kid ?? ''}`
        : c.kind === 'jwks_uri'
          ? (c.jwksUri ?? '')
          : `${c.issuer ?? ''} · ${c.subject ?? ''}`;
  const expired = c.expiresAt !== null && c.expiresAt * 1000 < Date.now();
  const remove = button(t('dv_remove'), { kind: 'ghost' });
  remove.hidden = key.credentials.length === 1;
  remove.addEventListener('click', () => {
    api.delete(`${base}/developers/keys/${key.id}/credentials/${c.id}`).then(
      () => {
        toast(t('dv_removed'));
        redraw();
      },
      (e: unknown) => toast(refusal(ctx, e), 'danger'),
    );
  });
  return h(
    'li',
    { class: 'cred-line' },
    h(
      'div',
      { class: 'cred-text' },
      h('strong', {}, c.label, ' ', badge(t(`dv_kind_${c.kind}`), 'neutral', false)),
      expired ? badge(t('dv_expired'), 'warning', false) : null,
      h('span', { class: 'mono sub' }, what),
      h(
        'span',
        { class: 'sub' },
        `${t('dv_last_used')}: ${day(c.lastUsedAt)}`,
        c.expiresAt ? ` · ${t('dv_expires_on')}: ${day(c.expiresAt)}` : '',
      ),
    ),
    remove,
  );
}

/** The commands for this key, filled in: get a token, start a verification. */
function quickStart(ctx: DashCtx, key: Key, k: Keys): HTMLElement {
  const { t } = ctx;
  const kinds = new Set(key.credentials.map((c) => c.kind));
  const token = kinds.has('federated')
    ? `curl ${k.token_endpoint} \\\n  -d grant_type=urn:ietf:params:oauth:grant-type:token-exchange \\\n  -d subject_token_type=urn:ietf:params:oauth:token-type:jwt \\\n  -d subject_token=$PLATFORM_OIDC_TOKEN \\\n  -d client_id=${key.id} \\\n  -d resource=${k.resource}`
    : kinds.has('public_key') || kinds.has('jwks_uri')
      ? `# JWT: iss = sub = ${key.id}, aud = ${k.token_endpoint}, jti, exp ≤ 5 min\ncurl ${k.token_endpoint} \\\n  -d grant_type=client_credentials \\\n  -d client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer \\\n  -d client_assertion=$SIGNED_JWT \\\n  -d resource=${k.resource}`
      : `curl ${k.token_endpoint} \\\n  -u ${key.id}:$KYC_SECRET \\\n  -d grant_type=client_credentials \\\n  -d resource=${k.resource}`;
  const session = `curl ${k.api_base}/sessions \\\n  -H "Authorization: Bearer $ACCESS_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '{"subject_ref":"${key.environment === 'sandbox' ? 'sandbox_approve' : 'customer-1042'}"}'`;
  return h(
    'details',
    { class: 'quick-start' },
    h('summary', {}, t('dv_quick_start')),
    h('p', { class: 'muted' }, t('dv_step_token')),
    h('pre', { class: 'code' }, token),
    h(
      'p',
      { class: 'muted' },
      t(key.environment === 'sandbox' ? 'dv_step_session_sandbox' : 'dv_step_session'),
    ),
    h('pre', { class: 'code' }, session),
  );
}

function keyCard(ctx: DashCtx, base: string, key: Key, k: Keys, redraw: () => void): HTMLElement {
  const { t, api } = ctx;
  const patch = (body: Record<string, unknown>, done: string) => {
    api.patch(`${base}/developers/keys/${key.id}`, body).then(
      () => {
        toast(done);
        redraw();
      },
      (e: unknown) => toast(refusal(ctx, e), 'danger'),
    );
  };
  const addCredential = () => {
    const form = credentialForm(t);
    drawer({
      title: `${t('dv_add_credential')}: ${key.name}`,
      description: t('dv_add_credential_hint'),
      body: form.nodes,
      submitLabel: t('dv_add_credential'),
      cancelLabel: t('cancel'),
      onSubmit: async () => {
        try {
          const r = await api.post<{ secret: string | null }>(
            `${base}/developers/keys/${key.id}/credentials`,
            form.read(),
          );
          if (r.secret) secretOnce(ctx, key.id, r.secret);
          else toast(t('dv_added'));
          redraw();
          return null;
        } catch (e) {
          return refusal(ctx, e);
        }
      },
    });
  };
  const remove = () =>
    drawer({
      title: `${t('dv_delete')}: ${key.name}`,
      description: t('dv_delete_hint'),
      body: [],
      submitLabel: t('dv_delete'),
      submitKind: 'danger',
      cancelLabel: t('cancel'),
      onSubmit: async () => {
        try {
          await api.delete(`${base}/developers/keys/${key.id}`);
          toast(t('dv_deleted'));
          redraw();
          return null;
        } catch (e) {
          return refusal(ctx, e);
        }
      },
    });
  const sandbox = key.environment === 'sandbox';
  return h(
    'section',
    { class: 'card key-card' },
    h(
      'header',
      { class: 'card-head' },
      h(
        'div',
        { class: 'key-title' },
        h('span', { class: 'area-icon' }, icon(KeyRound, 16)),
        h('strong', {}, key.name),
        badge(t(sandbox ? 'dv_env_sandbox' : 'dv_env_live'), sandbox ? 'warning' : 'success'),
        key.status === 'disabled' ? badge(t('dv_disabled'), 'neutral') : null,
      ),
      menu(t('a_actions'), [
        { label: t('dv_add_credential'), onSelect: addCredential },
        {
          label: t(sandbox ? 'dv_to_live' : 'dv_to_sandbox'),
          onSelect: () => patch({ environment: sandbox ? 'live' : 'sandbox' }, t('a_saved')),
        },
        {
          label: t(key.status === 'active' ? 'dv_disable' : 'dv_enable'),
          onSelect: () =>
            patch({ status: key.status === 'active' ? 'disabled' : 'active' }, t('a_saved')),
        },
        { label: t('dv_delete'), danger: true, onSelect: remove },
      ]),
    ),
    h(
      'div',
      { class: 'card-body' },
      field(t('dv_client_id'), copyable(t, key.id)),
      h(
        'p',
        { class: 'muted' },
        `${t('dv_scopes')}: `,
        ...key.scopes.map((s) => h('span', { class: 'tag mono' }, s)),
        key.networks.length ? ` · ${t('dv_networks')}: ${key.networks.join(', ')}` : '',
      ),
      h(
        'ul',
        { class: 'cred-list' },
        ...key.credentials.map((c) => credentialLine(ctx, base, key, c, redraw)),
      ),
      quickStart(ctx, key, k),
    ),
  );
}

function createKey(ctx: DashCtx, base: string, redraw: () => void): void {
  const { t, api } = ctx;
  const name = h('input', {
    type: 'text',
    name: 'name',
    maxlength: '60',
    placeholder: t('dv_name_example'),
  });
  const env = h(
    'select',
    { name: 'environment' },
    h('option', { value: 'sandbox' }, t('dv_env_sandbox_long')),
    h('option', { value: 'live' }, t('dv_env_live_long')),
  );
  const access = h(
    'select',
    { name: 'access' },
    h('option', { value: 'full' }, t('dv_access_full')),
    h('option', { value: 'read' }, t('dv_access_read')),
  );
  const networks = h('textarea', {
    name: 'networks',
    rows: '2',
    spellcheck: 'false',
    placeholder: '203.0.113.0/24',
  });
  const form = credentialForm(t);
  drawer({
    title: t('dv_new_key'),
    description: t('dv_new_key_hint'),
    body: [
      field(t('dv_name'), name),
      field(t('dv_env'), env, t('dv_env_hint')),
      field(t('dv_access'), access),
      ...form.nodes,
      field(t('dv_networks'), networks, t('dv_networks_hint')),
    ],
    submitLabel: t('dv_create'),
    cancelLabel: t('cancel'),
    onSubmit: async () => {
      if (name.value.trim() === '') return t('dv_name_needed');
      try {
        const r = await api.post<{ account: { id: string }; secret: string | null }>(
          `${base}/developers/keys`,
          {
            name: name.value.trim(),
            environment: env.value,
            ...(access.value === 'read' ? { scopes: READ_ONLY } : {}),
            credential: form.read(),
            networks: networks.value.split(/[\s,]+/).filter(Boolean),
          },
        );
        if (r.secret) secretOnce(ctx, r.account.id, r.secret);
        else toast(t('dv_created'));
        redraw();
        return null;
      } catch (e) {
        return refusal(ctx, e);
      }
    },
  });
}

/** What a new integration does, in order, ticked from what exists. */
function checklist(ctx: DashCtx, k: Keys, webhooks: number): HTMLElement {
  const { t } = ctx;
  const steps: [string, boolean][] = [
    [t('dv_check_key'), k.data.some((x) => x.environment === 'sandbox')],
    [t('dv_check_token'), k.data.some((x) => x.lastUsedAt !== null)],
    [t('dv_check_webhook'), webhooks > 0],
    [t('dv_check_live'), k.data.some((x) => x.environment === 'live' && x.lastUsedAt !== null)],
  ];
  return card(t('dv_getting_started'), [
    h(
      'ol',
      { class: 'checklist' },
      ...steps.map(([label, done]) =>
        h(
          'li',
          { class: done ? 'done' : '' },
          icon(done ? CircleCheck : Circle, 16),
          h('span', {}, label),
        ),
      ),
    ),
    h(
      'dl',
      { class: 'facts' },
      h('dt', {}, t('dv_org_id')),
      h(
        'dd',
        {},
        copyable(t, k.organization_id),
        h('span', { class: 'muted' }, ' · ', t('dv_org_id_hint')),
      ),
      h('dt', {}, 'API'),
      h('dd', {}, copyable(t, k.api_base)),
      h('dt', {}, 'Token'),
      h('dd', {}, copyable(t, k.token_endpoint)),
      h('dt', {}, 'Resource'),
      h('dd', {}, copyable(t, k.resource)),
    ),
    h(
      'div',
      { class: 'row-actions' },
      button(t('dv_copy_env'), {
        kind: 'secondary',
        icon: Copy,
        onClick: () => {
          const envBlock = [
            `KYC_API_BASE=${k.api_base}`,
            `KYC_TOKEN_URL=${k.token_endpoint}`,
            `KYC_RESOURCE=${k.resource}`,
            `KYC_ORG_ID=${k.organization_id}`,
          ].join('\n');
          void navigator.clipboard.writeText(envBlock).then(() => toast(t('copied')));
        },
      }),
      h(
        'a',
        { class: 'btn secondary', href: '/docs', target: '_blank', rel: 'noopener' },
        t('dv_docs'),
      ),
      h(
        'a',
        { class: 'btn ghost', href: '/openapi.json', target: '_blank', rel: 'noopener' },
        t('dv_openapi'),
      ),
    ),
  ]);
}

/** The keys part of the developer page: checklist, keys, and its header buttons. */
export async function keysPart(
  ctx: DashCtx,
  base: string,
  redraw: () => void,
  webhooks: number,
): Promise<{ actions: HTMLElement[]; nodes: Node[] }> {
  const { t, api } = ctx;
  let k: Keys;
  try {
    k = await api.get<Keys>(`${base}/developers/keys`);
  } catch (e) {
    // Members without the right to manage keys still see webhooks and the docs.
    return {
      actions: [linkButton(t('dv_docs'), '/docs', { kind: 'secondary' })],
      nodes: [h('div', { class: 'alert info' }, refusal(ctx, e))],
    };
  }
  const add = button(t('dv_new_key'), {
    kind: 'primary',
    icon: Plus,
    onClick: () => createKey(ctx, base, redraw),
  });
  return {
    actions: [linkButton(t('dv_docs'), '/docs', { kind: 'secondary' }), add],
    nodes: [
      checklist(ctx, k, webhooks),
      h('h2', { class: 'section-title' }, t('dv_keys')),
      ...(k.data.length
        ? k.data.map((key) => keyCard(ctx, base, key, k, redraw))
        : [
            emptyState({
              icon: KeyRound,
              title: t('dv_no_keys'),
              text: t('dv_no_keys_hint'),
              action: button(t('dv_new_key'), {
                kind: 'secondary',
                icon: Plus,
                onClick: () => createKey(ctx, base, redraw),
              }),
            }),
          ]),
      h('h2', { class: 'section-title' }, t('dv_webhooks')),
    ],
  };
}
