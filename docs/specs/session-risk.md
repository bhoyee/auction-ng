# Session risk

Owner-approved 2026-12-15, after a security audit. Part 3 of 4. Starts by **only recording**: for about two weeks it writes down what it would have done and changes nothing for anyone.

Rules and points: `apps/api/src/session-risk/session-risk-rules.ts`. Travel: `country-distance.ts`. What is written and decided: `session-risk.ts`. Staff requests: `session-risk-service.ts`, asked by the staff policy ([staff-access-policy.md](staff-access-policy.md)).

## What adds points

| Signal                                                                    | Points                       | Staff | Buyers |
| ------------------------------------------------------------------------- | ---------------------------- | ----- | ------ |
| A country nobody could have reached in the time since the last one        | 40, once an hour             | Yes   | Yes    |
| The same sign-in turns up in another browser or operating system          | 40, once an hour             | Yes   | Web    |
| Many different pages this person has no permission for, within 10 minutes | 40 at 8 pages, 40 more at 20 | Yes   | –      |
| Many exports, downloads or reveals within an hour                         | 40 at 6, 40 more at 15       | Yes   | –      |
| Many different buyer profiles opened within an hour                       | 40 at 60, 40 more at 200     | Yes   | –      |
| A wrong password while confirming it's them                               | 15                           | Yes   | –      |

**A changed internet address adds nothing.** Nigerian mobile networks change addresses often. Travel allows 2,500 km of slack and then 900 km/h, so neighbouring countries, roaming and real flights never count. Tor and unknown countries can't be placed and decide nothing here.

## What the points do

Points count for an hour, or until the person confirms it's them.

- **Staff, 40 or more:** the next request asks them to confirm (reason `unusual-activity`), even just after a confirmation.
- **Staff, 80 or more:** the sign-in ends, on every copy of it. Everyone with `staff.manage` gets a staff notice (`security.session`), and the audit log keeps `session.ended_risk`. They can sign in again and will be asked to confirm.
- **Buyers** are checked only when their sign-in renews and when they confirm a withdrawal. Never while browsing or bidding. At 80 the renewal ends the sign-in; below that nothing happens.
- **Withdrawals:** 40 points in the last 24 hours send the withdrawal to review with an `account_takeover` flag. Switching that rule off in Fraud and risk also switches this off.

One signal alone never ends a sign-in, and each count step adds points once an hour, so a steady pace of work isn't asked about again and again.

Confirming also records the place it was done from. If the country or browser the person was asked about then comes back, while they proved themselves from another one, it isn't them: the sign-in ends at once. Someone switching a VPN on and off confirms once and is left alone.

## When the check itself fails

| Action                  | Enforcing                                 | Recording |
| ----------------------- | ----------------------------------------- | --------- |
| Ordinary staff pages    | Carry on                                  | Carry on  |
| Sensitive staff actions | 503, nothing is done, try again           | Carry on  |
| A buyer's renewal       | Carry on; nobody is signed out by a fault | Carry on  |
| A withdrawal            | Held for review, like any failed check    | Carry on  |

Each check is separate from what it runs inside: a fault can't undo a confirmation, a renewal or another hold on the same withdrawal. Staff checks wait at most half a second for a lock.

## Recording and enforcing

`SESSION_RISK_MODE=enforce` on the API acts on the points. Anything else, or nothing, only records. Changing it needs an API restart and the owner's agreement. Setting it back to `record` undoes it, also for people already asked to confirm. Withdrawals already held stay with finance.

Before switching, review two weeks of records:

```sql
-- What would have happened, and to how many people
SELECT audience, outcome, kind, count(*) AS times, count(DISTINCT user_id) AS people
FROM session_risk_events
WHERE created_at > now() - interval '14 days'
GROUP BY 1, 2, 3 ORDER BY 1, 2, times DESC;

-- Each sign-in that would have ended
SELECT created_at, audience, kind, score, detail
FROM session_risk_events
WHERE outcome = 'end' ORDER BY created_at DESC LIMIT 100;
```

While recording, a sign-in that would have ended carries on and can be counted again, so the totals are the most that could have happened.

## What is kept

- `session_risk_states`: one row per sign-in with its last country and browser label ("Chrome on Windows"). It also keeps where it was last confirmed from. Never the address or the full browser text.
- `session_risk_events`: one row per signal. Counts of pages and exports live in the API's memory, so ordinary pages cost no database write; a restart, or a second copy of the API, starts them again.

Tests: `tests/session-risk-rules.test.ts`, `apps/api/tests/session-risk.test.ts` and the withdrawal cases in `apps/api/tests/risk.test.ts`.
