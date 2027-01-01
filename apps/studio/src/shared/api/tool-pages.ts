/** A tool may stop at its byte budget before filling the requested number of visible rows. */
interface ToolRead<T> {
  count: number; signal?: AbortSignal; matches?(input: { row: T }): boolean;
  read(page: { cursor?: string }): Promise<{ items: T[]; cursor?: string | null } | null>;
}

export async function readToolRows<T>(input: ToolRead<T>): Promise<T[] | null> {
  const page = await readToolPage(input);
  return page ? page.items.slice(0, input.count) : null;
}

export interface ToolPage<T> {
  items: T[];
  cursor?: string | null;
  seen: ReadonlySet<string>;
}

/** Keep the complete last batch because its cursor advances past every row in it. */
export async function readToolPage<T>(input: ToolRead<T>, previous?: ToolPage<T>): Promise<ToolPage<T> | null> {
  if (previous && !previous.cursor) return previous;
  return collectRows(input, previous);
}

async function collectRows<T>(input: ToolRead<T>, previous?: ToolPage<T>): Promise<ToolPage<T> | null> {
  const rows: T[] = [];
  const seen = new Set(previous?.seen);
  const matches = input.matches;
  let cursor = previous?.cursor;
  while (rows.length < input.count) {
    if (input.signal?.aborted) return null;
    const result = await input.read(pageAfter({ cursor }));
    if (!result) return null;
    rows.push(...result.items.filter(row => matches?.({ row }) ?? true));
    cursor = result.cursor;
    if (!cursor) break;
    if (seen.has(cursor)) return null;
    seen.add(cursor);
  }
  return { items: appendRows({ previous, rows }), cursor, seen };
}

function pageAfter({ cursor }: { cursor?: string | null }): { cursor?: string } {
  return cursor ? { cursor } : {};
}

function appendRows<T>({ previous, rows }: { previous?: ToolPage<T>; rows: T[] }) {
  return previous ? [...previous.items, ...rows] : rows;
}
