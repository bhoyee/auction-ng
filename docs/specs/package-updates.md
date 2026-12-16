# Keeping packages safe

The owner asked for this on 2026-12-16, after an audit found 67 known issues in packages we use.

## What watches for problems

| What                      | When                                                                | What happens                                                                               |
| ------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `Package safety` workflow | Every day at 07:00 Lagos, and on pull requests that change packages | Fails on a high or critical issue in a package the live apps use. GitHub emails the owner. |
| Dependabot                | Mondays                                                             | Opens one pull request with the small updates. The full checks run; a person merges it.    |

Nothing updates or merges by itself.

## When the daily check fails

1. Run `pnpm audit --prod` and find the package.
2. If we ask for it directly, raise its version in that `package.json`.
3. If another package brings it in, add a line under `overrides` in `pnpm-workspace.yaml`, staying on the same major version.
4. If the problem can't affect us, add its number to `auditConfig.ignoreGhsas` with the reason. Check the code first.
5. Run the checks as usual and merge.

## Left out on purpose

- **Phone app packages** move with Expo, so Dependabot skips them.
- **Big version jumps** are skipped and done by hand.
- **Moderate issues** don't fail the daily check. On 2026-12-16 nine were left, in `uuid`, `glob`, `minimatch` and `css-what`. They come with Excel export, build tools and the phone app's icons, and never receive visitors' input.

- **Zod in the buyer's browser** stays at 4.1 (`zod-browser` in `apps/web`), while the API, web server, staff site and phone app use 4.6. Versions before 4.6.6 can run out of memory on oversized input (GHSA-mrhx-c7xc-m3w5). That matters on a server, which strangers can send input to; in a buyer's browser it could only slow that buyer's own page. Version 4.6 adds about 14 KB to every page, over the 245 KB limit. Go back to one version when a newer Zod is small enough.

## Before saying an update is ready

Type checks don't prove that an app starts. Start the API, worker, live prices and both sites from their built files, and run the page-size check.

## What browsers may load

`packages/config/browser-policy.mjs` sets the Content-Security-Policy for the buyer and staff sites: scripts only from our own site and Cloudflare, data only to our API, live prices, Sentry and (staff) photo storage, and no other site may show ours in a frame. Add a new outside service there, or the browser will block it.
