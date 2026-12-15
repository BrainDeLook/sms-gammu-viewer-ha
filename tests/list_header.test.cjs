const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../custom_components/sms_gammu_viewer/frontend/panel.js'), 'utf8');

test('mobile search follows native scroll in both directions and keeps folder offsets', () => {
  const events = {};
  const scroller = {
    scrollTop: 0, style: { setProperty() {} },
    addEventListener(key, fn) { events[key] = fn; },
  };
  const tools = {
    offsetHeight: 60, style: {}, classList: { toggle() {} },
    querySelector: () => ({ matches: () => false }),
  };
  const nodes = {
    '#contact-items': scroller, '.list-tools': tools,
    '.contact-scroll-chrome': { offsetHeight: 100, style: {} },
  };
  const list = { dataset: {}, style: { setProperty() {} }, querySelector: key => nodes[key], addEventListener() {} };
  const method = source.slice(source.indexOf('  _initFolderSwipe() {'), source.indexOf('  _folderTabDefinitions() {'));
  let frame;
  let now = 0;
  let reduced = true;
  const Panel = vm.runInNewContext(`(class { ${method} })`, {
    window: { matchMedia: query => ({ get matches() { return query.includes('max-width') || reduced; } }), addEventListener() {} },
    performance: { now: () => now },
    requestAnimationFrame(fn) { frame = fn; return 1; },
    cancelAnimationFrame() { frame = undefined; },
    ResizeObserver: class { constructor(fn) { this.observe = fn; } },
  });
  const panel = new Panel();
  panel.shadowRoot = { getElementById: () => list };
  panel._toolsHeight = 0;
  panel._folderOffsets = new Map([['deep', 120]]);
  panel._search = '';
  panel._initFolderSwipe();
  assert.equal(scroller.scrollTop, 60);
  assert.equal(panel._folderScrollTop('empty'), 60);
  assert.equal(panel._folderScrollTop('deep'), 180);
  for (const [top, opacity] of [[180, 0], [60, 0], [45, .25], [30, .5], [45, .25], [15, .75], [0, 1]]) {
    scroller.scrollTop = top;
    events.scroll();
    assert.equal(Number(tools.style.opacity), opacity);
    assert.equal(nodes['.contact-scroll-chrome'].style.transform, `translate3d(0,${-Math.min(60, top)}px,0)`);
  }
  assert.equal(panel._folderScrollTop('empty'), 0);
  scroller.scrollTop = panel._folderScrollTop('deep');
  panel._syncListHeader();
  assert.equal(tools.style.opacity, '0');
  assert.equal(panel._folderScrollTop('empty'), 60);
  scroller.scrollTop = 13;
  events.scrollend();
  assert.equal(scroller.scrollTop, 0);
  scroller.scrollTop = 48;
  events.scrollend();
  assert.equal(scroller.scrollTop, 60);

  reduced = false;
  const gesture = (from, delta, elapsed) => {
    events.touchstart({ timeStamp: now, touches: [{ clientY: 100 }] });
    now += elapsed;
    events.touchmove({ timeStamp: now, touches: [{ clientY: 100 + delta }] });
    scroller.scrollTop = from;
    events.touchend({ timeStamp: now, touches: [] });
  };
  // A short flick opens even before halfway. Never reverse native momentum.
  gesture(44, 18, 20);
  scroller.scrollTop = 17;
  frame(now + 8);
  assert.equal(scroller.scrollTop, 17);
  frame(now + 80);
  assert.equal(scroller.scrollTop, 0);
  gesture(18, -18, 20);
  frame(now + 80);
  assert.equal(scroller.scrollTop, 60);
  // A slow drag released at the same position returns to the nearest edge.
  gesture(18, -18, 180);
  frame(now + 20);
  assert.ok(scroller.scrollTop < 18 && scroller.scrollTop > 0);
  events.touchstart({ timeStamp: now + 24, touches: [{ clientY: 90 }] });
  assert.equal(frame, undefined);
  // An upward flick in a long folder must retain the browser's inertia.
  scroller.scrollHeight = 2100;
  scroller.clientHeight = 600;
  gesture(18, -18, 20);
  assert.equal(frame, undefined);
});
