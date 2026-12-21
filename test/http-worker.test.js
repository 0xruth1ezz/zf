const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openEngagedStore, getEngagement, saveLotterySchedule, saveEngagement, listSignIns, getLotterySchedule } = require('../engaged-store');
const { CONFIG, ensureLotterySchedule, secondValueForTimeZone, loadAccounts } = require('../zfrontier-lottery-crawler');
const { dailySignIn, discoverPosts, discoverAccount, engagePost, claimAttempt, acquireLease, ownsLease, JobPool } = require('../http-worker');
const { ZfError } = require('../zfrontier-http');

const local = (time) => new Date(`2026-09-21T${time}+08:00`);
function fixture(t, postId = 'post') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zf-worker-'));
  const store = openEngagedStore(path.join(dir, 'test.sqlite'), path.join(dir, 'report.html'));
  t.after(() => { store.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const account = { id: 'a' };
  const record = { accountId: 'a', postId, title: 'Post', url: `https://www.zfrontier.com/app/flow/${postId}`, drawAt: '2026-09-22 12:00', scheduledSecond: secondValueForTimeZone(local('10:15:00')) };
  saveLotterySchedule(store, record);
  const requests = [];
  const client = {
    api: async (url, fields) => {
      requests.push({ url, fields });
      if (url === '/v2/flow/detail') return { flow: { id: 12, hash_id: postId, title: 'Post', has_zan: 0, lottery: { status: 1, lottery_at: record.drawAt } } };
      return {};
    },
    signed: async (url, fields) => { requests.push({ url, fields }); return { reply: { id: 123 } }; },
  };
  return { store, account, record, client, requests, dryRun: false };
}

test('first daily check-in confirms completion, already-signed accounts do not submit, failures are not recorded', async (t) => {
  const { store } = fixture(t);
  for (const alreadyDone of [false, true]) {
    const requests = [];
    const client = { api: async (url) => {
      requests.push(url);
      return { sign_info: { hasDone: url === '/v2/sign' || alreadyDone, desc: 'Done' } };
    } };
    const account = { id: String(alreadyDone) };
    await dailySignIn(client, store, account, local('10:00:00'), false);
    await dailySignIn(client, store, account, local('10:00:00'), false);
    assert.deepEqual(requests, alreadyDone ? ['/v2/signInfo'] : ['/v2/signInfo', '/v2/sign']);
  }
  await assert.rejects(dailySignIn({ api: async () => ({ sign_info: { hasDone: false } }) }, store, { id: 'failed' }, local('10:00:00'), false), /not confirmed/);
  assert.equal(listSignIns(store).length, 2);
});

test('saved account switches independently control daily sign-in and lottery crawling and replies', async (t) => {
  const f = fixture(t);
  f.store.db.exec("INSERT INTO zfrontier_accounts (id, phone, password, sign_in_enabled) VALUES ('a', '123', 'test', 0)");
  const now = () => local('10:15:00');
  const checkIn = { api: async url => ({ sign_info: { hasDone: url === '/v2/sign' } }) };
  const [repliesOnly] = loadAccounts(f.store);
  await dailySignIn(checkIn, f.store, repliesOnly, now(), false);
  assert.equal(listSignIns(f.store).length, 0);
  await engagePost({ ...f, account: repliesOnly, now });
  assert.ok(getEngagement(f.store, 'a', 'post'));

  f.store.db.exec('UPDATE zfrontier_accounts SET sign_in_enabled = 1, lottery_replies_enabled = 0');
  const [signInOnly] = loadAccounts(f.store);
  await dailySignIn(checkIn, f.store, signInOnly, now(), false);
  assert.equal(listSignIns(f.store).length, 1);
  const other = fixture(t, 'unliked');
  await discoverAccount(other.client, other.store, signInOnly);
  await engagePost({ ...other, account: signInOnly, now });
  assert.deepEqual(other.requests, []);
});

test('global pause and site mutes both prevent lottery discovery', async (t) => {
  const f = fixture(t);
  const paused = CONFIG.repliesPaused;
  t.after(() => { CONFIG.repliesPaused = paused; });
  CONFIG.repliesPaused = true;
  await discoverAccount(f.client, f.store, f.account);
  CONFIG.repliesPaused = false;
  f.client.repliesMuted = true;
  await discoverAccount(f.client, f.store, f.account);
  assert.deepEqual(f.requests, []);
});

test('turning off replies during discovery stops pagination and tracked post checks', async (t) => {
  const f = fixture(t);
  const calls = [];
  f.client.api = async url => {
    calls.push(url);
    f.account.lotteryRepliesEnabled = false;
    return { list: [{ hash_id: 'new' }], offset: 'next' };
  };
  await discoverAccount(f.client, f.store, f.account, undefined, local('10:00:00'));
  assert.deepEqual(calls, ['/v2/home/flow/list']);
});

test('disabling replies during preparation cancels the pending send without consuming a slot', async (t) => {
  const f = fixture(t);
  let clock = local('10:14:59');
  await engagePost({ ...f, now: () => clock, wait: async () => {
    f.account.lotteryRepliesEnabled = false;
    clock = local('10:15:00');
  } });
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM lottery_attempts').get().n, 0);
  assert.ok(!f.requests.some(r => r.url === '/v2/flow/reply'));
});

test('HTTP feed pagination deduplicates posts, ignores old publications, and detects cursor loops', async () => {
  const pages = [
    { list: [{ hash_id: 'new', created_at: '2026-09-21 08:00' }, { hash_id: 'old', created_at: '2026-09-01 08:00' }], offset: 'next' },
    { list: [{ hash_id: 'new' }, { hash_id: 'second', created_at: '2026-09-20 08:00' }], offset: 'end' },
    { list: [], offset: '' },
  ];
  const offsets = [];
  const client = { api: async (_, fields) => { offsets.push(fields.offset); return pages.shift(); } };
  assert.deepEqual(await discoverPosts(client, local('10:00:00')), ['new', 'second']);
  assert.deepEqual(offsets, ['', 'next', 'end']);
  await assert.rejects(discoverPosts({ api: async () => ({ list: [{ hash_id: 'a' }], offset: 'loop' }) }), /repeated/);
});

test('discovery retains tracked posts beyond the publish window without entering a lottery', async (t) => {
  const f = fixture(t);
  const calls = [];
  await discoverAccount({ api: async (url, fields) => {
    calls.push(url);
    if (url === '/v2/home/flow/list') return { list: [], offset: '' };
    return f.client.api(url, fields);
  } }, f.store, f.account, () => true, local('10:00:00'));
  assert.ok(calls.includes('/v2/flow/detail'));
  assert.ok(!calls.includes('/v2/flow/reply'));
});

test('an inaccessible post retires its schedule without losing history or skipping later posts', async (t) => {
  const f = fixture(t, 'active');
  const missing = { ...f.record, postId: 'missing', url: 'https://www.zfrontier.com/app/flow/missing' };
  saveEngagement(f.store, { ...missing, engagedAt: local('08:00:00').toISOString() });
  const api = f.client.api;
  let resource = '/v2/flow/detail';
  f.client.api = async (url, fields) => {
    if (url === '/v2/home/flow/list') return { list: [{ hash_id: 'missing' }] };
    if (fields.id === 'missing') throw new ZfError('帖子无法访问', { code: 404, resource });
    return api(url, fields);
  };
  const discover = () => discoverAccount(f.client, f.store, f.account, undefined, local('10:00:00'));
  await discover();
  assert.equal(getLotterySchedule(f.store, 'a', 'missing').drawAt, '');
  assert.equal(getLotterySchedule(f.store, 'a', 'missing').scheduledSecond, null);
  assert.equal(getEngagement(f.store, 'a', 'missing').drawAt, missing.drawAt);
  assert.ok(f.requests.some(r => r.fields.id === 'active'));
  resource = '/v2/signInfo';
  await assert.rejects(discover(), /帖子无法访问/);
});

test('a mute reported by another job cancels a prepared reply before claiming its slot', async (t) => {
  const f = fixture(t);
  let clock = local('10:14:59');
  await engagePost({ ...f, now: () => clock, wait: async () => {
    f.client.repliesMuted = true;
    clock = local('10:15:00');
  } });
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM lottery_attempts').get().n, 0);
  assert.ok(!f.requests.some(r => r.url === '/v2/flow/reply'));
});

test('independent jobs send at their assigned times; a blocked first job does not hold the next', async (t) => {
  const f = fixture(t);
  let clock = local('10:14:45');
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  const pool = new JobPool((e) => { throw e; });
  pool.start('blocked-account', () => blocked);
  pool.start('lottery', () => engagePost({ ...f, now: () => clock, wait: async (ms) => { clock = new Date(clock.getTime() + ms); } }));
  assert.equal(pool.start('lottery', () => assert.fail('duplicate')), false);
  await pool.jobs.get('lottery');
  assert.equal(getEngagement(f.store, 'a', 'post').engagedAt, local('10:15:00').toISOString());
  assert.ok(pool.jobs.has('blocked-account'));
  assert.equal(f.requests.filter((r) => r.url === '/v2/flow/reply').length, 1);
  assert.deepEqual(f.requests.find((r) => r.url === '/api/circle/zanFlow').fields, { id: 12, action: 'add' });
  release(); await pool.drain();
});

test('uncertain delivery is persisted and cannot be replayed after restarting', async (t) => {
  const f = fixture(t);
  let sends = 0;
  f.client.signed = async () => { sends++; throw new Error('connection closed'); };
  await assert.rejects(engagePost({ ...f, now: () => local('10:15:00') }), /connection closed/);
  assert.equal(getEngagement(f.store, 'a', 'post'), undefined);
  assert.equal(f.store.db.prepare('SELECT state FROM lottery_attempts').get().state, 'uncertain');
  assert.equal(claimAttempt(f.store, f.record, local('10:15:01')), false);
  f.store.db.close();
  f.store.db = openEngagedStore(f.store.dbPath, f.store.htmlPath).db;
  const next = ensureLotterySchedule(f.store, f.record, local('11:00:00'), () => 0);
  assert.ok(next.scheduledSecond >= secondValueForTimeZone(local('11:00:30')));
  await engagePost({ ...f, now: () => local('11:00:00') });
  assert.equal(sends, 1);
});

test('pending crash records also prevent repeats, while confirmed rejections can be rescheduled', async (t) => {
  const f = fixture(t);
  assert.equal(claimAttempt(f.store, f.record, local('10:15:00')), true);
  assert.equal(claimAttempt(f.store, f.record, local('10:15:00')), false);
  assert.ok(ensureLotterySchedule(f.store, f.record, local('10:15:01')).scheduledSecond >= secondValueForTimeZone(local('10:15:31')));
  f.store.db.exec('DELETE FROM lottery_attempts');
  saveLotterySchedule(f.store, f.record);
  f.client.signed = async () => { throw new ZfError('rate limited', { code: 20001, rejected: true }); };
  await assert.rejects(engagePost({ ...f, now: () => local('10:15:00') }), /rate limited/);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM lottery_attempts').get().n, 0);
  assert.equal(getEngagement(f.store, 'a', 'post'), undefined);
});

test('late preparations, disabled accounts, expired draws and dry runs cannot submit', async (t) => {
  for (const mode of ['late', 'disabled', 'expired', 'dry']) {
    const f = fixture(t, mode);
    let clock = local('10:14:59');
    const api = f.client.api;
    f.client.api = async (...args) => {
      const data = await api(...args);
      if (mode === 'late') clock = local('10:15:16');
      if (mode === 'expired' && data.flow) data.flow.lottery.status = 2;
      return data;
    };
    await engagePost({ ...f, now: () => clock, guard: () => mode !== 'disabled', dryRun: mode === 'dry', wait: async () => { clock = local('10:15:00'); } });
    assert.ok(!f.requests.some((r) => r.url === '/v2/flow/reply'), mode);
    assert.equal(getEngagement(f.store, 'a', mode), undefined);
  }
});

test('successful reply and daily count commit together; a second call cannot repeat the same slot', async (t) => {
  const f = fixture(t);
  saveEngagement(f.store, { ...f.record, engagedAt: local('09:10:00').toISOString(), lastEngagedDate: '2026-09-21', dailyEngagementCount: 2 });
  await engagePost({ ...f, now: () => local('10:15:00') });
  assert.equal(getEngagement(f.store, 'a', 'post').dailyEngagementCount, 3);
  assert.deepEqual({ ...f.store.db.prepare('SELECT state, reply_id FROM lottery_attempts').get() }, { state: 'confirmed', reply_id: '123' });
  await engagePost({ ...f, now: () => local('10:15:01') });
  assert.equal(f.requests.filter((r) => r.url === '/v2/flow/reply').length, 1);
});

test('four random replies per account and post survive restarts, then reset on the next local day', async (t) => {
  const f = fixture(t);
  let now = local('10:15:00');
  for (let count = 1; count <= 4; count++) {
    const record = ensureLotterySchedule(f.store, f.record, now, () => 0.2);
    assert.ok(record.scheduledSecond >= secondValueForTimeZone(now));
    assert.ok(record.scheduledSecond < secondValueForTimeZone(local('23:59:59')));
    now = new Date((record.scheduledSecond - 8 * 3600) * 1000);
    await engagePost({ ...f, record, now: () => now });
    assert.equal(getEngagement(f.store, 'a', 'post').dailyEngagementCount, count);
    f.store.db.close();
    f.store.db = openEngagedStore(f.store.dbPath, f.store.htmlPath).db;
  }
  const fifth = { ...f.record, scheduledSecond: secondValueForTimeZone(now) + 900 };
  saveLotterySchedule(f.store, fifth);
  const later = new Date(now.getTime() + 900000);
  assert.equal(claimAttempt(f.store, fifth, later), false);
  const other = { ...fifth, accountId: 'b' };
  saveLotterySchedule(f.store, other);
  assert.equal(claimAttempt(f.store, other, later), true);
  const tomorrow = ensureLotterySchedule(f.store, f.record, later, () => 0);
  const opening = new Date('2026-09-22T07:30:00+08:00');
  assert.equal(tomorrow.scheduledSecond, secondValueForTimeZone(opening));
  await engagePost({ ...f, record: tomorrow, now: () => opening });
  assert.equal(getEngagement(f.store, 'a', 'post').dailyEngagementCount, 1);
  assert.equal(f.requests.filter(r => r.url === '/v2/flow/reply').length, 5);
});

test('the send transaction enforces 15 minutes from actual attempts across accounts and restarts', (t) => {
  const f = fixture(t);
  const late = local('10:15:08.500');
  assert.equal(claimAttempt(f.store, f.record, late), true);
  f.store.db.close();
  f.store.db = openEngagedStore(f.store.dbPath, f.store.htmlPath).db;
  const other = { ...f.record, accountId: 'b', postId: 'another', scheduledSecond: f.record.scheduledSecond + 900 };
  saveLotterySchedule(f.store, other);
  assert.equal(claimAttempt(f.store, other, local('10:30:08.499')), false);
  f.store.db.exec("UPDATE lottery_attempts SET state = 'uncertain'");
  assert.equal(claimAttempt(f.store, other, local('10:30:08.499')), false);
  assert.equal(claimAttempt(f.store, other, local('10:30:08.500')), true);
});

test('pending and uncertain legacy sends count alongside successes without double counting', (t) => {
  const f = fixture(t);
  saveEngagement(f.store, { ...f.record, engagedAt: local('08:00:00').toISOString(),
    lastEngagedDate: '2026-09-21', dailyEngagementCount: 2 });
  for (const [time, state] of [['08:00:00', 'confirmed'], ['09:00:00', 'uncertain']]) {
    f.store.db.prepare(`INSERT INTO lottery_attempts (account_id, post_id, hour_start, started_at, state)
      VALUES ('a', 'post', ?, ?, ?)`).run(secondValueForTimeZone(local(time)), local(time).toISOString(), state);
  }
  assert.equal(claimAttempt(f.store, f.record, local('10:15:00')), true);
  const next = ensureLotterySchedule(f.store, f.record, local('10:16:00'), () => 0);
  assert.equal(next.scheduledSecond, secondValueForTimeZone(new Date('2026-09-22T07:30:00+08:00')));
});

test('a worker lease prevents concurrent processes and permits recovery after expiry', (t) => {
  const { store } = fixture(t);
  assert.equal(acquireLease(store, 'first', 1000), true);
  assert.equal(acquireLease(store, 'second', 1001), false);
  assert.equal(ownsLease(store, 'first', 2000), true);
  assert.equal(acquireLease(store, 'second', 31000), true);
  assert.equal(ownsLease(store, 'first', 31001), false);
  assert.equal(acquireLease(store, 'first', 31001), false);
});
