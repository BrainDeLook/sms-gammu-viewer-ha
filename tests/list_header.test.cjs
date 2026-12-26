const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../custom_components/sms_gammu_viewer/frontend/panel.js'), 'utf8');

test('mobile search follows native scroll in both directions and keeps folder offsets', () => {
  const events = {};
  const rows = { style: {} };
  const scroller = {
    scrollTop: 0, onscrollend: null, style: {}, querySelector: () => rows,
    addEventListener(key, fn) {
      const previous = events[key];
      events[key] = event => { previous?.(event); fn(event); };
    },
  };
  const tools = {
    offsetHeight: 54, style: {}, classList: { toggle() {} },
  };
  const nodes = {
    '.pull-refresh': {
      style: { setProperty() {} }, getAnimations: () => [],
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    },
    '#contact-items': scroller, '.list-tools': tools,
    '.contact-scroll-chrome': { offsetHeight: 100, style: {} },
  };
  const list = {
    dataset: {}, style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
    querySelector: key => nodes[key], addEventListener() {},
  };
  const method = source.slice(source.indexOf('  _initFolderSwipe() {'), source.indexOf('  _folderTabDefinitions() {'));
  let haptics = 0;
  const Panel = vm.runInNewContext(`(class { ${method} })`, {
    clearTimeout,
    fireHaptic() { haptics++; },
    window: { CSS: { supports: () => true }, matchMedia: () => ({ matches: true }), addEventListener() {} },
    ResizeObserver: class { constructor(fn) { this.observe = fn; } },
  });
  const panel = new Panel();
  panel.shadowRoot = { getElementById: () => list };
  panel._toolsHeight = 0;
  panel._folderOffsets = new Map([['deep', 120]]);
  panel._search = '';
  panel._initFolderSwipe();
  let refreshes = 0;
  panel._pollNow = async () => { refreshes++; };
  assert.equal(scroller.scrollTop, 54);
  assert.equal(panel._folderScrollTop('empty'), 54);
  assert.equal(panel._folderScrollTop('deep'), 174);
  for (const top of [0, 27, 53, 54, 55, 500, 1100, 2000, 1100, 500, 54, 27, 0, -5]) {
    scroller.scrollTop = top;
    events.scroll();
    const hidden = Math.max(0, Math.min(54, top));
    assert.equal(Number(tools.style.opacity), 1 - hidden / 54);
    assert.equal(nodes['.contact-scroll-chrome'].style.transform, `translate3d(0,${-hidden}px,0)`);
  }
  assert.equal(panel._folderScrollTop('empty'), 0);
  scroller.scrollTop = panel._folderScrollTop('deep');
  panel._syncListHeader();
  assert.equal(tools.style.opacity, '0');
  assert.equal(panel._folderScrollTop('empty'), 54);
  // Only a partially visible header settles, with the midpoint closing it.
  for (const [top, target] of [[0, 0], [26, 0], [27, 54], [28, 54], [54, 54], [55, 55], [400, 400]]) {
    scroller.scrollTop = top;
    events.scrollend();
    assert.equal(scroller.scrollTop, target);
  }
  for (const [travel, expected] of [[8, 0], [-8, 0], [9, 20], [-9, 20]]) {
    events.touchstart({ timeStamp: 10, touches: [{ clientY: 100 }] });
    scroller.scrollTop = 20;
    events.touchmove({ timeStamp: 20, touches: [{ clientY: 100 + travel }] });
    events.scrollend();
    assert.equal(scroller.scrollTop, 20);
    events.touchend({ timeStamp: 21, touches: [] });
    assert.equal(scroller.scrollTop, expected);
    scroller.scrollTop = 200;
    events.scrollend();
    assert.equal(scroller.scrollTop, 200);
  }
  for (const [top, x, y, end, expected, prevented = false] of [
    [0, 0, 50, 'touchend', 0],
    [0, 90, 75, 'touchend', 0],
    [54, 0, 80, 'touchend', 0],
    [0, 0, 80, 'touchcancel', 0],
    [0, 0, 80, 'touchend', 0, true],
  ]) {
    scroller.scrollTop = top;
    events.touchstart({ timeStamp: 10, touches: [{ clientX: 0, clientY: 0 }] });
    scroller.scrollTop = 0;
    events.touchmove({ timeStamp: 30, defaultPrevented: prevented, touches: [{ clientX: x, clientY: y }] });
    assert.equal(refreshes, 0);
    events[end]({ timeStamp: 40, touches: [] });
    assert.equal(refreshes, expected);
  }
  assert.equal(haptics, 1);
  // Reveal the 54px search header, then pull past the threshold in the same gesture.
  scroller.scrollTop = 54;
  events.touchstart({ timeStamp: 100, touches: [{ clientX: 0, clientY: 0 }] });
  scroller.scrollTop = -30;
  for (const y of [126, 124, 132]) {
    events.touchmove({ timeStamp: 100 + y, touches: [{ clientX: 0, clientY: y }] });
  }
  assert.equal(haptics, 2);
  events.touchend({ timeStamp: 240, touches: [] });
  assert.equal(refreshes, 1);
  // Together the browser bounce and the transform should give a constant 48px.
  for (const top of [-30, -10, 0]) {
    scroller.scrollTop = top;
    events.scroll();
    assert.equal(rows.style.transform, `translate3d(0,${48 + top}px,0)`);
    assert.equal(nodes['.contact-scroll-chrome'].style.translate, '0 48px');
  }
});
