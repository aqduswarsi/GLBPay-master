# GLB payment operations

Use MongoDB with transaction support. The opening deposit stays unchanged.
The current balance is the opening deposit plus all signed ledger entries.
Spendable funds exclude the nonnegative minimum and pending GLB payouts.
The transfer amount is the user's authorized amount, even when more is available.

## Manual external UPI requests

A single existing admin is recognised automatically. New public registrations
are excluded. For multiple existing admins, set GLB_PAYMENT_ADMIN_ID to the
designated admin's MongoDB _id. Invalid or ambiguous assignments fail closed.
Deploy the server, website and mobile app together. Sign out and back in to get
an admin token with the account ID and role. Open Payment Requests and interact
with the dashboard once to enable browser audio. Keep one payment operator
and one active dashboard to avoid sending a bank payment twice.

After PIN verification POST /api/app/upi-request reserves funds for 60 seconds.
The app polls GET /api/app/upi-transfer/{paymentId}. The operator checks the
recipient and amount in their own bank app and transfers the funds independently.
Approve only after confirming success. Reject only if unpaid. No UTR is collected.
Approval records a manual attestation and posts one GLB ledger debit in the same
transaction. It cannot prove recipient credit. These orders never call a provider.

The server rejects late decisions and releases the hold even if a bank payment
is in progress. Do not initiate an external transfer near the deadline. If the
bank result is uncertain or the request expires after payment, compare the bank
statement and GLB request history before any further action. Never resend blindly.
Expired requests cannot be approved through this screen.

## Previously submitted provider orders

Retain the existing payout credentials until all legacy pending orders are final.
The background worker uses only those existing pending orders. New manual
requests never enter this worker's payout path.

1. The worker sends an authenticated PUT to
   GLB_PAYOUT_URL/{id} with a Bearer token. The id is a server-generated
   ledger reference. The service must fund the recipient from GLB and enforce
   idempotency across concurrent and repeated requests for that id.
2. The JSON request contains id, currency (INR), amountPaise (integer)
   and recipient (UPI ID). The response must echo all four unchanged and
   add a nonempty reference string and status. Return HTTP 200 with
   completed only for confirmed payment, or failed for definitive failure.
   Both outcomes must be final. Timeouts, mismatches and other responses
   leave the funds reserved. The worker retries the same PUT after a minute.
3. The app can check GET /api/app/upi-transfer/{paymentId} with the sender's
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
