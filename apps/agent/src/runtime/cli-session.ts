import { createHash } from 'node:crypto';
import { z } from 'zod';
import { cliSessionRefSchema, decimalToMicros } from '@open-marketing/contracts';
import type { AssistantContext, CliLaunch, CliSession, ToolDescriptor } from '@open-marketing/contracts';
import type { nativeBrowserOptions } from './cli-browser.js';

/** Fresh launches carry a bounded transcript. The current turn and system instructions are never clipped. */
export function nativePrompt(required: { system: string; screen: string; drawing: string; userTurn: string; attachments: string; messages: AssistantContext['messages']; historyNote?: string; resume?: CliSession; maxBytes?: number }) {
 const { system, screen, userTurn, attachments, messages, resume } = required;
 const identity = { systemDigest: digest({ value: system }), screenDigest: digest({ value: screen }) };
 const instructions = system && identity.systemDigest !== resume?.systemDigest ? [system] : [];
 const screenUpdate = identity.screenDigest === resume?.screenDigest ? '' : screen || (resume ? '\n\nStudio screen context is no longer available for this turn.' : '');
 const current = 'user: ' + userTurn + screenUpdate + required.drawing + attachments;
 const budget = (required.maxBytes ?? Infinity) - Buffer.byteLength([...instructions, current].join('\n\n'));
 if (budget < 0) throw { code: 'unavailable', category: 'cli_failed' };
 const history = resume ? [] : recentHistory({ messages, budget }, { note: required.historyNote });
 return { ...identity, prompt: [...instructions, ...history, current].join('\n\n') };
}

/** Keep as many complete recent messages as fit the runtime's UTF-8 argv budget. */
function recentHistory({ messages, budget }: { messages: AssistantContext['messages']; budget: number }, { note }: { note?: string } = {}): string[] {
 const noteBytes = note ? Buffer.byteLength(note) + 2 : 0;
 const lead = note && noteBytes <= budget ? [note] : [];
 const history: string[] = [];
 let remaining = lead.length ? budget - noteBytes : budget;
 for (const message of messages.toReversed()) {
  const text = message.role + ': ' + message.text;
  remaining -= Buffer.byteLength(text) + 2;
  if (remaining < 0) break;
  history.push(text);
 }
 return [...lead, ...history.reverse()];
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

const usd = z.number().finite().min(0).max(Number.MAX_SAFE_INTEGER / 1e6).optional().catch(undefined);
const nativeUsageSchema = z.object({ type: z.literal('usage'),
 usage: z.object({ input_tokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(), output_tokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional() }).optional(),
 costUsd: usd, cumulativeCostUsd: usd, costSessionId: cliSessionRefSchema.optional().catch(undefined),
});
type NativeUsage = z.infer<typeof nativeUsageSchema>;

function micros(required: { usd?: number }): string | undefined {
 if (required.usd === undefined) return;
 const result = decimalToMicros({ value: String(required.usd), rounding: 'half_even' });
 if (result.ok) return result.value;
}

/** Jini reports run-local token snapshots, but some CLIs report dollars for the whole session. */
export function nativeUsage(required: { snapshot?: NativeUsage; sessionRef?: string; resume?: CliSession }) {
 const { snapshot, sessionRef, resume } = required;
 if (!snapshot) return {};
 const { input_tokens: inputTokens, output_tokens: outputTokens } = snapshot.usage ?? {};
 const cumulativeCostUsdMicros = sessionRef && sessionRef === snapshot.costSessionId ? micros({ usd: snapshot.cumulativeCostUsd }) : undefined;
 const costUsdMicros = micros({ usd: snapshot.costUsd }) ?? cumulativeTurnCost({ cumulativeCostUsdMicros, resume });
 return { cumulativeCostUsdMicros, usage: { ...(inputTokens === undefined ? {} : { inputTokens }),
  ...(outputTokens === undefined ? {} : { outputTokens }), ...(costUsdMicros === undefined ? {} : { costUsdMicros }) } };
}

function cumulativeTurnCost(required: { cumulativeCostUsdMicros?: string; resume?: CliSession }): string | undefined {
 const { cumulativeCostUsdMicros, resume } = required;
 if (!cumulativeCostUsdMicros || !resume) return cumulativeCostUsdMicros;
 if (!resume.cumulativeCostUsdMicros) return;
 const delta = BigInt(cumulativeCostUsdMicros) - BigInt(resume.cumulativeCostUsdMicros);
 // Jini's chat projection treats a lower snapshot as a new counter epoch.
 return delta < 0n ? cumulativeCostUsdMicros : String(delta);
}

/** Observe only the information needed for retry, billing and continuation. */
export function nativeAttemptEvidence() {
 let activity = false;
 let output = false;
 let sessionRef: string | undefined;
 let snapshot: NativeUsage | undefined;
 return {
  observeTool() { activity = true; },
  observeText(required: { text: string }) { activity ||= required.text.length > 0; output ||= required.text.trim().length > 0; },
  observeUsage(required: { payload: unknown }) {
   const next = nativeUsageSchema.safeParse(required.payload).data;
   if (next) snapshot = mergeNativeUsage({ previous: snapshot, next });
  },
  observeEnd(required: { payload: unknown }) { sessionRef = z.object({ sessionRef: cliSessionRefSchema }).safeParse(required.payload).data?.sessionRef; },
  read() { return { activity, output, sessionRef, snapshot }; },
 };
}

/** Later token snapshots can omit cost. Preserve only evidence from the same attempt/session. */
function mergeNativeUsage({ previous, next }: { previous?: NativeUsage; next: NativeUsage }): NativeUsage {
 if (!previous || (next.costSessionId && previous.costSessionId && previous.costSessionId !== next.costSessionId)) return next;
 const cost = next.costUsd !== undefined || next.cumulativeCostUsd !== undefined ? next : previous;
 return { ...next, usage: next.usage ?? previous.usage,
  costSessionId: cost.costSessionId, costUsd: cost.costUsd, cumulativeCostUsd: cost.cumulativeCostUsd };

}
