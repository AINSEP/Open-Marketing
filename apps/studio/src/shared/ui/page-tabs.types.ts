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
  /** Translated tag for sections that are not open yet; the strip renders muted. */
  readonly soon?: string;
  /** Too many sections for one row: the page may stack them as a list beside the open panel. */
  readonly list?: boolean;
  /** Controls shared by every section, shown between the strip and the open panel. */
  readonly toolbar?: ReactNode;
}

