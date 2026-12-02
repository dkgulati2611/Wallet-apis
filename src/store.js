const { mkdirSync } = require('node:fs');
const { dirname } = require('node:path');
const { randomUUID } = require('node:crypto');
const Database = require('better-sqlite3');

class WalletStore {
  constructor(filePath) {
    this.filePath = filePath;
  }

  async init() {
    if (this.filePath !== ':memory:') mkdirSync(dirname(this.filePath), { recursive: true });
    this.db = new Database(this.filePath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('busy_timeout = 5000');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        balance_paise INTEGER NOT NULL CHECK (balance_paise >= 0 AND balance_paise <= 9007199254740991)
      );
      CREATE TABLE IF NOT EXISTS transfers (
        id TEXT PRIMARY KEY, from_account_id TEXT NOT NULL,
        to_account_id TEXT NOT NULL, amount_paise INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS idempotency (
        key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, response TEXT NOT NULL
      );
    `);
  }

  createAccount(initialBalancePaise = 0) {
    const account = { id: randomUUID(), balancePaise: initialBalancePaise };
    this.db.prepare('INSERT INTO accounts VALUES (?, ?)').run(account.id, account.balancePaise);
    return account;
  }

  balance(accountId) {
    return this.db.prepare('SELECT balance_paise AS balance FROM accounts WHERE id = ?').get(accountId)?.balance ?? null;
  }

  deposit(accountId, amountPaise) {
    return this.db.transaction(() => {
      const balance = this.balance(accountId);
      if (balance === null) return { error: 'ACCOUNT_NOT_FOUND' };
      if (!Number.isSafeInteger(balance + amountPaise)) return { error: 'BALANCE_LIMIT_EXCEEDED' };
      this.db.prepare('UPDATE accounts SET balance_paise = ? WHERE id = ?').run(balance + amountPaise, accountId);
      return { accountId, balancePaise: balance + amountPaise };
    }).immediate();
  }

  transfer({ fromAccountId, toAccountId, amountPaise, idempotencyKey }) {
    return this.db.transaction(() => {
      const fingerprint = JSON.stringify([fromAccountId, toAccountId, amountPaise]);
      if (idempotencyKey) {
        const prior = this.db.prepare('SELECT fingerprint, response FROM idempotency WHERE key = ?').get(idempotencyKey);
        if (prior) return prior.fingerprint === fingerprint
          ? { ...JSON.parse(prior.response), replayed: true }
          : { error: 'IDEMPOTENCY_KEY_REUSED' };
      }
      const from = this.balance(fromAccountId);
      const to = this.balance(toAccountId);
      if (from === null || to === null) return { error: 'ACCOUNT_NOT_FOUND' };
      if (fromAccountId === toAccountId) return { error: 'SAME_ACCOUNT_TRANSFER' };
      if (from < amountPaise) return { error: 'INSUFFICIENT_FUNDS' };
      if (!Number.isSafeInteger(to + amountPaise)) return { error: 'BALANCE_LIMIT_EXCEEDED' };
      const update = this.db.prepare('UPDATE accounts SET balance_paise = ? WHERE id = ?');
      update.run(from - amountPaise, fromAccountId);
      update.run(to + amountPaise, toAccountId);
      const transfer = { id: randomUUID(), fromAccountId, toAccountId, amountPaise };
      this.db.prepare('INSERT INTO transfers VALUES (?, ?, ?, ?)').run(transfer.id, fromAccountId, toAccountId, amountPaise);
      const response = { transfer, fromBalancePaise: from - amountPaise, toBalancePaise: to + amountPaise };
      if (idempotencyKey) this.db.prepare('INSERT INTO idempotency VALUES (?, ?, ?)').run(idempotencyKey, fingerprint, JSON.stringify(response));
      return response;
    }).immediate();
  }

  close() { this.db?.close(); }
}

module.exports = { WalletStore };
