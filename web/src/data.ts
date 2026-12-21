import type { AccountFormValues, DashboardPayload, LoginValues } from './types';

const bootstrapData = globalThis.window?.__ZF_INITIAL_DATA__;
const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const chinaDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
});
const chinaMinuteFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function isSnapshotMode() {
  return Boolean(bootstrapData?.isSnapshot);
}

function requireLogin(response: Response) {
  if (response.status !== 401) return;
  const next = window.location.pathname + window.location.search + window.location.hash;
  window.location.replace(`/login?next=${encodeURIComponent(next)}`);
  throw new Error('Please sign in to continue.');
}

async function responseError(response: Response, fallback: string): Promise<string> {
  const payload: unknown = await response.json().catch(() => null);
  return typeof payload === 'object' && payload !== null && 'error' in payload
    && typeof payload.error === 'string' && payload.error ? payload.error : fallback;
}

export async function login(values: LoginValues): Promise<void> {
  const response = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: new URLSearchParams({ ...values }),
  });
  if (!response.ok) {
    throw new Error(await responseError(response, 'Unable to sign in. Please try again.'));
  }
}

export async function fetchDashboard(): Promise<DashboardPayload> {
  if (bootstrapData?.isSnapshot) return bootstrapData;

  const response = await fetch('/api/dashboard', {
    headers: { Accept: 'application/json' },
  });
  requireLogin(response);
  if (!response.ok) throw new Error(`Could not load crawler data (${response.status}).`);
  return response.json() as Promise<DashboardPayload>;
}

async function submitAccount(path: string, values: Record<string, string>): Promise<unknown> {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
    },
    body: new URLSearchParams(values),
  });
  requireLogin(response);
  if (!response.ok) {
    throw new Error(await responseError(response, `Request failed (${response.status}).`));
  }
  return response.json();
}

export function saveAccount(values: AccountFormValues) {
  return submitAccount('/api/accounts', { ...values });
}

export function deleteAccount(id: string) {
  return submitAccount('/api/accounts/delete', { id });
}

export function formatDateTime(value: string) {
  if (!value) return 'Not recorded';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return dateTimeFormatter.format(date);
}

export function formatDrawTime(value: string) {
  if (!value) return 'Unknown';
  const normalized = value.trim().replace(/[/.]/g, '-').replace('T', ' ');
  const match = normalized.match(/^(20\d{2})-(\d{1,2})-(\d{1,2}) +(\d{1,2}):(\d{2})/);
  if (!match) return value;
  const [, year, month, day, hour, minute] = match;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')} ${hour.padStart(2, '0')}:${minute}`;
}

export function chinaMinuteKey() {
  const parts = chinaMinuteFormatter.formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}`;
}

export function chinaDateKey() {
  return chinaDateFormatter.format(new Date());
}

// The worker stores local clock readings, not UTC instants. Compare against
// the report timestamp in that same zone, even when reading an offline snapshot.
export function scheduledToday(data: DashboardPayload) {
  if (data.repliesPaused || !data.scheduledReplies?.length) return [];
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: data.scheduleTimeZone || 'Asia/Shanghai', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(data.generatedAt));
  const { year, month, day, hour, minute, second } = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const today = `${year}-${month}-${day}`;
  const now = `${today} ${hour}:${minute}:${second}`;
  const enabled = new Set(data.accounts.filter(a => a.enabled && a.lotteryRepliesEnabled !== false).map(a => a.id));
  return data.scheduledReplies.filter(reply =>
    (!data.accounts.length || enabled.has(reply.accountId))
    && reply.scheduledAt.startsWith(today) && reply.scheduledAt > now
    && reply.scheduledAt < reply.drawAt
  ).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
}

export function humanizeStatus(value: string) {
  return String(value || 'unknown')
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function statusVariant(value: string) {
  const normalized = String(value || '').toLowerCase();
  if (['signed', 'already_signed', 'success'].includes(normalized)) return 'success';
  if (normalized === 'clicked') return 'info';
  if (['failed', 'error'].includes(normalized)) return 'danger';
  return 'neutral';
}
