import { ConflictError } from '@social-crm/core';

const MINUTE_MS = 60_000;
const FIRST_RETRY_MS = 30 * MINUTE_MS;
const LONGEST_RETRY_MS = 12 * 60 * MINUTE_MS;

export interface Scheduler {
  stop(): void;
}

/**
 * Calls `run` now and then every minute. `run` itself decides whether anything is due, so
 * nothing here needs to survive a restart. After a failure the pauses grow from half an
 * hour to twelve, because each attempt can cost money.
 *
 * Only for a long-running process: `dev.ts` starts it, `index.ts` and tests never do.
 */
export function startScheduler(options: {
  run: () => Promise<unknown>;
  reportError: (error: unknown) => void;
}): Scheduler {
  let isRunning = false;
  let isStopped = false;
  let failures = 0;
  let waitUntil = 0;

  const tick = async () => {
    if (isRunning || Date.now() < waitUntil) return;
    isRunning = true;
    try {
      await options.run();
      failures = 0;
    } catch (error) {
      // The user is having one written at this moment, so just look again in a minute.
      if (isStopped || error instanceof ConflictError) return;
      waitUntil = Date.now() + Math.min(FIRST_RETRY_MS * 2 ** failures, LONGEST_RETRY_MS);
      failures += 1;
      options.reportError(error);
    } finally {
      isRunning = false;
    }
  };

  const timer = setInterval(() => void tick(), MINUTE_MS);
  void tick();
  return {
    stop() {
      isStopped = true;
      clearInterval(timer);
    },
  };
}
