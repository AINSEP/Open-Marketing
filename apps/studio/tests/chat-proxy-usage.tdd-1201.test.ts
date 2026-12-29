/** @vitest-environment jsdom */
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { sampleReplyUsage, usageEvents } from '../src/features/chat-run/index.js';
import { sandboxProxyUrl } from '../src/widgets/om-chat/sandbox-proxy-url.js';

function generatedValues(required: { seed: number; count: number; modulus: number }): number[] {
  let seed = required.seed;
  return Array.from({ length: required.count }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % required.modulus;
  });
}

function expectDataProxy(required: { location: URL }) {
  const proxy = sandboxProxyUrl({ location: required.location });
  expect(proxy.protocol).toBe('data:');
  const html = decodeURIComponent(proxy.pathname.slice(proxy.pathname.indexOf(',') + 1));
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!script) throw new Error('No sandbox bootstrap script');

  const parent = window;
  const sandbox = Object.assign(new EventTarget(), { parent });
  const card = document.implementation.createHTMLDocument();
  const ready = vi.spyOn(parent, 'postMessage');
  const origin = required.location.origin;
  try {
    runInNewContext(script, { window: sandbox, document: card });
    expect(ready.mock.calls).toEqual([[{ method: 'ui/notifications/sandbox-proxy-ready', params: {} }, origin]]);
  } finally { ready.mockRestore(); }

  const data = { method: 'ui/notifications/sandbox-resource-ready', params: { html: '<main>Preview card</main>' } };
  sandbox.dispatchEvent(Object.assign(new Event('message'), { origin: 'https://unrelated.example.test', source: parent, data }));
  sandbox.dispatchEvent(Object.assign(new Event('message'), { origin, source: {}, data }));
  expect(card.body.textContent).toBe('');
  sandbox.dispatchEvent(Object.assign(new Event('message'), { origin, source: parent, data }));
  expect(card.querySelector('main')?.textContent).toBe('Preview card');
}

describe('sandboxProxyUrl', () => {
  it('P01 keeps generated explicit loopback ports on the same-origin sandbox route', () => {
    for (const value of generatedValues({ seed: 721, count: 32, modulus: 64512 })) {
      const port = value + 1024;
      const location = new URL('http://127.0.0.1:' + port + '/studio?view=chat');
      expect(sandboxProxyUrl({ location }).href).toBe('http://127.0.0.1:' + port + '/sandbox-proxy');
    }
  });

  it('P02 binds the fallback page to loopback when no port is explicit', () => {
    expectDataProxy({ location: new URL('http://127.0.0.1/studio') });
  });

  it('P03 binds other hosts to their own origins even with an explicit port', () => {
    for (const host of ['localhost', '[::1]', '127.0.0.1.example.test', 'studio.example.test']) {
      expectDataProxy({ location: new URL('https://' + host + ':8443/studio') });
    }
  });

  it('P04 refuses an invalid port and accepts a corrected loopback location', () => {
    const location = { hostname: '127.0.0.1', origin: 'http://127.0.0.1:3210', port: '65536' };
    expect(() => sandboxProxyUrl({ location })).toThrow(TypeError);
    expect(sandboxProxyUrl({ location: { ...location, port: '3210' } }).href).toBe('http://127.0.0.1:3210/sandbox-proxy');
  });
});

describe('usageEvents', () => {
  it('U01 forwards time and token counts, including zero, without money', () => {
    expect(usageEvents({ usage: { kind: 'usage', durationMs: 1234, inputTokens: 0, outputTokens: 47 } })).toEqual([
      { kind: 'usage', durationMs: 1234, inputTokens: 0, outputTokens: 47 },
      { kind: 'ext', name: 'om.usage-tokens', data: { count: 47 } },
    ]);
  });

  it('U02 adds no token total when the model reported no counts', () => {
    expect(usageEvents({ usage: { kind: 'usage' } })).toEqual([{ kind: 'usage' }]);
  });

  it('U03 marks sample usage and gives it no price', () => {
    const events = usageEvents({ usage: sampleReplyUsage, sample: true });
    expect(events[0]).not.toHaveProperty('costUsd');
    expect(events[1]).toEqual({ kind: 'ext', name: 'om.sample-usage', data: {} });
  });
});
