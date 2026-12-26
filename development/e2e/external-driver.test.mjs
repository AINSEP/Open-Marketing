import assert from 'node:assert/strict';
import { test } from 'node:test';
import { driverForRun } from './external-driver.mjs';

test('the driver client polls, correlates steps and aborts an outstanding poll on host cancellation', { timeout: 5_000 }, async () => {
  const runId = 'om-run';
  const first = '5a195c01-8331-473d-b554-585f30788400';
  const second = '5a195c01-8331-473d-b554-585f30788401';
  const controller = new AbortController();
  const fake = `
    const [verb, step, name, input] = process.argv.slice(1);
    const { JINI_DRIVER_DIR: dir, JINI_DRIVER_RUN_ID: id } = process.env;
    if (dir !== '/private/driver' || id !== 'om-run') process.exit(1);
    const send = value => console.log(JSON.stringify(value));
    const turn = (step, results = []) => ({ runId: id, step, messages: [], tools: [], results });
    if (verb === 'result' && step === '${second}') {
      const fs = await import('node:fs');
      fs.writeFileSync(process.env.FAKE_STATE + 'waiting', '');
      await new Promise(() => setInterval(() => {}, 1000));
    } else if (verb === 'next' && process.env.FAKE_MISMATCH) {
      send({ ...turn('${first}'), runId: 'another-run' });
    } else if (verb === 'next' || verb === 'result') {
      const fs = await import('node:fs');
      const state = process.env.FAKE_STATE + verb;
      if (!fs.existsSync(state)) { fs.writeFileSync(state, ''); send({ pending: true }); }
      else if (verb === 'next') send(turn('${first}'));
      else if (step === '${first}') send(turn('${second}', [{ role: 'tool', name: 'lookup', content: { ok: true } }]));
      else process.exit(1);
    } else if (verb === 'tool' && step === '${first}' && name === 'lookup' && JSON.parse(input).q === 'x') {
      send({ accepted: true, step });
    } else if (verb === 'reply' && step === '${second}' && name === 'done') send({ accepted: true, step });
    else process.exit(1);
  `;
  const { access, mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const state = await mkdtemp(join(tmpdir(), 'om-driver-test-'));
  try {
    const driver = driverForRun({ runId, directory: '/private/driver', signal: controller.signal }, {
      command: process.execPath, args: ['--input-type=module', '-e', fake, '--'], env: { FAKE_STATE: state + '/' },
    });
    assert.equal((await driver.next()).step, first);
    assert.deepEqual(await driver.tool({ step: first, name: 'lookup', input: { q: 'x' } }), { accepted: true, step: first });
    const result = await driver.result({ step: first });
    assert.equal(result.step, second);
    assert.deepEqual(result.results, [{ role: 'tool', name: 'lookup', content: { ok: true } }]);
    assert.deepEqual(await driver.reply({ step: second, text: 'done' }), { accepted: true, step: second });
    const mismatched = driverForRun({ runId, directory: '/private/driver', signal: controller.signal }, {
      command: process.execPath, args: ['--input-type=module', '-e', fake, '--'],
      env: { FAKE_MISMATCH: '1' },
    });
    await assert.rejects(mismatched.next(), /did not match/);
    const pending = driver.result({ step: second });
    const cancelled = assert.rejects(pending, { name: 'AbortError' });
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await access(join(state, 'waiting')).then(() => true, () => { /* The marker is absent until the child reaches the expected wait. */ return false; })) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await access(join(state, 'waiting'));
    controller.abort();
    await cancelled;
  } finally { controller.abort(); await rm(state, { recursive: true, force: true }); }
});
