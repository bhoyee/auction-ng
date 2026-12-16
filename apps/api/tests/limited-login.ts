import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { prepareAppLogin } from '../prisma/app-login';

/**
 * A throwaway copy of the API's limited login. Tests otherwise connect as the
 * owner, who is never held back by rights or row rules.
 */
export async function limitedLogin(ownerUrl: string) {
  const user = 'limited_test_' + randomBytes(5).toString('hex');
  const password = randomBytes(24).toString('hex');
  await prepareAppLogin({ ownerUrl, user, password });
  const url = new URL(ownerUrl);
  url.username = user;
  url.password = password;
  return {
    url: url.href,
    async remove() {
      const owner = new pg.Client({ connectionString: ownerUrl });
      await owner.connect();
      await owner.query(`DROP OWNED BY ${user}`);
      await owner.query(`DROP ROLE ${user}`);
      await owner.end();
    },
  };
}
