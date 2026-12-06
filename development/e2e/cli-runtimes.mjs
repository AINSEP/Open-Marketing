import { z } from 'zod';

export const runtimeName = z.enum(['codex', 'gemini', 'claude']);
const runtimes = {
  codex: { id: 'codex', label: /^Codex CLI/, modelLabel: /GPT[- ]6\.2[- ]Sol/i, executable: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
  gemini: { id: 'antigravity', label: /^Gemini \(Antigravity\)/, modelLabel: /Gemini 4 Neon \(High\)/i, executable: 'agy', model: 'gemini-4-neon-high', effort: 'default' },
  claude: { id: 'claude', label: /^Claude Code/, modelLabel: /Sonnet 5.5/i, executable: 'claude', model: 'claude-sonnet-5-5', effort: 'default' },
};

export function cliSelection({ runtime }) {
  return runtimes[runtimeName.parse(runtime)];
}
