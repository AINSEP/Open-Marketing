/** @vitest-environment jsdom */
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useStudioTooltips } from '../src/app/shell/Tooltips.hooks.js';

beforeEach(() => { renderHook(() => useStudioTooltips()); });
afterEach(() => { cleanup(); document.body.replaceChildren(); });

/** Adds the markup to the page and names every attribute the tooltip code then writes in it. */
async function writesWhenAdded(required: { html: string; host?: Element }): Promise<string[]> {
  const holder = document.createElement('div');
  holder.innerHTML = required.html;
  const node = holder.firstElementChild!;
  const records: MutationRecord[] = [];
  const watch = new MutationObserver(found => records.push(...found));
  watch.observe(node, { subtree: true, attributes: true });
  (required.host ?? document.body).append(node);
  await new Promise(resolve => setTimeout(resolve));
  records.push(...watch.takeRecords());
  watch.disconnect();
  return records.map(record => `${(record.target as Element).id} ${record.attributeName}`);
}

it('writes nothing to an element that has a class and no tooltip', async () => {
  expect(await writesWhenAdded({ html: '<p id="line" class="is-empty">Text</p>' })).toEqual([]);
});

it('writes nothing where there is nothing to change', async () => {
  expect(await writesWhenAdded({ html: `<div id="om-chat">
    <div class="jini-conv-list"><span id="history-row" class="row">Plan</span></div>
    <span id="done" class="jini-tooltip" title="Full name" data-tooltip="Full name">Name</span>
    <span id="below" class="jini-chat-pane__title jini-tooltip" data-tooltip="Chat" data-tooltip-placement="bottom">Chat</span>
    <button id="jump" class="jini-message-list__jump-btn jini-tooltip" data-tooltip="Latest">Latest</button>
  </div>` })).toEqual([]);
});

it('writes nothing inside text being edited, where a write makes the editor redraw without end', async () => {
  const editor = document.createElement('div');
  editor.setAttribute('contenteditable', 'true');
  document.body.append(editor);
  expect(await writesWhenAdded({ host: editor, html: '<p id="line" class="is-empty"><img id="chart" title="A chart"></p>' })).toEqual([]);
});

it('leaves a title that changes inside text being edited alone', async () => {
  const editor = document.createElement('div');
  editor.setAttribute('contenteditable', 'true');
  editor.innerHTML = '<img id="chart">';
  document.body.append(editor);
  await new Promise(resolve => setTimeout(resolve));
  const image = document.getElementById('chart')!;
  image.title = 'A chart';
  await new Promise(resolve => setTimeout(resolve));
  expect(image.getAttributeNames()).toEqual(['id', 'title']);
});

it('still gives a titled button its tooltip', async () => {
  expect(await writesWhenAdded({ html: '<button id="refresh" title="Refresh"></button>' })).not.toEqual([]);
  expect(document.getElementById('refresh')!.dataset.tooltip).toBe('Refresh');
});
