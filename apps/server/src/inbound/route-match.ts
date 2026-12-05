import type { HttpRequest } from '../ports.js';

/** Keep the accepted method and inventory label at the dispatch decision. */
export function matchesRoute(required: { request: HttpRequest; route: string }, optional: { path?: string | RegExp; prefix?: true } = {}): boolean {
    const { request, route } = required;
    const [method, template] = route.split(' ', 2);
    if (request.method !== method) return false;
    const path = optional.path ?? template;
    if (typeof path !== 'string') return path.test(request.path);
    return optional.prefix ? request.path.startsWith(path) : request.path === path;
}
