import { parseAgentToRendererMessage } from '@jini-ai/protocol/a2ui';

const layout = new Set(['Column', 'Row', 'Text']);
type Shape = 'pie' | 'funnel' | 'wide';
type Part = { component: string; spec?: unknown };

/**
 * What a drawn surface is, for Playground placement. A lone pie or funnel reads well beside another
 * chart; charts with axes, tables, card sets, text and mixed surfaces want the whole row.
 */
export function surfaceShape({ messages }: { messages: readonly unknown[] }): Shape {
  const drawn = messages.flatMap(message => componentsOf({ message })).filter(part => !layout.has(part.component));
  return drawn.length === 1 ? shapeOf({ part: drawn[0]! }) : 'wide';
}

function componentsOf({ message }: { message: unknown }): readonly Part[] {
  const parsed = parseAgentToRendererMessage({ raw: message });
  return parsed.ok && 'updateComponents' in parsed.message ? parsed.message.updateComponents.components : [];
}

/** The neutral chart names its kind in the spec; provider entries name it in the component ID. */
function shapeOf({ part }: { part: Part }): Shape {
  const kind = (part.spec as { kind?: unknown } | undefined)?.kind ?? /\.(pie|funnel)-chart$/.exec(part.component)?.[1];
  return kind === 'pie' || kind === 'funnel' ? kind : 'wide';
}
