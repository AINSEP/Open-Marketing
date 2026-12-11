import type { ReactNode } from "react";
import type { AllowanceView } from "./WorkspaceCanvas.hooks.js";

/** Pairs each ledger allowance with the action button the host supplies for it, if any. */
export function allowanceEntries({ items, actions }: { items: readonly AllowanceView[]; actions: Readonly<Record<string, ReactNode>> }): { item: AllowanceView; action: ReactNode }[] {
  return items.map(item => ({ item, action: actions[item.id] }));
}

/** True when the ledger already has its own Paid-sending allowance card. */
export function hasPaidSending({ ledger }: { ledger: readonly { readonly id: string }[] }): boolean {
  return ledger.some(item => item.id === 'paid-sending');
}
