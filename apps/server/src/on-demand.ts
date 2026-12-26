interface Closable {
  close: () => Promise<void>;
}

export interface Use<T> {
  ready: Promise<T>;
  /** Call this once, when the request or socket has ended. */
  leave: () => void;
  /**
   * Resolves when this use has nothing left to wait for: someone else is still here, or everything
   * has been closed. A host that freezes idle processes must stay awake until then.
   */
  settled: Promise<void>;
}

/**
 * Runs something only while it is in use. It starts with the first user and closes shortly after
 * the last one has left, so that a host can freeze this process without freezing a transaction,
 * and the row lock it holds, along with it.
 */
export class OnDemand<T extends Closable> {
  #start: () => Promise<T>;
  #lingerMs: number;
  #users = 0;
  #current: Promise<T> | null = null;
  #closing: Promise<void> = Promise.resolve();
  /** Ends the wait of the last user, if someone new arrives before the time is up. */
  #cancelLinger: (() => void) | null = null;

  constructor(start: () => Promise<T>, lingerMs: number) {
    this.#start = start;
    this.#lingerMs = lingerMs;
  }

  enter(): Use<T> {
    this.#users += 1;
    this.#cancelLinger?.();
    const settled = Promise.withResolvers<void>();
    let left = false;
    return {
      ready: this.#running(),
      settled: settled.promise,
      leave: () => {
        if (left) return;
        left = true;
        this.#users -= 1;
        if (this.#users > 0) settled.resolve();
        else this.#linger(settled.resolve);
      },
    };
  }

  /** Closes at once, for a host that is about to end this process. */
  async close(): Promise<void> {
    this.#cancelLinger?.();
    const running = this.#current;
    this.#current = null;
    if (running) {
      this.#closing = running.then(
        (value) => value.close(),
        () => {},
      );
    }
    await this.#closing;
  }

  #running(): Promise<T> {
    if (this.#current) return this.#current;
    // Never two at once: the old one has let go of the database before the new one starts.
    const starting = this.#closing.catch(() => {}).then(this.#start);
    this.#current = starting;
    starting.catch(() => {
      if (this.#current === starting) this.#current = null;
    });
    return starting;
  }

  #linger(done: () => void): void {
    const timer = setTimeout(() => {
      this.#cancelLinger = null;
      this.close().then(done, done);
    }, this.#lingerMs);
    this.#cancelLinger = () => {
      clearTimeout(timer);
      this.#cancelLinger = null;
      done();
    };
  }
}
