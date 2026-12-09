# RedSapata Shop – Sonnenstein Loft
Status: UI prototype, not a production shop. No payment, mail, or helloCash integration is live.

## Preview
Open index.html in a browser. Do not enter real customer information. The free-value range EUR 1–500 and the optional message are provisional decisions. The original voucher artwork is not yet available.

## Production design
- Keep the existing Wix site's global payment settings unchanged.
- Host this shop on a separate origin or subdomain using a backend-capable hosting provider. GitHub is source control, not the commercial checkout host.
- Proposed payment provider: Stripe Checkout, card payments initially. Confirm existing provider and merchant account before implementation.
- Server validates integer EUR cents, allowed range, message length, email and terms acceptance. Create a durable pending order and a Checkout Session using a server-side price and order ID.
- Verify signed payment webhooks against the raw body; retrieve the Checkout Session, verify currency, amount, order ID, live/test mode and payment_status=paid. Never issue a voucher from a browser success redirect.
- Store orders in a transactional database with unique payment session ID and state transitions. Enqueue fulfillment once; do not generate duplicate vouchers on webhook replay.
- Confirm actual helloCash API capabilities, account permissions, voucher creation and redemption, invoice/tax handling with accounting before integrating. Do not invent endpoints. If remote creation is uncertain after a timeout, stop and reconcile manually before retrying.
- Use the existing approved PDF artwork and the returned canonical voucher code. Save the exact issued PDF securely and email it only to the purchaser. Handle mail failure separately from voucher issuance, with retry and office alert.
- Confirm whether vouchers must be redeemable in Wix online as well as in helloCash at the venue; avoid two independent balances.
- Use test merchant credentials and synthetic data for testing. Keep all keys in server-side secret storage, never in the browser or repository.

## Before launch
- [ ] Confirm payment provider, helloCash API access and redemption flow.
- [ ] Obtain approved PDF template and placement coordinates.
- [ ] Approve branding, permitted denominations and custom amount limits.
- [ ] Confirm Austrian accounting, VAT treatment and receipt obligations.
- [ ] Add privacy notice, sales terms, refund procedure, accessible final payment button.
- [ ] Test successful, cancelled, failed and duplicated payments; verify no premature issuance.
- [ ] Test fulfillment errors, mail retry, partial redemption and refunds.
- [ ] Deploy staging and review; link from Wix only after approval.

No production secrets or customer data may be committed. Repository currently public; private visibility recommended.
