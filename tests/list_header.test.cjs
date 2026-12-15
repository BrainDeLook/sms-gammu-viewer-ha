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
  const Panel = vm.runInNewContext(`(class { ${method} })`, {
    window: { matchMedia: () => ({ matches: true }), addEventListener() {} },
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
  scroller.scrollTo = ({top}) => { scroller.scrollTop = top; };
  scroller.scrollTop = 13;
  events.scrollend();
  assert.equal(scroller.scrollTop, 0);
  scroller.scrollTop = 48;
  events.scrollend();
  assert.equal(scroller.scrollTop, 60);
});
