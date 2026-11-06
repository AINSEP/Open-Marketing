import { describe, expect, it } from 'vitest';
import { holdsOpaqueToken, mayHoldToken, oneWordLineRuns, redactKeepingSafeIds, wrappedWordRuns } from '../src/index.js';

const mixed = 'aB3xQ9mZ'.repeat(6), hex = '0123456789abcdef'.repeat(2) + '01234567';
const id = 'neutral-campaign-' + hex;
const removeLongWords = (required: { readonly text: string }) => {
  let count = 0;
  const text = required.text.replace(/[A-Za-z0-9_-]{40,}/g, () => { count += 1; return '[removed]'; }).replace(/(api_key=|Bearer )\S+/g, () => { count += 1; return '[removed]'; });
  return { text, secretRedacted: count > 0, count };
};

describe('holdsOpaqueToken', () => {
  it.each([
    ['bare mixed', mixed],
    ['words around', 'please use ' + mixed + ' for this'],
    ['bare hex', hex],
    ['dotted', mixed.slice(0, 18) + '.' + mixed.slice(0, 18) + '.' + mixed.slice(0, 18)],
    ['line break', mixed.slice(0, 24) + '\n' + mixed.slice(24)],
    ['line break after words', 'here it is:\n' + mixed.slice(0, 24) + '\n' + mixed.slice(24)],
    ['space break', mixed.slice(0, 24) + ' ' + mixed.slice(24)],
    ['credential prefix', 'key-' + hex],
    ['credential word in prefix', 'neutral-token-' + hex],
    ['underscore prefix', 'abcde_' + hex],
    ['vowel-less prefix', 'pqrx-' + hex],
    ['glued to a path', '/data/' + mixed],
  ])('refuses %s', (_name, text) => {
    expect(mayHoldToken({ text })).toBe(true);
    expect(holdsOpaqueToken({ text })).toBe(true);
  });
  it.each([
    ['prefixed id', 'open ' + id + ' please'],
    ['id ending a sentence', 'Look at ' + id + '.'],
    ['quoted id', 'Pause "' + id + '" now'],
    ['assigned id', 'campaign_id=' + id],
    ['prefixed uuid', 'campaign-01234567-89ab-cdef-0123-456789abcdef'],
    ['url', 'see https://example.com/a/' + mixed + '?x=' + hex],
    ['path', '/Users/someone/Documents/Campaigns/final-report-2026-11-05-version-two.pdf'],
    ['slug', 'spring-sale-2026-facebook-retargeting-audience-v2-final'],
    ['digits', 'order ' + '1234567890'.repeat(5)],
    ['camel case', 'CustomerPortalDashboardAnalyticsMonthlySummaryReport'],
    ['word list', 'facebook\ninstagram\nlinkedin\npinterest\nyoutube\ntiktok'],
    ['short list', 'item1\nitem2\nitem3\nitem4\nitem5\nitem6\nitem7\nitem8\nitem9'],
    ['uuid list', '01234567-89ab-cdef-0123-456789abcdef\nfedcba98-7654-3210-fedc-ba9876543210'],
    ['prose', 'Write me a long email about the spring sale, with a friendly tone and a clear call to action.\nThanks'],
    ['email', 'someone.with.a.really.long.name@marketing.example.com'],
  ])('passes %s', (_name, text) => {
    expect(holdsOpaqueToken({ text })).toBe(false);
  });
});

describe('wrapped runs', () => {
  it('finds one-word line runs and skips prose lines', () => {
    expect(oneWordLineRuns({ text: 'two words\nabc\ndef\n\nghi\nsolo words\nend' })).toEqual([['abc', 'def']]);
    expect(wrappedWordRuns({ text: 'a'.repeat(20) + ' ' + 'b'.repeat(5) })).toEqual([['a'.repeat(20), 'b'.repeat(5)]]);
    expect(wrappedWordRuns({ text: 'short words never join up at all' })).toEqual([]);
  });
  it('does not gate ordinary prose', () => {
    expect(mayHoldToken({ text: 'A short note about the spring sale that goes on for a while.' })).toBe(false);
  });
});

describe('redactKeepingSafeIds', () => {
  it('keeps prefixed ids and still removes other long words', () => {
    const result = redactKeepingSafeIds({ text: id + ' and ' + mixed, redact: removeLongWords });
    expect(result).toEqual({ text: id + ' and [removed]', secretRedacted: true, count: 1 });
  });
  it.each(['api_key=', 'Bearer ', 'password: ', 'my api key is ', 'secret '])('never restores an id after %s', label => {
    expect(redactKeepingSafeIds({ text: label + id, redact: removeLongWords }).text).not.toContain(id);
  });
  it('does not touch credential-shaped prefixes', () => {
    expect(redactKeepingSafeIds({ text: 'key-' + hex, redact: removeLongWords }).text).toBe('[removed]');
  });
  it('survives text that already holds the stand-in', () => {
    const text = 'omsafeid0z ' + id;
    expect(redactKeepingSafeIds({ text, redact: removeLongWords }).text).toBe(text);
  });
  it('sends labelled secret answers straight to the redactor', () => {
    const redact = (required: { readonly text: string }, optional?: { readonly secretField?: boolean }) => ({ text: optional?.secretField ? '[removed]' : required.text, secretRedacted: Boolean(optional?.secretField), count: 0 });
    expect(redactKeepingSafeIds({ text: id, redact }, { secretField: true }).text).toBe('[removed]');
  });
});
