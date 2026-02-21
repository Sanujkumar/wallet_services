const walletService = require('../services/wallet.service');
const { ValidationError } = require('../utils/errors');

// ── GET /api/v1/wallets/:walletId/balance ─────────────────────────────────────
async function getBalance(req, res) {
  const wallet = await walletService.getBalance(req.params.walletId);
  res.json({
    walletId: wallet.id,
    accountId: wallet.accountId,
    username: wallet.account.username,
    assetType: { id: wallet.assetType.id, name: wallet.assetType.name, symbol: wallet.assetType.symbol },
    balance: Number(wallet.balance),
    version: wallet.version,
    updatedAt: wallet.updatedAt,
  });
}

// ── GET /api/v1/wallets/:walletId/ledger ──────────────────────────────────────
async function getLedger(req, res) {
  const page  = Math.max(1, parseInt(req.query.page)  || 1);
  const limit = Math.min(100, parseInt(req.query.limit) || 20);
  const result = await walletService.getLedgerHistory(req.params.walletId, { page, limit });

  res.json({
    walletId: req.params.walletId,
    pagination: { page: result.page, limit: result.limit, total: result.total, pages: result.pages },
    entries: result.entries.map(formatEntry),
  });
}

// ── POST /api/v1/wallets/:walletId/top-up ─────────────────────────────────────
async function topUp(req, res) {
  const { idempotencyKey, amount, assetTypeId, description, metadata } = req.body;

  const { transaction, idempotent } = await walletService.topUp({
    idempotencyKey,
    userWalletId: req.params.walletId,
    assetTypeId,
    amount: Number(amount),
    description,
    metadata,
  });

  res.status(idempotent ? 200 : 201).json({
    idempotent,
    transaction: formatTransaction(transaction),
  });
}

// ── POST /api/v1/wallets/:walletId/bonus ──────────────────────────────────────
async function issueBonus(req, res) {
  const { idempotencyKey, amount, assetTypeId, description, metadata } = req.body;

  const { transaction, idempotent } = await walletService.issueBonus({
    idempotencyKey,
    userWalletId: req.params.walletId,
    assetTypeId,
    amount: Number(amount),
    description,
    metadata,
  });

  res.status(idempotent ? 200 : 201).json({
    idempotent,
    transaction: formatTransaction(transaction),
  });
}

// ── POST /api/v1/wallets/:walletId/spend ──────────────────────────────────────
async function spend(req, res) {
  const { idempotencyKey, amount, assetTypeId, description, metadata } = req.body;

  const { transaction, idempotent } = await walletService.spend({
    idempotencyKey,
    userWalletId: req.params.walletId,
    assetTypeId,
    amount: Number(amount),
    description,
    metadata,
  });

  res.status(idempotent ? 200 : 201).json({
    idempotent,
    transaction: formatTransaction(transaction),
  });
}

// ── Formatters ────────────────────────────────────────────────────────────────
function formatTransaction(tx) {
  return {
    id: tx.id,
    idempotencyKey: tx.idempotencyKey,
    type: tx.type,
    status: tx.status,
    description: tx.description,
    metadata: tx.metadata,
    completedAt: tx.completedAt,
    entries: (tx.ledgerEntries || []).map(formatEntry),
  };
}

function formatEntry(e) {
  return {
    id: e.id,
    transactionId: e.transactionId,
    type: e.transaction?.type,
    debitWalletId: e.debitWalletId,
    creditWalletId: e.creditWalletId,
    amount: Number(e.amount),
    balanceBefore: Number(e.balanceBefore),
    balanceAfter: Number(e.balanceAfter),
    createdAt: e.createdAt,
  };
}

module.exports = { getBalance, getLedger, topUp, issueBonus, spend };
