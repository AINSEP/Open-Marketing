/** The drawn-screen boundary: the reply fence, the chat transport, the stored choice and screen actions. */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { AgentEvent, ChatTransport, RunHandlers } from '@jini-ai/chat';
import { fittingRunBody } from '../src/shared/api/http.js';
import { drawnScreensKey, readDrawnScreens, saveDrawnScreens, screenSlotName, screenTransport, type ScreenEngine } from '../src/features/screen-engines/index.js';
import { createScreenEngineRegistry } from '../src/features/screen-engines/registry.js';
import { runScreenAction } from '../src/features/screen-engines/actions.js';
import { screenMessage } from '../src/features/screen-engines/replies.js';
import { createReplySplitter, screenFence, splitReply } from '../src/features/screen-engines/reply.js';
import { foldScreen } from '../src/features/screen-engines/events.js';

const fence = screenFence({ id: 'openui', version: '1' });
const reply = 'Here it is.\n' + fence + '\nroot = Col([t])\nt = Title("Hi")\n```\nAnything else?';

function joined({ pieces }: { pieces: ReturnType<typeof splitReply> }) {
  const read = { text: '', source: '', kinds: [] as string[] };
  for (const piece of pieces) {
    if (piece.kind === 'text') read.text += piece.text;
    if (piece.kind === 'source') read.source += piece.text;
    if (piece.kind === 'open' || piece.kind === 'close') read.kinds.push(piece.kind);
  }
  return read;
}

describe('reply fence', () => {
  it('separates the words from the screen', () => {
    expect(joined({ pieces: splitReply({ text: reply }) })).toEqual({ text: 'Here it is.\nAnything else?',
      source: 'root = Col([t])\nt = Title("Hi")\n', kinds: ['open', 'close'] });
  });

  it.each([1, 2, 3, 7])('reads the same when the reply arrives %i characters at a time', size => {
    const splitter = createReplySplitter();
    const pieces = reply.match(new RegExp('[\\s\\S]{1,' + size + '}', 'g'))!.flatMap(text => splitter.push({ text }));
    expect(joined({ pieces: [...pieces, ...splitter.end()] })).toEqual(joined({ pieces: splitReply({ text: reply }) }));
  });

  it('leaves ordinary code fences and inline code alone', () => {
    const text = '`a`\n```js\nrun()\n```\n```om-screenshot\nx\n```';
    expect(joined({ pieces: splitReply({ text }) })).toEqual({ text, source: '', kinds: [] });
  });

  it('has the closing fence of a code block out before the reply ends', () => {
    const text = '```text\nkeep\n```';
    const pieces = createReplySplitter().push({ text });
    expect(joined({ pieces })).toEqual({ text, source: '', kinds: [] });
  });

  it('shows a screen fence quoted inside a code block as text, and draws one after it', () => {
    const quoted = '````md\n' + fence + '\nroot = Col([])\n```\n````\n';
    expect(joined({ pieces: splitReply({ text: quoted }) })).toEqual({ text: quoted, source: '', kinds: [] });
    expect(joined({ pieces: splitReply({ text: quoted + reply }) }).kinds).toEqual(['open', 'close']);
  });

  it('reports a screen that never closed', () => {
    expect(joined({ pieces: splitReply({ text: fence + '\nroot = Col([' }) }).kinds).toEqual(['open']);
  });
});

const engine: ScreenEngine = { id: 'openui', version: '1', instructions: 'Draw.', Screen: () => null };

function transportRun({ chosen, chunks }: { chosen: ScreenEngine | null; chunks: string[] }) {
  const seen: AgentEvent[] = [];
  const done: AgentEvent[][] = [];
  const inputs: Parameters<ChatTransport['startRun']>[0][] = [];
  const inner = { startRun: async (input: Parameters<ChatTransport['startRun']>[0], handlers: RunHandlers) => {
    inputs.push(input);
    for (const text of chunks) handlers.onEvent({ kind: 'text', text });
    handlers.onDone(chunks.map(text => ({ kind: 'text' as const, text })));
    return { runId: 'run' };
  } } as unknown as ChatTransport;
  const transport = screenTransport({ transport: inner, engine: async () => chosen });
  const handlers: RunHandlers = { onEvent: event => { seen.push(event); }, onDone: events => { done.push(events); }, onError: vi.fn() };
  return { seen, done, inputs, run: () => transport.startRun({ history: [], context: { replyLength: 'short' } } as never, handlers) };
}

describe('chat transport', () => {
  it('adds the engine instructions only when an engine is chosen', async () => {
    const on = transportRun({ chosen: engine, chunks: [] });
    await on.run();
    expect(on.inputs[0]!.context).toEqual({ replyLength: 'short', screenEngine: { id: 'openui', version: '1', instructions: 'Draw.' } });
    const off = transportRun({ chosen: null, chunks: [] });
    await off.run();
    expect(off.inputs[0]!.context).toEqual({ replyLength: 'short' });
  });

  it('streams a screen into its own slot and keeps the words as text', async () => {
    const run = transportRun({ chosen: engine, chunks: reply.match(/[\s\S]{1,5}/g)! });
    await run.run();
    const text = run.seen.flatMap(event => event.kind === 'text' ? [event.text] : []).join('');
    expect(text).toBe('Here it is.\nAnything else?');
    expect(run.seen.some(event => event.kind === 'ext' && event.name === screenSlotName)).toBe(true);
    expect(run.done[0]!.filter(event => event.kind === 'text')).toHaveLength(2);
  });

  it('keeps every piece of a screen when the reply repeats one', async () => {
    const chunks = [fence + '\nb = Button(', ' "', 'Go', '",', ' "', 'sm', '")\n', '```'];
    const run = transportRun({ chosen: engine, chunks });
    await run.run();
    const screen = run.seen.flatMap(event => event.kind === 'ext' ? [event] : []);
    // Jini merges a reply's events and drops exact copies, so no two may be equal.
    expect(new Set(screen.map(event => JSON.stringify(event))).size).toBe(screen.length);
    const source = 'b = Button( "Go", "sm")\n';
    expect(foldScreen({ events: screen.map(event => event.data) }).source).toBe(source);
    const replayed = run.done[0]!.flatMap(event => event.kind === 'ext' ? [event.data] : []);
    expect(foldScreen({ events: [...screen.map(event => event.data), ...replayed] }).source).toBe(source);
  });

  it('passes an ordinary reply through', async () => {
    const run = transportRun({ chosen: null, chunks: ['Hello ', 'there.'] });
    await run.run();
    expect(run.seen).toEqual([{ kind: 'text', text: 'Hello ' }, { kind: 'text', text: 'there.' }]);
  });

  it('starts an ordinary run without waiting for the screen code', async () => {
    vi.resetModules();
    vi.doMock('../src/features/screen-engines/runtime.js', () => new Promise(() => {}));
    try {
      const unloaded = await import('../src/features/screen-engines/transport.js');
      const startRun = vi.fn(async () => ({ runId: 'run' }));
      const transport = unloaded.screenTransport({ transport: { startRun } as unknown as ChatTransport, engine: async () => null });
      void transport.startRun({ history: [] } as never, {} as never);
      await vi.waitFor(() => expect(startRun).toHaveBeenCalledTimes(1));
    } finally { vi.doUnmock('../src/features/screen-engines/runtime.js'); vi.resetModules(); }
  });

  it('moves a saved screen out of a reply, and returns other messages unchanged', () => {
    const plain = { id: 'a', role: 'assistant' as const, content: 'Hello' };
    expect(screenMessage({ message: plain })).toBe(plain);
    const user = { id: 'u', role: 'user' as const, content: reply };
    expect(screenMessage({ message: user })).toBe(user);
    const saved = screenMessage({ message: { id: 'b', role: 'assistant' as const, content: reply } });
    expect(saved.content).toBe('Here it is.\nAnything else?');
    expect(saved.events?.map(event => event.kind)).toContain('ext');
  });
});

describe('run request size', () => {
  const screenEngine = { id: 'openui', version: '1', instructions: 'x'.repeat(40_000) };

  it('keeps the instructions for an ordinary message and drops them when the server would refuse the body', () => {
    expect(fittingRunBody({ request: { prompt: 'Show results', screenEngine } }).screenEngine).toBe(screenEngine);
    const long = 'y'.repeat(60_000);
    expect(fittingRunBody({ request: { prompt: long, typed: long, screenEngine } })).toEqual({ prompt: long, typed: long });
  });
});

describe('stored choice', () => {
  it('is off until the person turns it on', () => {
    const values = new Map<string, string>();
    const storage = { getItem: vi.fn((key: string) => values.get(key) ?? null), setItem: vi.fn((key: string, value: string) => { values.set(key, value); }) };
    expect(readDrawnScreens({ storage })).toBe(false);
    saveDrawnScreens({ storage, on: true });
    expect(values.get(drawnScreensKey)).toBe('on');
    expect(readDrawnScreens({ storage })).toBe(true);
    expect(readDrawnScreens({})).toBe(false);
  });
});

describe('actions', () => {
  const ports = () => ({ send: vi.fn(), openLink: vi.fn() });

  it('sends a message, with form values, as ordinary chat text', () => {
    const target = ports();
    runScreenAction({ action: { type: 'send_to_assistant', message: 'Help me pick', values: { size: 'M' } }, ports: target });
    expect(target.send).toHaveBeenCalledWith({ text: 'Help me pick\n\n{"size":"M"}' });
  });

  it('opens only web links', () => {
    const target = ports();
    for (const url of ['javascript:alert(1)', 'data:text/html,x', '/api/runs', 'file:///etc/passwd']) runScreenAction({ action: { type: 'open_link', url }, ports: target });
    expect(target.openLink).not.toHaveBeenCalled();
    runScreenAction({ action: { type: 'open_link', url: 'https://example.com/a' }, ports: target });
    expect(target.openLink).toHaveBeenCalledWith({ url: 'https://example.com/a' });
  });
});

describe('engines', () => {
  it('finds only the exact saved engine version and loads it once', async () => {
    const load = vi.fn(async () => engine);
    const engines = createScreenEngineRegistry({ entries: [{ id: 'openui', version: '1', load }] });
    expect(engines.find({ id: 'openui', version: '2' })).toBeNull();
    expect(engines.find({ id: 'other', version: '1' })).toBeNull();
    expect(load).not.toHaveBeenCalled();
    await engines.current.load();
    await engines.find({ id: 'openui', version: '1' })!.load();
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('the drawing library stays behind the engine', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const matching = ({ pattern }: { pattern: string }) => execFileSync('grep', ['-rlE', pattern, 'src'], { cwd: root, encoding: 'utf8' }).trim().split('\n');

  it('is imported only by the Open UI implementation', () => {
    expect(matching({ pattern: "(from |import\\()'@openuidev/" }).filter(file => !file.startsWith('src/features/screen-engines/openui/'))).toEqual([]);
  });

  it('cannot load the published devtools widget, which fetches code from a CDN', async () => {
    const { OpenUIDevtools } = await import('../../../development/stubs/openuidev-devtools/index.js');
    expect(OpenUIDevtools()).toBeNull();
    const workspace = execFileSync('cat', ['../../pnpm-workspace.yaml'], { cwd: root, encoding: 'utf8' });
    expect(workspace).toContain("'@openuidev/devtools': 'link:./development/stubs/openuidev-devtools'");
    expect(workspace.split('onlyBuiltDependencies:')[1]!.split('\n\n')[0]).not.toContain('openuidev');
  });
});
