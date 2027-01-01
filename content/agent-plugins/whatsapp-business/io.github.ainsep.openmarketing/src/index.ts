import { definePluginTools, pluginConnectionConfigurationSchema } from "@open-marketing/contracts";
import type { PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration, PluginTool, PluginToolsFactory } from "@open-marketing/contracts";
import { configurationSchema, whatsappBusinessTools } from "./commands.js";
import type { WhatsAppReadCommand } from "./commands.js";
import { accountDiscoveryTool, discoverAccounts } from "./account-discovery.js";
import type { AccountDiscoveryInput } from "./account-discovery.js";
import { createWhatsAppBusinessAdapter, failure } from "./transport.js";

/** Inert server-loaded plugin public API; importing this module performs no I/O. */
export { createWhatsAppBusinessAdapter } from "./transport.js";
export { accountDiscoveryInput } from "./account-discovery.js";
export { sendMessage, messageChannel, whatsappMessageSchema, whatsappDeliveryReceiptSchema } from "./broadcast.js";
export type { WhatsAppMessage, WhatsAppDeliveryReceipt, WhatsAppMessageDependencies } from "./broadcast.js";
export { ingestWebhook, verifyWebhookChallenge, whatsappWebhookConfigurationSchema, whatsappWebhookEventSchema } from "./webhooks.js";
export type { WhatsAppWebhookConfiguration, WhatsAppWebhookEvent } from "./webhooks.js";
export { whatsappBusinessTools, whatsappReadCommandSchema } from "./commands.js";
export type { WhatsAppReadCommand, WhatsAppReadData } from "./commands.js";
export type { WhatsAppBusinessAdapter, WhatsAppConfiguration, WhatsAppCredentialPort, WhatsAppDependencies, WhatsAppInvocation, WhatsAppReadResult, WhatsAppWireRequest } from "./ports.js";

/** Pure discovery and parsing over the existing read schemas; declarations grant no authority. */
const definitions = definePluginTools({ tools: [...whatsappBusinessTools.map(tool => ({
  name: tool.name, description: "WhatsApp Business " + tool.name, effects: [tool.effect], capabilityId: "whatsapp.read.v1", inputSchema: tool.inputSchema,
})), accountDiscoveryTool] });
export const tools: PluginTool[] = definitions.tools;
export const parseTool = definitions.parseTool;

/** Bind standard host invocations to the existing read adapter, with call-local wait cleanup.
 * @returns An inert invoker; invalid configuration/input or a foreign connection fails before I/O.
 * @example createTools({ configuration, credentials, fetch, clock, observer, wait })
 * @complexity O(1) construction; each invoke uses at most two bounded GETs and cleans up both deadlines.
 */
export function createTools(required: PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration>): ReturnType<PluginToolsFactory> {
  return { async invoke(invocation, options) {
    const discovering = invocation.name === accountDiscoveryTool.name;
    const schema = discovering ? configurationSchema.or(pluginConnectionConfigurationSchema) : configurationSchema;
    const configuration = schema.safeParse(required.configuration);
    if (!configuration.success) return failure({ code: "invalid_input" });
    const connection = invocation.connection;
    if (connection.connectionId !== configuration.data.connectionId || connection.accountId !== configuration.data.accountId) return failure({ code: "forbidden" });
    const command = parseTool({ name: invocation.name, input: invocation.input });
    if (!command.ok) return command;
    const timers: AbortController[] = [];
    const dependencies = { ...required,
      createDeadline: ({ timeoutMs }: { timeoutMs: number }) => {
        const timer = new AbortController(), deadline = new AbortController();
        timers.push(timer);
        const expire = () => { if (!timer.signal.aborted) deadline.abort(); };
        void required.wait({ milliseconds: timeoutMs }, { signal: timer.signal }).then(expire, expire); // A failed timer must still enforce the send deadline.
        return deadline.signal;
      },
    };
    try {
      const { context, operationId } = invocation;
      const binding = configuration.data;
      if (discovering) return await discoverAccounts({ dependencies: { ...dependencies, configuration: binding },
        context, operationId, input: command.value as AccountDiscoveryInput }, options);
      if (binding.accountId === null) return failure({ code: "forbidden" });
      return await createWhatsAppBusinessAdapter({ ...dependencies, configuration: binding }).invoke({ context, operationId, command: command.value as WhatsAppReadCommand }, options);
    } finally { timers.forEach(timer => timer.abort()); }
  } };
}
