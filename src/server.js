const http = require('node:http');
const { join } = require('node:path');
const { WalletStore } = require('./store');

const isPositiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const isNonNegativeInteger = (value) => Number.isSafeInteger(value) && value >= 0;

function send(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function bodyOf(request) {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  try { return raw ? JSON.parse(raw) : {}; } catch { return null; }
}

function createWalletServer({ dataFile, store = new WalletStore(dataFile || join(process.cwd(), 'data', 'wallet.sqlite')) } = {}) {
  const ready = store.init();
  const server = http.createServer(async (request, response) => {
    await ready;
    const url = new URL(request.url, 'http://localhost');
    const path = url.pathname;
    const method = request.method;

    if (method === 'GET' && /^\/accounts\/[^/]+\/balance$/.test(path)) {
      const accountId = path.split('/')[2];
      const balancePaise = store.balance(accountId);
      return balancePaise === null
        ? send(response, 404, { error: 'ACCOUNT_NOT_FOUND' })
        : send(response, 200, { accountId, balancePaise });
    }

    const body = await bodyOf(request);
    if (!body) return send(response, 400, { error: 'INVALID_JSON' });
    if (method === 'POST' && path === '/accounts') {
      if (!isNonNegativeInteger(body.initialBalancePaise ?? 0)) return send(response, 400, { error: 'INVALID_INITIAL_BALANCE' });
      const account = await store.createAccount(body.initialBalancePaise ?? 0);
      return send(response, 201, account);
    }
    if (method === 'POST' && /^\/accounts\/[^/]+\/deposits$/.test(path)) {
      if (!isPositiveInteger(body.amountPaise)) return send(response, 400, { error: 'INVALID_AMOUNT' });
      const result = await store.deposit(path.split('/')[2], body.amountPaise);
      return result.error ? send(response, result.error === 'ACCOUNT_NOT_FOUND' ? 404 : 409, result) : send(response, 200, result);
    }
    if (method === 'POST' && path === '/transfers') {
      if (!isPositiveInteger(body.amountPaise) || typeof body.fromAccountId !== 'string' || typeof body.toAccountId !== 'string') {
        return send(response, 400, { error: 'INVALID_TRANSFER' });
      }
      const result = await store.transfer({ ...body, idempotencyKey: request.headers['idempotency-key'] });
      const status = result.error === 'ACCOUNT_NOT_FOUND' ? 404 : result.error === 'INSUFFICIENT_FUNDS' ? 409 : result.error ? 400 : result.replayed ? 200 : 201;
      return send(response, status, result);
    }
    return send(response, 404, { error: 'NOT_FOUND' });
  });
  server.on('close', () => store.close?.());
  return { server, ready };
}

if (require.main === module) {
  const { server } = createWalletServer({ dataFile: process.env.WALLET_DATA_FILE });
  const port = Number(process.env.PORT || 3000);
  server.listen(port, () => console.log(`Wallet API listening on http://localhost:${port}`));
}

module.exports = { createWalletServer };
