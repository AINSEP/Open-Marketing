import type { StudioNavigationTarget } from '@open-marketing/contracts';
import type { StudioTrack } from '../../shared/api/index.js';
import { describeError } from '../../shared/observability/index.js';

/** Records a crash an error boundary caught: the error's name, its code position and its masked message. */
export function screenCrashReporter(required: { track?: StudioTrack | undefined; screen(): StudioNavigationTarget }): (error: unknown) => void {
  return error => {
    try { required.track?.({ name: 'studio.render_crash' }, { properties: { screen: required.screen(), errorCode: 'render_crash', ...describeError({ error }) } }); }
    catch { /* A diagnostic destination cannot crash the fallback. */ }
  };
}
