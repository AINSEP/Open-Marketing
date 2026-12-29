/** Reads what an outside tool's name says it does. */
const readVerbs = new Set(['list', 'get', 'search', 'read', 'find', 'fetch', 'show', 'describe', 'lookup', 'count', 'view', 'query']);
const changeVerbs = new Set(['send', 'sends', 'publish', 'publishes', 'post', 'delete', 'deletes', 'remove', 'removes', 'destroy', 'purge', 'erase',
  'trash', 'pay', 'pays', 'purchase', 'buy', 'charge', 'refund', 'transfer']);
const joiners = new Set(['and', 'then', 'or']);

/** The first verb in the name decides: `get_post` reads, `post_update` and `search_and_delete` do not.
 * @complexity O(n) in the name length. */
export function readName({ name }: { name: string }): { ordinaryRead: boolean; changes: boolean } {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
  const verb = words.find(word => readVerbs.has(word) || changeVerbs.has(word)) ?? '';
  const changes = changeVerbs.has(verb) || words.some((word, index) => changeVerbs.has(word) && joiners.has(words[index - 1] ?? ''));
  return { ordinaryRead: !changes && readVerbs.has(verb), changes };
}
