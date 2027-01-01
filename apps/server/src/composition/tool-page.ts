import { pageFromOverfetch } from '@jini-ai/core/list-page';
import { toolOutputMaxBytes } from '../om-tool-schema.js';

const bytes = ({ value }: { value: object }) => Buffer.byteLength(JSON.stringify(value));

/** Count the public representation, including any parallel table rows, and retain the tool's cursor format. */
export function toolPage<T extends object>(input: {
    rows: T[]; limit: number; cursorOf(input: { row: T }): string; more?: boolean;
    table?: { columns: string[]; project(input: { row: T }): object };
}) {
    const { rows, limit, cursorOf, table } = input;
    const overhead = bytes({ value: { items: [], cursor: null, ...(table && { columns: table.columns, rows: [] }) } });
    const cursorBytes = Math.max(0, ...rows.map(row => Buffer.byteLength(JSON.stringify(cursorOf({ row })))));
    const { items, nextCursor } = pageFromOverfetch({ rows, limit, positionOf: row => [cursorOf({ row })] }, {
        maxBytes: toolOutputMaxBytes - overhead - cursorBytes,
        measureRow: row => bytes({ value: row }) + 1 + (table ? bytes({ value: table.project({ row }) }) + 1 : 0),
    });
    const last = items.at(-1);
    return { items: [...items], cursor: last && (nextCursor || input.more) ? cursorOf({ row: last }) : null };
}
