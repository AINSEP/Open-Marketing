import type { UiKit } from '@jini-ai/ui';
import { StudioSecretInput } from './StudioSecretInput.js';
import { useStudioSecretReveal } from './studio-ui-kit.hooks.js';

export function createStudioUiKit(required: { doc?: Document }): UiKit {
  return {
    components: { SecretInput: StudioSecretInput },
    hooks: {
      useOverlayContainer: () => required.doc?.body ?? null,
      useSecretReveal: useStudioSecretReveal,
    },
  };
}
