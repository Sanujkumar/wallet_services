const logger = require('../utils/logger');
const { AppError } = require('../utils/errors');

// eslint-disable-next-line no-unused-vars
module.exports = function errorHandler(err, req, res, next) {
  // Idempotency conflict — already processed, return 200
  if (err.code === 'P2002' && err.meta?.target?.includes('idempotencyKey')) {
    return res.status(200).json({
      message: 'Transaction already processed (idempotent response)',
      idempotent: true,
    });
  }

  // Prisma unique constraint on non-idempotency fields
  if (err.code === 'P2002') {
    return res.status(409).json({ error: 'Unique constraint violation', detail: err.meta });
  }

  // Prisma not found
  if (err.code === 'P2025') {
    return res.status(404).json({ error: err.meta?.cause || 'Record not found' });
  }

  // Our own operational errors
  if (err.isOperational) {
    return res.status(err.statusCode).json({ error: err.message });
  }

  // Unknown / programming errors
  logger.error('Unhandled error:', err);
  return res.status(500).json({ error: 'Internal server error' });
};
