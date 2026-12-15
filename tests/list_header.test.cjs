const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../custom_components/sms_gammu_viewer/frontend/panel.js'), 'utf8');

test('mobile search opens on the first return to the top but not on folder restoration', () => {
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
    '.folder-viewport': { style: {} },
  };
  const list = { dataset: {}, style: { setProperty() {} }, querySelector: key => nodes[key], addEventListener() {} };
  const method = source.slice(source.indexOf('  _initFolderSwipe() {'), source.indexOf('  _folderTabDefinitions() {'));
  const Panel = vm.runInNewContext(`(class { ${method} })`, {
    window: { matchMedia: () => ({ matches: true }), addEventListener() {} },
    ResizeObserver: class { constructor(fn) { this.observe = fn; } },
    cancelAnimationFrame() {},
  });
  const panel = new Panel();
  panel.shadowRoot = { getElementById: () => list };
  panel._initFolderSwipe();
  scroller.scrollTop = 180;
  events.scroll();
  events.touchstart({ touches: [{ clientX: 20, clientY: 100 }] });
  scroller.scrollTop = 0.4;
  events.scroll();
  assert.equal(tools.style.opacity, '0');
  scroller.scrollTop = 0;
  events.scroll();
  assert.equal(tools.style.opacity, '1');
  scroller.scrollTop = 40;
  events.scroll();
  assert.equal(tools.style.opacity, '0');
  scroller.scrollTop = 0;
  panel._syncListHeader();
  events.scroll();
  assert.equal(tools.style.opacity, '0');
});
