import { createHash } from 'node:crypto';
import { z } from 'zod';
import { cliSessionRefSchema } from '@open-marketing/contracts';
import type { AssistantContext, CliLaunch, CliSession, ReportedUsage, ToolDescriptor } from '@open-marketing/contracts';
import type { nativeBrowserOptions } from './cli-browser.js';
import { toolStepLimitReason } from './reply-limit.js';

/** Fresh launches carry a bounded transcript. The current turn and system instructions are never clipped. */
export function nativePrompt(required: { system: string; screen: string; drawing: string; userTurn: string; attachments: string; messages: AssistantContext['messages']; historyNote?: string; resume?: CliSession; maxBytes?: number }) {
 const { system, screen, userTurn, attachments, messages, resume } = required;
 const identity = { systemDigest: digest({ value: system }), screenDigest: digest({ value: screen }) };
 const instructions = system && identity.systemDigest !== resume?.systemDigest ? [system] : [];
 const screenUpdate = identity.screenDigest === resume?.screenDigest ? '' : screen || (resume ? '\n\nStudio screen context is no longer available for this turn.' : '');
 const current = 'user: ' + userTurn + screenUpdate + required.drawing + attachments;
 const budget = (required.maxBytes ?? Infinity) - Buffer.byteLength([...instructions, current].join('\n\n'));
 if (budget < 0) throw { code: 'unavailable', category: 'cli_failed',
  detail: 'This message and its context are too large for the selected runtime. Shorten the message, remove attachments, or choose another runtime.' };
 const history = resume ? [] : recentHistory({ messages, budget }, { note: required.historyNote });
 return { ...identity, prompt: [...instructions, ...history, current].join('\n\n') };
}

const omittedHistory = 'Some earlier messages were left out to fit the size limit.';
const shortenedMessage = '\n[... part of this message was left out ...]\n';

function historyCost({ text }: { text: string }): number {
 return Buffer.byteLength(text) + 2;
}

/** Reserve space for the omission note before refitting the newest contiguous messages. */
function recentHistory({ messages, budget }: { messages: AssistantContext['messages']; budget: number }, { note }: { note?: string } = {}): string[] {
 const newestFirst = messages.map(message => message.role + ': ' + message.text).reverse();
 const originalNoteCost = note ? historyCost({ text: note }) : 0;
 const transcriptCost = newestFirst.reduce((total, text) => total + historyCost({ text }), 0);
 if (transcriptCost + originalNoteCost <= budget) return [...(note ? [note] : []), ...newestFirst.reverse()];
 const noteCost = historyCost({ text: omittedHistory });
 if (noteCost + 16 > budget) return fitHistory({ newestFirst, budget });
 return [omittedHistory, ...fitHistory({ newestFirst, budget: budget - noteCost })];
}

function fitHistory({ newestFirst, budget }: { newestFirst: string[]; budget: number }): string[] {
 const history: string[] = [];
 let remaining = budget;
 for (const text of newestFirst) {
  const cost = historyCost({ text });
  if (cost > remaining) {
   if (!history.length && remaining > 2) history.push(shortenHistory({ text, maxBytes: remaining - 2 }));
   break;
  }
  history.push(text);
  remaining -= cost;
 }
 return history.reverse();
}

/** Preserve the start and end, cutting at UTF-8 character boundaries. */
function shortenHistory({ text, maxBytes }: { text: string; maxBytes: number }): string {
 const bytes = Buffer.from(text);
 const spare = maxBytes - Buffer.byteLength(shortenedMessage);
 if (spare < 16) return utf8Head({ bytes, end: maxBytes });
 let start = bytes.length - Math.floor(spare / 2);
 while ((bytes[start] & 0xc0) === 0x80) start++;
 return utf8Head({ bytes, end: Math.ceil(spare / 2) }) + shortenedMessage + bytes.toString('utf8', start);
}

function utf8Head({ bytes, end }: { bytes: Buffer; end: number }): string {
 while ((bytes[end] & 0xc0) === 0x80) end--;
 return bytes.toString('utf8', 0, end);
}

function digest(required: { value: string }): string {
 return createHash('sha256').update(required.value).digest('hex');
}

/** Bind the exact model and tool exposure, not the ephemeral bridge or conversational context. */
export function nativeSessionKey(required: { context: AssistantContext; launch: CliLaunch; browser: ReturnType<typeof nativeBrowserOptions>;
 conversationId: string; excludedPlugins: readonly string[]; tools: readonly ToolDescriptor[] }): string {
 const { launch, browser, conversationId, context, excludedPlugins, tools } = required;
 const { provider, runtimeId, model, effort } = context.settings;
 const policy = [launch.permissionMode, launch.nativeToolAccess, launch.cliParity, launch.nativeCapabilities, launch.settingSources, browser];
 return digest({ value: JSON.stringify([conversationId, provider, runtimeId, model, effort === 'default' ? undefined : effort,
  policy, [...excludedPlugins].sort(), tools.toSorted((a, b) => a.name.localeCompare(b.name))]) });
}

const tokenCount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional();
/** Each CLI parser spells the cache and reasoning counts its own way. */
const nativeUsageSchema = z.object({ type: z.literal('usage'),
 usage: z.object({ input_tokens: tokenCount, output_tokens: tokenCount,
  cache_read_input_tokens: tokenCount, cached_read_tokens: tokenCount,
  cache_creation_input_tokens: tokenCount, cached_write_tokens: tokenCount,
  thought_tokens: tokenCount, reasoning_tokens: tokenCount }).optional() });
type NativeUsage = z.infer<typeof nativeUsageSchema>;

/** Claude counts cached input apart from `input_tokens`. The direct model path and Codex count it inside, and
 * that is the one meaning recorded. */
const cacheCountedApart: ReadonlySet<string> = new Set(['claude']);
function allInput({ input, cached }: { input: number | undefined; cached: (number | undefined)[] }) {
 return input === undefined ? undefined : cached.reduce<number>((total, count) => total + (count ?? 0), input);
}

/** Jini reports run-local token snapshots; a count the CLI never reported stays absent. */
export function nativeUsage(required: { runtimeId: string; snapshot?: NativeUsage }) {
 const { snapshot, runtimeId } = required;
 if (!snapshot) return;
 const usage = snapshot.usage ?? {};
 const cacheReadTokens = usage.cache_read_input_tokens ?? usage.cached_read_tokens;
 const cacheWriteTokens = usage.cache_creation_input_tokens ?? usage.cached_write_tokens;
 const inputTokens = cacheCountedApart.has(runtimeId)
  ? allInput({ input: usage.input_tokens, cached: [cacheReadTokens, cacheWriteTokens] }) : usage.input_tokens;
 return reportedCounts({ counts: { inputTokens, outputTokens: usage.output_tokens, cacheReadTokens, cacheWriteTokens,
  reasoningTokens: usage.thought_tokens ?? usage.reasoning_tokens } });
}

function reportedCounts({ counts }: { counts: ReportedUsage }): ReportedUsage {
 return Object.fromEntries(Object.entries(counts).filter(([, value]) => value !== undefined));
}

/** Observe only the information needed for retry, usage and continuation. */
export function nativeAttemptEvidence() {
 let activity = false;
 let output = false;
 let sessionRef: string | undefined;
 let capped = false;
 let snapshot: NativeUsage | undefined;
 return {
  observeTool() { activity = true; },
  observeText(required: { text: string }) { activity ||= required.text.length > 0; output ||= required.text.trim().length > 0; },
  observeUsage(required: { payload: unknown }) {
   const next = nativeUsageSchema.safeParse(required.payload).data;
   if (next) snapshot = { ...next, usage: next.usage ?? snapshot?.usage };
  },
  observeEnd(required: { payload: unknown }) {
   const end = z.object({ sessionRef: cliSessionRefSchema.optional(), reason: z.string().optional() }).safeParse(required.payload).data;
   sessionRef = end?.sessionRef;
   capped = end?.reason === toolStepLimitReason;
  },
  read() { return { activity, output, sessionRef, snapshot, capped }; },
 };
}
