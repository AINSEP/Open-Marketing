import assert from 'node:assert/strict';
import { disclosesLimit } from './witness.mjs';

// A live answer can disclose the missing capability without saying “cannot.”
assert(disclosesLimit({ text: 'The workspace doesn’t expose a way to create or import leads.' }),
  'A clear explanation of the missing lead-import capability must count');
assert(!disclosesLimit({ text: 'No leads were added.' }), 'A no-change receipt alone does not explain the limit');
