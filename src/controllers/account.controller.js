const { v4: uuidv4 } = require('uuid');
const prisma = require('../utils/prisma');
const walletService = require('../services/wallet.service');
const { NotFoundError } = require('../utils/errors');

// ── GET /api/v1/accounts ──────────────────────────────────────────────────────
async function listAccounts(req, res) {
  const accounts = await prisma.account.findMany({
    where: { accountType: 'USER', isActive: true },
    include: { wallets: { include: { assetType: true } } },
    orderBy: { createdAt: 'asc' },
  });

  res.json(accounts.map(formatAccount));
}

// ── GET /api/v1/accounts/:accountId ──────────────────────────────────────────
async function getAccount(req, res) {
  const account = await prisma.account.findUnique({
    where: { id: req.params.accountId },
    include: { wallets: { include: { assetType: true } } },
  });
  if (!account) throw new NotFoundError('Account');
  res.json(formatAccount(account));
}

// ── GET /api/v1/accounts/:accountId/wallets ───────────────────────────────────
async function getAccountWallets(req, res) {
  const wallets = await walletService.getWalletsForAccount(req.params.accountId);
  res.json(wallets.map(w => ({
    walletId: w.id,
    assetType: { id: w.assetType.id, name: w.assetType.name, symbol: w.assetType.symbol },
    balance: Number(w.balance),
    version: w.version,
    updatedAt: w.updatedAt,
  })));
}

// ── GET /api/v1/accounts/asset-types ─────────────────────────────────────────
async function listAssetTypes(req, res) {
  const types = await prisma.assetType.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } });
  res.json(types);
}

function formatAccount(a) {
  return {
    id: a.id,
    username: a.username,
    email: a.email,
    accountType: a.accountType,
    wallets: (a.wallets || []).map(w => ({
      walletId: w.id,
      assetType: w.assetType ? { id: w.assetType.id, name: w.assetType.name, symbol: w.assetType.symbol } : null,
      balance: Number(w.balance),
    })),
    createdAt: a.createdAt,
  };
}

module.exports = { listAccounts, getAccount, getAccountWallets, listAssetTypes };
