// Gmail's one-click unsubscribe (RFC 8058) posts here from the
// List-Unsubscribe header of news and offers emails (2026-12-01).
const serverApi =
  process.env.API_INTERNAL_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  'http://localhost:4000';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  const token = new URL(request.url).searchParams.get('t') ?? '';
  if (token.length < 20 || token.length > 400)
    return new Response(null, { status: 400 });
  const response = await fetch(new URL('/email/unsubscribe', serverApi), {
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  }).catch(() => undefined);
  return new Response(null, {
    status: response?.ok ? 200 : response?.status === 400 ? 400 : 503,
    headers: { 'Cache-Control': 'no-store' },
  });
}
