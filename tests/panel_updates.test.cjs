const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../custom_components/sms_gammu_viewer/frontend/panel.js'), 'utf8');
const methods = source.slice(source.indexOf('  _startUpdates()'), source.indexOf('  async _resolveChatNumber'));
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup({ denied, pending, legacy = false } = {}) {
  const timers = new Map(), subscribers = new Map(), listeners = new Map();
  const requests = [], calls = [], events = [{ id: 1, type: 'call_ended', data: { number: 'old' } }];
  const connection = {
    addEventListener: (key, fn) => listeners.set(key, fn),
    removeEventListener: key => listeners.delete(key),
    async subscribeEvents(callback, type) {
      if (denied === type) throw Error('unauthorized');
      if (pending) await pending;
      subscribers.set(type, callback);
      return () => subscribers.delete(type);
    },
  };
  const Panel = vm.runInNewContext(`(class { ${methods} })`, {
    document: connection, setTimeout, clearTimeout,
    setInterval(fn, ms) { timers.set(ms, fn); return ms; },
    clearInterval(id) { timers.delete(id); },
  });
  const panel = Object.assign(new Panel(), {
    isConnected: true, _hass: { connection }, _lastEventId: null,
    _activeNumber: 'A', _activeTab: 'chats',
    _loadStatus() {}, _restoreActiveChat() {}, _renderContacts() {}, _renderMessages() {}, _updateBadge() {},
    _onCallEnded(data) { calls.push(data.number); },
    async _load() { requests.push('full'); },
    async _api(path) {
      requests.push(path);
      if (!path.startsWith('events?')) return [path];
      const since = Number(path.split('since=')[1] || 0);
      return { events: events.filter(e => e.id > since), last_id: events.at(-1)?.id ?? 0, panel_push: !legacy };
    },
  });
  const emit = (type, number) => {
    events.push({ id: events.length + 1, type: type === 'panel_updated' ? 'call_ended' : 'new_message', data: { number } });
    subscribers.get('sms_gammu_viewer_' + type)?.();
  };
  panel._startUpdates();
  return { panel, timers, subscribers, listeners, events, emit, requests, calls };
}

test('incremental history fetches only changed rows, including read and delete', async () => {
  const {panel}=setup();
  await flush();
  panel._messages=[{id:1,date:'a',is_read:0},{id:2,date:'b',is_read:1}];
  const pages=[];
  panel._api=async (path,method,body)=>{
    pages.push([path,...body.ids]);
    return [{id:3,date:'c',is_read:0}];
  };
  assert.ok(await panel._applyHistoryChanges([
    {type:'contact_read',data:{number:'A',last:1}},
    {type:'new_message',data:{number:'A',id:3}},
    {type:'message_deleted',data:{number:'A',ids:[2]}}
  ],'A'));
  assert.deepEqual(pages,[['history_page',3]]);
  assert.deepEqual(Array.from(panel._messages,m=>[m.id,m.is_read]),[[1,1],[3,0]]);
  panel._updates.stop();
});

const batch = () => new Promise(resolve => setTimeout(resolve, 85));

test('live SMS updates batch notifications and only reload the affected chat', async () => {
  const { panel, timers, subscribers, listeners, emit, requests, calls } = setup();
  await batch();
  assert.deepEqual([...timers.keys()], [60000]);
  assert.deepEqual(calls, []);
  requests.length = 0;
  emit('sms_received', 'B');
  await batch();
  assert.deepEqual(requests, ['events?since=1', 'contacts']);
  requests.length = 0;
  emit('sms_sent', 'A');
  emit('sms_received', 'A');
  emit('panel_updated', 'A');
  await batch();
  assert.deepEqual(requests, ['events?since=2', 'contacts', 'messages/A']);
  assert.deepEqual(calls, ['A']);
  timers.get(60000)();
  await flush();
  assert.equal(requests.at(-1), 'full');
  panel._updates.stop();
  assert.equal(subscribers.size + timers.size + listeners.size, 0);
});

test('disconnect enables fallback, ready and foreground catch up without duplicate subscriptions', async () => {
  const { panel, timers, listeners, subscribers, events, requests } = setup();
  await batch();
  listeners.get('disconnected')();
  events.push({ id: 2, type: 'new_message', data: { number: 'A' } });
  timers.get(4000)();
  await batch();
  assert.equal(requests.at(-1), 'messages/A');
  listeners.get('ready')();
  await flush();
  assert.equal(requests.at(-1), 'full');
  assert.equal(timers.has(4000), false);
  assert.equal(subscribers.size, 3);
  events.length = 0;
  listeners.get('visibilitychange')();
  await flush();
  assert.equal(panel._lastEventId, 0);
  panel._updates.stop();
});

test('denied subscriptions and previous backend keep polling', async () => {
  for (const options of [{ denied: 'sms_gammu_viewer_sms_received' }, { legacy: true }]) {
    const { panel, timers } = setup(options);
    await batch();
    assert.ok(timers.has(4000));
    panel._updates.stop();
  }
});

test('a late subscription cannot survive panel disposal', async () => {
  const gate = Promise.withResolvers();
  const { panel, subscribers, timers } = setup({ pending: gate.promise });
  panel._updates.stop();
  panel._updates = null;
  gate.resolve();
  await flush();
  assert.equal(subscribers.size + timers.size, 0);
});

test('an SMS received during initial loading is picked up once the snapshot completes', async () => {
  const { panel, emit, requests } = setup();
  const gate = Promise.withResolvers();
  panel._load = () => gate.promise;
  await flush();
  emit('sms_received', 'A');
  await batch();
  assert.deepEqual(requests, ['events?cursor_only=1']);
  gate.resolve();
  await flush();
  assert.deepEqual(requests, ['events?cursor_only=1', 'events?since=1', 'contacts', 'messages/A']);
  panel._updates.stop();
});

test('failed refresh retries from the same cursor and stale chat responses are discarded', async () => {
  const { panel, emit, timers } = setup();
  await batch();
  const api = panel._api;
  panel._api = async path => {
    if (path === 'contacts') throw Error('offline');
    return api(path);
  };
  emit('sms_received', 'A');
  await batch();
  assert.equal(panel._lastEventId, 1);
  const gate = Promise.withResolvers();
  panel._api = path => path === 'messages/A' ? gate.promise : api(path);
  timers.get(4000)();
  await batch();
  panel._activeNumber = 'B';
  gate.resolve(['stale']);
  await flush();
  assert.equal(panel._messages, undefined);
  assert.equal(panel._lastEventId, 2);
  assert.equal(timers.has(4000), false);
  panel._updates.stop();
});

test('a failed full reload retries the snapshot and commits the cursor only on success', async () => {
  const { panel, timers, calls, events } = setup();
  await batch();
  events.push({ id: 2, type: 'call_ended', data: { number: 'B' } });
  const load = panel._load;
  panel._load = async () => { throw Error('unavailable'); };
  await panel._requestSync(true);
  assert.equal(panel._lastEventId, 1);
  assert.deepEqual(calls, []);
  panel._load = load;
  timers.get(4000)();
  await batch();
  assert.equal(panel._lastEventId, 2);
  assert.deepEqual(calls, ['B']);
  assert.equal(timers.has(4000), false);
  panel._updates.stop();
});
