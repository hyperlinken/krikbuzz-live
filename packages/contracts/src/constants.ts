export const DEMO_MATCH_ID = 'demo';

export const OVERS_PER_INNINGS = 20;
export const BALLS_PER_OVER = 6;
export const BALLS_PER_INNINGS = OVERS_PER_INNINGS * BALLS_PER_OVER;
export const WICKETS_PER_INNINGS = 10;
export const OVERS_PER_BOWLER = 4;

export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

export const DELIVERY_KINDS = ['legal', 'wide', 'no_ball', 'bowled'] as const;
export type DeliveryKind = (typeof DELIVERY_KINDS)[number];

export const CHAT_LIMIT = { attempts: 5, windowMs: 10_000, maxLength: 280 } as const;
export const QUESTION_MAX_LENGTH = 300;

/** Every machine-readable error the API can return, with its HTTP status. */
export const ERROR_STATUS = {
  INVALID_INPUT: 400,
  INVALID_JSON: 400,
  INVALID_CURSOR: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  MATCH_NOT_FOUND: 404,
  EMAIL_TAKEN: 409,
  DUPLICATE_PICK: 409,
  OVER_LOCKED: 409,
  OVER_NOT_OPEN: 409,
  STALE_CYCLE: 409,
  PAYLOAD_TOO_LARGE: 413,
  MESSAGE_BLOCKED: 422,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  MODERATION_UNAVAILABLE: 503,
  UNAVAILABLE: 503,
} as const;
export type ErrorCode = keyof typeof ERROR_STATUS;

/** Application close codes used on the public socket. */
export const WS_CLOSE = {
  /** The client's cursor is ahead of the stored history. Drop it and fetch a snapshot. */
  futureCursor: 4409,
  /** The socket fell too far behind or a read failed. Reconnect with the last applied seq. */
  retry: 1013,
  /** The server is restarting. Reconnect with the last applied seq. */
  restarting: 1012,
  /** This connection has reached its age limit. Reconnect at once with the last applied seq. */
  renew: 4000,
} as const;
