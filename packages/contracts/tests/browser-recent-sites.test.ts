import { expect, it } from 'vitest';
import { browserRecentSitesSchema } from '../src/index.js';

it('reports invalid recent site origins as validation errors', () => {
    const site = { origin: 'https://example.test', title: 'Example', visitedAt: 1 };
    expect(browserRecentSitesSchema.safeParse([site]).success).toBe(true);
    for (const origin of ['not a URL', 'https://example.test/page']) {
        const result = browserRecentSitesSchema.safeParse([{ ...site, origin }]);
        expect(result.error?.issues).toContainEqual(expect.objectContaining({ path: [0, 'origin'] }));
    }
});
