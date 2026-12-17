# GLB payment operations

Use MongoDB with transaction support. The opening deposit stays unchanged.
The current balance is the opening deposit plus all signed ledger entries.
Spendable funds exclude the nonnegative minimum and pending GLB payouts.
The transfer amount is the user's authorized amount, even when more is available.

## External payouts

The website only displays transactions. It supplies no payout processor.
Without a configured provider, /get-all-active-upi returns localDebit=true.
After explicit consent and PIN verification the app submits localDebit=true
with paymentId. The order and one negative NA-branch entry commit together.
The order is debited, debitStatus is posted and to.status is not_sent.
This is a final GLB ledger debit. No recipient payment is initiated, even
if a provider is configured later. Reusing paymentId returns the same receipt.
The provider protocol below applies only to provider-backed orders.

To enable delivery to external recipients, connect an authorized GLB-funded payout service that
implements the contract below. Configure GLB_PAYOUT_URL (HTTPS collection URL
without query or fragment) and GLB_PAYOUT_TOKEN in backend secrets only.
Do not point these at a generic UPI intent or an unverified third party.

1. The app gets paymentId from /api/app/get-all-active-upi. Include this
   ID in the external /api/app/upi-transfer body. Reuse it for the same
   payment. A different ID creates a separate payment.
2. The server reserves funds and sends an authenticated PUT to
   GLB_PAYOUT_URL/{id} with a Bearer token. The id is a server-generated
   ledger reference. The service must fund the recipient from GLB and enforce
   idempotency across concurrent and repeated requests for that id.
3. The JSON request contains id, currency (INR), amountPaise (integer)
   and recipient (UPI ID). The response must echo all four unchanged and
   add a nonempty reference string and status. Return HTTP 200 with
   completed only for confirmed payment, or failed for definitive failure.
   Both outcomes must be final. Timeouts, mismatches and other responses
   leave the funds reserved. The worker retries the same PUT after a minute.
4. The app can check GET /api/app/upi-transfer/{paymentId} with the sender's
   authorization. A 202 means pending, 422 means failed and 200 means paid.
   Monitor pending GlbUpiPayout rows and reconcile prolonged holds with the
   provider using ledgerId. Do not resubmit under a new ID or manually
   release funds on a timeout.

## Local verification

Run node --test test/*.test.js for unit tests. For database integration,
start an isolated localhost replica set named glbTest on port 37543 and run
GLB_TEST_REPLICA=1 node --test test/*.test.js. The integration test creates
a fresh database, uses synthetic accounts and intercepts provider requests.
It exercises the app and website API handlers without deploying either client.
