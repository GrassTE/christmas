export interface AppErrorOptions {
  fields?: Record<string, string>;
  details?: Record<string, unknown>;
}

/** An expected, user-facing error. Never carries secrets or request payloads. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields?: Record<string, string>;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, options: AppErrorOptions = {}) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.fields = options.fields;
    this.details = options.details;
  }
}

export function validationError(fields: Record<string, string>): AppError {
  return new AppError(400, 'VALIDATION_ERROR', '请检查填写内容。', { fields });
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
