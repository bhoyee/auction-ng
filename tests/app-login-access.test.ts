import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  addOnlyTables,
  deletableTables,
  ownerFunctions,
} from '../apps/api/prisma/app-login-access';

// The API's database login can only do what app-login-access.ts lists. These
// checks read the code, so a missing right fails here and not on the live site.
const files = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory())
      return entry.name === 'generated' ? [] : files(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
const sources = files('apps/api/src').map((path) => ({
  path,
  text: readFileSync(path, 'utf8'),
}));

const schema = readFileSync('apps/api/prisma/schema.prisma', 'utf8');
const tableOf = new Map(
  [...schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].map(
    ([, model = '', body = '']) => [
      model.charAt(0).toLowerCase() + model.slice(1),
      /@@map\("([a-z_]+)"\)/.exec(body)?.[1] ?? model,
    ],
  ),
);

/** Tables the code touches with these Prisma calls or this SQL. */
function used(calls: string, sql: RegExp) {
  const found = new Map<string, string>();
  for (const { path, text } of sources) {
    for (const [, model = ''] of text.matchAll(
      new RegExp(`\\.(\\w+)\\s*\\.(?:${calls})\\(`, 'g'),
    )) {
      const table = tableOf.get(model);
      if (table) found.set(table, path);
    }
    for (const [, table = ''] of text.matchAll(sql)) found.set(table, path);
  }
  return found;
}

it('knows every table name', () => {
  const tables = new Set(tableOf.values());
  for (const table of [...deletableTables, ...addOnlyTables])
    expect(tables, table).toContain(table);
});

it('lists every table the API deletes from, and no others', () => {
  const deletes = used('delete|deleteMany', /DELETE FROM "?([a-z_]+)/g);
  expect([...deletes.keys()].sort()).toEqual([...deletableTables].sort());
});

it('never changes a row of an add-only table', () => {
  const changes = used(
    'update|updateMany|upsert|updateManyAndReturn',
    /\bUPDATE "?([a-z_]+)"?(?: AS)?(?: \w+)? SET/g,
  );
  for (const table of addOnlyTables)
    expect(changes.get(table), table).toBeUndefined();
  // Locking a row needs the right to change it.
  const locks = sources.flatMap(({ text }) =>
    [...text.matchAll(/`[^`]*FOR (?:NO KEY UPDATE|UPDATE|SHARE)[^`]*`/g)].map(
      ([query]) => query,
    ),
  );
  for (const table of addOnlyTables)
    for (const query of locks)
      if (!/FOR (?:NO KEY UPDATE|UPDATE|SHARE) OF/.test(query))
        expect(query).not.toMatch(new RegExp(`(?:FROM|JOIN) "?${table}\\b`));
  expect(
    deletableTables.filter((t) => addOnlyTables.includes(t as never)),
  ).toEqual([]);
});

it('never needs the rights of the owner at run time', () => {
  const ownerOnly =
    /[`'"]\s*(?:CREATE|ALTER|DROP|TRUNCATE|VACUUM|ANALYZE|REINDEX|GRANT|REVOKE|COMMENT ON|REFRESH MATERIALIZED|LOCK TABLE|SET ROLE|COPY)\s+[A-Za-z]/;
  expect(
    sources.filter(({ text }) => ownerOnly.test(text)).map(({ path }) => path),
  ).toEqual([]);
});

it('runs owner functions with fixed work and a fixed search path', () => {
  const root = 'apps/api/prisma/migrations';
  const sql = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) =>
      readFileSync(join(root, entry.name, 'migration.sql'), 'utf8'),
    )
    .join('\n');
  const functions = [
    ...sql.matchAll(
      /CREATE (?:OR REPLACE )?FUNCTION (\w+)\([^)]*\)[^;]*?SECURITY DEFINER([^$]*)\$\$/g,
    ),
  ];
  expect(functions.map(([, name]) => name).sort()).toEqual(
    ownerFunctions.map((f) => f.split('(')[0]).sort(),
  );
  for (const [, , options] of functions)
    expect(options).toContain('SET search_path = pg_catalog, public, pg_temp');
});
