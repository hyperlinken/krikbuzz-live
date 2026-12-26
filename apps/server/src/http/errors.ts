import type { ErrorCode, ErrorResponse } from '@krikbuzz/contracts';
import { ERROR_STATUS } from '@krikbuzz/contracts';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { z } from 'zod';
import type { Logger } from '../log.ts';
import { UnknownMatchError } from '../match/advance.ts';

/** An error the client is meant to see. Its message is shown to fans, so it is written for them. */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly retryAfter: number | undefined;

  constructor(code: ErrorCode, message: string, retryAfterSeconds?: number) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfterSeconds;
  }
}

/** Validates request data. The first problem becomes a readable 400. */
export function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const field = issue?.path.join('.');
  const detail = issue?.message ?? 'Invalid input';
  throw new ApiError('INVALID_INPUT', field ? `${field}: ${detail}` : detail);
}

function toApiError(error: unknown): ApiError | null {
  if (error instanceof ApiError) return error;
  if (error instanceof UnknownMatchError) {
    return new ApiError('MATCH_NOT_FOUND', 'There is no match with that id.');
  }
  // Errors raised by the JSON body parser.
  const type = z.object({ type: z.string() }).safeParse(error).data?.type;
  if (type === 'entity.too.large') {
    return new ApiError('PAYLOAD_TOO_LARGE', 'That request is too large.');
  }
  if (
    type?.startsWith('entity.') ||
    type?.startsWith('encoding.') ||
    type?.startsWith('charset.')
  ) {
    return new ApiError('INVALID_JSON', 'The request body is not valid JSON.');
  }
  return null;
}

export const notFound: RequestHandler = () => {
  throw new ApiError('NOT_FOUND', 'There is nothing at this address.');
};

export function errorHandler(log: Logger): ErrorRequestHandler {
  return (error, request, response, next) => {
    const known = toApiError(error);
    if (!known) log.error({ err: error, method: request.method, path: request.path }, 'failed');
    if (response.headersSent) return next(error);
    const { code, message, retryAfter } =
      known ?? new ApiError('INTERNAL', 'Something went wrong on our side.');
    if (retryAfter !== undefined) response.set('Retry-After', String(retryAfter));
    const body: ErrorResponse = { error: { code, message } };
    response.status(ERROR_STATUS[code]).json(body);
  };
}
