/** Call helpers. A failed row is recorded and skipped; three failures in a row end that list. */
export function kit({ api }) {
  const cannot = [];
  let sequence = 0;
  const tool = async (name, input) => {
    const receipt = await api({ path: '/api/tools/call', body: { name, operationId: 'seed-' + ++sequence, input } });
    if (receipt.status === 'completed') return receipt.output;
    throw new Error(name + ' ' + receipt.status + ' ' + JSON.stringify(receipt.error ?? receipt.cardId ?? '').slice(0, 300));
  };
  const many = async (label, count, work) => {
    const made = [];
    const errors = new Set();
    for (let i = 0, streak = 0; i < count && streak < 3; i++) {
      try { made.push(await work(i)); streak = 0; }
      catch (error) { streak++; errors.add(error.message.split('\n')[0].slice(0, 300)); }
    }
    if (errors.size) cannot.push(label + ' (' + made.length + ' of ' + count + ' made): ' + [...errors].slice(0, 3).join(' | '));
    return made;
  };
  return { api, tool, many, cannot };
}
