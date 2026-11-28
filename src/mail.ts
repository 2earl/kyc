/**
 * Email from 2earl KYC: invitations to become a customer (CCR-13). Sent with Cloudflare Email
 * Service (the MAILER binding), from noreply@2earl.com, replies to the operator's support
 * address. Turkish first, then English. No images, no remote styles, nothing that tracks; the
 * only link is our own. Sending never throws: the caller learns whether it went.
 */

const SENDER = { email: 'noreply@2earl.com', name: '2earl KYC' };
const C = {
  red: '#ed1c24',
  vermilion: '#f15a24',
  orange: '#f7931e',
  amber: '#fbb03b',
  bg: '#f7f7f8',
  surface: '#ffffff',
  fg: '#1c1b1f',
  muted: '#5c5a60',
  rule: '#e2e1e5',
};
const FONT = "system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif";

export interface Mail {
  subject: string;
  /** Paragraph lists per language. */
  tr: { heading: string; body: string[]; action: string; after: string[] };
  en: { heading: string; body: string[]; action: string; after: string[] };
  url: string;
}

const esc = (v: string) =>
  v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export function mailText(m: Mail): string {
  const part = (p: Mail['tr']) =>
    [p.heading, '', ...p.body, '', `${p.action}: ${m.url}`, '', ...p.after].join('\n');
  return `${part(m.tr)}\n\n———\n\n${part(m.en)}\n\n2earl KYC · kyc.2earl.com\n`;
}

export function mailHtml(m: Mail): string {
  const band = [C.red, C.vermilion, C.orange, C.amber]
    .map((c) => `<td style="height:6px;background:${c}"></td>`)
    .join('');
  const part = (p: Mail['tr'], lang: string) => `
<div lang="${lang}">
<h1 style="font-size:20px;margin:0 0 12px;color:${C.fg}">${esc(p.heading)}</h1>
${p.body.map((b) => `<p style="margin:0 0 12px;line-height:1.5">${esc(b)}</p>`).join('')}
<p style="margin:20px 0"><a href="${esc(m.url)}" style="display:inline-block;background:${C.vermilion};color:#1c1b1f;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:8px">${esc(p.action)}</a></p>
${p.after.map((a) => `<p style="margin:0 0 8px;font-size:13px;color:${C.muted};line-height:1.5">${esc(a)}</p>`).join('')}
</div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light"><title>${esc(m.subject)}</title></head>
<body style="margin:0;background:${C.bg};font-family:${FONT};color:${C.fg}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${band}</tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" style="max-width:560px;background:${C.surface};border:1px solid ${C.rule};border-radius:12px" cellpadding="0" cellspacing="0"><tr><td style="padding:28px">
<p style="margin:0 0 20px;font-weight:700;font-size:16px">2earl <span style="font-weight:400;color:${C.muted}">KYC</span></p>
${part(m.tr, 'tr')}
<hr style="border:0;border-top:1px solid ${C.rule};margin:24px 0">
${part(m.en, 'en')}
<p style="margin:16px 0 0;font-size:12px;color:${C.muted}">${esc(m.url)}</p>
</td></tr></table></td></tr></table></body></html>`;
}

interface Mailer {
  send(message: {
    to: string;
    from: { email: string; name: string };
    replyTo?: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<unknown>;
}

/** Sends one message; false when the binding is missing or Cloudflare refused it. */
export async function sendMail(env: Env, to: string, m: Mail, replyTo: string): Promise<boolean> {
  const mailer = (env as unknown as { MAILER?: Mailer }).MAILER;
  if (!mailer) return false;
  try {
    await mailer.send({
      to,
      from: SENDER,
      replyTo,
      subject: m.subject,
      text: mailText(m),
      html: mailHtml(m),
    });
    return true;
  } catch {
    return false;
  }
}

/** "Join 2earl KYC as <company>": the invitation (CCR-13). */
export function invitationMail(company: string, url: string, days: number): Mail {
  return {
    subject: `2earl KYC: ${company} için davet · Invitation for ${company}`,
    url,
    tr: {
      heading: `${company}, 2earl KYC’ye davet edildi`,
      body: [
        '2earl KYC, müşterilerinizin kimliğini uzaktan doğrulamanızı sağlar: canlılık kontrolü, T.C. kimlik kartı ve e-Devlet belgeleri.',
        'Bağlantıyı açın, bu adresle 2earl hesabınıza giriş yapın (hesabınız yoksa oluşturun), bir plan seçin ve hizmet sözleşmesini onaylayın. Kurumunuz sizin yönetiminizde kurulur.',
      ],
      action: 'Daveti kabul et',
      after: [
        `Bağlantı ${String(days)} gün geçerlidir ve yalnız bu e-posta adresiyle giriş yapan hesap için çalışır.`,
        'Bu daveti beklemiyorsanız e-postayı yok sayabilirsiniz.',
      ],
    },
    en: {
      heading: `${company} is invited to 2earl KYC`,
      body: [
        '2earl KYC verifies your customers’ identity remotely: liveness, the Turkish ID card and e-Devlet documents.',
        'Open the link, sign in to your 2earl account with this address (or create one), choose a plan and accept the service agreement. Your organization is set up with you as its owner.',
      ],
      action: 'Accept the invitation',
      after: [
        `The link works for ${String(days)} days, and only for an account that signs in with this address.`,
        'If you did not expect this invitation, you can ignore this email.',
      ],
    },
  };
}
