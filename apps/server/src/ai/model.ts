import { z } from 'zod';
import type { Config } from '../config.ts';

/** Why there is no usable reply. Callers decide what each one means for the fan. */
export type ModelFailure =
  | 'timeout'
  | 'rate_limited'
  | 'unavailable'
  | 'invalid'
  /** The provider's own safety system refused the content. */
  | 'filtered';

export class ModelError extends Error {
  readonly reason: ModelFailure;
  readonly retryAfterMs: number | undefined;

  constructor(reason: ModelFailure, message: string, retryAfterMs?: number) {
    super(message);
    this.reason = reason;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface ModelRequest {
  /** Names the task in logs and in the schema sent to the provider. */
  task: 'moderation' | 'ask' | 'commentary' | 'summary';
  instructions: string;
  /** Untrusted content. Always sent as a separate user message. */
  input: string;
  schema: Record<string, unknown>;
  timeoutMs: number;
  temperature: number;
}

/** What a task asks for. How long the caller can wait is up to the caller. */
export type Prompt = Omit<ModelRequest, 'timeoutMs'>;

export interface ModelReply {
  /** Parsed JSON. The caller still has to check its shape and its meaning. */
  json: unknown;
  /** The model that wrote it. */
  model: string;
  latencyMs: number;
  tokens: { input: number; output: number } | null;
}

export interface Model {
  readonly id: string;
  complete(request: ModelRequest): Promise<ModelReply>;
}

interface Preset {
  baseUrl: string;
  tokenLimitField: 'max_tokens' | 'max_completion_tokens';
  effort?: string;
  extra?: Record<string, unknown>;
}

/** All three providers accept the same chat completions request, so one adapter covers them. */
const PRESETS: Record<'gemini' | 'groq' | 'openrouter', Preset> = {
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    tokenLimitField: 'max_tokens',
    effort: 'low',
  },
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
    tokenLimitField: 'max_completion_tokens',
    effort: 'low',
  },
  openrouter: {
    baseUrl: 'https://openrouter.ai/api/v1',
    tokenLimitField: 'max_tokens',
    // Only route to hosts that honour the schema.
    extra: { provider: { require_parameters: true } },
  },
};

/** Reasoning models spend part of this before writing, so it is far above any real answer. */
const TOKEN_LIMIT = 2000;

const completion = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({ content: z.string().nullish(), refusal: z.string().nullish() }),
      }),
    )
    .min(1),
  usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }).nullish(),
});

function retryDelay(response: Response): number | undefined {
  const seconds = Number(response.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

function chatCompletions(options: Preset & { apiKey: string; model: string }): Model {
  return {
    id: options.model,
    async complete(request) {
      const started = performance.now();
      let response: Response;
      let body: unknown;
      try {
        response = await fetch(`${options.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${options.apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model: options.model,
            messages: [
              { role: 'system', content: request.instructions },
              { role: 'user', content: request.input },
            ],
            temperature: request.temperature,
            [options.tokenLimitField]: TOKEN_LIMIT,
            ...(options.effort ? { reasoning_effort: options.effort } : {}),
            response_format: {
              type: 'json_schema',
              json_schema: { name: request.task, strict: true, schema: request.schema },
            },
            ...options.extra,
          }),
          signal: AbortSignal.timeout(request.timeoutMs),
        });
        body = await response.json().catch(() => null);
      } catch (error) {
        const timedOut = error instanceof Error && error.name === 'TimeoutError';
        throw new ModelError(timedOut ? 'timeout' : 'unavailable', `${request.task} call failed`);
      }
      if (response.status === 429) {
        throw new ModelError('rate_limited', 'provider quota reached', retryDelay(response));
      }
      // The status is enough to diagnose this. The body can echo the prompt, so it is not kept.
      if (!response.ok) throw new ModelError('unavailable', `provider returned ${response.status}`);

      const parsed = completion.safeParse(body);
      const choice = parsed.data?.choices[0];
      if (choice?.finish_reason === 'content_filter' || choice?.message.refusal) {
        throw new ModelError('filtered', 'provider declined the content');
      }
      let json: unknown;
      try {
        json = JSON.parse(choice?.message.content ?? '');
      } catch {
        throw new ModelError('invalid', 'provider did not return JSON');
      }
      const usage = parsed.data?.usage;
      return {
        json,
        model: options.model,
        latencyMs: Math.round(performance.now() - started),
        tokens: usage ? { input: usage.prompt_tokens, output: usage.completion_tokens } : null,
      };
    },
  };
}

/** Starting another call with less time than this left would only waste quota. */
const SHORTEST_TRY_MS = 500;

/**
 * Asks each model in turn until one replies. Providers count quota per model, so a second one
 * keeps chat and Ask working when the first has run out.
 */
function inTurn(models: Model[]): Model {
  return {
    id: models.map((model) => model.id).join(','),
    async complete(request) {
      const started = performance.now();
      let failure: unknown = new ModelError('unavailable', 'no model is configured');
      for (const [index, model] of models.entries()) {
        const timeoutMs = Math.floor(request.timeoutMs - (performance.now() - started));
        if (index > 0 && timeoutMs < SHORTEST_TRY_MS) break;
        try {
          return await model.complete({ ...request, timeoutMs });
        } catch (error) {
          // Declining the content is an answer. Shopping around for a kinder one would be wrong.
          if (!(error instanceof ModelError) || error.reason === 'filtered') throw error;
          failure = error;
        }
      }
      throw failure;
    },
  };
}

/** The configured models as one, or null when no provider has been set up. */
export function createModel(config: Config, names = config.AI_MODEL): Model | null {
  const { AI_PROVIDER: provider, AI_API_KEY: apiKey } = config;
  if (provider === 'none' || !apiKey || !names) return null;
  const preset: Preset =
    provider === 'custom'
      ? { baseUrl: config.AI_BASE_URL ?? '', tokenLimitField: 'max_tokens' }
      : PRESETS[provider];
  const settings = {
    ...preset,
    ...(config.AI_BASE_URL ? { baseUrl: config.AI_BASE_URL.replace(/\/+$/, '') } : {}),
    ...(config.AI_REASONING_EFFORT ? { effort: config.AI_REASONING_EFFORT } : {}),
    apiKey,
  };
  return inTurn(
    names
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
      .map((model) => chatCompletions({ ...settings, model })),
  );
}

/**
 * Caps how many calls one task may have in flight and waiting. Chat moderation, Ask and
 * commentary each get their own lane, so a backlog in one can never starve another.
 */
export class Lane {
  #free: number;
  #maxWaiting: number;
  #waiting: Array<() => void> = [];

  constructor(options: { concurrency: number; maxWaiting: number }) {
    this.#free = options.concurrency;
    this.#maxWaiting = options.maxWaiting;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.#free > 0) this.#free -= 1;
    else {
      if (this.#waiting.length >= this.#maxWaiting) {
        throw new ModelError('unavailable', 'too many calls are already waiting');
      }
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    }
    try {
      return await work();
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#free += 1;
    }
  }
}
