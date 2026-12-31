import { definePluginTools, pluginConnectionConfigurationSchema } from "@open-marketing/contracts";
import type { PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration, PluginTool, PluginToolsFactory } from "@open-marketing/contracts";
import { configurationSchema, twilioSmsTools } from "./commands.js";
import type { TwilioCommand } from "./ports.js";
import { accountDiscoveryTool, discoverAccounts } from "./account-discovery.js";
import type { AccountDiscoveryInput } from "./account-discovery.js";
import { createTwilioSmsAdapter, failure } from "./transport.js";

/** Sole public entry. Import and factory creation perform no I/O or registration. */
export { createTwilioSmsAdapter } from "./transport.js";
export { accountDiscoveryInput } from "./account-discovery.js";
export { sendMessage, messageChannel, countMessageSegments, twilioMessageSchema, twilioDeliveryReceiptSchema } from "./broadcast.js";
export type { TwilioMessage, TwilioDeliveryReceipt, TwilioMessageDependencies } from "./broadcast.js";
export { ingestWebhook, twilioWebhookConfigurationSchema, twilioWebhookEventSchema } from "./webhooks.js";
export type { TwilioWebhookConfiguration, TwilioWebhookEvent } from "./webhooks.js";
export { commandSchema, configurationSchema, invocationSchema, readDataSchema, twilioSmsTools, encodeTwilioRead, decodeTwilioRead } from "./commands.js";
export type { TwilioConfiguration, TwilioCommand, TwilioReadData, TwilioCredentialPort, TwilioResult, TwilioInvocation, TwilioSmsAdapter, TwilioDependencies } from "./ports.js";

/** Pure discovery and parsing over the existing read schemas; declarations grant no authority. */
const definitions = definePluginTools({ tools: [...twilioSmsTools.map(tool => ({
  name: tool.name, description: "Twilio SMS " + tool.name, effects: [tool.effect], capabilityId: "sms.read.v1", inputSchema: tool.inputSchema,
})), accountDiscoveryTool] });
export const tools: PluginTool[] = definitions.tools;
export const parseTool = definitions.parseTool;

/** Bind standard host invocations to the existing read adapter, with call-local wait cleanup.
 * @returns An inert invoker; invalid configuration/input or a foreign connection fails before I/O.
 * @example createTools({ configuration, credentials, fetch, clock, observer, wait })
 * @complexity O(1) construction; each invoke retains one deadline and one bounded GET.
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
      deadlineSignal: ({ timeoutMs }: { timeoutMs: number }) => {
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
      return await createTwilioSmsAdapter({ ...dependencies, configuration: binding }).invoke({ context, operationId, command: command.value as TwilioCommand }, options);
    } finally { timers.forEach(timer => timer.abort()); }
  } };
}
