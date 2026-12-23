import { useI18n } from '@jini-ai/ui';
import { argumentLabel, argumentRows, asRecord, itemEntries, moneyValue, rowsOf, type ArgumentRow } from '../model/argument-rows.js';
import { summaryMoney } from '../model/rules.js';
import { useApprovalText } from '../model/approval-text.js';

const longText = 240;
const longList = 10;

/** Plain labels and values for a card that has no written review. The exact JSON stays in Details. */
export function ArgumentList({ args, shown }: { args?: Record<string, unknown>; shown?: string }) {
  const t = useApprovalText();
  if (!args) return null;
  const tool = typeof args.tool === 'string' ? argumentLabel({ name: args.tool.replace(/^om_/, '') }) : undefined;
  return <dl className="approval-arguments" data-agent-private>
    {tool && <div><dt>{t('Tool')}</dt><dd>{tool}</dd></div>}
    {argumentRows({ args }, { shown }).map(renderRow)}
  </dl>;
}

function renderRow(row: ArgumentRow) {
  return <div key={row.key}><dt>{row.label}</dt><dd><Value value={row.value} /></dd></div>;
}

function renderItem({ value, index }: { value: unknown; index: number }) {
  return <li key={index}><Value value={value} /></li>;
}

function Value({ value }: { value: unknown }) {
  const t = useApprovalText();
  if (value === null || value === '') return t('None');
  if (typeof value === 'boolean') return t(value ? 'True' : 'False');
  if (typeof value === 'string') return <Text text={value} />;
  if (Array.isArray(value)) return <Items items={value} />;
  const record = asRecord({ value });
  return record ? <Fields value={record} /> : String(value);
}

function Fields({ value }: { value: Record<string, unknown> }) {
  const { locale } = useI18n();
  const t = useApprovalText();
  const money = moneyValue({ value });
  if (money) return summaryMoney({ money, locale, t });
  return Object.keys(value).length ? <dl>{rowsOf({ record: value }).map(renderRow)}</dl> : t('None');
}

function Text({ text }: { text: string }) {
  const t = useApprovalText();
  if (text.length <= longText) return text;
  return <details><summary>{text.slice(0, 120) + '… ' + t('Show all')}</summary>{text}</details>;
}

function Items({ items }: { items: readonly unknown[] }) {
  const { locale } = useI18n();
  const t = useApprovalText();
  if (!items.length) return t('None');
  const list = <ol>{itemEntries({ items }).map(renderItem)}</ol>;
  if (items.length <= longList) return list;
  return <details><summary>{t('Count: {count}', { count: new Intl.NumberFormat(locale).format(items.length) })}</summary>{list}</details>;
}
