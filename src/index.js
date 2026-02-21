require('express-async-errors');
const express  = require('express');
const helmet   = require('helmet');
const morgan   = require('morgan');
const rateLimit = require('express-rate-limit');

const logger     = require('./utils/logger');
const errorHandler = require('./middleware/errorHandler');
const walletRoutes = require('./routes/wallet.routes');
const accountRoutes = require('./routes/account.routes');
const healthRoutes  = require('./routes/health.routes');

const app = express();

// ── Security & Parsing ──────────────────────────────────────────────────────
app.use(helmet());
app.use(express.json());
app.use(morgan('combined', { stream: { write: (msg) => logger.http(msg.trim()) } }));

// ── Rate limiting ───────────────────────────────────────────────────────────
const limiter = rateLimit({
  windowMs: 60 * 1000,   // 1 minute
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' },
});
app.use(limiter);

// ── Routes ──────────────────────────────────────────────────────────────────
app.use('/health', healthRoutes);
app.use('/api/v1/accounts',  accountRoutes);
app.use('/api/v1/wallets',   walletRoutes);

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: `Route ${req.method} ${req.path} not found` });
});

// Global error handler
app.use(errorHandler);

// ── Start ───────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  logger.info(`🚀  Wallet service running on port ${PORT}`);
});

module.exports = app;
