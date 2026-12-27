/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Shell } from '../src/app/shell/Shell.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

afterEach(cleanup);

it('shows pending and finished erasure status through the existing read tool', async () => {
  const host = testStudio({ hashRoutes: true });
  const tool = vi.fn<NonNullable<StudioApiPort['tool']>>().mockImplementation(async () => ({
    ok: true, value: { status: 'completed', output: { requestId: 'request-1', status: 'pending', phase: 'attest',
      summary: { state: 'Processing is blocked while erasure finishes.', note: 'New submissions cannot create a lead.' } } },
  }));
  try {
    render(createElement(Shell, { ...host.props, api: { ...host.props.api, tool } }));
    window.location.hash = '#settings?tab=privacy';
    const panel = await screen.findByRole('tabpanel', { name: 'Privacy' });
    const fields = within(panel);
    expect(tool.mock.calls.some(([input]) => input.call.name === 'om_privacy_status')).toBe(false);
    fireEvent.change(await fields.findByLabelText('Erasure request ID'), { target: { value: 'request-1' } });
    fireEvent.click(fields.getByRole('button', { name: 'Check status' }));
    expect(await fields.findByText('Finishing up')).toBeDefined();
    expect(fields.queryByText('Done')).toBeNull();
    expect(tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({
      name: 'om_privacy_status', input: { requestId: 'request-1' },
    }) }));
    tool.mockResolvedValueOnce({ ok: true, value: { status: 'completed', output: { requestId: 'request-1', status: 'complete',
      phase: 'attest', summary: { state: 'Erasure is complete.', note: 'New submissions cannot create a lead.' } } } });
    fireEvent.click(fields.getByRole('button', { name: 'Check status' }));
    expect(await fields.findByText('Done')).toBeDefined();
  } finally { host.dispose(); }
});
