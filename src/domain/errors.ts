export class DomainError extends Error {
  public readonly code: string;
  public readonly userMessage: string;

  constructor(code: string, userMessage: string, cause?: unknown) {
    super(userMessage, cause ? { cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    this.userMessage = userMessage;
  }
}

export class ValidationError extends DomainError {
  constructor(userMessage: string) {
    super('VALIDATION_ERROR', userMessage);
  }
}

export class NotFoundError extends DomainError {
  constructor(userMessage: string) {
    super('NOT_FOUND', userMessage);
  }
}

export class ConflictError extends DomainError {
  constructor(userMessage: string) {
    super('CONFLICT', userMessage);
  }
}

export class ForbiddenError extends DomainError {
  constructor(userMessage: string) {
    super('FORBIDDEN', userMessage);
  }
}

export class ExternalApiError extends DomainError {
  public readonly statusCode: number;
  public readonly retryable: boolean;

  constructor(userMessage: string, statusCode: number, retryable = false, cause?: unknown) {
    super('EXTERNAL_API_ERROR', userMessage, cause);
    this.statusCode = statusCode;
    this.retryable = retryable;
  }
}
