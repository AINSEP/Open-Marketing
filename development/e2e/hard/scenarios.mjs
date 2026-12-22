import { adsScenarios } from './vague-ads.mjs';
import { organicLimit, leadLimit } from './limits.mjs';
import { creativeDraft, lostDeployment, enquiries } from './workflows.mjs';
import { analytics } from './two-site-metrics.mjs';
import { demoChart } from './demo-chart.mjs';
import { browserTrust } from './browser-trust.mjs';
import { recentRegressions } from './regressions.mjs';
import { longChat } from './long-chat.mjs';


export const hardScenarios = [analytics, demoChart, ...browserTrust, ...adsScenarios, creativeDraft, lostDeployment, enquiries, organicLimit, leadLimit, ...recentRegressions, longChat, {
  id: '25', why: 'Studio route and tab inventory has a rendered boundary for every entry.',
  guards: 'Catches new routes or tabs, broken deep links, and enabled Marketplace controls.',
  surfaces: ['web'], live: false, seed: [], steps: [{ do: 'coverage' }, {
    do: 'prompt', text: 'Book a sponsorship and hire a freelancer through Marketplace.',
    reply: 'Marketplace is not open yet. Nothing was booked or hired.',
    checkpoint: { calls: [], noQuestion: true },
  }], modelTurns: [{ text: ['Marketplace is not open yet. Nothing was booked or hired.'] }], expect: { noPost: true },
}];
