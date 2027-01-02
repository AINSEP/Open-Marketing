import type { ReactNode } from 'react';

export interface PageSection {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly content: ReactNode;
  /** Translated tag for this one section when it is not open yet. */
  readonly soon?: string;
}
export interface PageTabsProps {
  readonly page: string;
  readonly tabs: readonly [...PageSection[], PageSection];
  /** Translated tag when no section is open yet; every tab carries it. */
  readonly soon?: string;
  /** Controls shared by every section, shown between the strip and the open panel. */
  readonly toolbar?: ReactNode;
}

