import { useEffect, useEffectEvent, useRef } from 'react';

type Check = (current: () => boolean, visible: () => boolean) => Promise<void | 'resume' | 'retry'>;

// Visibility pauses the timer. A scope change invalidates even a request already in flight.
// With no interval, run once per scope and resume interrupted batches on the next visit.
export function useFiscalPoll(active: boolean, scope: unknown, interval: number, check: Check) {
  const run = useEffectEvent(check);
  const setVisible = useRef<(visible: boolean) => void>(() => {});

  useEffect(() => {
    let current = true, visible = false, running = false, due = 0;
    let timer: ReturnType<typeof setTimeout>;

    function schedule() {
      clearTimeout(timer);
      if (!current || !visible || running || due === Infinity) return;
      if (due > Date.now()) timer = setTimeout(schedule, due - Date.now());
      else void refresh();
    }

    async function refresh() {
      running = true;
      due = interval ? Date.now() + interval : Infinity;
      try {
        const result = await run(() => current, () => visible);
        if (result === 'resume') due = 0;
        // Count the minute from the failure, even when the request itself timed out.
        if (result === 'retry') due = Date.now() + 60_000;
      } finally {
        running = false;
        schedule();
      }
    }

    setVisible.current = value => {
      visible = value;
      schedule();
    };
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [scope, interval]);

  useEffect(() => {
    setVisible.current(active);
  }, [active, scope, interval]);
}

// Limit individual reads, never emission requests. A late result cannot update the screen.
export async function fiscalRead<T>(request: PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('fiscal_read_timeout')), 60_000);
  });
  try {
    return await Promise.race([request, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
