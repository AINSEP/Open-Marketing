import type { CallContext, CallOptions, Money } from '@open-marketing/contracts';
import { metricDaySchema, type MetricDay, type MetricsRepoPort } from '@open-marketing/measure';
import { historyDayCovered, shiftDay, spendWeek, type AlertEvidence } from './rules.js';

type Account = { pluginId: string; connectionId: string; externalAccountId: string };
type Days = MetricDay['batch']['days'];
type RefreshInput = { account: Account; days: Days };
type Sources = {
    context: CallContext; now: number;
    readDays: MetricsRepoPort['readDays'];
    refresh: (required: RefreshInput, optional?: CallOptions) => Promise<void>;
};

function reportedSpend({ partition, currency, now }: { partition: MetricDay; currency: string; now: number }): bigint | null {
    const { batch, day } = partition;
    if (batch.currency !== currency || batch.retrievedAt > now) return null;
    const spend = batch.rows.find(row => row.day === day && row.entity.grain === 'account')?.metrics.spend;
    return typeof spend === 'string' ? BigInt(spend) : null;
}

/** A completed day's spend; an open day does not attest the full day. */
function daySpend(required: { partition: MetricDay; currency: string; now: number }): bigint | null {
    return historyDayCovered(required) ? reportedSpend(required) : null;
}

function periodSpend(required: { query: Parameters<MetricsRepoPort['readDays']>[0]['query']; partitions: readonly MetricDay[];
    currency: string; now: number }): bigint | null {
    const { query, partitions } = required;
    const days = new Map(partitions.map(partition => [partition.day, partition]));
    if (days.size !== partitions.length) return null;
    const timezone = partitions[0]?.batch.timezone;
    let total = 0n;
    for (let day = query.days.start; day < query.days.end; day = shiftDay({ day, days: 1 })) {
        const partition = days.get(day);
        if (!partition) return null;
        const { batch } = partition;
        if (batch.grain !== 'account' || batch.accountId !== query.accountId || batch.pluginId !== query.pluginId || batch.timezone !== timezone) return null;
        const spent = daySpend({ ...required, partition });
        if (spent === null) return null;
        total += spent;
    }
    return total;
}

async function accountSpend(required: Sources & RefreshInput & { currency: string }, options?: CallOptions): Promise<bigint | null> {
    const { account: { pluginId, connectionId, externalAccountId: accountId }, days } = required;
    const query = { pluginId, connectionId, accountId, grain: 'account' as const, days };
    const stored = await required.readDays({ context: required.context, query }, options);
    if (options?.signal?.aborted) return null;
    const parsed = metricDaySchema.array().max(6).safeParse(stored.ok ? stored.value : undefined);
    const spent = parsed.success ? periodSpend({ ...required, query, partitions: parsed.data }) : null;
    if (spent === null) await required.refresh({ account: required.account, days }, options);
    return spent;
}

/** Compare completed reporting dates since Monday. An open day or an absent spend row cannot
 * attest full-day spend; account reports use each account's local date buckets. The workspace
 * calendar determines the week and elapsed share. Reconnected accounts still share one series.
 * @complexity O(accounts * days * rows), at most six partitions per account.
 */
export async function readWeeklyPacing(required: Sources & { accounts: readonly Account[]; cap?: Money; timezone: string },
    options?: CallOptions): Promise<AlertEvidence['weeklyPacing']> {
    if (!required.cap || !required.accounts.length) return undefined;
    const week = spendWeek(required);
    if (!week?.elapsedDays) return undefined;
    const { currency, minorUnits } = required.cap;
    const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
    const capMicros = BigInt(minorUnits) * 10n ** BigInt(6 - digits);
    const { start, end, elapsedDays } = week;
    const total = await workspaceSpend({ ...required, days: { start, end }, currency }, options);
    if (total === null || total >= capMicros) return undefined;
    const today = await todaySpend({ ...required, days: { start: end, end: shiftDay({ day: end, days: 1 }) }, currency }, options);
    if (total + today >= capMicros) return undefined;
    return { weekStart: start, timezone: required.timezone, elapsedDays, currency, spendMicros: String(total), capMicros: String(capMicros) };
}

/** Spend already reported for the open day, used only to drop the notice once the cap is passed, so an
 * account with no report yet adds nothing. Each call queues a new report for the next evaluation. */
async function todaySpend(required: Sources & { accounts: readonly Account[]; days: Days; currency: string },
    options?: CallOptions): Promise<bigint> {
    let total = 0n;
    for (const account of uniqueAccounts(required)) {
        if (options?.signal?.aborted) break;
        const { pluginId, connectionId, externalAccountId: accountId } = account;
        const query = { pluginId, connectionId, accountId, grain: 'account' as const, days: required.days };
        const stored = await required.readDays({ context: required.context, query }, options);
        const parsed = metricDaySchema.safeParse(stored.ok ? stored.value.find(partition => partition.day === required.days.start) : undefined);
        if (parsed.success) total += reportedSpend({ ...required, partition: parsed.data }) ?? 0n;
        await required.refresh({ account, days: required.days }, options);
    }
    return total;
}

function uniqueAccounts({ accounts }: { accounts: readonly Account[] }): Account[] {
    return [...new Map(accounts.map(account => [JSON.stringify([account.pluginId, account.externalAccountId]), account])).values()];
}

async function workspaceSpend(required: Sources & { accounts: readonly Account[]; days: Days; currency: string },
    options?: CallOptions): Promise<bigint | null> {
    let total = 0n;
    let complete = true;
    for (const account of uniqueAccounts(required)) {
        if (options?.signal?.aborted) return null;
        const spent = await accountSpend({ ...required, account }, options);
        if (spent === null) complete = false;
        else total += spent;
    }
    return complete && !options?.signal?.aborted ? total : null;
}
