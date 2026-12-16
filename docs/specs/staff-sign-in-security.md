# Staff sign-in security

Owner-approved 2026-12-12 (staff and roles part 3a). Rules live in `staffSignInRules` (`packages/shared/src/staff-session.ts`); lock lengths are shared with buyers (see [account lockout](sign-in-lockout.md)).

## Lockout

- Five wrong passwords or authenticator codes in a row lock a staff account for 15 minutes, the next five for 1 hour, then 4 hours each time (longer locks since 2026-12-16). A missing code (the first step of a two-step sign-in) doesn't count.
- While locked, even the right password is refused with the same answer as the sign-in rate limit ("Too many attempts. Try again later."), so a lock doesn't reveal that an account exists.
- Wrong attempts during a lock don't extend it or send more email.
- A successful sign-in, a password reset, an admin's Unlock, or 24 hours without a wrong try starts over from the first lock.
- Recovery-code sign-in refuses a locked account, and a wrong password there counts too.
- The fifth failure writes `staff.locked` to the audit log and emails the person, with a link to reset their password.
- Each failure writes `staff.sign_in_failed` with the masked address. The staff member page (part 3b) counts these over 30 days.
- Failures are counted in their own transaction with a row lock, so concurrent wrong attempts count once each.
- The existing per-address limits still apply (5 sign-in requests per email per 15 minutes).

## Devices

- Every staff sign-in, by password or recovery code, records one `staff_sign_ins` row per session family. Token renewals keep the same row.
- Each row holds:
  - a device name worked out from the browser's user-agent, such as "Chrome on Windows" (the full user-agent is not stored);
  - a masked address (`102.89.x.x`; IPv6 keeps two groups);
  - the sign-in method.
- The country Cloudflare reports is kept once the sign-in is trusted (2026-12-15, see [staff access policy](staff-access-policy.md)). There is no other location lookup.
- A sign-in from a device not used in the last 90 days emails the person with the device, masked address and time. The account's first recorded sign-in doesn't.

## Password reset by email

- **Requesting a link:**
  - "Forgot password?" on the staff sign-in page calls `POST /auth/staff/password-reset/request`. It answers the same for any address and is rate-limited by address, IP and globally.
  - Only active, verified, non-archived staff with a password get a link.
  - Links are single-use, last 30 minutes and are stored only as a hash.
  - A newer link replaces older unused ones.
  - The emailed link is dropped from the stored notification once sent, and is not sent if it already expired or was used.
- **Using the link:** `/reset-password#<token>` checks the link (`/check`), asks for the new password (at least 15 characters) and, when two-step sign-in is on, an authenticator or recovery code. It then calls `/finish`.
- **On finish:**
  - stores the new password and its date;
  - clears any lock and the sign-in limit for that address;
  - revokes every session, with the bid fence;
  - closes pending sign-in and security codes;
  - uses up every open reset link;
  - writes `staff.password_reset` to the audit log.
- It does not sign in.
- A wrong code still counts towards the link's 5 attempts.
- Admins can also send a reset link from the staff member page (part 3b). The email says who asked for it.

## Emails

Template `staff-security-v1`, with kinds `locked`, `new-device` and `password-reset`, sent through the notification outbox.

## Staff member page and sessions (part 3b)

- **Who:** everything here needs `staff.manage`. A delegated manager can view an admin's page but every action is refused, the same rule as role changes.
- **Member page** (`GET /staff/members/:id`):
  - role and what that role can do;
  - devices signed in now (8-hour sessions, 15 minutes idle);
  - two-step status, password date, last sign-in, failed sign-ins in 30 days, lock state, who invited them;
  - their last 10 audited actions;
  - how much open work deactivation would hand back.
- **Active sessions tab** (`GET /staff/sessions`): every staff sign-in that is live now, newest activity first, 50 per page.
- **Actions** (`POST /staff/member-action`), each with a reason and audited as `staff.staff_member_<action>`:
  - `sign-out` for one sign-in (`sessionId`) or everywhere;
  - `unlock` clears the lock, the wrong-attempt count and the sign-in limit for that address;
  - `password-reset` emails a 30-minute link (active accounts only).
- **Deactivation** hands back open work in the same transaction: active support chats go to the waiting queue unassigned, uncollected storage jobs lose their assignee, and the support presence goes offline. The result message says how much moved.
- **Not included:** admins can't reset or turn off another person's two-step sign-in (AGENTS.md §9).

## Hubs (part 4)

- **Who is limited:** anyone with at least one hub set. Admins, and staff with no hubs, see every hub. Links to a closed or deleted hub still count, so removing a hub never widens access.
- **What is limited:**
  - lots: the list, counts, summary cards, export, labels, every lot page and change, and the CSV import;
  - batches: the list, cards, export, picker, detail and every change;
  - pickup centres and bins: the list, detail, bins and labels, and the lot form's hub list;
  - pickup desk: queue, counts, history, scanning, items, collect and cancel;
  - arrivals, and storage: the list, centres, prepare queue, mark ready, adjustments and exceptions.
- **How it behaves:** records at another hub answer "not found". Creating or moving something into another hub is refused. Scanning another hub's pass says which hub it is for and nothing else.
- **Setting hubs:**
  - on the invite form, the staff page (`POST /staff/member-hubs`) or the pickup-centre page;
  - every change is audited (`staff.staff_member_hubs`) and signs the person out;
  - `GET /staff/hub-options` lists the hubs the viewer may give.
- **Guards:**
  - hub-limited managers only give their own hubs and can't leave anyone on every hub;
  - creating, closing or deleting a hub, and assigning staff from the centre page, need all-hub access;
  - a hub with staff can't be deleted for good;
  - the centre page can't remove someone's only hub.
- **Not limited yet:** live monitor, invoices, finance, reports and support.
