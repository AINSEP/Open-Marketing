import type { Outcome } from "@open-marketing/contracts";
import { failure } from "./schemas.js";

export type TagEvent = { leadId: string; tag: string; present: boolean; revision: number; changeId: string; undoes: string | null };
type Target = { leadId: string; current?: TagEvent; enabled: boolean; tagCount: number };

/** Plan the whole change before writing. No-op members are not part of an undo receipt. */
export function planTagChange(input: { tag: string; changeId: string; present: boolean; targets: Target[] }): Outcome<TagEvent[]> {
  if (input.targets.some(target => !target.enabled)) return failure({ code: "unavailable" });
  const changes = input.targets.filter(target => (target.current?.present ?? false) !== input.present);
  if (input.present && changes.some(target => target.tagCount >= 32)) return failure({ code: "limit_exceeded" });
  return { ok: true, value: changes.map(target => ({ leadId: target.leadId, tag: input.tag, present: input.present,
    revision: (target.current?.revision ?? 0) + 1, changeId: input.changeId, undoes: null })) };
}

/** A later edit on any member of the exact change blocks the whole undo. */
export function planTagUndo(input: { original: TagEvent[]; targets: Target[]; changeId: string }): Outcome<TagEvent[]> {
  if (!input.original.length || input.original.some(event => event.undoes !== null)) return failure({ code: "unavailable" });
  const conflict = input.original.some((event, index) => {
    const target = input.targets[index];
    return !target.enabled || target.current?.changeId !== event.changeId || (!event.present && target.tagCount >= 32);
  });
  if (conflict) return failure({ code: "conflict" });
  return { ok: true, value: input.original.map(event => ({ ...event, present: !event.present, revision: event.revision + 1,
    changeId: input.changeId, undoes: event.changeId })) };
}
