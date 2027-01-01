/** Several parts of a page ask for the same list as it opens. They share one request while it is on its way. */
import type { Outcome } from '@open-marketing/contracts';

interface SharedRead { readonly controller: AbortController; readonly result: Promise<Outcome<unknown>>; readers: number }

/** Nothing is kept after the answer arrives. `clear` makes later callers ask again, for when something changed
 * while a request was on its way. The request is cancelled once every caller has left.
 * @example const reads = createSharedReads({ abort: runtime.abort });
 * @complexity O(1) per call; one entry per request in flight.
 */
export function createSharedReads({ abort }: { abort: () => AbortController }) {
  const pending = new Map<string, SharedRead>();
  const forget = ({ key, read }: { key: string; read: SharedRead }): void => { if (pending.get(key) === read) pending.delete(key); };
  function begin<T>({ key, run }: { key: string; run: (input: { signal: AbortSignal }) => Promise<Outcome<T>> }): SharedRead {
    const controller = abort();
    const read: SharedRead = { controller, readers: 0, result: run({ signal: controller.signal }) };
    pending.set(key, read);
    const done = (): void => forget({ key, read });
    void read.result.then(done, done); // Readers receive the original promise and this only evicts the entry.
    return read;
  }
  return {
    clear(): void { pending.clear(); },
    /** One key must always mean one kind of answer: use the full request address. */
    read<T>({ key, signal, run }: { key: string; signal?: AbortSignal; run: (input: { signal?: AbortSignal }) => Promise<Outcome<T>> }): Promise<Outcome<T>> {
      if (signal?.aborted) return run({ signal });
      const read = pending.get(key) ?? begin({ key, run });
      read.readers++;
      const result = read.result as Promise<Outcome<T>>;
      if (!signal) return result;
      return new Promise((resolve, reject) => {
        const leave = (): void => {
          if (--read.readers === 0) { forget({ key, read }); read.controller.abort(); }
          resolve({ ok: false, error: { code: 'cancelled', message: 'Request cancelled', retryable: false } });
        };
        const settled = (): void => signal.removeEventListener('abort', leave);
        signal.addEventListener('abort', leave, { once: true });
        result.then(value => { settled(); resolve(value); }, (error: unknown) => { settled(); reject(error); });
      });
    },
  };
}
export type SharedReads = ReturnType<typeof createSharedReads>;
