# Discount settlement production handoff

The QA implementation is local-only. The two SQL files under `supabase/qa` are a test overlay. The checkout overlay uses the `manual_test` provider, and its scope is limited to an explicitly allowed test account and facility. The browser demo renders the guest form with payments disabled.

## Reproduce the QA result

From this checkout, install the locked dependencies with `npm ci` and run:

```sh
node --import tsx tests/qa/booking-discount-settlement.tsx
```

The test uses an in-memory PostgreSQL database and synthetic accounts. Add `--serve` to view the Guest Information form at `http://127.0.0.1:4175/`. The test checks the ₱315 total and matching reservation and expected payment amounts after a ₱35 discount on a ₱350 court rental. It also checks that a retry replays the original payment and that an unscoped member and an unpublished club both leave the total at ₱350.

## Production implementation required

1. Carry the player's authenticated session into the checkout edge function and verify it server-side. The current booking client sends the publishable key in the authorization header. Treat anonymous visitors as ineligible and keep the guest checkout path available.
2. Add the pricing change to a reviewed, forward-only production migration using the deployed booking and rental checkout definitions as the baseline. Use one authoritative calculation for the guest quote and checkout creation. Validate the facility, court, booking duration, and active membership on the server. Apply the discount to the court subtotal and add rental charges afterward.
3. Persist the quote breakdown and selected benefit with the checkout. If the amount changes between Guest Information and checkout creation, show the revised total and require acceptance before continuing. Scope idempotency to the caller and keep the original amount on retries. Cover expired memberships, concurrent retries, rounding, and discounts that reduce the court amount to zero.
4. In isolated staging, use a fake provider to verify that the guest total, reservation amount, provider request, capture validation, and refund amounts agree. Verify the commission split against the settled amount. Include anonymous, ineligible, and equipment-rental bookings.
5. Roll out behind a server-side switch that defaults off. Verify the ordinary booking flow with the switch off before enabling it for an approved test facility. Turning the switch off must preserve amounts already recorded for open checkouts and completed bookings.

The QA overlay does not cover the production provider, payment capture, or equipment-rental checkout. It is not a production migration.
