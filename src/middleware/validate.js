const { ValidationError } = require('../utils/errors');


function validateBody(requiredFields = []) {
  return (req, res, next) => {
    for (const field of requiredFields) {
      if (req.body[field] === undefined || req.body[field] === null || req.body[field] === '') {
        throw new ValidationError(`Missing required field: ${field}`);
      }
    }

    if (req.body.amount !== undefined) {
      const amount = Number(req.body.amount);
      if (!isFinite(amount) || amount <= 0) {
        throw new ValidationError('amount must be a positive number');
      }
    }

    next();
  };
}

module.exports = { validateBody };
