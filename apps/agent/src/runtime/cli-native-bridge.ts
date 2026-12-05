import type { DetectedAgent } from '@jini-ai/agent-runtime';
import type { createAgentExecutor, CreateAgentExecutorOptions } from '@jini-ai/daemon';
import type { CliLaunch, CliRuntime } from '@open-marketing/contracts';
import type { CliBridge } from './cli-bridge.js';
import { cliStdioEnvironment, type CliStdioRegistration } from './cli-stdio-registration.js';

type Strategies = CreateAgentExecutorOptions['agentRuntime']['strategies'];
type McpInjection = NonNullable<NonNullable<Parameters<typeof createAgentExecutor>[1]>['mcpJsonInjection']>;

/** Report only transports this process can actually bind. */
export function bridgeTransport({ agent, stdio }: { agent: DetectedAgent; stdio?: CliStdioRegistration }): Pick<CliRuntime, 'transport'> {
 const transport = agent.externalMcpInjection;
 return transport && (transport === 'env-passthrough' ? stdio : agent.mcpHttp) ? { transport } : {};
}

/** Use Jini's env carrier and scope its persistent permission to the exact registered entry. */
function stdioStrategies({ strategies, profile }: { strategies: Strategies; profile: string }): Strategies {
 return { for(request) {
  const slots = strategies.for(request);
  const mcpBridge = slots.mcpBridge;
  if (!mcpBridge) return slots;
  return { ...slots, mcpBridge: { prepare: input => mcpBridge.prepare({ ...input, serverName: profile }) } };
 } };
}

/** Both delivery paths use the same run listener. Native HTTP must never downgrade to stdio. */
export async function nativeBridgeBindings({ stdio, bridge, launch, strategies }: { stdio?: CliStdioRegistration; bridge: CliBridge; launch: CliLaunch; strategies: Strategies }): Promise<{ strategies: Strategies; mcpJsonInjection: McpInjection }> {
 const base = { command: '', daemonUrl: 'http://127.0.0.1', probeOnFailure: false, toolApprovalOwner: 'host' as const };
 if (!stdio) return { strategies, mcpJsonInjection: { ...base, httpPolicy: 'required', prepareHttp: async () => bridge } };
 try { await stdio.prepare({ agentId: launch.runtimeId, allowed: launch.nativeCapabilities.userMcp }); }
 catch { throw { code: 'unavailable', category: 'bridge_failed' }; }
 return { strategies: stdioStrategies({ strategies, profile: stdio.profile }),
  mcpJsonInjection: { ...base, env: cliStdioEnvironment({ ...bridge, profile: stdio.profile }) } };
}
