# Mobile Browse by category — visual review pending

2026-12-13, owner request (modelled on Amazon's Browse tab).

The Browse tab now opens on:

1. the search box;
2. "Your shortcuts" pills: All deals, Ending soon, Instant Win, Top deals, Upcoming;
3. "Browse by category": one white row per main category, with its Lucide icon on an indigo-50 tile. Rows with sub-categories expand in place; the others open their deals.

Results show "‹ Browse", a heading and a compact Filter sheet. Tapping the Browse tab again returns to the list.

Checked: mobile typecheck, ESLint on the changed files, an Android bundle export, `tests/native-category-groups.test.ts`, and the API catalogue tests (a main category includes its sub-categories' deals).

Not yet done: 360/768/1280 px captures. This machine has no Android emulator, and the Expo app has no web build. The owner reviews it on their phone through the preview OTA update. Add captures here after that review.
