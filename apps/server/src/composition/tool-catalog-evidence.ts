import type { CallContext, Outcome } from '@open-marketing/contracts';
import { META_TOOLS } from '@jini-ai/mcp';
import { toOmCommand, type SurfaceCommand } from './om-command-surface.js';
import type { OmToolDefinition } from '../om-tool-types.js';

type CatalogSource = (input: { context: CallContext }) => Promise<Outcome<readonly OmToolDefinition[]>>;
type CatalogRow = { name: string; available: boolean; packageId?: string };

/** In-process, read-only evidence for an injected fixture sink. No tools are invoked. */
export async function projectToolCatalog({ context, definitions }: { context: CallContext; definitions: CatalogSource }): Promise<{ rows: CatalogRow[]; commands: SurfaceCommand[]; schemaOmitted: string[] }> {
  const runId = 'catalog-evidence-run';
  const agent: CallContext = { ...context, runId, principal: { kind: 'agent', runId, agentInstanceId: 'catalog-evidence-agent' } };
  const scopes = await Promise.all([definitions({ context }), definitions({ context: agent })]);
  const rows = new Map<string, CatalogRow>(Object.values(META_TOOLS).map(name => [name, { name, available: true }]));
  const commands = new Map<string, SurfaceCommand>();
  const schemaOmitted = new Set<string>();
  for (const scope of scopes) {
    if (!scope.ok) throw new Error('Fixture could not enumerate live tools: ' + scope.error.code);
    for (const definition of scope.value) {
      mergeTool({ rows, definition });
      if (definition.inputSchema === undefined) schemaOmitted.add(definition.name);
      // Inventory checks schema availability independently of connection/credential state.
      commands.set(definition.name, toOmCommand({ ...definition, unavailableReason: undefined }));
    }
  }
  return { rows: [...rows.values()].sort((a, b) => a.name.localeCompare(b.name)), commands: [...commands.values()], schemaOmitted: [...schemaOmitted].sort() };
}

function mergeTool({ rows, definition }: { rows: Map<string, CatalogRow>; definition: OmToolDefinition }): void {
  const { name, unavailableReason, sourcePackage } = definition;
  const available = !unavailableReason;
  if (rows.get(name)?.available) return;
  rows.set(name, { name, available, ...(sourcePackage ? { packageId: sourcePackage.id } : {}) });
}
