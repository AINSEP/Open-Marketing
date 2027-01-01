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

it('keeps only checked process facts from an agent exit frame', async () => {
    const { spawn } = await import('node:child_process');
    const facts = { exitCode: 17, signal: null, attempt: 2, durationMs: 23, stderrTail: 'ECONNREFUSED' };
    const frame = { service: 'om-agent', operation: 'agent.cli.progress', runId: 'fixture', outcome: 'child_exited',
        process: { ...facts, argv: 'private-message fixture-key' } };
    const child = spawn(process.execPath, ['-e', 'console.error(process.argv[1])', JSON.stringify(frame)]);
    const saved: object[] = [];
    readCliDiagnostics({ stream: child.stderr, receive(value) { saved.push(value); } });
    await new Promise<void>(resolve => child.once('close', () => resolve()));
    expect(saved).toEqual([{ runId: 'fixture', outcome: 'child_exited', process: facts }]);
});

it('forwards checked service failures from agent stderr', () => {
    const stream = new PassThrough();
    const saved: object[] = [];
    readCliDiagnostics({ stream, receive() {}, service: event => saved.push(event) });
    for (const [operation, outcome, vendorMessage] of [['agent.http.request', 'unavailable', 'TypeError'], ['agent.cli.inventory', 'fallback', 'discovery_pending']])
        stream.write(JSON.stringify({ service: 'om-agent', operation, outcome, vendorMessage, body: 'fixture-key' }) + '\n');
    expect(saved).toEqual([{ operation: 'agent.http.request', outcome: 'unavailable', vendorMessage: 'TypeError' },
        { operation: 'agent.cli.inventory', outcome: 'fallback', vendorMessage: 'discovery_pending' }]);
});

it('drains a final split frame without a trailing newline', async () => {
    const stream = new PassThrough();
    const receive = vi.fn();
    readCliDiagnostics({ stream, receive });
    const frame = JSON.stringify({ service: 'om-agent', operation: 'agent.cli.progress', runId: 'fixture', outcome: 'child_exited' });
    stream.write(frame.slice(0, 10));
    stream.end(frame.slice(10));
    await new Promise<void>(resolve => stream.once('end', resolve));
    expect(receive).toHaveBeenCalledOnce();
});

it('admits only fixed model cause facts with the exact run id', () => {
 const stream = new PassThrough();
 const service = vi.fn();
 readCliDiagnostics({ stream, service, receive: vi.fn() });
 const frame = { service: 'om-agent', operation: 'agent.model', runId: 'run', outcome: 'turn', vendorMessage: 'ECONNRESET' };
 stream.write(JSON.stringify(frame) + '\n');
 stream.write(JSON.stringify({ ...frame, vendorMessage: 'private' }) + '\n');
 expect(service.mock.calls).toEqual([[{ operation: frame.operation, runId: 'run', outcome: 'turn', vendorMessage: 'ECONNRESET' }]]);
});

it('links a checked model failure to its run in local evidence', () => {
 const stream = new PassThrough();
 const record = vi.fn();
 readCliDiagnostics({ stream, receive: vi.fn(), reporter: { record } });
 stream.write(JSON.stringify({ service: 'om-agent', operation: 'agent.model', runId: 'fixture-run',
  outcome: 'turn', vendorMessage: 'ECONNRESET' }) + '\n');
 expect(record).toHaveBeenCalledWith(expect.objectContaining({ operation: 'agent.model', step: 'turn ECONNRESET' }),
  { attributes: { 'om.run_id': 'fixture-run' } });
});

it('links a model failure on a final line without a newline to its run', async () => {
 const stream = new PassThrough();
 const record = vi.fn();
 readCliDiagnostics({ stream, receive: vi.fn(), reporter: { record } });
 stream.end(JSON.stringify({ service: 'om-agent', operation: 'agent.model', runId: 'last-run',
  outcome: 'turn', vendorMessage: 'ECONNRESET' }));
 await new Promise<void>(resolve => stream.once('end', resolve));
 expect(record).toHaveBeenCalledOnce();
});
