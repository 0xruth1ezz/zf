const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ZF_SIGN_IN_TZ = 'Asia/Shanghai';
const {
  ensureLotterySchedule,
  isLotteryEngagementDue,
  nextLotteryRequest,
  loadTrackedActiveLotteryRequests,
  nextLotteryDelaySeconds,
  nextLotteryEngagementSecond,
  refreshLotterySchedules,
  rescheduleLotteryRequest,
  saveExistingEngagementMetadata,
} = require('../zfrontier-lottery-crawler');
const {
  getEngagement, getLotterySchedule, listEngagements, openEngagedStore, saveEngagement, saveLotterySchedule,
} = require('../engaged-store');

const localDate = (value) => new Date(`${value}+08:00`);
const localSecond = (value) => Date.parse(`${value}Z`) / 1000;
const dateForSecond = (value) => new Date((value - 8 * 3600) * 1000);
const lottery = (postId = 'post', accountId = 'primary', drawAt = '2026-09-22 12:00') => ({
  accountId, postId, url: `https://www.zfrontier.com/app/flow/${postId}`, title: postId, drawAt,
});

function createStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zf-schedule-'));
  const store = openEngagedStore(path.join(dir, 'test.sqlite'), path.join(dir, 'report.html'));
  t.after(() => { store.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return store;
}

test('each account/post gets a persisted random time, including never-engaged discoveries', (t) => {
  const store = createStore(t);
  const now = localDate('2026-09-20T06:00:00');
  const first = ensureLotterySchedule(store, lottery(), now, () => 0.1);
  const otherPost = ensureLotterySchedule(store, lottery('other'), now, () => 0.9);
  const otherAccount = ensureLotterySchedule(store, lottery('post', 'secondary'), now, () => 0.5);
  assert.ok(first.scheduledSecond >= localSecond('2026-09-20T07:30:00'));
  assert.ok(first.scheduledSecond < otherAccount.scheduledSecond);
  assert.ok(otherAccount.scheduledSecond < otherPost.scheduledSecond);
  assert.ok(otherPost.scheduledSecond < localSecond('2026-09-21T00:00:00'));
  assert.equal(listEngagements(store).length, 0);
  assert.equal(loadTrackedActiveLotteryRequests(store, 'primary', now).length, 2);

  store.db.close();
  store.db = openEngagedStore(store.dbPath, store.htmlPath).db;
  const due = dateForSecond(first.scheduledSecond + 5);
  assert.equal(ensureLotterySchedule(store, lottery(), due, () => {
    throw new Error('An existing plan must not be randomized again');
  }).scheduledSecond, first.scheduledSecond);
  assert.equal(nextLotteryRequest(store, new Set(['primary']), due).request.uniqueKey, 'post');
  assert.equal(nextLotteryRequest(store, new Set(['secondary']), due), null);
});

test('identical random draws still space posts and accounts apart across restarts', (t) => {
  const store = createStore(t);
  const now = localDate('2026-09-20T06:00:00');
  const schedules = [lottery('one'), lottery('two'), lottery('one', 'secondary')]
    .map((record) => ensureLotterySchedule(store, record, now, () => 0.5));
  const times = schedules.map((record) => record.scheduledSecond).sort((a, b) => a - b);
  assert.ok(times.slice(1).every((time, i) => time - times[i] >= 300));
  store.db.close();
  store.db = openEngagedStore(store.dbPath, store.htmlPath).db;
  for (const original of schedules) {
    assert.equal(ensureLotterySchedule(store, original, now).scheduledSecond, original.scheduledSecond);
  }
});

test('a close pair is separated without moving the first or a reply already in preparation', (t) => {
  const store = createStore(t);
  const first = localSecond('2026-09-20T18:20:18');
  saveLotterySchedule(store, { ...lottery('a'), scheduledSecond: first });
  saveLotterySchedule(store, { ...lottery('b'), scheduledSecond: first + 5 });
  const now = dateForSecond(first - 3600);
  const next = ensureLotterySchedule(store, lottery('b'), now, () => 0.5);
  assert.ok(Math.abs(next.scheduledSecond - first) >= 300);
  assert.equal(getLotterySchedule(store, 'primary', 'a').scheduledSecond, first);
  assert.equal(ensureLotterySchedule(store, lottery('b'), now, () => 0).scheduledSecond, next.scheduledSecond);
  saveLotterySchedule(store, { ...lottery('b'), scheduledSecond: first + 5 });
  assert.equal(ensureLotterySchedule(store, lottery('b'), dateForSecond(first - 10)).scheduledSecond, first + 5);
});

test('short windows relax spacing but never reuse a second or cross the draw', () => {
  const record = { ...lottery('post', 'primary', '2026-09-20 10:25'),
    lastEngagedDate: '2026-09-20', dailyEngagementCount: 3 };
  const draw = localSecond('2026-09-20T10:25:00');
  const occupied = new Set([draw - 2]);
  const next = (seconds) => nextLotteryEngagementSecond(record, dateForSecond(draw - seconds), () => 0.9999, occupied);
  assert.equal(next(240), draw - 62);
  assert.equal(next(32), draw - 1);
  occupied.add(draw - 1);
  assert.equal(next(32), null);
});

test('a completed reply still spaces new posts without using up a short draw window', (t) => {
  const store = createStore(t);
  const now = localDate('2026-09-20T10:19:59');
  saveEngagement(store, { ...lottery('sent'), engagedAt: now.toISOString() });
  const normal = ensureLotterySchedule(store, lottery('normal'), now, () => 0);
  assert.ok(normal.scheduledSecond >= localSecond('2026-09-20T10:24:59'));
  const urgent = ensureLotterySchedule(store, lottery('urgent', 'primary', '2026-09-20 10:25'), now, () => 0.99);
  assert.ok(urgent.scheduledSecond >= localSecond('2026-09-20T10:20:59'));
  assert.ok(urgent.scheduledSecond < localSecond('2026-09-20T10:23:30'));
});

test('a delayed scan cannot turn a backlog into an immediately executable batch', (t) => {
  const store = createStore(t);
  const beforeScan = localDate('2026-09-20T10:00:00');
  for (let index = 0; index < 6; index += 1) {
    ensureLotterySchedule(store, lottery(`post-${index}`), beforeScan, () => 0.001 * index);
  }
  const afterScan = localDate('2026-09-20T10:10:00');
  t.mock.method(Math, 'random', () => 0.5);
  const refreshed = refreshLotterySchedules(store, afterScan);
  assert.ok(refreshed.every((record) => record.scheduledSecond > localSecond('2026-09-20T10:10:30')));
  assert.equal(refreshed.filter((record) => isLotteryEngagementDue(record, afterScan)).length, 0);
  assert.equal(nextLotteryRequest(store, new Set(['primary']), afterScan), null);
  assert.equal(new Set(refreshed.map((record) => record.scheduledSecond)).size, 6);
});

test('dispatch selects only the nearest post across accounts and requeues a failed attempt into the future', (t) => {
  const store = createStore(t);
  const now = localDate('2026-09-20T06:00:00');
  const first = ensureLotterySchedule(store, lottery('first', 'secondary'), now, () => 0.2);
  const second = ensureLotterySchedule(store, lottery('second'), now, () => 0.8);
  const accountIds = new Set(['primary', 'secondary']);
  assert.equal(nextLotteryRequest(store, accountIds, dateForSecond(first.scheduledSecond - 31)), null);
  const selected = nextLotteryRequest(store, accountIds, dateForSecond(first.scheduledSecond - 30));
  assert.equal(selected.accountId, 'secondary');
  assert.equal(selected.request.uniqueKey, 'first');
  assert.equal(selected.request.userData.scheduledSecond, first.scheduledSecond);
  const failedAt = dateForSecond(first.scheduledSecond + 5);
  rescheduleLotteryRequest(store, selected.accountId, selected.request, failedAt);
  const retried = getLotterySchedule(store, 'secondary', 'first');
  assert.ok(retried.scheduledSecond >= first.scheduledSecond + 35);
  assert.equal(getLotterySchedule(store, 'primary', 'second').scheduledSecond, second.scheduledSecond);
  rescheduleLotteryRequest(store, selected.accountId, selected.request, failedAt);
  assert.equal(getLotterySchedule(store, 'secondary', 'first').scheduledSecond, retried.scheduledSecond,
    'an old worker cannot replace a newer plan');
});

test('late jobs stop being executable after their individual deadline', () => {
  const schedule = { ...lottery(), scheduledSecond: localSecond('2026-09-20T10:05:00') };
  assert.equal(isLotteryEngagementDue(schedule, localDate('2026-09-20T10:05:15')), true);
  assert.equal(isLotteryEngagementDue(schedule, localDate('2026-09-20T10:05:15.001')), false);
  assert.equal(isLotteryEngagementDue(schedule, localDate('2026-09-20T10:10:00')), false);
});

test('discovery metadata cannot overwrite a newer worker engagement', (t) => {
  const store = createStore(t);
  const previous = { ...lottery(), engagedAt: localDate('2026-09-20T09:30:00').toISOString(),
    lastEngagedDate: '2026-09-20', dailyEngagementCount: 2 };
  saveEngagement(store, previous);
  const stale = getEngagement(store, 'primary', 'post');
  const recent = { ...previous, engagedAt: localDate('2026-09-20T10:05:00').toISOString(), dailyEngagementCount: 3 };
  saveEngagement(store, recent);
  saveExistingEngagementMetadata(store, stale, { title: 'Updated', drawAt: '2026-09-23 12:00' });
  const saved = getEngagement(store, 'primary', 'post');
  assert.equal(saved.engagedAt, recent.engagedAt);
  assert.equal(saved.dailyEngagementCount, 3);
  assert.equal(saved.drawAt, '2026-09-23 12:00');
  assert.equal(saved.title, 'Updated');
});

test('a stale plan is replaced using the rest of the day, even outside the old two-hour window', () => {
  const now = localDate('2026-09-20T10:40:00');
  const missed = { ...lottery(), scheduledSecond: localSecond('2026-09-20T08:30:00') };
  assert.equal(isLotteryEngagementDue(missed, now), false);
  const next = nextLotteryEngagementSecond(missed, now, () => 0.5);
  assert.ok(next > localSecond('2026-09-20T12:40:00'));
  assert.ok(next < localSecond('2026-09-21T00:00:00'));
});

test('opening, midnight, and draw boundaries are exclusive at the end', () => {
  const opening = { ...lottery(), scheduledSecond: localSecond('2026-09-20T07:30:00') };
  assert.equal(isLotteryEngagementDue(opening, localDate('2026-09-20T07:29:59.999')), false);
  assert.equal(isLotteryEngagementDue(opening, localDate('2026-09-20T07:30:00')), true);
  assert.equal(isLotteryEngagementDue(opening, localDate('2026-09-20T08:00:00')), false);
  const closing = { ...lottery(), scheduledSecond: localSecond('2026-09-20T23:59:50') };
  assert.equal(isLotteryEngagementDue(closing, localDate('2026-09-20T23:59:59.999')), true);
  assert.equal(isLotteryEngagementDue(closing, localDate('2026-09-21T00:00:00')), false);
  const drawing = { ...opening, drawAt: '2026-09-20 07:40', scheduledSecond: localSecond('2026-09-20T07:39:50') };
  assert.equal(isLotteryEngagementDue(drawing, localDate('2026-09-20T07:39:59.999')), true);
  assert.equal(isLotteryEngagementDue(drawing, localDate('2026-09-20T07:40:00')), false);
});

test('a late discovery schedules only before the draw and leaves no post-draw backlog', () => {
  const record = lottery('post', 'primary', '2026-09-20 10:25');
  const now = localDate('2026-09-20T10:24:00');
  const last = nextLotteryEngagementSecond(record, now, () => 1 - Number.EPSILON);
  assert.equal(last, localSecond('2026-09-20T10:24:59'));
  assert.equal(nextLotteryEngagementSecond(record, dateForSecond(last)), null);
  assert.equal(nextLotteryEngagementSecond(record, localDate('2026-09-20T10:25:00')), null);
  assert.equal(nextLotteryEngagementSecond({ ...record, drawAt: '' }, now), null);
  assert.equal(nextLotteryEngagementSecond({ ...record, drawAt: '2026-09-21 07:30' },
    localDate('2026-09-21T00:00:00')), null);
});

test('four legacy successes suppress an existing plan until the next local morning', (t) => {
  const store = createStore(t);
  const now = localDate('2026-09-20T20:00:00');
  saveEngagement(store, { ...lottery(), engagedAt: localDate('2026-09-20T19:40:00').toISOString(),
    lastEngagedDate: '2026-09-20', dailyEngagementCount: 4 });
  saveLotterySchedule(store, { ...lottery(), scheduledSecond: localSecond('2026-09-20T20:00:00') });
  assert.equal(nextLotteryRequest(store, new Set(['primary']), now), null);
  const next = getLotterySchedule(store, 'primary', 'post');
  assert.ok(next.scheduledSecond >= localSecond('2026-09-21T07:30:00'));
  assert.ok(next.scheduledSecond < localSecond('2026-09-22T00:00:00'));
});

test('scheduler wakes early to prepare only the next post', (t) => {
  const store = createStore(t);
  const now = localDate('2026-09-20T09:00:30.500');
  const first = ensureLotterySchedule(store, lottery(), now, () => 0.1);
  const second = ensureLotterySchedule(store, lottery('other'), now, () => 0.9);
  assert.equal(nextLotteryDelaySeconds([second, first], now), Math.ceil(first.scheduledSecond - localSecond('2026-09-20T09:00:30.500') - 30));
  assert.equal(nextLotteryDelaySeconds([first], dateForSecond(first.scheduledSecond + 1)), 0);
  assert.equal(nextLotteryDelaySeconds([]), null);
  const afterDraw = localDate('2026-09-22T12:00:00');
  assert.equal(nextLotteryDelaySeconds(refreshLotterySchedules(store, afterDraw), afterDraw), null);
});
