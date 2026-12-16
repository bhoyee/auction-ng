import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { checkAppLogin, prepareAppLogin } from '../prisma/app-login';
import { addOnlyTables, deletableTables } from '../prisma/app-login-access';
import { encryptPii } from '../src/security/pii';

// Database protection (2026-12-16): what the API's own login can and can't do.
const ownerUrl = process.env.SYSTEM_HEALTH_TEST_DATABASE_URL ?? '';
const user = 'app_login_test_' + randomBytes(5).toString('hex');
const password = randomBytes(24).toString('hex');
let owner: pg.Client;
let app: pg.Client;
const connect = async (secret = password) => {
  const url = new URL(ownerUrl);
  url.username = user;
  url.password = secret;
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  return client;
};

beforeAll(async () => {
  if (
    process.env.NODE_ENV !== 'test' ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(ownerUrl).pathname)
  )
    throw new Error('Isolated database required.');
  owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  await prepareAppLogin({ ownerUrl, user, password });
  app = await connect();
});
afterAll(async () => {
  await app?.end();
  // A failed test can leave a transaction open; the login must still go.
  await owner?.query('ROLLBACK');
  await owner?.query(`DROP OWNED BY ${user}`);
  await owner?.query(`DROP ROLE ${user}`);
  await owner?.end();
});
/** Runs something as the API and says how the database answered. */
const attempt = async (sql: string, values: unknown[] = []) => {
  await app.query('BEGIN');
  try {
    await app.query(sql, values);
    return 'allowed';
  } catch (error) {
    return (error as { code?: string }).code;
  } finally {
    await app.query('ROLLBACK');
  }
};
const DENIED = '42501';
const PROTECTED = '23001';

it('has no powers over the server', async () => {
  const { rows } = await owner.query(
    `SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls,
      rolpassword IS NULL AS open
     FROM pg_authid WHERE rolname = $1`,
    [user],
  );
  expect(rows).toEqual([
    {
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolreplication: false,
      rolbypassrls: false,
      open: false,
    },
  ]);
  await expect(connect('wrong' + password.slice(5))).rejects.toThrow();
});

it.each([
  'DROP TABLE wallets',
  'TRUNCATE wallets CASCADE',
  'ALTER TABLE ledger_entries DISABLE TRIGGER ALL',
  'ALTER TABLE users ADD COLUMN extra text',
  'CREATE TABLE extra (id int)',
  'DROP TRIGGER audit_log_add_only ON audit_log',
  "SET session_replication_role = 'replica'",
  'CREATE ROLE helper SUPERUSER',
  "COPY users TO PROGRAM 'cat'",
  "SELECT pg_read_file('/etc/passwd')",
  'SELECT * FROM _prisma_migrations',
  'SELECT * FROM pg_authid',
  'CREATE TEMP TABLE extra (id int)',
])('refuses: %s', async (sql) => {
  expect(await attempt(sql)).toBe(DENIED);
});

it('reads, adds and changes ordinary rows, and deletes only where listed', async () => {
  const { rows } = await owner.query<{
    name: string;
    read: boolean;
    add: boolean;
    change: boolean;
    remove: boolean;
  }>(
    `SELECT relname AS name,
      has_table_privilege($1, oid, 'SELECT') AS read,
      has_table_privilege($1, oid, 'INSERT') AS add,
      has_table_privilege($1, oid, 'UPDATE') AS change,
      has_table_privilege($1, oid, 'DELETE') AS remove
     FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
       AND relname <> '_prisma_migrations'`,
    [user],
  );
  expect(rows.length).toBeGreaterThan(150);
  expect(rows.every((t) => t.read && t.add)).toBe(true);
  expect(
    rows
      .filter((t) => !t.change)
      .map((t) => t.name)
      .sort(),
  ).toEqual([...addOnlyTables].sort());
  expect(
    rows
      .filter((t) => t.remove)
      .map((t) => t.name)
      .sort(),
  ).toEqual([...deletableTables].sort());
});

async function auditEntry(entityType: string, entityId: string = randomUUID()) {
  const { rows } = await app.query<{ id: string }>(
    `INSERT INTO audit_log (action, entity_type, entity_id, before_ciphertext)
     VALUES ('test.entry', $1, $2, $3) RETURNING id`,
    [entityType, entityId, encryptPii('{}', 'audit')],
  );
  return rows[0]?.id;
}

it('keeps the audit log add-only, for the owner too', async () => {
  const id = await auditEntry('user');
  for (const sql of [
    'UPDATE audit_log SET action = action WHERE id = $1',
    'DELETE FROM audit_log WHERE id = $1',
  ]) {
    expect(await attempt(sql, [id])).toBe(DENIED);
    await expect(owner.query(sql, [id])).rejects.toMatchObject({
      code: PROTECTED,
    });
  }
  await expect(owner.query('TRUNCATE audit_log')).rejects.toMatchObject({
    code: PROTECTED,
  });
  // Even a support entry can only be emptied, not rewritten.
  const message = await auditEntry('support_message');
  await expect(
    owner.query(
      `UPDATE audit_log SET before_ciphertext = NULL, action = 'other' WHERE id = $1`,
      [message],
    ),
  ).rejects.toMatchObject({ code: PROTECTED });
  await expect(
    owner.query(`UPDATE audit_log SET after_ciphertext = 'x' WHERE id = $1`, [
      message,
    ]),
  ).rejects.toMatchObject({ code: PROTECTED });
});

it('empties the saved text of old support chats only', async () => {
  const chat = async (closedDaysAgo: number) => {
    const conversation = randomUUID();
    const message = randomUUID();
    await owner.query('BEGIN');
    // Only the link between the rows matters here.
    await owner.query(`SET LOCAL session_replication_role = 'replica'`);
    await owner.query(
      `INSERT INTO support_conversations (id, number, create_key, request_hash,
         subject_ciphertext, reference_ciphertext, topic, status, state, closed_at,
         buyer_id, created_by_id)
       VALUES ($1, $2, $3, 'x', $4, $4, 'other', 'resolved', 'closed',
         now() - make_interval(days => $5), $1, $1)`,
      [
        conversation,
        randomBytes(5).toString('hex'),
        randomUUID(),
        encryptPii('x', 'support-text'),
        closedDaysAgo,
      ],
    );
    await owner.query(
      `INSERT INTO support_messages (id, conversation_id, kind, body_ciphertext,
         sequence, request_key, request_hash, author_id)
       VALUES ($1, $2, 'staff', $3, 1, $4, 'x', $1)`,
      [message, conversation, encryptPii('x', 'support-text'), randomUUID()],
    );
    await owner.query('COMMIT');
    const entry = await auditEntry('support_message', message);
    const { rows } = await app.query<{ n: number }>(
      'SELECT clear_support_audit_text($1) AS n',
      [conversation],
    );
    const { rows: left } = await app.query<{ empty: boolean }>(
      'SELECT before_ciphertext IS NULL AS empty FROM audit_log WHERE id = $1',
      [entry],
    );
    return [rows[0]?.n, left[0]?.empty];
  };
  expect(await chat(800)).toEqual([1, true]);
  expect(await chat(30)).toEqual([0, false]);
});

it('refreshes only the report views it is given', async () => {
  expect(await attempt(`SELECT refresh_report_view('metrics_daily')`)).toBe(
    'allowed',
  );
  expect(
    await attempt(`SELECT refresh_report_view('users; DROP TABLE x')`),
  ).toBe('P0001');
  expect(await attempt('REFRESH MATERIALIZED VIEW metrics_daily')).toBe(DENIED);
});

it('waits for a report refresh instead of failing beside it', async () => {
  const refresh = new pg.Client({ connectionString: ownerUrl });
  await refresh.connect();
  await refresh.query('BEGIN');
  await refresh.query('SELECT pg_advisory_xact_lock(781147019)');
  await refresh.query(`SELECT refresh_report_view('metrics_daily')`);
  let done = false;
  const prepared = prepareAppLogin({ ownerUrl, user, password }).then(() => {
    done = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(done).toBe(false);
  await refresh.query('COMMIT');
  await prepared;
  await refresh.end();
});

it('tries the address before an API depends on it', async () => {
  const url = new URL(ownerUrl);
  url.username = user;
  url.password = password;
  await expect(checkAppLogin(url.href, user)).resolves.toBeUndefined();
  await expect(checkAppLogin(ownerUrl, user)).rejects.toThrow(
    'different login',
  );
  url.password = 'wrong';
  await expect(checkAppLogin(url.href, user)).rejects.toThrow('does not work');
});

it('can be prepared again while in use, with a new password', async () => {
  const changed = randomBytes(24).toString('hex');
  await Promise.all(
    Array.from({ length: 3 }, () =>
      prepareAppLogin({ ownerUrl, user, password: changed }),
    ),
  );
  // Connections already open carry on.
  expect((await app.query('SELECT 1 AS ok')).rows).toEqual([{ ok: 1 }]);
  await expect(connect(password)).rejects.toThrow();
  await (await connect(changed)).end();
});

it('refuses the owner itself and unsafe settings', async () => {
  const name = decodeURIComponent(new URL(ownerUrl).username);
  await expect(
    prepareAppLogin({ ownerUrl, user: name, password }),
  ).rejects.toThrow('owns nothing');
  await expect(
    prepareAppLogin({ ownerUrl, user, password: 'short' }),
  ).rejects.toThrow('32 or more');
  await expect(
    prepareAppLogin({ ownerUrl, user: 'x"; DROP', password }),
  ).rejects.toThrow('small letters');
});
