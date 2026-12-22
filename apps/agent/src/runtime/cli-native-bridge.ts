import type { DetectedAgent } from '@jini-ai/agent-runtime';
import type { CreateAgentExecutorOptions } from '@jini-ai/daemon';
import type { CliRuntime } from '@open-marketing/contracts';
import type { CliStdioRegistration } from './cli-stdio-registration.js';

type Strategies = CreateAgentExecutorOptions['agentRuntime']['strategies'];

/** Report only transports this process can actually bind. */
export function bridgeTransport({ agent, stdio }: { agent: DetectedAgent; stdio?: CliStdioRegistration }): Pick<CliRuntime, 'transport'> {
 const transport = agent.externalMcpInjection;
 return transport && (transport === 'env-passthrough' ? stdio : agent.mcpHttp) ? { transport } : {};
}

/** Use Jini's env carrier and scope its persistent permission to the exact registered entry. */
export function stdioStrategies({ strategies, profile }: { strategies: Strategies; profile: string }): Strategies {
 return { for(request) {
  const slots = strategies.for(request);
  const mcpBridge = slots.mcpBridge;
  if (!mcpBridge) return slots;
  return { ...slots, mcpBridge: { prepare: input => mcpBridge.prepare({ ...input, serverName: profile }) } };
 } };
}
