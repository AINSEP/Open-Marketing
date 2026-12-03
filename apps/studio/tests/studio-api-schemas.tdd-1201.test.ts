import { describe, expect, it } from 'vitest';
import { displayId, leadDisplaySchema, leadStageRequestSchema, oauthClientSetSchema, pluginOAuthStatusSchema } from '../src/shared/api/lead-oauth.js';
import { sampleSnapshot } from '../src/shared/api/sample-data.js';
import { snapshotPagesSchema } from '../src/shared/api/snapshot-pages.js';
import { parseStudioSnapshot } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

const lead = { leadId: 'owner-inbox', source: { kind: 'form', ref: 'signup' }, stage: 'new', revision: 1, erased: false,
  attribution: { campaign: null } };
const stage = { leadId: 'owner-inbox', to: 'qualified', expectedRevision: 1, changeId: 'qualify-once' };

describe('lead and OAuth boundaries', () => {
  it('L01 round-trips generated identifiers as opaque values', () => {
    let seed = 31;
    const lengths = [1, 256, ...Array.from({ length: 30 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % 256 + 1;
    })];
    for (const length of lengths) {
      const id = 'É:'.repeat(length).slice(0, length);
      expect(displayId.parse(JSON.parse(JSON.stringify(id)))).toBe(id);
    }
  });

  it('L02 rejects empty and oversized display identifiers before a valid retry', () => {
    for (const id of ['', 'x'.repeat(257)]) expect(displayId.safeParse(id).success).toBe(false);
    expect(displayId.parse('lead-retry')).toBe('lead-retry');
  });

  it('L03 exposes only the inbox display fields', () => {
    const wire = { ...lead, rawContact: 'private-fixture', source: { ...lead.source, internalId: 'private-source' } };
    expect(leadDisplaySchema.parse(wire)).toEqual(lead);
  });

  it('L04 reserves a safe integer for the next lead revision', () => {
    const request = { ...stage, expectedRevision: Number.MAX_SAFE_INTEGER - 1 };
    expect(leadStageRequestSchema.parse(request)).toEqual(request);
    expect(leadStageRequestSchema.safeParse({ ...stage, expectedRevision: Number.MAX_SAFE_INTEGER }).success).toBe(false);
  });

  it('L05 rejects additional fields on a lead update', () => {
    const result = leadStageRequestSchema.safeParse({ ...stage, stage: 'won' });
    expect(result.error?.issues.map(({ code, path }) => ({ code, path }))).toEqual([{ code: 'unrecognized_keys', path: [] }]);
  });

  it('L06 rejects null clients at the save boundary and preserves provider parameters', () => {
    const clear = { pluginId: 'sample-oauth-service', client: null };
    expect(oauthClientSetSchema.safeParse(clear).error?.issues[0].path).toEqual(['client']);
    const set = { ...clear, client: { clientId: 'studio', tenant: 'second-account', clientSecret: 'fixture' } };
    expect(oauthClientSetSchema.parse(set)).toEqual(set);
  });

  it('L07 rejects invalid OAuth vendor parameters before accepting a repaired client', () => {
    const request = { pluginId: 'sample-oauth-service', client: { clientId: 'studio', tenant: 't'.repeat(2048), clientSecret: 's'.repeat(8192) } };
    for (const client of [{ ...request.client, tenant: 42 }, { ...request.client, tenant: 'x'.repeat(2049) },
      { ...request.client, clientSecret: 's'.repeat(8193) }]) {
      expect(oauthClientSetSchema.safeParse({ ...request, client }).success).toBe(false);
    }
    expect(oauthClientSetSchema.parse(request)).toEqual(request);
  });

  it('L08 accepts browser and credential status variants and rejects malformed status', () => {
    const pending = { status: 'pending' };
    const configured = { configured: true, clientId: 'studio', credentialCards: [], connections: [], connectionsCursor: null };
    expect(pluginOAuthStatusSchema.parse(pending)).toEqual(pending);
    expect(pluginOAuthStatusSchema.parse(configured)).toEqual(configured);
    expect(pluginOAuthStatusSchema.safeParse({ status: 'unknown' }).success).toBe(false);
  });
});

describe('snapshot page boundary', () => {
  const snapshot = sampleSnapshot({ clock: testRuntime().runtime.clock });
  const pages = snapshot.pages!;

  it('S01 round-trips snapshot pages including null costs and restatement links', () => {
    expect(snapshotPagesSchema.parse(JSON.parse(JSON.stringify(pages)))).toEqual(pages);
  });

  it('S02 preserves a full ordered creative page and refuses the first row over the cap', () => {
    let seed = 531;
    const rows = Array.from({ length: 101 }, (_, index) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return { ...pages.creative.generations[0], id: 'generation-' + index, title: 'Study ' + seed };
    });
    const withRows = ({ generations }: { generations: typeof rows }) => ({ ...pages, creative: { ...pages.creative, generations } });
    expect(snapshotPagesSchema.parse(withRows({ generations: rows.slice(0, 100) })).creative.generations).toEqual(rows.slice(0, 100));
    expect(snapshotPagesSchema.safeParse(withRows({ generations: rows })).error?.issues[0].path).toEqual(['creative', 'generations']);
  });

  it('S03 rejects a live campaign draft and accepts the corrected paused draft', () => {
    const withStatus = ({ status }: { status: string }) => ({ ...pages, campaigns: {
      ...pages.campaigns, drafts: [{ ...pages.campaigns.drafts[0], status }],
    } });
    expect(snapshotPagesSchema.safeParse(withStatus({ status: 'active' })).error?.issues[0].path).toEqual(['campaigns', 'drafts', 0, 'status']);
    expect(snapshotPagesSchema.parse(withStatus({ status: 'paused' })).campaigns.drafts).toEqual([pages.campaigns.drafts[0]]);
  });

  it('S04 rejects an unapproved property on an asset row', () => {
    const wire = { ...pages, creative: { ...pages.creative, assets: [{ ...pages.creative.assets[0], storageKey: 'private-asset' }] } };
    expect(snapshotPagesSchema.safeParse(wire).error?.issues[0].path).toEqual(['creative', 'assets', 0]);
  });

  it('S05 rejects overlong report evidence and preserves the corrected maximum-length value', () => {
    const wire = ({ gap }: { gap: string }) => ({ ...pages, operations: { ...pages.operations, reports: [{ ...pages.operations.reports[0], gaps: [gap] }] } });
    expect(snapshotPagesSchema.safeParse(wire({ gap: 'a'.repeat(1025) })).error?.issues[0].path).toEqual(['operations', 'reports', 0, 'gaps', 0]);
    expect(snapshotPagesSchema.parse(wire({ gap: 'a'.repeat(1024) })).operations.reports[0].gaps).toEqual(['a'.repeat(1024)]);
  });

  it('S06 refuses unknown remote-stop evidence at its snapshot row', () => {
    const wire = { ...pages, campaigns: { ...pages.campaigns, halts: [{ ...pages.campaigns.halts[0], remoteStop: 'silently_succeeded' }] } };
    expect(snapshotPagesSchema.safeParse(wire).error?.issues[0].path).toEqual(['campaigns', 'halts', 0, 'remoteStop']);
  });

  it('S07 reads a legacy snapshot without the optional page payload', () => {
    const { pages: omitted, ...legacy } = snapshot;
    expect(parseStudioSnapshot({ input: legacy })).toEqual({ ok: true, value: legacy });
  });
});

it('L09 rejects a zero lead revision and preserves the first valid revision', () => {
  const invalid = leadDisplaySchema.safeParse({ ...lead, revision: 0 });
  expect(invalid.error?.issues.map(({ code, path }) => ({ code, path }))).toEqual([{ code: 'too_small', path: ['revision'] }]);
  expect(leadDisplaySchema.parse(lead).revision).toBe(1);
});

it('L10 rejects an unsupported lead source at the source kind field', () => {
  const invalid = leadDisplaySchema.safeParse({ ...lead, source: { kind: 'spreadsheet', ref: 'candidate' } });
  expect(invalid.error?.issues.map(({ code, path }) => ({ code, path }))).toEqual([{ code: 'invalid_value', path: ['source', 'kind'] }]);
});

it('L11 refuses extra OAuth owner metadata beyond the public client request', () => {
  const wire = { pluginId: 'sample-oauth-service', client: { clientId: 'studio' }, ownerId: 'different-owner' };
  expect(oauthClientSetSchema.safeParse(wire).error?.issues.map(({ code, path }) => ({ code, path })))
    .toEqual([{ code: 'unrecognized_keys', path: [] }]);
});

it('S08 rejects negative creative cost evidence and preserves actual zero', () => {
  const pages = sampleSnapshot({ clock: testRuntime().runtime.clock }).pages!;
  const wire = ({ minorUnits }: { minorUnits: number }) => ({ ...pages, creative: {
    ...pages.creative, generations: [{ ...pages.creative.generations[0], actual: { minorUnits, currency: 'USD' } }],
  } });
  expect(snapshotPagesSchema.safeParse(wire({ minorUnits: -1 })).error?.issues[0].path)
    .toEqual(['creative', 'generations', 0, 'actual', 'minorUnits']);
  expect(snapshotPagesSchema.parse(wire({ minorUnits: 0 })).creative.generations[0].actual).toEqual({ minorUnits: 0, currency: 'USD' });
});

it('S09 refuses undeclared snapshot page sections at the boundary', () => {
  const pages = sampleSnapshot({ clock: testRuntime().runtime.clock }).pages!;
  const rejected = snapshotPagesSchema.safeParse({ ...pages, credentials: { session: 'fixture' } });
  expect(rejected.error?.issues.map(({ code, path }) => ({ code, path }))).toEqual([{ code: 'unrecognized_keys', path: [] }]);
});
