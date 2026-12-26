import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chartEdit } from './regressions.mjs';

test('the chart edit prompt supplies the original chart content before asking to remove the note', () => {
  const { text } = chartEdit.steps[0];
  const [original, edit] = text.split('Then remove');
  const [render] = chartEdit.modelTurns[0].calls;
  const { components } = render.input.input;
  assert.ok(Array.isArray(components));

  for (const { text: expected } of components.filter(component => component.component === 'Text')) {
    assert.ok(original.includes(expected), 'The initial chart request must supply ' + expected);
  }
  assert.match(edit ?? '', /note from that same chart/);
});
