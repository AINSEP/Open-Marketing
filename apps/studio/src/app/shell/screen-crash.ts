import type { StudioNavigationTarget } from '@open-marketing/contracts';
import type { StudioTrack } from '../../shared/api/index.js';
import { describeError } from '../../shared/observability/index.js';

/** Records a crash an error boundary caught: the error's name, its code position and its masked message. */
export function reportScreenCrash(required: { track?: StudioTrack | undefined; screen(): StudioNavigationTarget; error: unknown }): void {
  const { track, screen, error } = required;
  try { track?.({ name: 'studio.render_crash' }, { properties: { screen: screen(), errorCode: 'render_crash', ...describeError({ error }) } }); }
  catch { /* A diagnostic destination cannot crash the fallback that is being shown. */ }
}
