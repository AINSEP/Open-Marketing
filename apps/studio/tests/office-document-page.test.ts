/** @vitest-environment jsdom */
import { expect, it } from 'vitest';
import { createNavigationController } from '../src/features/navigate/index.js';
import { browserRoutes } from '../src/composition/adapters/browser.js';
import { officePageAsset } from '../src/pages/office/model/office-assets.js';
import { officePieceRoute } from '../src/pages/office/model/office-piece.js';
import { currentRoute, goToRoute, installCleanRoutes } from '../src/shared/ui/route-location.js';
import { installedOfficePage, officeAssets } from './support/office-page.js';
import { testRuntime } from './support/runtime.js';
import { waitFor } from '@testing-library/react';

it('loads the declared Docs module from the installed Office fragment', async () => {
    const { assets } = await installedOfficePage();
    expect(officePageAsset({ assets, module: 'docs/page' })).toBe(officeAssets + '/docs/page.js');
});

it('keeps Docs routes through reload and browser Back', async () => {
    window.history.replaceState(null, '', '/docs');
    const uninstall = installCleanRoutes();
    const { runtime } = testRuntime();
    goToRoute({ route: '#/docs/november-report' });
    const navigation = createNavigationController({ browser: browserRoutes({ host: window }), timers: runtime.timers, timeoutMs: 5000 });
    try {
        expect(navigation.getSnapshot()).toBe('/docs');
        expect(officePieceRoute({ piece: 'docs', hash: currentRoute() })).toEqual({ piece: 'docs', view: 'editor', params: { ref: 'november-report' } });
        window.history.back();
        await waitFor(() => expect(officePieceRoute({ piece: 'docs', hash: currentRoute() })).toEqual({ piece: 'docs', view: 'list' }));
    } finally {
        navigation.dispose();
        uninstall();
        window.history.replaceState(null, '', '/');
    }
});
