import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createNativeAgentRuntime } from '@jini-ai/agent-runtime';
import { concreteModelOptions } from '@jini-ai/agent-runtime/model-selection';
import { delimiter, join } from 'node:path';

export const exactModel = 'gemini-4-neon-high';

/** Run the installed Jini discovery adapter against the exact native listing format.
 * The fixture binary only answers "models". There is no sign-in, inference or network.
 */
export async function probeExactPickerModel({ env }) {
  const [bin] = env.PATH.split(delimiter);
  await writeFile(join(bin, 'agy'), '#!/bin/sh\n[ "$1" = models ] || exit 2\nprintf "%s\\n" "Fetching available models..."\nprintf "%s\\t%s\\n" "' +
    exactModel + '" "Gemini 4 Neon (High)"\n', { mode: 0o700 });
  const native = createNativeAgentRuntime({ env });
  try {
    const def = native.getAgentDef({ id: 'antigravity' });
    assert(def);
    const probe = await native.probeAgentModels({ def }, { force: true });
    assert.equal(probe.source, 'live');
    const models = concreteModelOptions(probe).map(({ id, label }) => ({ id, label }));
    assert.deepEqual(models.map(({ id }) => id), [exactModel]);
    return models;
  } finally { await native.dispose({}); }
}
