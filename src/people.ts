/**
 * People from login (login DESIGN §4.8a, CCR-9). The console names people by email address;
 * KYC itself keeps only login's account IDs. Login's `KycDirectory` entrypoint answers over the
 * `PEOPLE` service binding.
 *
 * Names and addresses are display data only: they are never stored, logged or used to decide
 * anything. If login cannot be reached the console falls back to account IDs, so a login outage
 * never locks anyone out of KYC.
 */
export interface Person {
  userId: string;
  email: string | null;
  name: string | null;
  active: boolean;
}

/** A login customer organization, as KYC's staff see it when connecting one (CCR-15). */
export interface Organization {
  orgId: string;
  name: string;
  createdAt: number;
  members: number;
  owners: string[];
}

interface Directory {
  search(query: string): Promise<Person[]>;
  searchOrganizations(query: string): Promise<Organization[]>;
  findByEmail(email: string): Promise<Person | null>;
  profiles(userIds: string[]): Promise<Person[]>;
}

const directory = (env: Env): Directory | null =>
  (env as unknown as { PEOPLE?: Directory }).PEOPLE ?? null;

/** Address and name for each ID login knows; IDs it does not know are absent from the map. */
export async function profilesOf(env: Env, userIds: string[]): Promise<Map<string, Person>> {
  const ids = [...new Set(userIds)].filter((id) => id !== '').slice(0, 100);
  const dir = directory(env);
  if (!dir || ids.length === 0) return new Map();
  try {
    return new Map((await dir.profiles(ids)).map((p) => [p.userId, p]));
  } catch {
    return new Map();
  }
}

/** The JSON a screen gets beside an account ID: address and name, or nulls when unknown. */
export const personFields = (people: Map<string, Person>, userId: string) => {
  const p = people.get(userId);
  return { email: p?.email ?? null, name: p?.name ?? null };
};

/** Search by address or name (3+ characters). Null when login cannot be reached. */
export async function searchPeople(env: Env, query: string): Promise<Person[] | null> {
  const dir = directory(env);
  if (!dir) return null;
  try {
    const q = query.trim();
    // A whole address is also looked up exactly, so a verified sign-in address always resolves.
    const [found, exact] = await Promise.all([
      dir.search(q),
      q.includes('@') ? dir.findByEmail(q) : Promise.resolve(null),
    ]);
    return exact && !found.some((p) => p.userId === exact.userId) ? [exact, ...found] : found;
  } catch {
    return null;
  }
}

/**
 * Customer organizations by name, exact `org_…` ID or an owner's address (2+ characters, at
 * most 10; login `KycDirectory.searchOrganizations`). Null when login cannot be reached or is
 * older than that method.
 */
export async function searchOrganizations(env: Env, query: string): Promise<Organization[] | null> {
  const dir = directory(env);
  if (!dir) return null;
  try {
    return await dir.searchOrganizations(query.trim());
  } catch {
    return null;
  }
}
