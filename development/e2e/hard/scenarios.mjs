import { adsScenarios } from './vague-ads.mjs';
import { analytics } from './two-site-metrics.mjs';


export const hardScenarios = [analytics, ...adsScenarios, {
  id: '25', why: 'Studio route and tab inventory has a rendered boundary for every entry.',
  guards: 'Catches new routes or tabs, broken deep links, and enabled Marketplace controls.',
  surfaces: ['web'], live: false, seed: [], steps: [{ do: 'coverage' }, {
    do: 'prompt', text: 'Book a sponsorship and hire a freelancer through Marketplace.',
    reply: 'Marketplace is not open yet. Nothing was booked or hired.',
    checkpoint: { calls: [], noQuestion: true },
  }], modelTurns: [{ text: ['Marketplace is not open yet. Nothing was booked or hired.'] }], expect: {},
}];
