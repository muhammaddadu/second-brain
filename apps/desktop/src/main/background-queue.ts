/** A burst of saves gets one pass. Continuous changes still make progress. */
const QUIET_MS = 15_000;
const MAX_WAIT_MS = 90_000;
const MAX_PATHS = 4096;

type Batch = string[] | null; // null reconciles changes made during handover or overflow
interface Dependencies {
  monitor(change: (allowed: boolean) => void): () => void;
  run(batch: Batch, done: (success: boolean) => void): () => void;
}

export function backgroundQueue(deps: Dependencies) {
  const paths = new Set<string>();
  let reconcile = true;
  let allowed = false;
  let closed = false;
  let first: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  let unsubscribe: (() => void) | undefined;
  let cancel: (() => void) | undefined;
  let interrupted = false;
  let failures = 0;

  function queue(path: string) {
    if (reconcile) return;
    paths.add(path);
    if (paths.size > MAX_PATHS) {
      reconcile = true;
      paths.clear();
    }
  }

  function schedule() {
    if (closed || cancel || (unsubscribe && !allowed)) return;
    clearTimeout(timer);
    if (!reconcile && !paths.size) {
      unsubscribe?.();
      unsubscribe = undefined;
      allowed = false;
      return;
    }
    first ??= Date.now();
    const delay = Math.min(QUIET_MS, Math.max(0, first + MAX_WAIT_MS - Date.now()));
    timer = setTimeout(() => {
      if (!unsubscribe) unsubscribe = deps.monitor(power);
      else if (allowed) start();
    }, delay);
  }

  function power(next: boolean) {
    if (closed || allowed === next) return;
    allowed = next;
    if (!next && cancel) {
      interrupted = true;
      cancel();
    } else if (next && !cancel) start();
  }

  function start() {
    if (closed || !allowed || cancel || (!reconcile && !paths.size)) return;
    clearTimeout(timer);
    const batch = reconcile ? null : [...paths];
    first = undefined;
    reconcile = false;
    paths.clear();
    interrupted = false;
    cancel = deps.run(batch, (success) => {
      cancel = undefined;
      if (closed) return;
      if (!success || interrupted) {
        if (batch === null) reconcile = true;
        else for (const path of batch) queue(path);
        // Stop retrying a missing model or a broken index. A fresh change can try again.
        if (!interrupted && ++failures >= 2) {
          unsubscribe?.();
          unsubscribe = undefined;
          allowed = false;
          return;
        }
      } else failures = 0;
      schedule();
    });
  }

  return {
    ready: schedule,
    changed(path: string) {
      if (closed) return;
      queue(path);
      failures = 0;
      schedule();
    },
    close() {
      closed = true;
      clearTimeout(timer);
      unsubscribe?.();
      cancel?.();
    },
  };
}
