import { expect, it, vi } from 'vitest';
import { readChoices } from '../src/ad-choices.ts';
import { createFixtureDependencies, fixtureContext as context } from '../src/fixture.ts';

it('queries the selected resource once and reports both overflow and provider continuation', async () => {
  const results = Array.from({ length: 101 }, (_, i) => ({ campaign: { id: String(i + 1) } }));
  const request = vi.fn().mockResolvedValueOnce({ ok: true, value: { results } })
    .mockResolvedValue({ ok: true, value: { results: [{ userList: { id: '9', name: ' Readers ' } }], nextPageToken: 'more' } });
  const dependencies = createFixtureDependencies({ transport: { request } });
  const page = await readChoices({ dependencies, context, input: { kind: 'campaign' } });
  expect(page.ok && page.value.items.length).toBe(100);
  expect(page).toMatchObject({ ok: true, value: { hasMore: true } });
  expect(request.mock.calls[0]![0].body.query).toContain("campaign.status != 'REMOVED'");
  expect(await readChoices({ dependencies, context, input: { kind: 'audience' } })).toEqual({
    ok: true, value: { items: [{ id: '9', label: 'Readers' }], hasMore: true } });
  expect(request.mock.calls[1]![0].body.query).toContain('FROM user_list');
  expect(request).toHaveBeenCalledTimes(2);
});

it('refuses invalid identifiers and stops cancelled reads before dispatch', async () => {
  const request = vi.fn().mockResolvedValue({ ok: true, value: { results: [{ campaign: { id: '0' } }] } });
  const dependencies = createFixtureDependencies({ transport: { request } });
  const call = { dependencies, context, input: { kind: 'campaign' as const } };
  expect(await readChoices(call)).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(await readChoices(call, { signal: AbortSignal.abort() })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  expect(request).toHaveBeenCalledOnce();
});

