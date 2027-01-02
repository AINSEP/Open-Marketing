/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
import { describeError, watchUncaughtErrors, type UncaughtError } from '../src/shared/observability/index.js';

afterEach(() => { vi.useRealTimers(); });

function thrown({ message }: { message: string }): Error {
  const error = new TypeError(message);
  error.stack = `TypeError: ${message}\n    at send (https://host.test/assets/index-a1.js?key=private:4:9)`;
  return error;
}

it('keeps the real code position even when the masked message contains a fake frame', () => {
  const message = 'person@example.test\n    at https://host.test/private-token.js:1:1';
  expect(describeError({ error: thrown({ message }) })).toEqual({ errorName: 'TypeError', location: 'index-a1.js:4:9', errorMessage: expect.not.stringMatching(/person@example|private-token/u) });
});

it('keeps a masked message for anything thrown, and never fails on it', () => {
  expect(describeError({ error: 'no answer for person@example.test' })).toEqual({ errorName: 'Error', errorMessage: 'no answer for [REDACTED:email]' });
  expect(describeError({ error: { name: 'RangeError', message: 'from another frame, person@example.test' } }))
    .toEqual({ errorName: 'RangeError', errorMessage: 'from another frame, [REDACTED:email]' });
  expect(describeError({ error: null }, { message: 'Script error.' })).toEqual({ errorName: 'Error', errorMessage: 'Script error.' });
  for (const error of [undefined, 7, {}, { get message() { throw new Error('hostile'); } }]) expect(describeError({ error })).toEqual({ errorName: 'Error' });
});

it('keeps a bounded diagnostic message with the URL, email and credential masked', () => {
  const message = 'Cannot read page at https://private.example/secret for person@example.test token=short-secret';
  const result = describeError({ error: thrown({ message }) });
  expect(result.errorMessage).toContain('Cannot read page');
  expect(result.errorMessage).not.toMatch(/private\.example|person@example|short-secret/u);
  expect(describeError({ error: new Error('a'.repeat(1000)) }).errorMessage).toHaveLength(512);
});

it('reports each uncaught error once, stops at 20 and stops when told to', () => {
  const reports: UncaughtError[] = [];
  const stop = watchUncaughtErrors({ host: window, report: error => { reports.push(error); throw new Error('report failed'); } });
  const raise = ({ lineno }: { lineno: number }) => window.dispatchEvent(new ErrorEvent('error', { filename: 'https://host.test/a.js', lineno, colno: 1 }));
  raise({ lineno: 1 }); raise({ lineno: 1 });
  expect(reports).toEqual([{ errorCode: 'uncaught_error', errorName: 'Error', location: 'a.js:1:1' }]);
  for (let line = 2; line < 40; line++) raise({ lineno: line });
  expect(reports).toHaveLength(20);
  stop();
  raise({ lineno: 99 });
  expect(reports).toHaveLength(20);
});

const raiseAt = ({ lineno }: { lineno: number }) => window.dispatchEvent(new ErrorEvent('error', { filename: 'https://host.test/a.js', lineno, colno: 1 }));

it('reports an error again after its report was lost, waiting longer each time, and never once it was kept', () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  let lost = true;
  const at: number[] = [];
  const started = performance.now();
  const stop = watchUncaughtErrors({ host: window, report: (_error, { undelivered }) => { at.push(Math.round(performance.now() - started)); if (lost) undelivered(); } });
  for (let second = 0; second < 300; second++) { raiseAt({ lineno: 1 }); vi.advanceTimersByTime(1000); }
  expect(at).toEqual([0, 1000, 3000, 7000, 15000, 31000, 63000, 123000, 183000, 243000]);
  lost = false;
  for (let second = 0; second < 300; second++) { raiseAt({ lineno: 1 }); vi.advanceTimersByTime(1000); }
  expect(at).toHaveLength(11);
  stop();
});

it('gives the place of an error whose report was lost to a new one', () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  const reported: (string | undefined)[] = [];
  const stop = watchUncaughtErrors({ host: window, report: (error, { undelivered }) => { reported.push(error.location); undelivered(); } });
  for (let line = 1; line <= 30; line++) raiseAt({ lineno: line });
  expect(reported).toHaveLength(20);
  vi.advanceTimersByTime(1000);
  raiseAt({ lineno: 50 });
  expect(reported.at(-1)).toBe('a.js:50:1');
  stop();
});

it('keeps two errors without a position apart by what they say', () => {
  const messages: (string | undefined)[] = [];
  const stop = watchUncaughtErrors({ host: window, report: error => { messages.push(error.errorMessage); } });
  for (const message of ['first', 'second', 'first']) window.dispatchEvent(new ErrorEvent('error', { error: message }));
  stop();
  expect(messages).toEqual(['first', 'second']);
});

it('counts suppressed and undeliverable page errors without interrupting the page', () => {
 let dropped = 0;
 const stop = watchUncaughtErrors({ host: window, report() { throw Error('offline'); },
  dropped() { dropped++; throw Error('metrics unavailable'); } });
 for (let i = 0; i < 2; i++) window.dispatchEvent(new ErrorEvent('error', { filename: 'app.js', lineno: 2, colno: 1 }));
 stop();
 expect(dropped).toBe(2);
});
