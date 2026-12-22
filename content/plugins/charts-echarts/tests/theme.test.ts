// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { chartOption } from '../src/options.js';

it('resolves colors once for charts in the same theme and refreshes after a theme change', () => {
  const scope = document.createElement('section');
  const first = document.createElement('div');
  const second = document.createElement('div');
  scope.append(first, second);
  document.body.append(scope);
  const styles = vi.spyOn(window, 'getComputedStyle');
  const input = {
    spec: { kind: 'bar', categoryKey: 'week', series: [{ key: 'spend', label: 'Spend (USD)' }],
      data: [{ week: '2026-12-01', spend: 98.15 }] },
    theme: { mode: 'auto' as const }, lineY: () => 0, initial: true,
  };
  try {
    scope.setAttribute('data-color-scheme', 'light');
    chartOption({ ...input, element: first });
    expect(styles).toHaveBeenCalled();
    styles.mockClear();
    chartOption({ ...input, element: second });
    expect(styles).not.toHaveBeenCalled();
    scope.setAttribute('data-color-scheme', 'dark');
    chartOption({ ...input, element: second });
    expect(styles).toHaveBeenCalled();
  } finally {
    styles.mockRestore();
    scope.remove();
  }
});

it('refreshes the shared palette when a theme pack changes its inline chart token', () => {
  const first = document.createElement('div');
  const second = document.createElement('div');
  const root = document.documentElement;
  const styles = vi.spyOn(window, 'getComputedStyle');
  document.body.append(first, second);
  const input = {
    spec: { kind: 'bar', categoryKey: 'week', series: [{ key: 'spend', label: 'Spend (USD)' }],
      data: [{ week: '2026-12-01', spend: 98.15 }] },
    theme: { mode: 'light' as const }, lineY: () => 0, initial: true,
  };
  try {
    root.style.setProperty('--jini-chart-1', '#123456');
    chartOption({ ...input, element: first });
    expect(styles).toHaveBeenCalled();
    styles.mockClear();
    root.style.setProperty('--jini-chart-1', '#654321');
    chartOption({ ...input, element: second });
    expect(styles).toHaveBeenCalled();
  } finally {
    styles.mockRestore();
    root.style.removeProperty('--jini-chart-1');
    first.remove();
    second.remove();
  }
});
