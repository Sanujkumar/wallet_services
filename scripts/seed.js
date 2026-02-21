

const { PrismaClient } = require('@prisma/client');
const { v4: uuidv4 } = require('uuid');

const prisma = new PrismaClient();

async function main() {
  console.log('🌱  Seeding database...\n');

  // ──────────────────────────────────────────
  // 1. ASSET TYPES
  // ──────────────────────────────────────────
  const goldCoins = await prisma.assetType.upsert({
    where: { symbol: 'GC' },
    update: {},
    create: { id: uuidv4(), name: 'Gold Coins', symbol: 'GC', description: 'Primary in-game currency' },
  });

  const diamonds = await prisma.assetType.upsert({
    where: { symbol: 'DIA' },
    update: {},
    create: { id: uuidv4(), name: 'Diamonds', symbol: 'DIA', description: 'Premium currency' },
  });

  const loyaltyPoints = await prisma.assetType.upsert({
    where: { symbol: 'LP' },
    update: {},
    create: { id: uuidv4(), name: 'Loyalty Points', symbol: 'LP', description: 'Earned by playing' },
  });

  console.log('✅  Asset types created:', [goldCoins.symbol, diamonds.symbol, loyaltyPoints.symbol].join(', '));

  // ──────────────────────────────────────────
  // 2. SYSTEM ACCOUNTS
  // ──────────────────────────────────────────
  const treasury = await prisma.account.upsert({
    where: { username: 'treasury' },
    update: {},
    create: {
      id: uuidv4(),
      username: 'treasury',
      email: 'treasury@system.internal',
      accountType: 'SYSTEM',
    },
  });

  const bonusPool = await prisma.account.upsert({
    where: { username: 'bonus_pool' },
    update: {},
    create: {
      id: uuidv4(),
      username: 'bonus_pool',
      email: 'bonuspool@system.internal',
      accountType: 'SYSTEM',
    },
  });

  console.log('✅  System accounts created: treasury, bonus_pool');

  // ──────────────────────────────────────────
  // 3. USER ACCOUNTS
  // ──────────────────────────────────────────
  const alice = await prisma.account.upsert({
    where: { username: 'alice' },
    update: {},
    create: { id: uuidv4(), username: 'alice', email: 'alice@example.com', accountType: 'USER' },
  });

  const bob = await prisma.account.upsert({
    where: { username: 'bob' },
    update: {},
    create: { id: uuidv4(), username: 'bob', email: 'bob@example.com', accountType: 'USER' },
  });

  const charlie = await prisma.account.upsert({
    where: { username: 'charlie' },
    update: {},
    create: { id: uuidv4(), username: 'charlie', email: 'charlie@example.com', accountType: 'USER' },
  });

  console.log('✅  User accounts created: alice, bob, charlie');

  // ──────────────────────────────────────────
  // 4. SYSTEM WALLETS (unlimited supply – very large balance)
  // ──────────────────────────────────────────
  const SYSTEM_SUPPLY = 999_999_999;

  for (const assetType of [goldCoins, diamonds, loyaltyPoints]) {
    await ensureWallet(treasury.id, assetType.id, SYSTEM_SUPPLY);
    await ensureWallet(bonusPool.id, assetType.id, SYSTEM_SUPPLY);
  }

  console.log('✅  System wallets funded');

  // ──────────────────────────────────────────
  // 5. SEED USER BALANCES  via proper ledger transactions
  // ──────────────────────────────────────────
  const seedTxns = [
    // Alice: 1000 GC, 50 DIA, 200 LP
    { user: alice, assetType: goldCoins,    amount: 1000, desc: 'Seed top-up for alice – Gold Coins' },
    { user: alice, assetType: diamonds,     amount: 50,   desc: 'Seed top-up for alice – Diamonds' },
    { user: alice, assetType: loyaltyPoints,amount: 200,  desc: 'Seed bonus for alice – Loyalty Points' },
    // Bob: 500 GC, 20 DIA
    { user: bob,   assetType: goldCoins,    amount: 500,  desc: 'Seed top-up for bob – Gold Coins' },
    { user: bob,   assetType: diamonds,     amount: 20,   desc: 'Seed top-up for bob – Diamonds' },
    // Charlie: 2500 GC, 100 LP
    { user: charlie, assetType: goldCoins,    amount: 2500, desc: 'Seed top-up for charlie – Gold Coins' },
    { user: charlie, assetType: loyaltyPoints,amount: 100,  desc: 'Seed bonus for charlie – Loyalty Points' },
  ];

  for (const { user, assetType, amount, desc } of seedTxns) {
    const userWallet   = await ensureWallet(user.id, assetType.id, 0);
    const sourceWallet = await prisma.wallet.findFirst({
      where: { accountId: treasury.id, assetTypeId: assetType.id },
    });

    // idempotent: skip if transaction already exists
    const idemKey = `seed-${user.username}-${assetType.symbol}`;
    const existing = await prisma.transaction.findUnique({ where: { idempotencyKey: idemKey } });
    if (existing) continue;

    await prisma.$transaction(async (tx) => {
      // Lock wallets in consistent order (lowest id first) to avoid deadlocks
      const [first, second] = [sourceWallet.id, userWallet.id].sort();
      await tx.$executeRaw`SELECT id FROM wallets WHERE id IN (${first}::uuid, ${second}::uuid) FOR UPDATE`;

      const freshSource = await tx.wallet.findUnique({ where: { id: sourceWallet.id } });
      const freshUser   = await tx.wallet.findUnique({ where: { id: userWallet.id   } });

      const transaction = await tx.transaction.create({
        data: {
          id: uuidv4(),
          idempotencyKey: idemKey,
          type: 'TOP_UP',
          status: 'COMPLETED',
          description: desc,
          completedAt: new Date(),
        },
      });

      await tx.ledgerEntry.create({
        data: {
          id: uuidv4(),
          transactionId: transaction.id,
          assetTypeId: assetType.id,
          debitWalletId:  freshSource.id,
          creditWalletId: freshUser.id,
          amount,
          balanceBefore: freshUser.balance,
          balanceAfter:  Number(freshUser.balance) + amount,
        },
      });

      await tx.wallet.update({
        where: { id: freshSource.id },
        data: { balance: { decrement: amount }, version: { increment: 1 } },
      });

      await tx.wallet.update({
        where: { id: freshUser.id },
        data: { balance: { increment: amount }, version: { increment: 1 } },
      });
    });
  }

  console.log('✅  User balances seeded');
  console.log('\n🎉  Seeding complete!\n');

  // Print summary
  const wallets = await prisma.wallet.findMany({
    include: { account: true, assetType: true },
    where: { account: { accountType: 'USER' } },
    orderBy: [{ account: { username: 'asc' } }, { assetType: { symbol: 'asc' } }],
  });

  console.log('📊  User wallet balances:');
  console.table(wallets.map(w => ({
    user: w.account.username,
    asset: w.assetType.symbol,
    balance: Number(w.balance),
  })));
}

async function ensureWallet(accountId, assetTypeId, initialBalance) {
  return prisma.wallet.upsert({
    where: { accountId_assetTypeId: { accountId, assetTypeId } },
    update: {},
    create: {
      id: uuidv4(),
      accountId,
      assetTypeId,
      balance: initialBalance,
    },
  });
}

main()
  .catch((e) => { console.error('❌  Seed failed:', e); process.exit(1); })
  .finally(() => prisma.$disconnect());
