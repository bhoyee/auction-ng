import { STAFF_BUILD } from '../../staff-version-label';

// The staff portal build that is deployed right now. Open tabs compare it
// with the build they were loaded from (2026-12-02).
export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json(
    { version: STAFF_BUILD },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } },
  );
}
