import type { RevisionedStore } from '@jini-ai/office/storage';
import type { ClockPort } from '@open-marketing/contracts';

const systemClock: ClockPort = { now: () => Date.now() };

/** Jini's row store keeps no timestamps, so each saved row records when it last changed. The file lists date rows with it.
 * Rows saved before this have no date until their next change. */
export function datedStore<Row extends { updatedAt?: number }, Ref>({ store }: { store: RevisionedStore<Row, Ref> },
    { clock = systemClock }: { clock?: ClockPort } = {}): RevisionedStore<Row, Ref> {
    const dated = ({ row }: { row: Row }) => ({ ...row, updatedAt: clock.now({}) });
    return { ...store, transact: work => store.transact(tx => work({ ...tx,
        create: (ref, row) => tx.create(ref, dated({ row })),
        compareAndSwap: (ref, expected, row) => tx.compareAndSwap(ref, expected, dated({ row })),
    })) };
}
