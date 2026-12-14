/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it } from 'vitest';
import type { AddonSummary, RunEvent } from '@open-marketing/contracts';
import { OMChatPane } from '../src/widgets/om-chat/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

afterEach(cleanup);

function event({ sequence, kind, payload }: Pick<RunEvent, 'sequence' | 'kind' | 'payload'>): RunEvent {
  return { protocolVersion: 1, eventId: 'event-' + sequence, runId: 'install-run', correlationId: 'corr', traceId: 'trace', sequence, kind, payload };
}

it.each(['skill', 'agent-plugin'] as const)('shows the %s installation in chat as the existing server operation runs', async kind => {
  const host = testStudio();
  const releaseInstall = Promise.withResolvers<void>();
  const addon: AddonSummary = { kind, id: 'fixture-addon', name: 'Fixture package', description: 'Test package', version: '1', revision: '1', enabled: true };
  host.props.api.start = async () => ({ ok: true, value: { runId: 'install-run', status: 'pending', mode: 'model', expiresAt: 301000 } });
  host.props.api.events = async function* () {
    yield { ok: true, value: event({ sequence: 1, kind: 'tool_requested', payload: {
      type: 'tool_requested', call: { operationId: 'install', name: 'addons_install', input: { kind, upload: { kind: 'attachmentRef', ref: { id: 'upload', name: 'fixture.zip' } } } },
    } }) };
    await releaseInstall.promise;
    yield { ok: true, value: event({ sequence: 2, kind: 'tool_result', payload: {
      type: 'tool_result', operationId: 'install', result: { status: 'completed', output: addon },
    } }) };
    yield { ok: true, value: event({ sequence: 3, kind: 'ended', payload: {} }) };
  };
  try {
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Install my uploaded package.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const card = await screen.findByRole('status', { name: 'Add-on install' });
    expect(within(card).getByText('Install requested')).toBeDefined();
    expect(screen.queryByRole('dialog')).toBeNull();
    releaseInstall.resolve();
    await screen.findByText('Installed Fixture package');
    expect(screen.getAllByRole('status', { name: 'Add-on install' })).toHaveLength(1);
  } finally { releaseInstall.resolve(); cleanup(); host.dispose(); }
});
