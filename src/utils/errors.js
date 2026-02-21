class AppError extends Error {
  constructor(message, statusCode = 500) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = true;
  }
}

class NotFoundError extends AppError {
  constructor(resource = 'Resource') {
    super(`${resource} not found`, 404);
  }
}

class ValidationError extends AppError {
  constructor(message) {
    super(message, 400);
  }
}

class ConflictError extends AppError {
  constructor(message) {
    super(message, 409);
  }
}

class InsufficientFundsError extends AppError {
  constructor(available, required) {
    super(`Insufficient funds: available ${available}, required ${required}`, 422);
  }
}

module.exports = { AppError, NotFoundError, ValidationError, ConflictError, InsufficientFundsError };
