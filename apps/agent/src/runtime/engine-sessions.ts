/** Lets a chat keep one engine session while Open Marketing owns what the chat says.
 * JINI gap: the harness compares its own record with the host's history word for word. Each turn here also carries
 * the time and screen, and long chats send only their newest part, so that comparison would fail every time. This
 * keeps what the engine was sent beside a fingerprint of what the chat showed. A host-supplied "continues" answer replaces it. */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { deleteAgentHarnessSession } from '@jini-ai/agent-harness';
import { redactSecrets } from '@jini-ai/core/redaction';
import type { AssistantContext } from '@open-marketing/contracts';
import { z } from 'zod';

export type SessionFiles = Pick<typeof import('node:fs/promises'), 'access' | 'mkdir' | 'readFile' | 'readdir' | 'rm' | 'stat' | 'writeFile'>;
const historySchema = z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string() }));
type History = z.infer<typeof historySchema>;
/** `unsent` holds messages of turns that ended before the model was asked anything. `refused` marks a last turn the service refused for no passing reason. */
const recordSchema = z.object({ shown: z.array(z.string()), sent: historySchema, unsent: z.array(z.string()).default([]), refused: z.boolean().default(false) });
type Shown = Pick<AssistantContext, 'messages' | 'earlierOmitted'>;
type Chat = { directory: string; chatId: string };
type Owned = Chat & { fs: SessionFiles };

/** Chats with a stored session. An older one starts again from the saved chat, so losing it only costs a longer first request. */
const keptChats = 200;
/** A session also keeps old files and tool output. Past this size, with the new message, the chat starts again from its
 * saved messages, so it cannot outgrow the model broker's request limit or, in ordinary use, the model. */
const sessionMaxBytes = 1024 * 1024;
const recordSuffix = '.chat.json';

function chatDigest({ chatId }: Pick<Chat, 'chatId'>): string { return createHash('sha256').update(chatId).digest('hex'); }
function recordFile(chat: Chat): string { return join(chat.directory, chatDigest(chat) + recordSuffix); }

async function chatFiles({ fs, directory, chatId }: Owned): Promise<string[]> {
 const digest = chatDigest({ chatId });
 return (await fs.readdir(directory)).filter(name => name.startsWith(digest));
}

/** A chat deleted or a draft renamed since the folder was listed counts as not being there. */
function gone(error: NodeJS.ErrnoException): undefined {
 if (error.code !== 'ENOENT') throw error;
}

async function storedBytes(required: Owned): Promise<number> {
 const { fs, directory } = required;
 const names = await chatFiles(required);
 const sizes = await Promise.all(names.map(async name => (await fs.stat(join(directory, name)).catch(gone))?.size ?? 0));
 return sizes.reduce((total, size) => total + size, 0);
}

/** An edit or a regenerate changes the person's messages or how many there are. Replies are never edited alone. */
function fingerprint({ messages }: { messages: readonly { role: string; text: string }[] }): string[] {
 return messages.map(({ role, text }) => role === 'user' ? createHash('sha256').update(text).digest('hex') : role);
}

function continues({ shown, context }: { shown: string[]; context: Shown }): boolean {
 const now = fingerprint(context);
 if (!context.earlierOmitted && now.length !== shown.length) return false;
 return now.length > 0 && now.length <= shown.length && now.every((entry, index) => entry === shown[shown.length - now.length + index]);
}

async function readRecord(required: Owned) {
 try { return recordSchema.safeParse(JSON.parse(await required.fs.readFile(recordFile(required), 'utf8'))).data; }
 catch { /* Safe to ignore because a missing or damaged record only starts the session again from the saved chat. */ return undefined; }
}

/** The history to give the engine, and how to store this turn once it has ended, answered or not.
 * @example const chat = await openEngineChat({ fs, directory, chatId, context, note }); await chat.save({ ... });
 */
export async function openEngineChat(required: Owned & { context: Shown; note: string; turnBytes?: number }) {
 const { fs, directory, context, note, turnBytes = 0 } = required;
 await fs.mkdir(directory, { recursive: true, mode: 0o700 });
 const record = await readRecord(required);
 const resumed = record && continues({ shown: record.shown, context }) && await storedBytes(required) + turnBytes <= sessionMaxBytes ? record : undefined;
 if (!resumed) await deleteEngineChat(required);
 const seed: History = [...(note ? [{ role: 'user' as const, content: note }] : []), ...context.messages.map(({ role, text }) => ({ role, content: text }))];
 const history = resumed?.sent ?? seed;
 const shown = resumed?.shown ?? fingerprint(context);
 const unsent = resumed?.unsent ?? [];
 const file = recordFile(required);
 // An empty record until the turn is stored. If the chat is deleted meanwhile, the file is gone and nothing is written back.
 await fs.writeFile(file, '{}', { mode: 0o600 });
 const sessions = await Promise.all((await chatFiles(required)).filter(name => !name.endsWith(recordSuffix))
  .map(async name => ({ path: join(directory, name), text: await fs.readFile(join(directory, name), 'utf8').catch(gone) })));
 /** Put the session back as it was before the turn, to run the turn again. */
 async function restore(): Promise<void> { await Promise.all(sessions.map(({ path, text }) => text === undefined ? undefined : fs.writeFile(path, text, { mode: 0o600 }))); }
 const withUnsent = ({ prompt }: { prompt: string }) => [...unsent, prompt].join('\n\n');
 return { history, restore,
  /** The new message, after any earlier ones the model never got. */
  withUnsent,
  /** @param optional.asked False when the turn ended before the model was asked anything. Its message then goes along with the next one. */
  async save({ text, prompt, reply, exactSecrets }: { text: string; prompt: string; reply: string; exactSecrets: readonly string[] },
   { asked = true, refused = false }: { asked?: boolean; refused?: boolean } = {}): Promise<void> {
  if (!await fs.access(file).then(() => true, () => /* The chat was deleted during the turn, so its session must not be written back. */ false)) return;
  // Refused twice in a row, perhaps for what the session holds. The record stays empty, so the chat starts again from its saved messages.
  if (refused && resumed?.refused) return;
  if (!asked) await restore();
  const next = { refused, shown: [...shown, ...fingerprint({ messages: [{ role: 'user', text }, { role: 'assistant', text: '' }] })],
   ...(asked ? { sent: [...history, { role: 'user', content: withUnsent({ prompt }) }, { role: 'assistant', content: reply }], unsent: [] }
    : { sent: history, unsent: [...unsent, prompt] }) };
  await fs.writeFile(file, redactSecrets({ input: JSON.stringify(next) }, { policy: 'exact-only', exactSecrets }), { mode: 0o600 });
  await removeOldChats(required);
 } };
}

export async function deleteEngineChat(required: Owned): Promise<void> {
 await Promise.all([required.fs.rm(recordFile(required), { force: true }),
  deleteAgentHarnessSession({ sessionDirectory: required.directory, chatId: required.chatId })]);
}

/** Every file of a chat starts with the same digest. @complexity O(files) once per answered turn, at most a few hundred. */
async function removeOldChats({ fs, directory }: Owned): Promise<void> {
 const names = await fs.readdir(directory);
 const records = names.filter(name => name.endsWith(recordSuffix));
 if (records.length <= keptChats) return;
 const dated = await Promise.all(records.map(async name => ({ name, at: (await fs.stat(join(directory, name)).catch(gone))?.mtimeMs ?? 0 })));
 const old = new Set(dated.toSorted((a, b) => b.at - a.at).slice(keptChats).map(({ name }) => name.slice(0, -recordSuffix.length)));
 await Promise.all(names.filter(name => old.has(name.slice(0, 64))).map(name => fs.rm(join(directory, name), { force: true })));
}
