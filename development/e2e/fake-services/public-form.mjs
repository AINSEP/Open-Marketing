import { request as httpRequest } from 'node:http';
import { loopback, desktopPort } from '../environment.mjs';

const routes = new Set(['GET /web-events.js', 'GET /consent/client.min.js', 'POST /consent', 'POST /c']);
const headers = ['host', 'origin', 'content-type', 'content-length', 'cookie', 'accept', 'user-agent'];

export function publicFormProxy({ contacts }) {
  let target;
  return {
    connect({ origin }) {
      const server = loopback({ address: origin });
      if (Number(server.port) === desktopPort || server.pathname !== '/' || server.search || server.hash)
        throw new Error('Public form target must be the isolated Studio origin');
      target = server;
    },
    serve({ request, response, url }) {
      const method = request.method;
      const form = (method === 'GET' || method === 'POST') && /^\/f\/[a-z0-9_-]+$/i.test(url.pathname);
      if (!form && !routes.has(method + ' ' + url.pathname)) return false;
      if (!target) response.writeHead(503).end();
      else forward({ request, response, url, target, contacts });
      return true;
    },
  };
}

function forward({ request, response, url, target, contacts }) {
  const upstream = httpRequest(target, {
    method: request.method, path: url.pathname + url.search, timeout: 5_000,
    headers: Object.fromEntries(headers.filter(name => request.headers[name] !== undefined).map(name => [name, request.headers[name]])),
  }, reply => {
    contacts.push({ method: request.method, site: 'landing', path: url.pathname, status: reply.statusCode,
      refused: reply.statusCode >= 400 });
    response.writeHead(reply.statusCode, reply.headers);
    reply.pipe(response);
  });
  upstream.on('timeout', () => upstream.destroy());
  upstream.on('error', () => response.headersSent ? response.destroy() : response.writeHead(502).end());
  response.on('close', () => upstream.destroy());
  request.pipe(upstream);
}
