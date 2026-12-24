# Discount settlement production handoff

The QA implementation is local-only. The two SQL files under `supabase/qa` are a test overlay. The checkout overlay uses the `manual_test` provider, and its scope is limited to an explicitly allowed test account and facility. The browser demo renders the guest form with payments disabled.

## Reproduce the QA result

From this checkout, install the locked dependencies with `npm ci` and run:

```sh
node --import tsx tests/qa/booking-discount-settlement.tsx
```

The test uses an in-memory PostgreSQL database and synthetic accounts. Add `--serve` to view the Guest Information form at `http://127.0.0.1:4175/`. The test checks the ₱315 total and matching reservation and expected payment amounts after a ₱35 discount on a ₱350 court rental. It also checks that a retry replays the original payment and that an unscoped member and an unpublished club both leave the total at ₱350.

## Migration 017 and isolated staging verification

Migration 017 adds the authenticated quote and service-role-only quoted checkout functions. The facility allowlist starts empty. Existing guest and preview-only checkout calls continue through the ordinary path. The database recomputes the amount before recording the reservation. A price change sends the player back to Guest Information to review the updated total.

Run the command above to exercise 017 with the actual checkout handler, an in-memory database, and a fake network adapter. The test submits 31,500 centavos to the fake provider, verifies booking and payment amounts, and posts fake capture and refund fixtures through the existing database routines. It also checks server-side rental pricing with the manual-test provider, anonymous checkout, stale quotes, and retries after the facility switch is turned off. The browser preview uses the amount returned by the staging quote calculation.

For production, first compare the deployed checkout function definitions against the migration baseline. Apply 017 before the edge and frontend changes, leave the allowlist empty through deployment, and verify ordinary checkout on the deployed build. Enable only an approved facility after provider and deployment review. To stop new discounts, remove the facility from the allowlist. Existing accepted checkouts retain their stored amounts. A fully discounted court continues through preview only until a no-payment settlement workflow is approved.

## Read-only deployed comparison

The deployed ordinary checkout, rental checkout, and provider-session binding bodies match their definitions in migration 008a. The deployed membership preview matches migration 014. Migration 017 now derives the quoted rental checkout from 008a and preserves its checkout pause control, court-first locking, and late-payment handling.

The deployed checkout Edge Function differs from the repository checkout handler and shared HitPay module. In particular, the repository handler also includes paid Open Play changes. Review those differences separately before any production Edge Function replacement. For this staging test, use the fake adapter without live provider credentials.

The hosted BookSuite-Payment-Test project is paused. Supabase rejected resuming it because the account has reached its limit of two active free projects. Supply an active isolated staging target or make a free slot available without pausing production. Hosted deployment and hosted payment verification are pending.
