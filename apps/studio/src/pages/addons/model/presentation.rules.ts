export { displayName as addonName } from '../../../shared/api/addon-display-name.js';
/** Hide host rollout jargon while retaining capability, approval and paused-state wording. */
export function addonDescription(required: { description: string }): string {
  return required.description.split(/\r?\nUse when:/u, 1)[0].replace(/(?:disabled (?:pending|until|fixture)|wiring pending)[^.]*\.?/gi, '')
    .replace(/\b(?:hosted )?MCP (?:server|endpoint)\b/gi, 'online service')
    .replace(/\bMCP tools\b/gi, 'connected tools')
    .replace(/unadmitted/gi, 'unavailable').replace(/\bR2\b/g, 'storage').replace(/\s+/g, ' ').trim()
    || 'Additional tools and instructions for the assistant.';
}
