// Join the shard results into findings.json and one contact sheet per screen:
// node development/e2e/ui-pass/report.mjs <photo dir>
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const escape = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function leads(row) {
  const measured = Object.entries(row.measured ?? {}).filter(([key]) => key.startsWith('n_'))
    .map(([key, count]) => key.slice(2) + ' ' + count);
  return [...(row.findings ?? []), ...measured].join(', ');
}

function figure(row) {
  const title = [row.look, row.size, row.dock ? 'chat open' : '', row.state].filter(Boolean).join(' ');
  if (row.status !== 'photographed') return '<figure><figcaption><b>NOT SEEN</b> ' + escape(title + ': ' + row.reason) + '</figcaption></figure>';
  return '<figure><a href="../' + escape(row.file) + '"><img loading="lazy" src="../' + escape(row.file) + '"></a><figcaption>' +
    escape(title) + '<br><small>' + escape(leads(row)) + '</small></figcaption></figure>';
}

const sheet = (screen, rows) => '<!doctype html><meta charset="utf-8"><title>' + escape(screen) + '</title>' +
  '<style>body{font:14px system-ui;display:flex;flex-wrap:wrap;gap:16px;align-items:start}h1{width:100%}figure{margin:0;width:360px}img{width:100%;border:1px solid #888}</style>' +
  '<h1>' + escape(screen) + '</h1>' + rows.map(figure).join('');

async function main() {
  const dir = process.argv[2];
  const names = (await readdir(dir)).filter(name => /^findings-\d+-of-\d+\.json$/.test(name));
  const parts = await Promise.all(names.map(async name => JSON.parse(await readFile(join(dir, name), 'utf8'))));
  const rows = parts.flatMap(part => part.rows);
  const screens = Map.groupBy(rows, row => row.screen);
  await mkdir(join(dir, 'sheets'), { recursive: true });
  for (const [screen, list] of screens) await writeFile(join(dir, 'sheets', screen + '.html'), sheet(screen, list));
  const summary = { screens: screens.size, photos: rows.filter(row => row.status === 'photographed').length,
    notSeen: rows.filter(row => row.status === 'not seen').length, shards: parts.map(part => part.shard),
    cannot: [...new Set(parts.flatMap(part => part.cannot))] };
  await writeFile(join(dir, 'findings.json'), JSON.stringify({ ...summary, rows }, null, 1) + '\n');
  process.stdout.write(JSON.stringify(summary, null, 1) + '\n');
}

await main();
