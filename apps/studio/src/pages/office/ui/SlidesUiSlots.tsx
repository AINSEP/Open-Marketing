import { type ReactNode } from 'react';

/**
 * Jini draws the deck list's title as a level-one heading, and the top bar already holds the page's only one.
 * Like Docs and Spreadsheets, this slot draws the controls alone. Jini's page has its own React, so no hooks.
 */
function PageHeading({ actions }: { title: string; actions?: ReactNode }) {
    return <header className="jini-office-slide-toolbar">{actions}</header>;
}

export const slidesUiSlots = { PageHeading };
