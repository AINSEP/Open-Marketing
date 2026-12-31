/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
import { fitTables, watchTableWidths } from '../src/pages/playground/table-fit.rules.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('labels stacked data and footer cells without the sorting icon and restores normal width', () => {
  const root = document.createElement('div');
  root.innerHTML = '<div class="jini-ui-data-table-frame"><table class="jini-ui-data-table"><thead><tr><th>Name</th><th><button><span>Cost</span>↓</button></th></tr></thead><tbody><tr><th>Item</th><td>8</td></tr></tbody><tfoot><tr><th>Total</th><td>8</td></tr></tfoot></table></div>';
  const frame = root.firstElementChild!;
  let width = 199;
  Object.defineProperties(frame, { clientWidth: { get: () => width }, scrollWidth: { value: 200 } });
  fitTables({ root });
  expect(frame.hasAttribute('data-stacked')).toBe(true);
  expect(frame.querySelectorAll('[role=rowheader][data-label=Name]')).toHaveLength(2);
  expect(frame.querySelectorAll('[role=cell][data-label=Cost]')).toHaveLength(2);
  width = 200;
  fitTables({ root });
  expect(frame.hasAttribute('data-stacked')).toBe(false);
});

it('ignores height-only changes and disconnects both observers on teardown', async () => {
  const root = document.createElement('div');
  const disconnect = vi.fn();
  const observer = vi.fn<typeof ResizeObserver>(class {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = disconnect;
  });
  vi.stubGlobal('ResizeObserver', observer);
  const frame = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(7);
  const cancel = vi.spyOn(window, 'cancelAnimationFrame');
  const stop = watchTableWidths({ root });
  const resize = () => observer.mock.calls[0]![0]([], observer.mock.instances[0]!);
  resize();
  resize();
  expect(frame).toHaveBeenCalledOnce();
  root.hidden = true;
  await Promise.resolve();
  expect(frame).toHaveBeenCalledTimes(2);
  stop();
  expect(cancel).toHaveBeenCalledWith(7);
  expect(disconnect).toHaveBeenCalledOnce();
  root.hidden = false;
  await Promise.resolve();
  expect(frame).toHaveBeenCalledTimes(2);
});

