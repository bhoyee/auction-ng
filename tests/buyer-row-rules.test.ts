import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  buyerRowModels,
  buyerRowRelations,
  buyerRowTables,
} from '../apps/api/src/database/buyer-rows';

const api = join(__dirname, '../apps/api');
const schema = readFileSync(join(api, 'prisma/schema.prisma'), 'utf8');
const models = [...schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].map(
  ([, name = '', body = '']) => ({ name, body }),
);

it('names the model of every table with row rules', () => {
  expect(
    models
      .filter(({ body }) =>
        buyerRowTables.some((table) => body.includes(`@@map("${table}")`)),
      )
      .map(({ name }) => name)
      .sort(),
  ).toEqual([...buyerRowModels]);
});

it('knows every field that leads to one of those tables', () => {
  const fields = models.flatMap(({ body }) =>
    [...body.matchAll(/^\s+(\w+)\s+(\w+)(\[\]|\?)?(\s|$)/gm)].flatMap(
      ([, field = '', type = '']) =>
        (buyerRowModels as readonly string[]).includes(type) ? [field] : [],
    ),
  );
  expect([...new Set(fields)].sort()).toEqual([...buyerRowRelations]);
});

it('keeps a policy on each of those tables', () => {
  const folder = join(api, 'prisma/migrations');
  const sql = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) =>
      readFileSync(join(folder, entry.name, 'migration.sql'), 'utf8'),
    )
    .join('\n');
  for (const table of buyerRowTables) {
    expect(sql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
    expect(sql).toContain(`CREATE POLICY buyer_own_rows ON ${table} USING`);
  }
  expect(sql).not.toMatch(/DISABLE ROW LEVEL SECURITY|DROP POLICY/);
});
