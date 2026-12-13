const PUBLIC_KEY = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)*$/;
/** The object key of one of our public photo addresses, or null. */
export function publicKey(url: string, origin: string) {
  if (!url.startsWith(`${origin}/`)) return null;
  const key = url.slice(origin.length + 1);
  return PUBLIC_KEY.test(key) && !key.split('/').includes('..') ? key : null;
}
