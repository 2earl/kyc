// Fails when docs/CONTRACTS.md and the code drift apart (WP-03). Checks three things:
//   1. §9 SQL equals migrations/0001_initial.sql,
//   2. §4 reason codes and classes equal src/domain/reasons.ts,
//   3. §8 scopes equal SCOPES in src/contracts.ts.
import { readFileSync } from 'node:fs';

const doc = readFileSync('docs/CONTRACTS.md', 'utf8');
const problems = [];
const norm = (s) =>
  s
    .split('\n')
    .map((l) => l.replace(/--.*$/, '').trim())
    .filter(Boolean)
    .join('\n')
    .replace(/\s+/g, ' ');

// 1. SQL
const s9 = doc.slice(doc.indexOf('## 9. Database'), doc.indexOf('## 10.'));
const sql = /```sql\n([\s\S]*?)```/.exec(s9)?.[1];
if (!sql) problems.push('CONTRACTS §9 has no sql block');
else if (norm(sql) !== norm(readFileSync('migrations/0001_initial.sql', 'utf8'))) {
  problems.push('migrations/0001_initial.sql differs from CONTRACTS §9');
}

// 2. Reason codes
const s4 = doc.slice(doc.indexOf('## 4.'), doc.indexOf('## 5.'));
const docCodes = new Map(
  [...s4.matchAll(/^\| `([A-Z_]+)` \| ([HRI]) \|/gm)].map((m) => [m[1], m[2]]),
);
const src = readFileSync('src/domain/reasons.ts', 'utf8');
const codeCodes = new Map(
  [...src.matchAll(/^\s+([A-Z_]+): '([HRI])',$/gm)].map((m) => [m[1], m[2]]),
);
for (const [k, v] of docCodes)
  if (codeCodes.get(k) !== v)
    problems.push(`reason ${k}: doc ${v}, code ${codeCodes.get(k) ?? 'missing'}`);
for (const k of codeCodes.keys())
  if (!docCodes.has(k)) problems.push(`reason ${k} is in code, not in CONTRACTS §4`);
if (docCodes.size === 0) problems.push('no reason codes found in CONTRACTS §4');

// 3. Scopes
const s8 = doc.slice(doc.indexOf('## 8.'), doc.indexOf('## 9.'));
const docScopes = [...(/^Scopes: (.*?)\.$/ms.exec(s8)?.[1] ?? '').matchAll(/`([^`]+)`/g)]
  .map((m) => m[1])
  .sort();
const contracts = readFileSync('src/contracts.ts', 'utf8');
const block = /export const SCOPES[^=]*= \[([\s\S]*?)\];/.exec(contracts)?.[1] ?? '';
const codeScopes = [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
if (JSON.stringify(docScopes) !== JSON.stringify(codeScopes))
  problems.push(`scopes differ: doc [${docScopes}] code [${codeScopes}]`);

if (problems.length > 0) {
  console.error(`contracts-check: ${problems.length} problem(s)\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log(
  `contracts-check: ok (${docCodes.size} reason codes, ${codeScopes.length} scopes, schema identical)`,
);
