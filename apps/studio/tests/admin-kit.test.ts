// @vitest-environment jsdom
import { assertAdminKit } from '@jini-ai/admin/react/kit';
import { describe, expect, it } from 'vitest';
import { studioAdminKit } from '../src/shared/ui/admin-kit.js';
import { mediaAdminKit } from '../src/widgets/workspace-canvas/ui/media-admin.hooks.js';

// AdminKitProvider throws on mount when a binding is missing, which TypeScript casts can hide.
describe('the admin kits Studio mounts', () => {
    it('gives the app shell every binding Jini admin requires', () => {
        expect(() => assertAdminKit(studioAdminKit)).not.toThrow();
    });

    it('keeps every binding in the media library overrides', () => {
        expect(() => assertAdminKit(mediaAdminKit)).not.toThrow();
    });
});
