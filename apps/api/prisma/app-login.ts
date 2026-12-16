import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import {
  addOnlyTables,
  deletableTables,
  hiddenTables,
  ownerFunctions,
} from './app-login-access';

// Creates or updates the API's own database login and its rights. Runs with
// the owner's login after every migration, so new tables are covered. Safe to
// repeat while the API is running: everything changes in one transaction.

/**
 * The form PostgreSQL stores. Sending this instead of the password keeps the
 * password out of the database's own logs, also when the command fails.
 */
export function scramVerifier(password: string, salt = randomBytes(16)) {
  const rounds = 4096;
  const salted = pbkdf2Sync(password, salt, rounds, 32, 'sha256');
  const mac = (text: string) =>
    createHmac('sha256', salted).update(text).digest();
  const stored = createHash('sha256').update(mac('Client Key')).digest();
  return `SCRAM-SHA-256$${rounds}:${salt.toString('base64')}$${stored.toString('base64')}:${mac('Server Key').toString('base64')}`;
}

export async function prepareAppLogin(input: {
  ownerUrl: string;
  user: string;
  password: string;
}) {
  const { user, password } = input;
  if (!/^[a-z][a-z0-9_]{2,40}$/.test(user))
    throw new Error('APP_DATABASE_USER: use small letters, digits and _.');
  // It goes into a URL, so only characters that need no escaping.
  if (!/^[A-Za-z0-9]{32,128}$/.test(password))
    throw new Error(
      'APP_DATABASE_PASSWORD: use 32 or more letters and digits (openssl rand -hex 32).',
    );
  const client = new pg.Client({ connectionString: input.ownerUrl });
  await client.connect();
  const name = client.escapeIdentifier(user);
  const tables = (list: readonly string[]) =>
    list.map((table) => 'public.' + client.escapeIdentifier(table)).join(', ');
  try {
    await client.query('BEGIN');
    // Report views are refreshed by a job that can take a while. Changing their
    // rights at the same moment would fail, so wait for its lock first.
    await client.query(`SET LOCAL lock_timeout = '5min'`);
    await client.query('SELECT pg_advisory_xact_lock(781147019)');
    await client.query(`SET LOCAL lock_timeout = '10s'`);
    // Logins belong to the whole server, so two runs must not meet.
    await client.query('SELECT pg_advisory_xact_lock(781147020)');
    const { rows } = await client.query<{
      current_user: string;
      database: string;
      known: boolean;
      owns: boolean;
    }>(
      `SELECT current_user, current_database() AS database,
        EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS known,
        EXISTS (SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
          WHERE r.rolname = $1) AS owns`,
      [user],
    );
    const [found] = rows;
    if (!found || found.current_user === user || found.owns)
      throw new Error(
        'APP_DATABASE_USER must be a new login that owns nothing.',
      );
    if (!found.known) await client.query(`CREATE ROLE ${name}`);
    await client.query(
      `ALTER ROLE ${name} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD ${client.escapeLiteral(scramVerifier(password))}`,
    );
    const database = client.escapeIdentifier(found.database);
    await client.query(`
      REVOKE ALL ON DATABASE ${database} FROM PUBLIC, ${name};
      GRANT CONNECT ON DATABASE ${database} TO ${name};
      REVOKE ALL ON SCHEMA public FROM ${name};
      GRANT USAGE ON SCHEMA public TO ${name};
      REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, ${name};
      GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO ${name};
      REVOKE UPDATE ON ${tables(addOnlyTables)} FROM ${name};
      REVOKE ALL ON ${tables(hiddenTables)} FROM ${name};
      GRANT DELETE ON ${tables(deletableTables)} TO ${name};
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, ${name};
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${name};
      REVOKE EXECUTE ON FUNCTION ${ownerFunctions.join(', ')} FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION ${ownerFunctions.join(', ')} TO ${name};`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

/** Signs in with the address the API will use. */
export async function checkAppLogin(url: string, user: string) {
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
    const { rows } = await client.query<{ login: string }>(
      'SELECT current_user AS login',
    );
    if (rows[0]?.login !== user) throw new Error('a different login');
  } catch (error) {
    throw new Error(
      'API_DATABASE_URL does not work with this login: ' +
        (error instanceof Error ? error.message : 'unknown'),
      { cause: error },
    );
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function main() {
  const password = process.env.APP_DATABASE_PASSWORD ?? '';
  const apiUrl = process.env.API_DATABASE_URL ?? '';
  if (!password) {
    if (apiUrl)
      throw new Error(
        'API_DATABASE_URL is set but APP_DATABASE_PASSWORD isn’t.',
      );
    console.log('APP_DATABASE_PASSWORD is not set; no API login was made.');
    return;
  }
  const user = process.env.APP_DATABASE_USER ?? '';
  await prepareAppLogin({
    ownerUrl: process.env.DATABASE_URL ?? '',
    user,
    password,
  });
  if (apiUrl) await checkAppLogin(apiUrl, user);
  console.log(`The API login ${user} is ready.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error: unknown) => {
    console.error(
      'The API login was not changed.',
      error instanceof Error ? error.message : 'unknown',
    );
    process.exitCode = 1;
  });
