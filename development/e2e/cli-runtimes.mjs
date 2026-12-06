import { z } from 'zod';

export const runtimeName = z.enum(['codex', 'gemini', 'claude']);
const runtimes = {
  codex: { id: 'codex', executable: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
  gemini: { id: 'antigravity', executable: 'agy', model: 'Gemini 4 Neon (High)', effort: 'high' },
  claude: { id: 'claude', executable: 'claude', model: 'claude-sonnet-5-5', effort: 'default' },
};

export function cliSelection({ runtime }) {
  return runtimes[runtimeName.parse(runtime)];
}
