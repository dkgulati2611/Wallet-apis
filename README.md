# Wallet API

With Node 18 or newer, install dependencies once with `npm install`, then start the service with `npm start`. It listens on port 3000 by default; set `PORT` to change it. Run the checks with `npm test`.

The service stores balances as integer paise in SQLite at `data/wallet.sqlite` (override with `WALLET_DATA_FILE`). SQLite transactions commit both sides of a transfer together and coordinate concurrent writers. `Idempotency-Key` may be supplied on `POST /transfers`; retrying the same successful request returns its original result without moving money twice.

SQLite is embedded, so no database server is needed. `WalletStore` owns persistence and wallet mutations, while the HTTP server handles request and response mapping. The server accepts a store dependency to allow a different implementation to be supplied. Existing JSON files are not migrated automatically.

## Endpoints

- `POST /accounts` — `{ "initialBalancePaise": 0 }` (optional, defaults to zero)
- `GET /accounts/:accountId/balance`
- `POST /accounts/:accountId/deposits` — `{ "amountPaise": 500 }`
- `POST /transfers` — `{ "fromAccountId": "…", "toAccountId": "…", "amountPaise": 500 }`

Transfers return `409 INSUFFICIENT_FUNDS` when the source account lacks funds. Amounts must be positive safe integers; balances may be zero or higher.

For example, create an account with `curl -X POST http://localhost:3000/accounts -H 'Content-Type: application/json' -d '{}'`. Use the returned `id` in the balance and deposit URLs, or as an account ID in a transfer. Create a second account before transferring.

## What I'd change

I'd add an append-only ledger for deposits and transfers, so every balance can be independently audited and reconstructed from its transaction history.
