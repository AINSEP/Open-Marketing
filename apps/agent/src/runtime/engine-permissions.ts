/** Loaded by the engine in its own process, where the person's settings are already read.
 * Shell commands and file edits ask, so the app can show a card before a delete. What the person denied stays denied.
 * The engine calls everything a plugin file exports, so this file has the one export.
 * JINI gap: the harness sets permissions for the main agent only. An option for every agent replaces this. */
type Action = 'allow' | 'ask' | 'deny';
type Rules = Record<string, Action | Record<string, Action>>;
type Settings = { permission?: Action | Rules };

const guarded = ['bash', 'edit'];

/** In the engine's settings `*` stands for any text and `?` for one character. */
function covers({ pattern, name }: { pattern: string; name: string }): boolean {
 return new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.') + '$').test(name);
}

/** The person's rules for one tool in their order, because the last match counts. Everything they did not deny asks. */
function askUnlessDenied({ rules, name }: { rules: Rules; name: string }): Record<string, Action> {
 const result = new Map<string, Action>([['*', 'ask']]);
 const own = Object.entries(rules).filter(([pattern]) => covers({ pattern, name }))
  .flatMap(([, value]) => Object.entries(typeof value === 'string' ? { '*': value } : value));
 for (const [pattern, action] of own) { result.delete(pattern); result.set(pattern, action === 'deny' ? 'deny' : 'ask'); }
 return Object.fromEntries(result);
}

export default async function enginePermissions() {
 return { async config(settings: Settings): Promise<void> {
  const { permission = {} } = settings;
  const rules: Rules = typeof permission === 'string' ? { '*': permission } : permission;
  const others = Object.entries(rules).filter(([pattern]) => !guarded.includes(pattern));
  settings.permission = Object.fromEntries([...others, ...guarded.map(name => [name, askUnlessDenied({ rules, name })] as const)]);
 } };
}
