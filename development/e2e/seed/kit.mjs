/** Call helpers. A failed row is recorded and skipped; three failures in a row end that list. */
const localWrites = new Set(['om_campaign_save_local', 'om_brand_save_draft', 'om_brand_confirm', 'om_forms_publish',
  'om_media_trash', 'om_doc_trash', 'om_sheet_trash', 'om_scheduler_delete']);

export function kit({ api }) {
  const cannot = [];
  let sequence = 0;
  const answer = async ({ cardId, choice }) => {
    const path = '/api/safety/approvals/' + encodeURIComponent(cardId);
    const { operationId, argumentsDigest } = await api({ path });
    await api({ path: path + '/answer', body: { cardId, operationId, argumentsDigest, choice } });
  };
  const tool = async ({ name, input }) => {
    const operationId = 'seed-' + ++sequence;
    let receipt = await api({ path: '/api/tools/call', body: { name, operationId, input } });
    // The fixture's own local records, the same set the scenarios' setup approves. Nothing here leaves the computer.
    if (receipt.status === 'pending' && receipt.cardId && localWrites.has(name)) {
      await answer({ cardId: receipt.cardId, choice: 'allow' });
      receipt = await api({ path: '/api/tools/operations/' + operationId });
    }
    if (receipt.status === 'completed') return receipt.output;
    throw new Error(name + ' ' + receipt.status + ' ' + JSON.stringify(receipt.error ?? receipt.cardId ?? '').slice(0, 300));
  };
  const many = async ({ label, count, work }) => {
    const made = [];
    const errors = new Set();
    for (let i = 0, streak = 0; i < count && streak < 3; i++) {
      try { made.push(await work({ i })); streak = 0; }
      catch (error) { streak++; errors.add(error.message.split('\n')[0].slice(0, 300)); }
    }
    if (errors.size) cannot.push(label + ' (' + made.length + ' of ' + count + ' made): ' + [...errors].slice(0, 3).join(' | '));
    return made;
  };
  return { api, tool, many, answer, cannot };
}
