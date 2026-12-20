import { describe, it, expect } from 'vitest';
import { pluginIdHits, compareBaseline, prBodyErrors, checkJiniFirst } from '../scripts/jini-first.mjs';

describe('jini-first guard', () => {
  const ids = ['calendar', 'ainsep-browser'];
  it('counts quoted plugin ids and plugin file paths, not Jini imports', () => {
    expect(pluginIdHits({ source: "const a = 'calendar'; const b = \"ainsep-browser\"; const c = calendarStore;", ids })).toEqual({ calendar: 1, 'ainsep-browser': 1 });
    expect(pluginIdHits({ source: "read('content/agent-plugins/om-playbook/x.md')", ids })).toEqual({ 'agent-plugins/<path>': 1 });
    expect(pluginIdHits({ source: "import x from '@jini-ai/agent-plugins/calendar';", ids })).toEqual({});
  });
  it('flags libraries and patterns Jini already wraps', () => {
    const keys = ({ source }) => Object.keys(pluginIdHits({ source, ids: [] }));
    expect(keys({ source: "import Papa from 'papaparse';" })[0]).toMatch(/file-processor/);
    expect(keys({ source: 'setInterval(run, 1000);' })[0]).toMatch(/scheduler/);
    expect(keys({ source: "fetch('https://hooks.slack.com/services/x')" })[0]).toMatch(/webhooks/);
    expect(keys({ source: 'const r = new webkitSpeechRecognition();' })[0]).toMatch(/voice/);
    expect(keys({ source: "import { createFileReader } from '@jini-ai/file-processor';" })).toEqual([]);
  });
  it('fails a new plugin name in core', () => {
    expect(compareBaseline({ found: { 'apps/server/src/a.ts': { calendar: 1 } }, baseline: {} })[0]).toMatch(/names plugin 'calendar'/);
  });
  it('fails when a baselined hit shrinks so the baseline is trimmed', () => {
    expect(compareBaseline({ found: {}, baseline: { 'apps/server/src/a.ts': { ids: { calendar: 1 } } } })[0]).toMatch(/Lower development\/jini-first-baseline.json/);
  });
  it('requires a Jini check line on human pull requests only', () => {
    expect(prBodyErrors({ body: 'fix things', author: 'someone' })).toHaveLength(1);
    expect(prBodyErrors({ body: 'Jini check: @jini-ai/file-processor has no raw CSV mode', author: 'someone' })).toEqual([]);
    expect(prBodyErrors({ body: '', author: 'dependabot[bot]' })).toEqual([]);
    expect(prBodyErrors({ body: undefined, author: 'someone' })).toEqual([]);
  });
  it('the repository matches its baseline', () => {
    expect(checkJiniFirst({ root: process.cwd(), body: undefined })).toEqual([]);
  });
});
