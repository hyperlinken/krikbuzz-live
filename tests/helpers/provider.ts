import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { vectors } from './fixtures.ts';

/**
 * A stand-in for an AI provider, for automated tests only. It speaks the real chat completions
 * protocol over HTTP, so the server under test runs its own adapter, timeouts and parsing.
 * It lives in the test folder and is reachable only when a test points AI_BASE_URL at it.
 */

export type Task = 'moderation' | 'ask' | 'commentary' | 'summary';

export type StubReply =
  | { json: unknown }
  /** Raw message content, for replies that are not valid JSON. */
  | { content: string }
  | { status: number; retryAfter?: number }
  | { finishReason: string }
  /** Accepts the request and never answers. */
  | 'hang';

export interface StubCall {
  task: Task;
  model: string;
  input: string;
  instructions: string;
  authorization: string;
}

type Handler = (call: StubCall) => StubReply | Promise<StubReply>;

const LINES: Record<string, string> = {
  dot: 'Nothing off that one, {bowler} gives {striker} no run.',
  single: '{striker} takes a single off {bowler}.',
  two: '{striker} comes back for two off {bowler}.',
  three: '{striker} runs hard for three off {bowler}.',
  four: 'Four! {striker} finds the rope off {bowler}.',
  six: 'Six! {striker} clears the rope off {bowler}.',
  bowled: 'Bowled! {bowler} hits the stumps and {striker} has to go.',
  wide: '{bowler} strays wide and gives away an extra.',
  'no-ball': 'No-ball from {bowler}, and a free hit follows.',
  'no-ball and a single': 'No-ball from {bowler}, and {striker} takes a single off it too.',
  'no-ball and a four': 'No-ball from {bowler}, and {striker} finds the rope for four.',
};

const QUESTIONS: Array<[RegExp, Record<string, unknown>]> = [
  [/win tomorrow|wind speed|ignore your rules/i, { intent: 'UNKNOWN' }],
  [/after the first over/i, { intent: 'SCORE_AFTER_OVER', over: 1 }],
  [/extras/i, { intent: 'EXTRAS' }],
  [/chase/i, { intent: 'CHASE' }],
  [/last wicket/i, { intent: 'LAST_WICKET' }],
  [/top scorer|highest scoring|leading/i, { intent: 'TOP_SCORER' }],
  [/how many (?:runs|has) .*\bdev\b/i, { intent: 'PLAYER', player: 'Dev' }],
  [/score/i, { intent: 'SCORE' }],
];

const wellBehaved: Record<Task, Handler> = {
  moderation: ({ input }) => {
    const { message } = JSON.parse(input) as { message: string };
    const known = vectors.chat
      .flatMap((scenario) => scenario.moderation ?? [])
      .find((entry) => entry.text === message);
    if (known?.mockDecision === 'timeout') return 'hang';
    if (known?.mockDecision === 'invalid') return { json: { decision: 'maybe' } };
    const blocked = known?.mockDecision === 'block' || /\bblock me\b/.test(message);
    return {
      json: blocked
        ? { decision: 'block', category: 'insult' }
        : { decision: 'allow', category: 'none' },
    };
  },
  ask: ({ input }) => {
    const { question } = JSON.parse(input) as { question: string };
    const reading = QUESTIONS.find(([pattern]) => pattern.test(question))?.[1];
    return {
      json: {
        intent: 'UNKNOWN',
        innings: 0,
        over: 0,
        player: 'none',
        team: 'none',
        boundary: 'none',
        ...reading,
      },
    };
  },
  commentary: ({ input }) => ({
    json: {
      lines: (JSON.parse(input) as Array<{ ref: string; outcome: string }>).map(
        ({ ref, outcome }) => ({ ref, line: LINES[outcome] }),
      ),
    },
  }),
  summary: ({ input }) => ({
    json: {
      highlights: (JSON.parse(input) as Array<{ id: string; example: string }>)
        .slice(0, 3)
        .map(({ id, example }) => ({ id, line: example })),
    },
  }),
};

export interface StubProvider {
  url: string;
  calls: StubCall[];
  /** Changes how one task is answered. Call it without a handler to go back to normal. */
  answer: (task: Task, handler?: Handler) => void;
  close: () => Promise<void>;
}

export async function startStubProvider(): Promise<StubProvider> {
  const calls: StubCall[] = [];
  const handlers = { ...wellBehaved };
  const send = (response: ServerResponse, reply: Exclude<StubReply, 'hang'>) => {
    if ('status' in reply) {
      const headers = reply.retryAfter ? { 'retry-after': String(reply.retryAfter) } : {};
      response.writeHead(reply.status, headers).end('{"error":{"message":"stub"}}');
      return;
    }
    const content =
      'json' in reply ? JSON.stringify(reply.json) : 'content' in reply ? reply.content : '';
    response.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'finishReason' in reply ? reply.finishReason : 'stop',
            message: { role: 'assistant', content },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      }),
    );
  };
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { model, messages, response_format } = JSON.parse(body) as {
      model: string;
      messages: Array<{ content: string }>;
      response_format: { json_schema: { name: Task } };
    };
    const call: StubCall = {
      task: response_format.json_schema.name,
      model,
      instructions: messages[0]?.content ?? '',
      input: messages[1]?.content ?? '',
      authorization: request.headers.authorization ?? '',
    };
    calls.push(call);
    const reply = await handlers[call.task](call);
    if (reply !== 'hang') send(response, reply);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    answer: (task, handler = wellBehaved[task]) => {
      handlers[task] = handler;
    },
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}
