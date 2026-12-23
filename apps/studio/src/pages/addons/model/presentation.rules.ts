export { displayName as addonName } from '../../../shared/api/addon-display-name.js';
/** Hide host rollout jargon while retaining capability, approval and paused-state wording. */
export function addonDescription(required: { description: string }): string {
  const summary = required.description.split(/\r?\nUse when:/u, 1)[0];
  if (summary === 'Find and connect MCP servers with owner selection.') return 'Finds apps to connect and connects the one you choose.';
  return summary.replace(/(?:disabled (?:pending|until|fixture)|wiring pending)[^.]*\.?/gi, '')
    .replace(/\b(?:hosted )?MCP (?:server|endpoint)\b/gi, 'online service')
    .replace(/\bMCP tools\b/gi, 'connected tools')
    .replace(/unadmitted/gi, 'unavailable').replace(/\bR2\b/g, 'storage').replace(/\s+/g, ' ').trim()
    || 'Additional tools and instructions for the assistant.';
}

/** A chart package's lead names its own library, so it is translated as a template; other leads are whole keys.
 * @example addonDescriptionKey({ description: 'Draws charts with Example.' }) // { key: 'Draws charts with {name}.', values: { name: 'Example' } } */
export function addonDescriptionKey(required: { description: string }): { key: string; values?: { name: string } } {
  const summary = addonDescription(required);
  const name = /^Draws charts with (.+)\.$/u.exec(summary)?.[1];
  return name ? { key: 'Draws charts with {name}.', values: { name } } : { key: summary };
}
