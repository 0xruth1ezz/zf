import { useEffect, useMemo, type ReactNode } from 'react';
import type { SortDescriptor, SortDirection } from 'react-aria-components';
import type { DashboardPayload, LotteryRecord, ScheduledReply, SignInRecord } from '../types';
import type { FilteredPageProps } from '../lib/url-filters';
import { ArrowDown, ArrowUp, ArrowUpDown, ExternalLink, Filter, SlidersHorizontal } from 'lucide-react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import { AccountBadge } from '../components/account-badge';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Field } from '../components/ui/field';
import { Select, SelectItem } from '../components/ui/select';
import { Switch } from '../components/ui/switch';
import {
  Table,
  TableCell,
  TableColumn,
  TableHeaderRow,
  TableRow,
  TableRows,
} from '../components/ui/table';
import { PageHeader } from '../components/page-header';
import { Pagination } from '../components/pagination';
import {
  chinaDateKey,
  chinaMinuteKey,
  formatDateTime,
  formatDrawTime,
  humanizeStatus,
  scheduledToday,
  statusVariant,
} from '../data';

const PAGE_SIZE = 20;

function compareOptional(left: string, right: string, ascending: boolean) {
  if (left && right) return ascending ? left.localeCompare(right) : right.localeCompare(left);
  if (left) return -1;
  if (right) return 1;
  return 0;
}

function SortableHeader({ children, sortDirection }: { children: ReactNode; sortDirection?: SortDirection }) {
  const SortIcon = sortDirection === 'ascending'
    ? ArrowUp
    : sortDirection === 'descending'
      ? ArrowDown
      : ArrowUpDown;

  return (
    <span className="inline-flex items-center gap-1.5">
      {children}
      <SortIcon
        aria-hidden="true"
        className={sortDirection ? 'size-3.5 text-foreground' : 'size-3.5 text-muted-foreground/65'}
      />
    </span>
  );
}

interface EmptyStateProps {
  title: string;
  description: string;
  onReset?: () => void;
}

function EmptyState({ title, description, onReset }: EmptyStateProps) {
  return (
    <div className="grid min-h-52 place-items-center rounded-lg border border-dashed border-border bg-muted/25 px-6 py-10 text-center">
      <div className="max-w-sm">
        <div className="mx-auto grid size-10 place-items-center rounded-lg bg-muted text-muted-foreground">
          <Filter aria-hidden="true" className="size-4" />
        </div>
        <h3 className="mt-3 text-sm font-semibold">{title}</h3>
        <p className="mt-1.5 text-sm leading-6 text-muted-foreground">{description}</p>
        {onReset ? <Button className="mt-4" onPress={onReset} size="sm" variant="outline">Clear filters</Button> : null}
      </div>
    </div>
  );
}

function Summary({ accounts, records, signIns, generatedAt }: Pick<DashboardPayload, 'accounts' | 'records' | 'signIns' | 'generatedAt'>) {
  const enabled = accounts.filter((account) => account.enabled).length;
  const today = chinaDateKey();
  const signedToday = signIns.filter((item) => item.signInDate === today).length;
  const now = chinaMinuteKey();
  const activeDraws = records.filter((record) => {
    const draw = formatDrawTime(record.drawAt);
    return draw !== 'Unknown' && draw > now;
  }).length;
  const items: [string, number][] = [
    ['Enabled accounts', enabled],
    ['Active draws', activeDraws],
    ['Signed in today', signedToday],
    ['Total engagements', records.length],
  ];

  return (
    <dl className="mb-6 grid grid-cols-2 overflow-hidden rounded-lg border border-border bg-card text-card-foreground lg:grid-cols-4">
      {items.map(([label, value]) => (
        <div key={label} className="border-b border-border px-4 py-3.5 odd:border-r [&:nth-child(n+3)]:border-b-0 lg:border-r lg:border-b-0 lg:last:border-r-0">
          <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
          <dd className="mt-1 text-xl font-semibold tabular-nums tracking-tight">{value}</dd>
        </div>
      ))}
      <span className="sr-only">Data generated {formatDateTime(generatedAt)}</span>
    </dl>
  );
}

interface PagedTableProps {
  page: number;
  onPageChange: (page: number) => void;
}

function ThreadLink({ record }: { record: Pick<LotteryRecord, 'url' | 'title'> }) {
  return (
    <a className="inline-flex items-start gap-1.5 font-medium text-foreground underline decoration-border underline-offset-4 hover:text-primary hover:decoration-primary" href={record.url} rel="noreferrer" target="_blank">
      <span className="whitespace-normal text-pretty">{record.title}</span>
      <ExternalLink aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
    </a>
  );
}

interface LotteryTableProps extends PagedTableProps {
  records: LotteryRecord[];
  onSortChange: (descriptor: SortDescriptor) => void;
  sortDescriptor: SortDescriptor;
}

function LotteryTable({ records, page, onPageChange, onSortChange, sortDescriptor }: LotteryTableProps) {
  const pageCount = Math.max(1, Math.ceil(records.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const rows = records.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  if (records.length === 0) {
    return <EmptyState title="No matching lottery threads" description="Adjust the account, search, or draw-state filters to broaden the activity shown here." />;
  }

  return (
    <>
      <div aria-label="Lottery threads table" className="overflow-x-auto rounded-lg border border-border bg-card" role="region" tabIndex={0}>
        <Table
          aria-label="Lottery threads"
          className="min-w-[920px]"
          onSortChange={onSortChange}
          sortDescriptor={sortDescriptor}
        >
          <TableHeaderRow>
            <TableColumn className="w-12 text-center">#</TableColumn>
            <TableColumn className="w-36">Account</TableColumn>
            <TableColumn isRowHeader>Thread</TableColumn>
            <TableColumn allowsSorting className="w-44" id="drawAt">
              {({ sortDirection }) => <SortableHeader sortDirection={sortDirection}>Draw time</SortableHeader>}
            </TableColumn>
            <TableColumn className="w-32">Daily count</TableColumn>
            <TableColumn allowsSorting className="hidden w-48 xl:table-cell" id="engagedAt">
              {({ sortDirection }) => <SortableHeader sortDirection={sortDirection}>Last engaged</SortableHeader>}
            </TableColumn>
            <TableColumn className="hidden w-32 2xl:table-cell">Post ID</TableColumn>
          </TableHeaderRow>
          <TableRows items={rows}>
            {(record) => (
              <TableRow id={`${record.accountId}:${record.postId}`}>
                <TableCell className="text-center text-xs tabular-nums text-muted-foreground">
                  {currentPage * PAGE_SIZE + rows.indexOf(record) + 1}
                </TableCell>
                <TableCell><AccountBadge accountId={record.accountId} /></TableCell>
                <TableCell className="min-w-72 max-w-xl text-left">
                  <ThreadLink record={record} />
                </TableCell>
                <TableCell>
                  {record.drawAt ? <time className="tabular-nums" dateTime={record.drawAt}>{formatDrawTime(record.drawAt)}</time> : <Badge>Unknown</Badge>}
                </TableCell>
                <TableCell>
                  {record.lastEngagedDate && record.dailyEngagementCount > 0 ? (
                    <span className="grid gap-0.5">
                      <strong className="font-semibold tabular-nums">{record.dailyEngagementCount}</strong>
                      <span className="text-xs tabular-nums text-muted-foreground">{record.lastEngagedDate}</span>
                    </span>
                  ) : <span className="text-muted-foreground">—</span>}
                </TableCell>
                <TableCell className="hidden text-left text-xs tabular-nums text-muted-foreground xl:table-cell">
                  <time dateTime={record.engagedAt}>{formatDateTime(record.engagedAt)}</time>
                </TableCell>
                <TableCell className="hidden text-left 2xl:table-cell"><code className="code-label">{record.postId}</code></TableCell>
              </TableRow>
            )}
          </TableRows>
        </Table>
      </div>
      <Pagination label="Lottery threads" onPageChange={onPageChange} page={currentPage} pageSize={PAGE_SIZE} total={records.length} />
    </>
  );
}

interface ScheduleTableProps extends PagedTableProps {
  replies: ScheduledReply[];
  records: LotteryRecord[];
  timeZone: string;
}

function ScheduleTable({ replies, records, timeZone, page, onPageChange }: ScheduleTableProps) {
  const rows = replies.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const date = replies[0].scheduledAt.slice(0, 10);
  const counts = new Map(records.filter(r => r.lastEngagedDate === date)
    .map(r => [`${r.accountId}:${r.postId}`, r.dailyEngagementCount]));

  return (
    <>
      <p className="mb-3 text-xs leading-5 text-muted-foreground">
        Next reply per account and thread · {date} · {timeZone}
      </p>
      <div aria-label="Scheduled replies table" className="overflow-x-auto rounded-lg border border-border bg-card" role="region" tabIndex={0}>
        <Table aria-label="Scheduled replies" className="table-fixed">
          <TableHeaderRow>
            <TableColumn className="w-28">Reply time</TableColumn>
            <TableColumn className="hidden w-28 sm:table-cell">Account</TableColumn>
            <TableColumn isRowHeader>Thread</TableColumn>
            <TableColumn className="hidden w-28 text-center lg:table-cell">Sent today</TableColumn>
            <TableColumn className="hidden w-44 text-right lg:table-cell">Draw time</TableColumn>
          </TableHeaderRow>
          <TableRows>
            {rows.map((reply) => {
              const id = `${reply.accountId}:${reply.postId}`;
              const sent = counts.get(id) ?? 0;
              return (
                <TableRow key={id} id={id}>
                  <TableCell className="font-medium tabular-nums">
                    <time dateTime={reply.scheduledAt}>{reply.scheduledAt.slice(11)}</time>
                    <div className="mt-1 sm:hidden"><AccountBadge accountId={reply.accountId} className="max-w-full truncate" /></div>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell"><AccountBadge accountId={reply.accountId} className="max-w-full truncate" /></TableCell>
                  <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                    <ThreadLink record={reply} />
                    <div className="mt-1 text-xs leading-5 text-muted-foreground lg:hidden">
                      Sent today {sent} · Draw {formatDrawTime(reply.drawAt)}
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-center tabular-nums lg:table-cell">{sent}</TableCell>
                  <TableCell className="hidden tabular-nums lg:table-cell"><time dateTime={reply.drawAt}>{formatDrawTime(reply.drawAt)}</time></TableCell>
                </TableRow>
              );
            })}
          </TableRows>
        </Table>
      </div>
      <Pagination label="Scheduled replies" onPageChange={onPageChange} page={page} pageSize={PAGE_SIZE} total={replies.length} />
    </>
  );
}

function SignInTable({ signIns, page, onPageChange }: PagedTableProps & { signIns: SignInRecord[] }) {
  const pageCount = Math.max(1, Math.ceil(signIns.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const rows = signIns.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  if (signIns.length === 0) {
    return <EmptyState title="No matching sign-ins" description="No recorded sign-ins match the current account and search filters." />;
  }

  return (
    <>
      <div aria-label="Daily sign-ins table" className="overflow-x-auto rounded-lg border border-border bg-card" role="region" tabIndex={0}>
        <Table aria-label="Daily sign-ins" className="min-w-[760px]">
          <TableHeaderRow>
            <TableColumn className="w-12 text-center">#</TableColumn>
            <TableColumn className="w-40" isRowHeader>Account</TableColumn>
            <TableColumn className="w-36">Date</TableColumn>
            <TableColumn className="w-52">Signed at</TableColumn>
            <TableColumn className="w-36">Status</TableColumn>
            <TableColumn>Message</TableColumn>
          </TableHeaderRow>
          <TableRows items={rows}>
            {(record) => (
              <TableRow id={`${record.accountId}:${record.signInDate}`}>
                <TableCell className="text-center text-xs tabular-nums text-muted-foreground">
                  {currentPage * PAGE_SIZE + rows.indexOf(record) + 1}
                </TableCell>
                <TableCell className="text-left"><AccountBadge accountId={record.accountId} /></TableCell>
                <TableCell className="text-left"><time className="code-label" data-kind="date" dateTime={record.signInDate}>{record.signInDate}</time></TableCell>
                <TableCell className="text-left tabular-nums"><time dateTime={record.signedAt}>{formatDateTime(record.signedAt)}</time></TableCell>
                <TableCell className="text-left"><Badge variant={statusVariant(record.status)}>{humanizeStatus(record.status)}</Badge></TableCell>
                <TableCell className="min-w-56 text-left whitespace-normal text-muted-foreground">{record.message || '—'}</TableCell>
              </TableRow>
            )}
          </TableRows>
        </Table>
      </div>
      <Pagination label="Daily sign-ins" onPageChange={onPageChange} page={currentPage} pageSize={PAGE_SIZE} total={signIns.length} />
    </>
  );
}

export function ActivityPage({ data, filters, setFilters, accountIds }: FilteredPageProps) {
  const { account, activitySearch: search, includeDrawn, includeUnknown, sort, direction, activityTab } = filters;
  const sortDescriptor = useMemo(() => ({ column: sort, direction }), [sort, direction]);

  const normalizedSearch = search.trim().toLowerCase();
  const schedule = useMemo(() => scheduledToday(data), [data]);
  const filteredSchedule = schedule.filter((reply) => (
    (account === 'all' || reply.accountId === account)
    && `${reply.title} ${reply.postId} ${reply.accountId}`.toLowerCase().includes(normalizedSearch)
  ));

  const filteredRecords = useMemo(() => {
    const now = chinaMinuteKey();
    return data.records
      .filter((record) => {
        if (account !== 'all' && record.accountId !== account) return false;
        if (normalizedSearch && !`${record.title} ${record.postId} ${record.accountId}`.toLowerCase().includes(normalizedSearch)) return false;
        const draw = formatDrawTime(record.drawAt);
        if (draw === 'Unknown') return includeUnknown;
        return includeDrawn || draw > now;
      })
      .sort((left, right) => {
        const ascending = sortDescriptor.direction === 'ascending';
        const byValue = sortDescriptor.column === 'drawAt'
          ? compareOptional(formatDrawTime(left.drawAt) === 'Unknown' ? '' : formatDrawTime(left.drawAt), formatDrawTime(right.drawAt) === 'Unknown' ? '' : formatDrawTime(right.drawAt), ascending)
          : compareOptional(left.engagedAt, right.engagedAt, ascending);
        return byValue || left.accountId.localeCompare(right.accountId) || left.postId.localeCompare(right.postId);
      });
  }, [account, data.records, includeDrawn, includeUnknown, normalizedSearch, sortDescriptor]);

  const filteredSignIns = useMemo(() => {
    return data.signIns.filter((record) => (
      (account === 'all' || record.accountId === account)
      && (!normalizedSearch || `${record.accountId} ${record.status} ${record.message}`.toLowerCase().includes(normalizedSearch))
    ));
  }, [account, data.signIns, normalizedSearch]);

  const lotteryPage = Math.min(filters.lotteryPage, Math.max(1, Math.ceil(filteredRecords.length / PAGE_SIZE))) - 1;
  const scheduledPage = Math.min(filters.scheduledPage, Math.max(1, Math.ceil(filteredSchedule.length / PAGE_SIZE))) - 1;
  const signInPage = Math.min(filters.signInPage, Math.max(1, Math.ceil(filteredSignIns.length / PAGE_SIZE))) - 1;

  useEffect(() => {
    if (filters.lotteryPage !== lotteryPage + 1 || filters.scheduledPage !== scheduledPage + 1 || filters.signInPage !== signInPage + 1) {
      setFilters({ lotteryPage: lotteryPage + 1, scheduledPage: scheduledPage + 1, signInPage: signInPage + 1 }, { replace: true });
    }
  }, [filters.lotteryPage, filters.scheduledPage, filters.signInPage, lotteryPage, scheduledPage, signInPage, setFilters]);

  function clearFilters() {
    setFilters({
      account: 'all', activitySearch: '', includeDrawn: false, includeUnknown: false,
      sort: 'engagedAt', direction: 'descending', lotteryPage: 1, scheduledPage: 1, signInPage: 1,
    });
  }

  function handleSortChange(nextDescriptor: SortDescriptor) {
    if (nextDescriptor.column !== 'engagedAt' && nextDescriptor.column !== 'drawAt') return;
    setFilters({
      sort: nextDescriptor.column,
      direction: sort === nextDescriptor.column ? nextDescriptor.direction
        : nextDescriptor.column === 'engagedAt' ? 'descending' : 'ascending',
    });
  }

  return (
    <>
      <PageHeader title="Activity" description="Review lottery threads, upcoming replies and daily sign-ins across accounts." />
      <Summary
        accounts={data.accounts.filter((item) => account === 'all' || item.id === account)}
        generatedAt={data.generatedAt}
        records={data.records.filter((item) => account === 'all' || item.accountId === account)}
        signIns={data.signIns.filter((item) => account === 'all' || item.accountId === account)}
      />

      <div className="mb-6 rounded-lg border border-border bg-card p-3 shadow-xs">
        <div className={activityTab === 'scheduled'
          ? 'grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3 md:grid-cols-[minmax(0,1fr)_180px_auto]'
          : 'grid gap-3 md:grid-cols-[minmax(220px,1fr)_220px]'}>
          <Field
            aria-label="Search activity"
            className={activityTab === 'scheduled' ? 'col-span-full md:col-span-1' : undefined}
            label="Search"
            onChange={(value) => setFilters({ activitySearch: value }, { replace: true })}
            placeholder={activityTab === 'scheduled' ? 'Thread or post ID…' : 'Thread, post ID, status…'}
            value={search}
          />
          <Select label="Account" onSelectionChange={(key) => { if (key !== null) setFilters({ account: String(key) }); }} selectedKey={account}>
            <SelectItem id="all">All accounts</SelectItem>
            {accountIds.map((id) => <SelectItem key={id} id={id}>{id}</SelectItem>)}
          </Select>
          <div className={activityTab === 'scheduled' ? 'contents' : 'col-span-full flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-3'}>
            {activityTab !== 'scheduled' && (
              <div className="mr-auto flex flex-wrap items-center gap-x-5 gap-y-1">
                <Switch isSelected={includeDrawn} onChange={(value) => setFilters({ includeDrawn: value })}>Include drawn</Switch>
                <Switch isSelected={includeUnknown} onChange={(value) => setFilters({ includeUnknown: value })}>Unknown draw times</Switch>
              </div>
            )}
            <Button onPress={clearFilters} size="sm" variant="ghost">
              <SlidersHorizontal aria-hidden="true" /> Reset
            </Button>
          </div>
        </div>
      </div>

      <Tabs selectedKey={activityTab} onSelectionChange={(key) => {
        if (key === 'lotteries' || key === 'scheduled' || key === 'sign-ins') setFilters({ activityTab: key });
      }}>
        <TabList aria-label="Activity type" className="mb-4 grid grid-cols-3 gap-1 rounded-lg bg-muted p-1 sm:flex sm:w-fit">
          <Tab className="tab-trigger" id="lotteries">Lottery threads <span>{filteredRecords.length}</span></Tab>
          <Tab className="tab-trigger" id="scheduled">Scheduled today <span>{filteredSchedule.length}</span></Tab>
          <Tab className="tab-trigger" id="sign-ins">Daily sign-ins <span>{filteredSignIns.length}</span></Tab>
        </TabList>
        <TabPanel className="outline-none" id="lotteries">
          {filteredRecords.length === 0 ? (
            <EmptyState
              description="Adjust the account, search, or draw-state filters to broaden the activity shown here."
              onReset={clearFilters}
              title="No matching lottery threads"
            />
          ) : (
            <LotteryTable
              onPageChange={(page) => setFilters({ lotteryPage: page + 1 })}
              onSortChange={handleSortChange}
              page={lotteryPage}
              records={filteredRecords}
              sortDescriptor={sortDescriptor}
            />
          )}
        </TabPanel>
        <TabPanel className="outline-none" id="scheduled">
          {data.repliesPaused ? (
            <EmptyState title="Lottery replies are paused" description="The schedule will resume when automatic replies are enabled." />
          ) : !schedule.length ? (
            <EmptyState title="No more replies scheduled today" description="New plans appear here as the crawler finds eligible threads." />
          ) : !filteredSchedule.length ? (
            <EmptyState title="No matching scheduled replies" description="Choose another account or clear the search." onReset={clearFilters} />
          ) : (
            <ScheduleTable replies={filteredSchedule} records={data.records} timeZone={data.scheduleTimeZone}
              page={scheduledPage} onPageChange={(page) => setFilters({ scheduledPage: page + 1 })} />
          )}
        </TabPanel>
        <TabPanel className="outline-none" id="sign-ins">
          {filteredSignIns.length === 0 ? (
            <EmptyState
              description="Choose another account or clear the search to review more sign-in history."
              onReset={clearFilters}
              title="No matching sign-ins"
            />
          ) : <SignInTable onPageChange={(page) => setFilters({ signInPage: page + 1 })} page={signInPage} signIns={filteredSignIns} />}
        </TabPanel>
      </Tabs>
    </>
  );
}
