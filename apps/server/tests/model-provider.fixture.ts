import { readFileSync } from 'node:fs';
import { modelProviderSchema } from '@open-marketing/contracts';

/** Legacy installed lists exercise the same wire protocols and real origins as the bundled plugins. */
export function installedProvider({ provider }: { provider: string }) {
 const manifest = JSON.parse(readFileSync(new URL(`../../../content/agent-plugins/${provider}/plugin.json`, import.meta.url), 'utf8'));
 const declaration = manifest.extensions['io.github.ainsep.openmarketing'].modelProvider;
 const fixtures = new Map([
  ['anthropic', { ids: ['claude-sonnet-5-5', 'claude-opus-5-5'], request: { output_config: { effort: 'high' } } }],
  ['openai', { ids: ['gpt-5.2'], request: { reasoning_effort: 'high' } }],
  ['google', { ids: ['gemini-2.5-flash'], request: { generationConfig: { thinkingConfig: { thinkingBudget: 3072 } } } }],
 ]);
 const { ids, request } = fixtures.get(provider)!;
 const models = ids.map(id => ({ id, label: id, efforts: [{ id: 'high', label: 'High', request }] }));
 return modelProviderSchema.parse({ ...declaration, models });
}
