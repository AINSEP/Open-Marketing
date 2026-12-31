import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { readCliDiagnostics } from '../src/composition/agent-cli-diagnostics.js';

it('records that a CLI run could not be cancelled or closed', async () => {
    const stream = new PassThrough();
    const receive = vi.fn();
    readCliDiagnostics({ stream, receive });
    const runId = '11111111-1111-4111-8111-111111111111';
    for (const outcome of ['cancel_failed', 'finish_failed'])
        stream.write(JSON.stringify({ service: 'om-agent', operation: 'agent.cli.progress', runId, outcome }) + '\n');
    await vi.waitFor(() => expect(receive.mock.calls.map(([value]) => value.outcome)).toEqual(['cancel_failed', 'finish_failed']));
});

it('records a native CLI error with its credentials removed', async () => {
    const stream = new PassThrough();
    const receive = vi.fn();
    readCliDiagnostics({ stream, receive, exactSecrets: ['control-token-value'] });
    const runId = '11111111-1111-4111-8111-111111111111';
    stream.write(JSON.stringify({ service: 'om-agent', operation: 'agent.cli.progress', runId, outcome: 'native_error',
        vendorMessage: 'error (cli_failed): rejected control-token-value' }) + '\n');
    await vi.waitFor(() => expect(receive).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'native_error', vendorMessage: expect.stringContaining('rejected') })));
    expect(JSON.stringify(receive.mock.calls)).not.toContain('control-token-value');
});

it('diagnostic regression keeps stderr classification without private bytes', async () => {
    const stream = new PassThrough();
    const receive = vi.fn();
    readCliDiagnostics({ stream, receive });
    stream.end('TypeError: private conversation\n{"private":"text"}');
    await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(2));
    expect(receive.mock.calls[0]![0]).toMatchObject({ outcome: 'stderr', vendorMessage: 'TypeError' });
    expect(JSON.stringify(receive.mock.calls)).not.toContain('private');
});
