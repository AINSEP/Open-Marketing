#!/usr/bin/env node
/** CI only: print one Markdown table of line/branch/function coverage for every coverage-summary.json under the repo. */
import { globSync, readFileSync } from 'node:fs';

const title = process.argv[2] ?? 'coverage';
const files = globSync('**/coverage/coverage-summary.json', { exclude: name => name.includes('node_modules') });
const pct = ({ value }) => (value?.pct ?? 0).toFixed(1) + '%';
const rows = files.map(file => {
    const { total } = JSON.parse(readFileSync(file, 'utf8'));
    return `| ${file.replace('/coverage/coverage-summary.json', '')} | ${pct({ value: total.lines })} | ${pct({ value: total.branches })} | ${pct({ value: total.functions })} |`;
});
console.log(`### Coverage: ${title}\n\n| package | lines | branches | functions |\n| --- | --- | --- | --- |\n${rows.join('\n') || '| (no coverage output) | | | |'}\n`);
