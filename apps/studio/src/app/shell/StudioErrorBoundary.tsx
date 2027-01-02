import { useT } from '@jini-ai/ui';
import { Component } from 'react';
import type { ReactNode } from 'react';
import type { StudioNavigationTarget } from '@open-marketing/contracts';
import type { StudioTrack } from '../../shared/api/index.js';
import { reportScreenCrash } from './screen-crash.js';

/** React's class lifecycle ABI is required for render errors. */
export class StudioErrorBoundary extends Component<{ track: StudioTrack; screen(): StudioNavigationTarget; children?: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch(error: Error) {
    reportScreenCrash({ ...this.props, error });
  }
  override render() { return this.state.failed ? <StudioErrorFallback /> : this.props.children; }
}

function StudioErrorFallback() {
  const t = useT();
  return <div role="alert" className="error-notice">{t('Studio could not display this screen. Reload to reopen the workspace.')}</div>;
}
