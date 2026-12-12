import type { ReactNode } from 'react';

export interface PageSection {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly content: ReactNode;
}
export interface PageTabsProps {
  readonly page: string;
  readonly tabs: readonly [...PageSection[], PageSection];
  readonly pendingSections?: boolean;
  /** Translated tag for sections that are not open yet; the strip renders muted. */
  readonly soon?: string;
}

