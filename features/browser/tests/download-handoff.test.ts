import { describe, expect, it, vi } from 'vitest';
import type { BrowserActReceipt, CallContext } from '@open-marketing/contracts';
import { createBrowserDownloadHandoff } from '../index.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'finance' },
  principal: { kind: 'agent', agentInstanceId: 'agent', runId: 'run-one' }, correlationId: 'trace', traceId: 'trace' };

function fixture() {
  const now = vi.fn(() => 1_000);
  const upload = vi.fn(async () => ({ ok: true as const, value: { assetId: 'asset', sha256: 'digest' } }));
  const handoff = createBrowserDownloadHandoff({ ids: { next: () => 'opaque-file' }, clock: { now }, upload });
  const openBytes = vi.fn(async () => new Uint8Array(651));
  const download = { name: 'invoice-3.pdf', bytes: 651, openBytes };
  const receipt: BrowserActReceipt = { status: 'sent', observed: { navigated: false, download } };
  const filed = { context, handle: 'opaque-file', folder: 'Finance' };
  return { handoff, receipt, openBytes, upload, filed, now };
}

describe('browser PDF handoff', () => {
  it('refuses cross-workspace and cross-run redemption before reading any bytes', async () => {
    const f = fixture();
    const output = f.handoff.stage({ context, receipt: f.receipt });
    expect(output.observed.download).toEqual({ name: 'invoice-3.pdf', bytes: 651, handle: 'opaque-file' });
    const crossWorkspace = { ...context, scope: { ...context.scope, workspaceId: 'foreign' } };
    const crossRun = { ...context, principal: { kind: 'agent' as const, agentInstanceId: 'agent', runId: 'run-two' } };
    for (const foreign of [crossWorkspace, crossRun])
      expect(await f.handoff.importFile({ ...f.filed, context: foreign })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(f.openBytes).not.toHaveBeenCalled();
    expect(f.upload).not.toHaveBeenCalled();
    expect(await f.handoff.importFile(f.filed)).toMatchObject({ ok: true, value: { folder: 'Finance', bytes: 651 } });
    expect(await f.handoff.importFile(f.filed)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(f.upload).toHaveBeenCalledTimes(1);
  });

  it('does not open an oversize or expired download', async () => {
    const f = fixture();
    const oversized = { ...f.receipt.observed.download!, bytes: 5 * 1024 * 1024 };
    expect(f.handoff.stage({ context, receipt: { ...f.receipt, observed: { navigated: false, download: oversized } } }).observed.download)
      .not.toHaveProperty('handle');
    f.handoff.stage({ context, receipt: f.receipt });
    f.now.mockReturnValue(700_000);
    expect(await f.handoff.importFile(f.filed)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(f.openBytes).not.toHaveBeenCalled();
  });
});
