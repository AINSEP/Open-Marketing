import { expect, it } from 'vitest';
import { jobLabel } from '../src/widgets/workspace-canvas/ui/job-labels.rules.js';

it('names a scheduled post job as the post it publishes, not as a review', () => {
  expect(jobLabel({ handler: 'organic.review' })).toBe('Scheduled post');
});
