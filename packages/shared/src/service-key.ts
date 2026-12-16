// Signed keys for private calls between our own services (2026-12-15).
// The shared secret never travels. Each call carries a signature that works
// once, for one job, with one body, for one minute.
// Spec: docs/specs/internal-connections.md.
export const serviceKeyRules = {
  scheme: 'Service',
  version: 'v1',
  minSecretLength: 32,
  /** How long a signature may be used after it was made. */
  maxAgeMs: 60_000,
  /** Small clock differences between containers. */
  maxAheadMs: 5_000,
} as const;

const keyPattern = /^Service v1\.(\d{13})\.([0-9a-f]{32})\.([0-9a-f]{64})$/;

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

/** The signature for one call. The path may not carry a query string. */
export async function serviceSignature(input: {
  secret: string;
  path: string;
  issuedAt: number;
  nonce: string;
  body: string;
}) {
  if (input.secret.length < serviceKeyRules.minSecretLength)
    throw new Error('Private service calls need a secret of 32 characters.');
  const text = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', text.encode(input.body));
  const key = await crypto.subtle.importKey(
    'raw',
    text.encode(input.secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    text.encode(
      [
        'giddydeal-service',
        serviceKeyRules.version,
        'POST',
        input.path,
        String(input.issuedAt),
        input.nonce,
        hex(new Uint8Array(digest)),
      ].join('\n'),
    ),
  );
  return hex(new Uint8Array(signature));
}

/** The Authorization header for one POST to a private route. */
export async function serviceAuthorization(
  secret: string,
  path: string,
  body = '',
  issuedAt = Date.now(),
) {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const signature = await serviceSignature({
    secret,
    path,
    issuedAt,
    nonce,
    body,
  });
  return `${serviceKeyRules.scheme} ${serviceKeyRules.version}.${issuedAt}.${nonce}.${signature}`;
}

export function parseServiceAuthorization(header: unknown) {
  const match = typeof header === 'string' ? keyPattern.exec(header) : null;
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return { issuedAt: Number(match[1]), nonce: match[2], signature: match[3] };
}
