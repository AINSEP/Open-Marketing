import type { ServerResponse } from 'node:http';
import { sendWebResponse } from '@jini-ai/http-kit/node-bridge';
import type { HttpResponse } from '../ports.js';

type ResponseStream = NonNullable<HttpResponse['stream']>;

/** Adapt the route's byte iterator to the web writer with no queue ahead of socket demand. */
function webStream({ stream }: { stream: ResponseStream }): ReadableStream<Uint8Array> {
    const iterator = stream.chunks[Symbol.asyncIterator]();
    return new ReadableStream({
        async pull(controller) {
            try {
                const chunk = await iterator.next();
                if (!chunk.done) { controller.enqueue(chunk.value); return; }
                await stream.cancel({});
                controller.close();
            } catch (cause) {
                await stream.cancel({});
                controller.error(cause);
            }
        },
        cancel: () => stream.cancel({}),
    }, { highWaterMark: 0 });
}

function responseBody({ response }: { response: HttpResponse }): BodyInit | null {
    if (response.stream) return webStream({ stream: response.stream });
    if ([204, 205, 304].includes(response.status)) return null;
    if (!response.contentType) return JSON.stringify(response.body) ?? null;
    const body = response.body;
    if (typeof body === 'string') return body;
    if (body instanceof Uint8Array) return new Uint8Array(body);
    if (body == null) return null;
    throw new TypeError('Invalid raw HTTP response body');
}

/** Keep OM's wire envelope and let Jini handle headers, backpressure and disconnects. */
export async function sendResponse({ outgoing, response }: { outgoing: ServerResponse; response: HttpResponse }): Promise<void> {
    const headers = { 'content-type': response.contentType ?? 'application/json; charset=utf-8', ...response.headers };
    const web = new Response(responseBody({ response }), { status: response.status, headers });
    await sendWebResponse({ response: web, res: outgoing }, { defaultHeaders: true, closeOnError: true });
}
