import { it, expect, vi } from 'vitest';
import { createAgentApp } from '../src/index.js';
import { handleControl } from '../src/inbound/control.js';
import type { JiniRuntimePort } from '../src/ports.js';
it('agent factory is inert; missing loopback credentials deny before body parsing', async () => {
 let started = 0; let parsed = false; const listener = { async start() { started++; return { ok: true as const, value: undefined }; }, async stop() { return { ok: true as const, value: undefined }; } };
 const auth = { verify() { return { ok: false as const, error: { code: 'unauthenticated' as const, message: 'missing', retryable: false } }; } };
 const unexpectedRuntimeCall = () => { throw new Error('Runtime must stay inert'); };
 const runtime: JiniRuntimePort = { startRun: unexpectedRuntimeCall, cancelRun: unexpectedRuntimeCall, events: unexpectedRuntimeCall };
 const credential = { kind: 'service-control' as const, bearer: 'test-only' };
 const app = createAgentApp({ listener, auth, runtime, credential }); expect(started).toBe(0); await app.start({}); expect(started).toBe(1); await app.stop({});
 const result = await handleControl({ request: { path: '/internal/v1/runs', method: 'POST', get body() { parsed = true; throw new Error('tainted'); } }, auth, credential, runtime });
 expect(result.status).toBe(401); expect(parsed).toBe(false);
});

it('checks the owner and chat identity before closing a live conversation', async () => {
 const unexpected = () => { throw new Error('Unexpected run operation'); };
 const closeLiveChat = vi.fn(async () => ({ ok: true as const, value: { closed: true as const } }));
 const runtime: JiniRuntimePort = { startRun: unexpected, cancelRun: unexpected, events: unexpected, closeLiveChat };
 const credential = { kind: 'service-control' as const, bearer: 'test-only' };
 const auth = { verify: () => ({ ok: true as const, value: undefined }) };
 const request = { path: '/internal/v1/live-chats/close', method: 'POST' as const };
 const invalid = await handleControl({ request: { ...request, body: { chatId: 'chat' } }, runtime, credential, auth });
 expect(invalid.status).toBe(400);
 expect(closeLiveChat).not.toHaveBeenCalled();
 const identity = { chatId: 'chat', principalId: 'owner' };
 const valid = await handleControl({ request: { ...request, body: identity }, runtime, credential, auth });
 expect(valid).toEqual({ status: 200, body: { ok: true, value: { closed: true } } });
 expect(closeLiveChat).toHaveBeenCalledExactlyOnceWith(identity);
});
