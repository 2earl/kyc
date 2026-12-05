/**
 * The account's language is shared by login and every 2earl app (login DESIGN §4.31): a language
 * chosen in the console, in login or in any other app is every app's. login keeps it; the console
 * reads it with `/console/me` and saves a choice through `POST /console/locale`. Both fail soft.
 */
export type AccountLocale = 'tr' | 'en';

interface LocaleRpc {
  accountLocale?(userId: string): Promise<string | null>;
  setAccountLocale?(userId: string, locale: string): Promise<boolean>;
}

export const isAccountLocale = (v: unknown): v is AccountLocale => v === 'tr' || v === 'en';

export async function readAccountLocale(
  binding: unknown,
  userId: string,
): Promise<AccountLocale | null> {
  try {
    const login = binding as LocaleRpc | undefined;
    if (typeof login?.accountLocale !== 'function') return null;
    const locale = await login.accountLocale(userId);
    return isAccountLocale(locale) ? locale : null;
  } catch {
    return null;
  }
}

export async function saveAccountLocale(
  binding: unknown,
  userId: string,
  locale: AccountLocale,
): Promise<boolean> {
  try {
    const login = binding as LocaleRpc | undefined;
    if (typeof login?.setAccountLocale !== 'function') return false;
    return await login.setAccountLocale(userId, locale);
  } catch {
    return false;
  }
}

/**
 * login's sign-out screen, after the console's session ended: only KYC, every 2earl app in this
 * browser, or everywhere (login DESIGN §4.11).
 */
export function loginSignOutUrl(loginOrigin: string, clientId: string, home: string): string {
  const url = new URL('/oidc/logout', loginOrigin);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('post_logout_redirect_uri', home);
  return url.toString();
}
