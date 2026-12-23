import { describe, expect, it } from 'vitest';
import { connectionOptions, keepSelected, pluginOptions } from '../src/entities/integrations/ad-connections.hooks.js';
import { withPlugin } from '../src/pages/tracking/model/tracking.hooks.js';

const row = ({ connectionId }: { connectionId: string }) => ({ connectionId, pluginId: 'fixture-ads', name: 'Fixture Ads', status: 'saved' as const });
const account = { pluginId: 'fixture-ads', connectionId: 'main', accountId: '42', label: 'Main account' };

describe('choosing ad connections by name', () => {
  it('names one connection by its plugin and tells two of one plugin apart', () => {
    expect(connectionOptions({ connections: [row({ connectionId: 'main' })] })).toEqual([{ value: 'main', label: 'Fixture Ads' }]);
    expect(connectionOptions({ connections: [row({ connectionId: 'main' }), row({ connectionId: 'second' })] }).map(option => option.label))
      .toEqual(['Fixture Ads (main)', 'Fixture Ads (second)']);
    expect(pluginOptions({ connections: [row({ connectionId: 'main' }), row({ connectionId: 'second' })] })).toEqual([{ value: 'fixture-ads', label: 'Fixture Ads' }]);
  });
  it('keeps a chosen value that left the list', () => {
    expect(keepSelected({ options: [], value: 'gone', label: 'gone (not connected)' })).toEqual([{ value: 'gone', label: 'gone (not connected)' }]);
    expect(keepSelected({ options: [], value: '', label: 'unused' })).toEqual([]);
  });
  it('prefills the only account and never replaces a typed one', () => {
    const blank = { pluginId: '', accountId: '', vendorCampaignId: '' };
    const chosen = withPlugin({ key: blank, pluginId: 'fixture-ads', account });
    expect(chosen.accountId).toBe('42');
    expect(withPlugin({ key: chosen, pluginId: '', account })).toEqual(blank);
    expect(withPlugin({ key: { ...blank, accountId: '7' }, pluginId: 'fixture-ads', account }).accountId).toBe('7');
  });
});
