

const { v4: uuidv4 }  = require('uuid');
const prisma           = require('../utils/prisma');
const { NotFoundError, InsufficientFundsError, ConflictError } = require('../utils/errors');

// ─── helpers ─────────────────────────────────────────────────────────────────

async function getWalletOrThrow(tx, walletId) {
  const wallet = await tx.wallet.findUnique({ where: { id: walletId } });
  if (!wallet) throw new NotFoundError(`Wallet ${walletId}`);
  return wallet;
}

async function lockWalletPair(tx, idA, idB) {
  const [first, second] = [idA, idB].sort();    // deterministic order
  await tx.$executeRaw`
    SELECT id FROM wallets
    WHERE id IN (${first}::uuid, ${second}::uuid)
    ORDER BY id
    FOR UPDATE
  `;
}

// ─── core transfer primitive ──────────────────────────────────────────────────

/**
 * Executes a double-entry transfer from `sourceWalletId` → `destWalletId`.
 *
 * @param {object} opts
 * @param {string}  opts.idempotencyKey   - client-supplied unique key
 * @param {string}  opts.type             - TransactionType enum value
 * @param {string}  opts.sourceWalletId   - debit side
 * @param {string}  opts.destWalletId     - credit side
 * @param {number}  opts.amount
 * @param {string}  [opts.description]
 * @param {object}  [opts.metadata]
 * @param {boolean} [opts.allowNegativeSource=false]  - false = enforce non-negative check
 */
async function transfer({
  idempotencyKey,
  type,
  sourceWalletId,
  destWalletId,
  amount,
  description,
  metadata,
  allowNegativeSource = false,
}) {
  // ── Idempotency guard (fast path, outside transaction) ──────────────────
  const existing = await prisma.transaction.findUnique({
    where: { idempotencyKey },
    include: { ledgerEntries: true },
  });
  if (existing) {
    return { transaction: existing, idempotent: true };
  }

  // ── Serializable transaction ────────────────────────────────────────────
  const result = await prisma.$transaction(
    async (tx) => {
      // 1. Lock wallets in sorted order (deadlock avoidance)
      await lockWalletPair(tx, sourceWalletId, destWalletId);

      // 2. Re-read inside the lock (TOCTOU-safe)
      const source = await getWalletOrThrow(tx, sourceWalletId);
      const dest   = await getWalletOrThrow(tx, destWalletId);

      // 3. Validate same asset type
      if (source.assetTypeId !== dest.assetTypeId) {
        throw new ConflictError('Source and destination wallets must have the same asset type');
      }

      // 4. Check funds (unless source is a system account with unlimited supply)
      if (!allowNegativeSource && Number(source.balance) < amount) {
        throw new InsufficientFundsError(Number(source.balance), amount);
      }

      // 5. Create transaction record (idempotency_key unique constraint will
      //    reject a duplicate if two concurrent requests with the same key
      //    both pass the fast-path guard above)
      const transaction = await tx.transaction.create({
        data: {
          id: uuidv4(),
          idempotencyKey,
          type,
          status: 'COMPLETED',
          description,
          metadata,
          completedAt: new Date(),
        },
      });

      const balanceBefore = Number(dest.balance);
      const balanceAfter  = balanceBefore + amount;

      // 6. Write immutable ledger entry
      const ledgerEntry = await tx.ledgerEntry.create({
        data: {
          id: uuidv4(),
          transactionId: transaction.id,
          assetTypeId: source.assetTypeId,
          debitWalletId:  source.id,
          creditWalletId: dest.id,
          amount,
          balanceBefore,
          balanceAfter,
        },
      });

      // 7. Update wallet balances (version bump for optimistic-lock audit trail)
      await tx.wallet.update({
        where: { id: source.id },
        data: { balance: { decrement: amount }, version: { increment: 1 } },
      });

      await tx.wallet.update({
        where: { id: dest.id },
        data: { balance: { increment: amount }, version: { increment: 1 } },
      });

      return { transaction: { ...transaction, ledgerEntries: [ledgerEntry] }, idempotent: false };
    },
    {
      isolationLevel: 'Serializable',
      maxWait: 5000,   // ms to wait for transaction slot
      timeout: 10000,  // max transaction duration
    }
  );

  return result;
}


async function topUp({ idempotencyKey, userWalletId, assetTypeId, amount, description, metadata }) {
  const treasuryWallet = await getTreasuryWallet(assetTypeId);

  return transfer({
    idempotencyKey,
    type: 'TOP_UP',
    sourceWalletId: treasuryWallet.id,
    destWalletId: userWalletId,
    amount,
    description: description || `Top-up of ${amount} credits`,
    metadata,
    allowNegativeSource: true,   // treasury is considered infinite supply
  });
}


async function issueBonus({ idempotencyKey, userWalletId, assetTypeId, amount, description, metadata }) {
  const bonusPoolWallet = await getBonusPoolWallet(assetTypeId);

  return transfer({
    idempotencyKey,
    type: 'BONUS',
    sourceWalletId: bonusPoolWallet.id,
    destWalletId: userWalletId,
    amount,
    description: description || `Bonus of ${amount} credits`,
    metadata,
    allowNegativeSource: true,
  });
}


async function spend({ idempotencyKey, userWalletId, assetTypeId, amount, description, metadata }) {
  const revenueWallet = await getTreasuryWallet(assetTypeId);

  return transfer({
    idempotencyKey,
    type: 'SPEND',
    sourceWalletId: userWalletId,
    destWalletId: revenueWallet.id,
    amount,
    description: description || `Spend of ${amount} credits`,
    metadata,
    allowNegativeSource: false,  // users cannot go negative
  });
}

// ─── read methods ─────────────────────────────────────────────────────────────

async function getBalance(walletId) {
  const wallet = await prisma.wallet.findUnique({
    where: { id: walletId },
    include: { account: true, assetType: true },
  });
  if (!wallet) throw new NotFoundError('Wallet');
  return wallet;
}

async function getWalletsForAccount(accountId) {
  const account = await prisma.account.findUnique({ where: { id: accountId } });
  if (!account) throw new NotFoundError('Account');

  return prisma.wallet.findMany({
    where: { accountId },
    include: { assetType: true },
  });
}

async function getLedgerHistory(walletId, { page = 1, limit = 20 } = {}) {
  const wallet = await prisma.wallet.findUnique({ where: { id: walletId } });
  if (!wallet) throw new NotFoundError('Wallet');

  const skip = (page - 1) * limit;
  const [entries, total] = await Promise.all([
    prisma.ledgerEntry.findMany({
      where: { OR: [{ debitWalletId: walletId }, { creditWalletId: walletId }] },
      include: { transaction: true, assetType: true },
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
    }),
    prisma.ledgerEntry.count({
      where: { OR: [{ debitWalletId: walletId }, { creditWalletId: walletId }] },
    }),
  ]);

  return { entries, total, page, limit, pages: Math.ceil(total / limit) };
}

// ─── internal helpers ─────────────────────────────────────────────────────────

async function getTreasuryWallet(assetTypeId) {
  const wallet = await prisma.wallet.findFirst({
    where: { account: { username: 'treasury' }, assetTypeId },
  });
  if (!wallet) throw new NotFoundError(`Treasury wallet for asset ${assetTypeId}`);
  return wallet;
}

async function getBonusPoolWallet(assetTypeId) {
  const wallet = await prisma.wallet.findFirst({
    where: { account: { username: 'bonus_pool' }, assetTypeId },
  });
  if (!wallet) throw new NotFoundError(`Bonus pool wallet for asset ${assetTypeId}`);
  return wallet;
}

module.exports = { topUp, issueBonus, spend, getBalance, getWalletsForAccount, getLedgerHistory };
