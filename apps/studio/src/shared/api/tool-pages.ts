/** A tool may stop at its byte budget before filling the requested number of visible rows. */
export async function readToolRows<T>(input: {
  count: number; signal?: AbortSignal; matches?(input: { row: T }): boolean;
  read(page: { cursor?: string }): Promise<{ items: T[]; cursor?: string | null } | null>;
}): Promise<T[] | null> {
  const rows: T[] = [];
  const seen = new Set<string>();
  const matches = input.matches ?? (() => true);
  let page: { cursor?: string } = {};
  while (rows.length < input.count) {
    if (input.signal?.aborted) return null;
    const result = await input.read(page);
    if (!result) return null;
    rows.push(...result.items.filter(row => matches({ row })));
    if (!result.cursor) break;
    if (seen.has(result.cursor)) return null;
    seen.add(result.cursor);
    page = { cursor: result.cursor };
  }
  return rows.slice(0, input.count);
}
