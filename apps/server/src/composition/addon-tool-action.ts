/** What a remote tool does, read from its name, for servers OM has not reviewed tool by tool.
 * Only posting, sending, spending and deleting matter here: they need an approval card.
 * Reads and ordinary writes are left alone. The first word of the name that settles it wins.
 */
export type ToolAction = 'post' | 'send' | 'spend' | 'destructive';

type Words = { index: number; words: readonly string[] };
const reads = new Set(['get', 'list', 'search', 'read', 'fetch', 'find', 'describe', 'view', 'show', 'check', 'count', 'lookup', 'query', 'preview', 'validate', 'estimate']);
const verbs: Readonly<Record<ToolAction, ReadonlySet<string>>> = {
  destructive: new Set(['delete', 'remove', 'destroy', 'purge', 'erase', 'wipe', 'drop', 'trash', 'unpublish']),
  spend: new Set(['spend', 'pay', 'purchase', 'buy', 'charge', 'checkout', 'donate', 'transfer', 'boost', 'promote', 'topup', 'recharge', 'refund', 'payout']),
  post: new Set(['post', 'publish', 'tweet', 'retweet', 'repost', 'reply', 'share', 'broadcast', 'comment']),
  send: new Set(['send', 'sms', 'dm', 'notify', 'invite']),
};
const starts = new Set(['launch', 'activate', 'resume', 'unpause']);
const adNouns = new Set(['campaign', 'campaigns', 'ad', 'ads', 'adset']);
const budgetChanges = new Set(['set', 'update', 'raise', 'increase', 'change', 'edit', 'create']);

/** Words that mean an action only in one position or next to another word. */
const inContext: readonly [ToolAction, (input: Words) => boolean][] = [
  ['spend', ({ index, words }) => starts.has(words[index]) && words.some(word => adNouns.has(word))],
  ['spend', ({ index, words }) => (words[index] === 'budget' || words[index] === 'bid') && words.some(word => budgetChanges.has(word))],
  ['send', ({ index, words }) => index === 0 && ['email', 'message', 'text', 'call'].includes(words[0])],
  ['send', ({ index, words }) => words[index] === 'message' && words[index - 1] === 'create'],
];

function actionAt(input: Words): ToolAction | undefined {
  const word = input.words[input.index];
  const plain = (Object.keys(verbs) as ToolAction[]).find(action => verbs[action].has(word));
  return plain ?? inContext.find(([, matches]) => matches(input))?.[0];
}

/** @complexity O(name length), names are bounded to 128 characters. */
export function toolAction({ name }: { name: string }): ToolAction | undefined {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (const [index, word] of words.entries()) {
    if (reads.has(word)) return undefined;
    const action = actionAt({ index, words });
    if (action) return action;
  }
  return undefined;
}
