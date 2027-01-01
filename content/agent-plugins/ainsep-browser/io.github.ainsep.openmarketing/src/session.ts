import { z } from "zod";
import { attachInSidebar } from "./actions.js";
import { defaultFederationMessages } from "@jini-ai/mcp/federation";
import type { McpClientInfo, McpSessionPort, McpStdioChannel, RemoteToolResult } from "@jini-ai/mcp/federation";
import { connectMcpStdioSession } from "@jini-ai/mcp/federation/stdio";
import type { CallOptions } from "@open-marketing/contracts";

/** Host-owned process seam: spawn `command args` and return its newline JSON-RPC stdio channel. The plugin never spawns.
 * @example openChannel({ command: "node", args: ["/abs/ainsep.mjs", "mcp", "--browser", "chrome"] }) */
export type AinsepChannelPort = (required: { command: string; args: readonly string[] }, optional?: CallOptions) => Promise<McpStdioChannel>;

/** refused = AINSEP answered with an error (nothing more will happen); unavailable = never sent; lost = sent, outcome unknown. */
export type AinsepReply =
  | { readonly ok: true; readonly value: unknown; readonly image?: { readonly mimeType: string; readonly data: string } }
  | { readonly ok: false; readonly kind: "refused" | "unavailable" | "lost"; readonly message: string };

export interface AinsepSession {
  call(required: { name: string; args: Record<string, unknown> }, optional?: CallOptions): Promise<AinsepReply>;
  /** Count of successful connects. AINSEP grants belong to one MCP connection, so a new generation has no shared tabs. */
  generation(required: Record<string, never>): number;
  close(required: Record<string, never>): Promise<void>;
}

type Live = { uploadPaths?: boolean; session: McpSessionPort; sent: { id?: unknown }; cancel: (required: { id: unknown }) => void };

const uploadSchema = z.object({ properties: z.object({ paths: z.unknown().optional() }) });
const uploadVariants = z.object({ oneOf: z.array(uploadSchema).optional(), anyOf: z.array(uploadSchema).optional() });

function advertisesPaths({ inputSchema }: { inputSchema?: unknown }): boolean {
  const variants = uploadVariants.safeParse(inputSchema).data;
  const direct = uploadSchema.safeParse(inputSchema).data;
  return [direct, ...(variants?.oneOf ?? []), ...(variants?.anyOf ?? [])].some(schema => schema?.properties.paths !== undefined);
}

async function supportsPaths({ live }: { live: Live }, options?: CallOptions): Promise<boolean> {
  if (live.uploadPaths !== undefined) return live.uploadPaths;
  const tools = await live.session.listTools({ signal: options?.signal, budget: { maxTools: 100, maxBytes: 262144 } });
  live.uploadPaths = tools.filter(tool => tool.name === "browser_upload").some(advertisesPaths);
  return live.uploadPaths;
}

/** Records the id of each outgoing tools/call so an abort can send MCP `notifications/cancelled` (AINSEP then declines its
 * pending sidebar approval), and reports channel loss. Shim: drop once Jini's session cancels on abort itself. */
function watchChannel(required: { channel: McpStdioChannel; sent: { id?: unknown }; onClosed: () => void }): McpStdioChannel {
  const { channel, sent } = required;
  return {
    send(input) {
      const message: unknown = JSON.parse(input.message);
      if (typeof message === "object" && message !== null && "method" in message && message.method === "tools/call" && "id" in message) sent.id = message.id;
      channel.send(input);
    },
    onMessage: input => channel.onMessage(input),
    onClose: input => channel.onClose({ listener: event => { required.onClosed(); input.listener(event); } }),
    close: input => channel.close(input),
  };
}

function toReply(required: { result: RemoteToolResult }): AinsepReply {
  const content = Array.isArray(required.result.content) ? (required.result.content as unknown[]) : [];
  if (required.result.isError) {
    const first = content[0] as { text?: unknown } | undefined;
    return { ok: false, kind: "refused", message: typeof first?.text === "string" ? first.text.slice(0, 300) : "AINSEP refused the call." };
  }
  const image = content.find((item): item is { type: "image"; mimeType: string; data: string } =>
    typeof item === "object" && item !== null && (item as { type?: unknown }).type === "image"
    && typeof (item as { data?: unknown }).data === "string" && typeof (item as { mimeType?: unknown }).mimeType === "string");
  return { ok: true, value: required.result.structuredContent, image: image ? { mimeType: image.mimeType, data: image.data } : undefined };
}

/** One long-lived private MCP session to the AINSEP companion (never federated, so raw browser_* tools never reach the model).
 * Connects lazily; a closed channel reconnects on the next call as a new generation. Construction is inert.
 * @example createAinsepSession({ openChannel, launch, clientInfo: { name: "open-marketing", version: "1" }, timeoutMs: 110000 }) */
export function createAinsepSession(required: { openChannel: AinsepChannelPort; launch: () => Promise<{ command: string; args: readonly string[] } | undefined>;
  clientInfo: McpClientInfo; timeoutMs: number }): AinsepSession {
  let current: Promise<Live | string> | undefined;
  let connects = 0;

  async function connect(): Promise<Live | string> {
    const sent: { id?: unknown } = {};
    try {
      const launch = await required.launch();
      if (!launch) return "Install or update AINSEP. Follow the setup steps in the Open Marketing playbook.";
      const channel = await required.openChannel(launch);
      const epoch = connects + 1;
      const watched = watchChannel({ channel, sent, onClosed: () => { if (connects === epoch) current = undefined; } });
      const session = await connectMcpStdioSession({ channel: watched, requestTimeoutMs: required.timeoutMs, clientInfo: required.clientInfo, messages: defaultFederationMessages });
      connects = epoch;
      const cancel = (input: { id: unknown }) => channel.send({ message: JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: input.id } }) });
      return { session, sent, cancel };
    } catch { /* Connection failure is translated to the companion setup prompt. */
      return "Open the AINSEP sidebar and connect the companion.";
    }
  }

  async function call(input: { name: string; args: Record<string, unknown> }, options?: CallOptions): Promise<AinsepReply> {
    const connecting = current ??= connect();
    const live = await connecting;
    if (typeof live === "string") {
      if (current === connecting) current = undefined;
      return { ok: false, kind: "unavailable", message: live };
    }
    if (input.name === "browser_upload" && "paths" in input.args) {
      try {
        if (!await supportsPaths({ live }, options)) return { ok: false, kind: "unavailable", message: attachInSidebar };
      } catch {
        return { ok: false, kind: "unavailable", message: "Could not check browser uploads. Try again." };
      }
    }
    return sendTool({ live, input }, options);
  }

  async function sendTool({ live, input }: { live: Live; input: { name: string; args: Record<string, unknown> } }, options?: CallOptions): Promise<AinsepReply> {
    live.sent.id = undefined;
    const pending = live.session.callTool({ name: input.name, arguments: input.args }, { signal: options?.signal });
    const id = live.sent.id;
    const onAbort = () => { if (id === undefined) void close(); else live.cancel({ id }); };
    options?.signal?.addEventListener("abort", onAbort, { once: true });
    try { return toReply({ result: await pending }); }
    catch { return { ok: false, kind: id === undefined ? "unavailable" : "lost", message: "The AINSEP reply was lost. Inspect the tab before retrying." }; }
    finally { options?.signal?.removeEventListener("abort", onAbort); }
  }

  async function close(): Promise<void> {
    const closing = current;
    current = undefined;
    const live = await closing;
    if (live && typeof live !== "string") await live.session.close({});
  }

  return { call, generation: () => connects, close: () => close() };
}
