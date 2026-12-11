import type { PrismaClient } from '../generated/prisma/client';
import { decryptPii, hashPii } from '../security/pii';

const GMAIL = new Set(['gmail.com', 'googlemail.com']);
/** Services that deliver "name+anything" to "name". Their dots do count. */
const PLUS_TAGS = new Set([
  'outlook.com',
  'hotmail.com',
  'hotmail.co.uk',
  'live.com',
  'live.co.uk',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
]);

/**
 * The inbox an address delivers to, only for spotting a second account. Never
 * store or email this instead of the address the buyer typed.
 */
export function emailInbox(email: string): string {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf('@');
  const name = address.slice(0, at);
  const domain = address.slice(at + 1);
  const gmail = GMAIL.has(domain);
  if (!gmail && !PLUS_TAGS.has(domain)) return address;
  const untagged = name.split('+', 1)[0] ?? '';
  const base = gmail ? untagged.replaceAll('.', '') : untagged;
  return base ? `${base}@${gmail ? 'gmail.com' : domain}` : address;
}

export const inboxHash = (email: string) =>
  hashPii(emailInbox(email), 'email-inbox');

/**
 * Gives existing buyers their inbox, oldest account first. Returns how many
 * accounts share an inbox with an older one; those stay as they are.
 */
export async function fillInboxHashes(
  db: Pick<PrismaClient, 'user' | '$executeRaw'>,
): Promise<number> {
  const buyers = await db.user.findMany({
    where: { role: 'buyer', emailInboxHash: null, emailHash: { not: null } },
    select: { id: true, emailCiphertext: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  let shared = 0;
  for (const buyer of buyers) {
    if (!buyer.emailCiphertext) continue;
    const hash = inboxHash(
      decryptPii(Buffer.from(buyer.emailCiphertext), 'email'),
    );
    const filled =
      await db.$executeRaw`UPDATE users SET email_inbox_hash=${hash} WHERE id=${buyer.id}::uuid AND email_inbox_hash IS NULL AND NOT EXISTS (SELECT 1 FROM users other WHERE other.email_inbox_hash=${hash})`;
    if (!filled) shared++;
  }
  return shared;
}
