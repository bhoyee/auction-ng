# Staff access policy

Owner-approved 2026-12-15, after a security audit. Part 1 of 4. Rules live in `staffPolicyRules` (`packages/shared/src/staff-policy.ts`); the decision is the pure function `decideStaffAccess` (`apps/api/src/policy/staff-policy.ts`).

## How a request is decided

Every staff request passes three checks in order: the session (`AuthGuard`), the permission (`RolesGuard`), then this policy (`StaffPolicyGuard`). The policy looks at the request's context and answers:

| Situation                                                                                       | Answer                       |
| ----------------------------------------------------------------------------------------------- | ---------------------------- |
| The person's own sign-in and security pages                                                     | Allow                        |
| Two-step sign-in is off and its deadline has passed                                             | 403 `STAFF_TWO_STEP_SETUP`   |
| Unconfirmed sign-in from a new device, a new country or at an unusual hour                      | 403 `STAFF_CONFIRM_REQUIRED` |
| The request comes from a country this person hasn't worked from, even just after a confirmation | 403 `STAFF_CONFIRM_REQUIRED` |
| A sensitive or critical endpoint, not confirmed in the last 10 minutes                          | 403 `STAFF_CONFIRM_REQUIRED` |
| Anything else                                                                                   | Allow                        |

The refusal comes before the endpoint runs, so nothing has been done and the same request can be sent again.

## Sensitivity

`apps/api/src/policy/staff-route-sensitivity.ts` lists every staff endpoint that changes something, and every export or reveal, as `account`, `normal`, `sensitive` or `critical`. The `endpoint-permissions` test fails when one is missing. At run time an unlisted change counts as critical. Sensitive and critical ask for the same confirmation today; session risk ([session-risk.md](session-risk.md)) also counts exports and reveals.

## Confirming

- **Two-step sign-in on:** an authenticator code or a recovery code. The email route is refused.
- **Two-step sign-in off:** the password, then a five-minute code sent to the staff email, bound to this sign-in.
- Signing in with the authenticator, or turning it on, counts as a confirmation.
- Wrong passwords and codes count towards the staff sign-in lock.
- A confirmation belongs to one sign-in (`staff_sign_ins`), survives token renewals and is audited as `staff.confirmed`.

`GET /auth/staff/confirm`, `POST /auth/staff/confirm/start` and `/finish`.

## Two-step sign-in after seven days

- Staff who already used the portal get seven days from the release; everyone else from their first sign-in (`staff_credentials.two_step_due_at`).
- Until then the staff site shows a countdown that can't be closed. Afterwards the password still signs in, but only the set-up screen opens.
- Staff can change their authenticator but not turn it off.
- Admins still can't change another person's two-step setting. Someone who loses both their phone and their recovery codes needs help on the server, so recovery codes must be saved.

## Places and hours

- The country comes from Cloudflare (`CF-IPCountry`), passed on by Caddy as `X-Client-Country`, always overwritten and believed only from a private-network peer. Unknown countries decide nothing.
- There is no list of allowed countries: the owner works from the USA. A country becomes usual for a person once they confirm there, and stays usual for 180 days after their last sign-in from it. Tor is never remembered.
- An IP address change on its own means nothing; Nigerian mobile networks change addresses often.
- Unusual hours compare with the person's own last 90 days, once there are 20 sign-ins.

## Audit log

Entries made during a request also keep the masked address, country and session. They are added in one place (`apps/api/src/database/client.ts`).

## The staff site

`StaffAccessGate` shows the confirmation or set-up page before the portal. `staff-confirm-fetch.ts` sits under every API client: on `STAFF_CONFIRM_REQUIRED` it opens "Confirm it's you" and sends the same request again.
