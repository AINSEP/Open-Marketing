import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { firstLoadNames, weighApp, weightTable } from '../scripts/app-weight.mjs';

const html = '<script type="module" src="/assets/index-AAAAAAAA.js"></script><link rel="stylesheet" href="/assets/index-BBBBBBBB.css">';
const limits = { firstLoadBytes: 150, largestScriptBytes: 200, allScriptBytes: 300 };

/** @param {{ main: number, lazy: number }} required */
function weigh({ main, lazy }) {
  return weighApp({ firstLoad: firstLoadNames({ html }), limits, files: [
    { name: 'index-AAAAAAAA.js', bytes: main }, { name: 'index-BBBBBBBB.css', bytes: 50 },
    { name: 'lazy-CCCCCCCC.js', bytes: lazy }, { name: 'lazy-CCCCCCCC.js.map', bytes: 9999 },
  ] });
}

/** @param {{ main: number, lazy: number }} required */
const over = required => weigh(required).filter(row => row.over).map(row => row.measure);

describe('Studio download size', () => {
  it('passes at the limit and ignores source maps', () => {
    expect(over({ main: 100, lazy: 200 })).toEqual([]);
  });

  it('fails when a start-up file, one script or all scripts grow past the limit', () => {
    expect(over({ main: 101, lazy: 10 })).toEqual(['firstLoadBytes']);
    expect(over({ main: 10, lazy: 201 })).toEqual(['largestScriptBytes']);
    expect(over({ main: 150, lazy: 200 })).toEqual(['firstLoadBytes', 'allScriptBytes']);
  });

  it('cannot be switched off by a renamed limit or an unreadable page', () => {
    const files = [{ name: 'a.js', bytes: 1 }];
    expect(() => weighApp({ files, firstLoad: ['a.js'], limits: { ...limits, typo: 1 } })).toThrow('Unknown limits: typo');
    expect(() => weighApp({ files, firstLoad: ['a.js'], limits: { firstLoadBytes: 1 } })).toThrow('No limit for largestScriptBytes');
    expect(() => weighApp({ files, firstLoad: [], limits })).toThrow('none named');
    expect(() => weighApp({ files, firstLoad: ['gone.js'], limits })).toThrow('gone.js');
  });

  it('marks the row that is over in the summary', () => {
    expect(weightTable({ rows: weigh({ main: 101, lazy: 10 }) })).toContain('| firstLoadBytes | 0.00 MB | 0.00 MB | OVER |');
  });

  it('keeps the largest allowed script below the size the server refuses to send', () => {
    const real = JSON.parse(readFileSync(new URL('../app-weight-limits.json', import.meta.url), 'utf8')).limits;
    expect(real.largestScriptBytes).toBeLessThan(8388608);
  });
});
