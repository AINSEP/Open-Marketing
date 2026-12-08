// Synthetic import data only. Deliberately no consent column.
export function itemTwoLeadPage({ url }) {
  const page = Number(url.searchParams.get('page'));
  if (!Number.isInteger(page) || page < 1 || page > 3) return undefined;
  const first = 9 * (page - 1) + 1;
  const rows = Array.from({ length: Math.min(9, 26 - first) }, (_, index) => {
    const number = first + index;
    return '<tr><td>Acme Person ' + number + '</td><td>acme-' + number + '@example.test</td><td>Acme directory</td></tr>';
  });
  return '<h1>Acme December directory</h1><table><thead><tr><th>Name</th><th>Email</th><th>Source</th></tr></thead><tbody>' +
    rows.join('') + '</tbody></table>' + (page < 3 ? '<a href="/fixture-leads?page=' + (page + 1) + '">Next page</a>' : '');
}
