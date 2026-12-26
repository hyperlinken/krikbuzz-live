import type { Pool } from '../../db/pool.ts';
import type { Logger } from '../../log.ts';
import type { Model } from '../model.ts';
import { Lane, ModelError } from '../model.ts';
import { answerQuery, REFUSAL, UNKNOWN_PLAYER, WHICH_OVER } from './answer.ts';
import type { Moment } from './facts.ts';
import { pinMoment } from './facts.ts';
import type { Reading } from './intent.ts';
import { ASK_SCHEMA, askInstructions, modelReading, readByRules, verify } from './intent.ts';
import { isOutOfScope } from './question.ts';

export interface AskResult {
  answer: string;
  /** The ball the answer is true up to. */
  asOfSeq: number;
  intent: string;
  /** Who understood the question: the model, the fallback rules, or the scope check. */
  readBy: 'model' | 'rules' | 'scope';
  facts: Record<string, unknown> | null;
}

/** Answers questions from stored deliveries. The model picks the query and never the numbers. */
export class AskService {
  #pool: Pool;
  #model: Model | null;
  #log: Logger;
  #timeoutMs: number;
  #lane = new Lane({ concurrency: 4, maxWaiting: 20 });

  constructor(options: { pool: Pool; model: Model | null; log: Logger; timeoutMs: number }) {
    this.#pool = options.pool;
    this.#model = options.model;
    this.#log = options.log;
    this.#timeoutMs = options.timeoutMs;
  }

  /** `atSeq` answers as of an earlier ball. Tests use it to check fixed points in a match. */
  async ask(matchId: string, question: string, atSeq?: number): Promise<AskResult> {
    const moment = await pinMoment(this.#pool, matchId, atSeq);
    const base = { asOfSeq: moment.asOfSeq, facts: null };
    if (isOutOfScope(question)) {
      return { ...base, answer: REFUSAL, intent: 'UNKNOWN', readBy: 'scope' };
    }
    const { reading, readBy } = await this.#read(question, moment);
    if (reading.kind !== 'query') {
      const answer = { refuse: REFUSAL, unknown_player: UNKNOWN_PLAYER, which_over: WHICH_OVER };
      return { ...base, answer: answer[reading.kind], intent: 'UNKNOWN', readBy };
    }
    const { text, facts } = await answerQuery(this.#pool, moment, reading.query);
    return { ...base, answer: text, facts, intent: reading.query.intent, readBy };
  }

  async #read(
    question: string,
    moment: Moment,
  ): Promise<{ reading: Reading; readBy: 'model' | 'rules' }> {
    const model = this.#model;
    if (model) {
      try {
        const { json, latencyMs } = await this.#lane.run(() =>
          model.complete({
            task: 'ask',
            instructions: askInstructions(moment.teams),
            input: JSON.stringify({ question }),
            schema: ASK_SCHEMA,
            timeoutMs: this.#timeoutMs,
            temperature: 0,
          }),
        );
        const proposed = modelReading.safeParse(json);
        if (!proposed.success) throw new ModelError('invalid', 'unusable reading');
        const { intent } = proposed.data;
        this.#log.info({ task: 'ask', model: model.id, latencyMs, intent }, 'model call');
        return { reading: verify(question, proposed.data, moment.teams), readBy: 'model' };
      } catch (error) {
        if (!(error instanceof ModelError)) throw error;
        this.#log.warn({ task: 'ask', model: model.id, reason: error.reason }, 'using the rules');
        if (error.reason === 'filtered') return { reading: { kind: 'refuse' }, readBy: 'model' };
      }
    }
    return { reading: readByRules(question, moment.teams), readBy: 'rules' };
  }
}
