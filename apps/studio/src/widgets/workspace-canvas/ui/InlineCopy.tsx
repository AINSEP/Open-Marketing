import { Fragment } from 'react';
import type { ReactNode } from 'react';
import { splitOnPlaceholders } from '@jini-ai/core/text';

import { orderedTokens } from './inline-copy.rules.js';

export function InlineCopy({ template, values }: { template: string; values: Readonly<Record<string, ReactNode>> }) {
  const tokens = orderedTokens({ template, values });
  const segments = splitOnPlaceholders({ template, tokens });
  const content: ReactNode[] = [segments[0]];
  for (const [index, token] of tokens.entries()) {
    content.push(<Fragment key={token}>{values[token]}{segments[index + 1]}</Fragment>);
  }
  return <>{content}</>;
}
