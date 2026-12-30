/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { campaignDetailSchema } from '@open-marketing/campaign-wire';
import { createSampleStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { useCampaignDetail } from '../src/widgets/workspace-canvas/ui/CampaignDetail.hooks.js';
import { completedTool } from './support/addon-calls.js';
import { testRuntime } from './support/runtime.js';
import { TestStudioUi } from './support/studio.js';

type Tool = NonNullable<StudioApiPort['tool']>;
const sent = campaignDetailSchema.parse({ id: 'sent-campaign', title: 'Sent campaign', status: 'paused', detail: 'Fixture campaign',
  localState: 'paused', revision: 3, deploymentOperationId: 'deployment-1' });
const local = campaignDetailSchema.parse({ id: 'local-campaign', title: 'Local campaign', status: 'draft', detail: 'Fixture campaign', localState: 'draft', revision: 1 });

afterEach(cleanup);

function fixture({ row, tool }: { row: typeof sent; tool: Tool }) {
  const { runtime } = testRuntime();
  const api: StudioApiPort = { ...createSampleStudioApi({ runtime }), tool: vi.fn<Tool>(tool) };
  const refresh = vi.fn();
  const view = renderHook(useCampaignDetail, { initialProps: { row, api, runtime, refresh }, wrapper: TestStudioUi });
  return { ...view, api, refresh };
}

it('pauses a sent campaign at the ad platform through om_campaign_pause and refreshes', async () => {
  const f = fixture({ row: sent, tool: async () => completedTool({ output: { campaignId: sent.id, status: 'paused', remoteCampaigns: 1 } }) });
  expect(f.result.current.sent).toBe(true);
  expect(f.result.current.editable).toBe(false);
  expect(f.result.current.sentActions.map(action => action.id)).toEqual(['duplicate']);
  await act(async () => { f.result.current.pause(); await vi.waitFor(() => expect(f.refresh).toHaveBeenCalled()); });
  expect(f.api.tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_campaign_pause', input: { campaignId: sent.id } }) }));
  expect(f.result.current.status).toBe('Paused at the ad platform.');
  expect(f.result.current.notice).toBe('');
});

it('never claims a pause the ad platform did not confirm', async () => {
  const f = fixture({ row: sent, tool: async () => completedTool({ output: { campaignId: sent.id, status: 'unknown', remoteCampaigns: 1 } }) });
  await act(async () => { f.result.current.pause(); await vi.waitFor(() => expect(f.refresh).toHaveBeenCalled()); });
  expect(f.result.current.status).toBe('');
  expect(f.result.current.notice).toBe('We couldn’t verify the change. Check status before trying again.');
});

it.each(['cancelled', 'expired'] as const)('does not say a %s pause changed nothing', async code => {
  const f = fixture({ row: sent, tool: async () => ({ ok: false, error: { code, message: 'Capability deadline or cancellation', retryable: false } }) });
  act(() => { f.result.current.pause(); });
  // State written inside an act scope is only published when it closes, so wait outside it.
  await waitFor(() => expect(f.result.current.notice).toBe('The pause may already have taken effect. It is safe to try again.'));
});

it('offers no ad-platform pause for a campaign that was never sent', () => {
  const f = fixture({ row: local, tool: async () => { throw new Error('No tool call expected'); } });
  expect(f.result.current.sent).toBe(false);
  expect(f.result.current.editable).toBe(true);
});
