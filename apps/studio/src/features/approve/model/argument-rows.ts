import { moneySchema } from '@open-marketing/contracts';

export interface ArgumentRow { readonly key: string; readonly label: string; readonly value: unknown }

/** "om_office_deck_delete" and "assetId" become "Office deck delete" and "Asset id". */
export function argumentLabel({ name }: { name: string }): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
}

export function asRecord({ value }: { value: unknown }): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function itemEntries({ items }: { items: readonly unknown[] }) {
  return items.map((value, index) => ({ value, index }));
}

export function rowsOf({ record }: { record: Record<string, unknown> }): ArgumentRow[] {
  return Object.entries(record).map(([key, value]) => ({ key, label: argumentLabel({ name: key }), value }));
}

/** Every argument except the tool name: its inputs first, then whatever else the server froze with them.
 * A review sentence already shown above the list is not repeated.
 */
export function argumentRows({ args }: { args: Record<string, unknown> }, { shown }: { shown?: string } = {}): ArgumentRow[] {
  const { tool: _tool, input, review, ...rest } = args;
  const repeated = typeof review === 'string' && Boolean(shown?.includes(review.trim()));
  const inputs = rowsOf({ record: asRecord({ value: input }) ?? (input === undefined ? {} : { input }) });
  const others = rowsOf({ record: { ...rest, ...(review !== undefined && !repeated && { review }) } });
  return [...inputs, ...others.map(row => ({ ...row, key: 'extra-' + row.key }))];
}

/** Only an exact amount-and-currency pair is shown as money, so no field is ever folded away. */
export function moneyValue({ value }: { value: unknown }) {
  const record = asRecord({ value });
  if (!record || Object.keys(record).length !== 2) return undefined;
  return moneySchema.safeParse(record).data;
}
