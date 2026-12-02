const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createWalletServer } = require('../src/server');

async function wallet(dataFile) {
  const file = dataFile || join(await mkdtemp(join(tmpdir(), 'wallet-test-')), 'wallet.json');
  const { server } = createWalletServer({ dataFile: file });
  await new Promise((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, options = {}) => {
    const response = await fetch(base + path, { ...options, headers: { 'content-type': 'application/json', ...options.headers } });
    return { status: response.status, body: await response.json() };
  };
  return { request, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function account(api, initialBalancePaise) {
  const response = await api.request('/accounts', { method: 'POST', body: JSON.stringify({ initialBalancePaise }) });
  assert.equal(response.status, 201);
  return response.body.id;
}

test('transfers money between accounts', async (t) => {
  const api = await wallet(); t.after(api.close);
  const fromAccountId = await account(api, 1_000); const toAccountId = await account(api, 250);
  const transfer = await api.request('/transfers', { method: 'POST', body: JSON.stringify({ fromAccountId, toAccountId, amountPaise: 400 }) });
  assert.equal(transfer.status, 201);
  assert.deepEqual((await api.request(`/accounts/${fromAccountId}/balance`)).body.balancePaise, 600);
  assert.deepEqual((await api.request(`/accounts/${toAccountId}/balance`)).body.balancePaise, 650);
});

test('refuses a transfer that would overdraw an account', async (t) => {
  const api = await wallet(); t.after(api.close);
  const fromAccountId = await account(api, 100); const toAccountId = await account(api, 0);
  const transfer = await api.request('/transfers', { method: 'POST', body: JSON.stringify({ fromAccountId, toAccountId, amountPaise: 101 }) });
  assert.equal(transfer.status, 409);
  assert.equal(transfer.body.error, 'INSUFFICIENT_FUNDS');
  assert.equal((await api.request(`/accounts/${fromAccountId}/balance`)).body.balancePaise, 100);
});

test('concurrent transfers conserve total money', async (t) => {
  const api = await wallet(); t.after(api.close);
  const fromAccountId = await account(api, 1_000); const toAccountId = await account(api, 0);
  const results = await Promise.all(Array.from({ length: 20 }, () => api.request('/transfers', { method: 'POST', body: JSON.stringify({ fromAccountId, toAccountId, amountPaise: 100 }) })));
  assert.equal(results.filter(({ status }) => status === 201).length, 10);
  const [from, to] = await Promise.all([api.request(`/accounts/${fromAccountId}/balance`), api.request(`/accounts/${toAccountId}/balance`)]);
  assert.equal(from.body.balancePaise + to.body.balancePaise, 1_000);
});

test('an idempotency key prevents a transfer retry from moving money twice', async (t) => {
  const api = await wallet(); t.after(api.close);
  const fromAccountId = await account(api, 500); const toAccountId = await account(api, 0);
  const payload = JSON.stringify({ fromAccountId, toAccountId, amountPaise: 200 });
  const first = await api.request('/transfers', { method: 'POST', headers: { 'idempotency-key': 'payment-42' }, body: payload });
  const retry = await api.request('/transfers', { method: 'POST', headers: { 'idempotency-key': 'payment-42' }, body: payload });
  assert.equal(first.status, 201);
  assert.equal(retry.status, 200);
  assert.equal((await api.request(`/accounts/${fromAccountId}/balance`)).body.balancePaise, 300);
  assert.equal((await api.request(`/accounts/${toAccountId}/balance`)).body.balancePaise, 200);
});

test('balances survive a server restart', async (t) => {
  const dataFile = join(await mkdtemp(join(tmpdir(), 'wallet-restart-')), 'wallet.json');
  const first = await wallet(dataFile);
  const accountId = await account(first, 123);
  await first.close();
  const restarted = await wallet(dataFile); t.after(restarted.close);
  const balance = await restarted.request(`/accounts/${accountId}/balance`);
  assert.deepEqual(balance, { status: 200, body: { accountId, balancePaise: 123 } });
});
