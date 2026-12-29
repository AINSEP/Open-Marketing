import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertAgyArgs } from './agy-lock.mjs';
import { cliSelection } from './cli-runtimes.mjs';

const { model } = cliSelection({ runtime: 'gemini' });
const launch = ['--output-format', 'stream-json', '--model', model, '-p', 'Fixture prompt'];

test('Gemini launch guard accepts the embedded server flag and legacy launch', () => {
  assert.doesNotThrow(() => assertAgyArgs({ argv: launch }));
  const argv = ['--no-server', '--log-file', '/fixture/agy.log', ...launch];
  assert.doesNotThrow(() => assertAgyArgs({ argv }));
});

test('Gemini launch guard still rejects a different model or unexpected option', () => {
  assert.throws(() => assertAgyArgs({ argv: ['--no-server', ...launch.map(arg => arg === model ? 'other-model' : arg)] }));
  assert.throws(() => assertAgyArgs({ argv: ['--no-server', '--unknown-option', ...launch] }));
});
