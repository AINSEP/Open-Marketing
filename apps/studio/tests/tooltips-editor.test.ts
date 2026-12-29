/** @vitest-environment jsdom */
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useStudioTooltips } from '../src/app/shell/Tooltips.hooks.js';

afterEach(() => { cleanup(); document.body.replaceChildren(); });

it('writes nothing inside text being edited, where a write makes the editor redraw without end', async () => {
  document.body.innerHTML = '<div contenteditable="true"></div>';
  renderHook(() => useStudioTooltips());
  const writes: MutationRecord[] = [];
  const watch = new MutationObserver(records => writes.push(...records));
  watch.observe(document.body.firstElementChild!, { subtree: true, attributes: true });
  const line = Object.assign(document.createElement('p'), { className: 'is-empty' });
  const image = Object.assign(document.createElement('img'), { title: 'A chart' });
  document.body.firstElementChild!.append(line, image);
  const plain = Object.assign(document.createElement('p'), { className: 'note' });
  const titled = Object.assign(document.createElement('button'), { title: 'Refresh' });
  const outside: MutationRecord[] = [];
  const outsideWatch = new MutationObserver(records => outside.push(...records));
  outsideWatch.observe(plain, { attributes: true });
  document.body.append(plain, titled);
  await waitFor(() => expect(titled.dataset.tooltip).toBe('Refresh'));
  expect([...writes, ...watch.takeRecords()]).toEqual([]);
  expect([...outside, ...outsideWatch.takeRecords()]).toEqual([]);
  watch.disconnect(); outsideWatch.disconnect();
});
