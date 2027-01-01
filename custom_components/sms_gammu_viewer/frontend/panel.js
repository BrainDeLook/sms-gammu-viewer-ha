import { HistoryCache } from "./history_cache.mjs";
import { modemTools } from "./modem_tools.mjs";
import { confirmationCode, matchesRule } from "./chat_tools.mjs";
/**
 * SMS Gammu Viewer panel — v3.0
 * i18n: add your language by creating locales/{code}.js and a PR
 */

import { mountFolders } from "./folders.mjs?v=3";
import {library} from "./library.mjs";
import { linkifyMessage } from "./message_links.mjs";
import { installSidebarResize } from "./sidebar_resize.mjs";
import { signalPercent } from "./signal_percent.mjs";
import { editWallpaper, wallpaper } from "./wallpaper.mjs";

const AVAILABLE_LOCALES = ["ru", "en"];
const LOCALE_NAMES = { ru: "Русский", en: "English" };
const PANEL_BASE = new URL(import.meta.url).pathname.replace(/\/panel\.js$/, "");

// Home Assistant Companion's iOS bridge listens for this event from custom
// cards. Keep navigator.vibrate as the Android/browser fallback.
function fireHaptic(type = "light") {
  try {
    const event = new Event("haptic", { bubbles: true, composed: true });
    event.detail = type;
    window.dispatchEvent(event);
  } catch (_) {}
  try { navigator.vibrate?.(type === "heavy" ? 35 : type === "medium" ? 24 : 14); } catch (_) {}
}

async function loadLocale(code) {
  const safe = AVAILABLE_LOCALES.includes(code) ? code : "en";
  try {
    const mod = await import(`${PANEL_BASE}/locales/${safe}.js?v=8`);
    return mod.default;
  } catch {
    const mod = await import(`${PANEL_BASE}/locales/en.js?v=8`);
    return mod.default;
  }
}

const CSS = `
  :host {
    display: block;
    /*
     * Do not rely on the custom-panel container having an explicit height.
     * Since HA 2026.8 it is a block with safe-area padding, so a percentage
     * height can become auto and let the contact list grow the whole panel.
     */
    height: 100vh;
    height: 100dvh;
    min-height: 0;
    overflow: hidden;
    overscroll-behavior: none;
    box-sizing: border-box;
    /* Content extends behind the bottom safe area; only controls avoid it. */
    padding:
      var(--safe-area-inset-top, 0px)
      var(--safe-area-content-inset-right, var(--safe-area-inset-right, 0px))
      0
      var(--safe-area-content-inset-left, var(--safe-area-inset-left, 0px));
    font-family: var(--paper-font-body1_-_font-family, Roboto, sans-serif);
    --accent:   var(--primary-color, #03a9f4);
    --bg:       var(--primary-background-color, #f0f2f5);
    --card:     var(--card-background-color, #fff);
    --text:     var(--primary-text-color, #111);
    --sub:      var(--secondary-text-color, #666);
    --line:     var(--divider-color, rgba(0,0,0,.1));
    --unread-bg:     color-mix(in srgb, var(--accent) 8%, transparent);
    --unread-border: var(--accent);
    --danger:   var(--error-color, #e53935);
    --border:   var(--line);
    --spring:   cubic-bezier(.22, 1.25, .36, 1);
    --popup-top: calc(8px + max(var(--safe-area-inset-top, 0px), env(safe-area-inset-top, 0px)));
    --popup-bottom: calc(8px + max(var(--safe-area-inset-bottom, 0px), env(safe-area-inset-bottom, 0px)));
    --popup-left: calc(8px + max(var(--safe-area-inset-left, 0px), env(safe-area-inset-left, 0px)));
    --popup-right: calc(8px + max(var(--safe-area-inset-right, 0px), env(safe-area-inset-right, 0px)));
    --popup-height: calc(100dvh - var(--popup-top) - var(--popup-bottom));
    --popup-width: calc(100vw - var(--popup-left) - var(--popup-right));
    background: var(--card);
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }

  .root {
    display: flex;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    overscroll-behavior: none;
    background: var(--bg);
  }

  /* ─── Contacts sidebar ─── */
  .contacts {
    width: var(--contacts-width, 320px);
    flex-shrink: 0;
    min-width: 240px;
    display: flex;
    flex-direction: column;
    background: var(--card);
    border-right: 1px solid var(--line);
    position: relative;
    min-height: 0;
    overflow: hidden;
  }

  .sidebar-resizer { flex: 0 0 6px; cursor: col-resize; background: var(--card); touch-action: none; }
  .sidebar-resizer:hover, .sidebar-resizer:focus-visible { background: var(--accent); }
  .root.resizing-sidebar, .root.resizing-sidebar * { cursor: col-resize !important; user-select: none !important; }
  @media (max-width: 580px), (pointer: coarse) { .sidebar-resizer { display: none; } }

  .contacts-header {
    padding: 14px 16px 0;
  }
  .list-search {
    position: relative;
    padding: 0 16px 10px;
    border-bottom: 1px solid var(--line);
  }

  .contacts-header-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;
  }

  .contacts-header-row h2 {
    flex: 1;
    font-size: 18px;
    font-weight: 600;
    color: var(--text);
  }

  .unread-badge {
    background: var(--accent);
    color: #fff;
    border-radius: 10px;
    padding: 1px 7px;
    font-size: 12px;
    font-weight: 700;
    display: none;
  }

  .search {
    width: 100%;
    padding: 7px 12px;
    border: 1px solid var(--line);
    border-radius: 18px;
    background: var(--bg);
    color: var(--text);
    font-size: 13px;
    outline: none;
    transition: border-color .2s;
  }
  .search:focus { border-color: var(--accent); }
  #search {padding-inline-end:44px}
  #search:not(:placeholder-shown) {padding-inline-end:78px}
  .list-search .search-clear {inset-inline-end:50px}
  #lookup {inset-inline-end:16px;pointer-events:auto;z-index:1}
  .library :is(button,select),.profile-library button {background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:12px;padding:10px;font:inherit;cursor:pointer;min-height:40px;text-align:start;overflow-wrap:anywhere}
  .profile-library {display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}
  .profile-library button {flex:auto;text-align:center}
  .library :is(button,a):not(:disabled):hover,.profile-library button:hover,.library a {color:var(--accent)}
  .library button:disabled {opacity:.4;cursor:default}
  .library label {display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:40px}
  .library label input {width:20px;height:20px;accent-color:var(--accent)}
  .library small {display:block;color:var(--sub);margin-top:5px}
  .calendar-grid {display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;text-align:center}
  .calendar-grid button {padding:2px;text-align:center}
  .calendar-grid button:enabled {color:var(--accent);font-weight:bold}
  .search:placeholder-shown + .search-clear { display: none; }
  .search-clear {
    position: absolute; inset-inline-end: 16px; top: 0; bottom: 10px; width: 38px;
    display: grid; place-items: center; border: 0; border-radius: 18px;
    background: transparent; color: var(--sub); cursor: pointer; pointer-events: auto;
  }
  .search-clear:is(:hover, :focus-visible) { color: var(--accent); }
  .search-clear:active svg { transform: scale(.9); }

  .status-bar {
    padding: 4px 16px 8px;
    font-size: 11px;
    color: var(--sub);
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .contact-scroll-chrome {
    position: sticky;
    top: 0;
    z-index: 8;
    background: var(--card);
  }

  .signal-dot {
    width: 7px; height: 7px;
    border-radius: 50%;
    background: #4caf50;
    flex-shrink: 0;
  }
  .signal-dot.bad { background: #f44336; }
  .signal-dot.mid { background: #ff9800; }

  .contact-list {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    overflow: hidden;
    --pull-return: .28s cubic-bezier(.22,.85,.25,1.03);
  }
  .folder-viewport {
    position: relative;
    flex: 1;
    overflow: hidden;
  }
  .pull-refresh {
    position: absolute;
    top: 0;
    left: 50%;
    margin: -13px 0 0 -13px;
    color: var(--sub);
    pointer-events: none;
    opacity: 0;
    transform: translate3d(0,0,0) scale(.6);
    transition: opacity .14s ease-out, transform var(--pull-return), color .12s;
  }
  .contact-scroll-chrome { transition: translate var(--pull-return); }
  #contact-items > .contact-rows { transition: transform var(--pull-return); }
  .pull-tracking .pull-refresh { transition: color .12s; }
  .pull-tracking .contact-scroll-chrome, .pull-tracking #contact-items > .contact-rows { transition: none; }
  .pull-refresh svg { display: block; }
  .pull-refresh:is(.ready, .loading) { color: var(--accent); }
  .pull-tick {
    opacity: clamp(.15, calc(10 * var(--pull-progress, 0) - var(--tick)), 1);
  }
  .pull-refresh.loading .pull-tick {
    opacity: calc(.15 + .094 * var(--tick));
    transition: opacity .12s;
  }
  .pull-arrow { transform-origin: center; transition: transform .18s ease, opacity .1s; }
  .pull-refresh.ready .pull-arrow { transform: rotate(180deg); }
  .pull-refresh.loading .pull-arrow { opacity: 0; }
  .pull-refresh.loading svg { animation: spin .75s linear infinite; }
  @media (prefers-reduced-motion: reduce) {
    .pull-refresh, .pull-arrow, .contact-scroll-chrome, #contact-items > .contact-rows { transition: none; }
    .pull-refresh.loading svg { animation: none; }
  }
  .contact-items {
    position: absolute;
    inset: 0;
    overflow-x: hidden;
    overflow-anchor: none;
    overflow-y: auto;
    overscroll-behavior-y: none;
    touch-action: pan-y;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
    -ms-overflow-style: none;
    padding-bottom: calc(80px + var(--safe-area-inset-bottom, 0px));
    -webkit-mask-image: linear-gradient(to bottom, black calc(100% - 60px), transparent 100%);
    mask-image: linear-gradient(to bottom, black calc(100% - 60px), transparent 100%);
  }
  .contact-items::-webkit-scrollbar { display: none; width: 0; height: 0; }
  .folder-swipe-lock .contact-items { touch-action: none; overscroll-behavior: none; overflow-y: hidden; }


  .swipe-wrap { position: relative; overflow: hidden; border-bottom: 0.5px solid var(--line); background: var(--card); }
  @media (max-width: 580px) {
    .status-bar { padding-block: 1px 2px; line-height: 14px; white-space: nowrap; overflow: hidden; }
    .status-bar > span:nth-child(2) { overflow: hidden; text-overflow: ellipsis; }
    .status-bar .status-refresh-spin { margin-left: 0; }
    .swipe-wrap { border-bottom: none; margin-bottom: 6px; }
    .swipe-wrap:last-child { margin-bottom: 0; }
    .swipe-inner { border: 1px solid var(--line); border-radius: 22px; }
    .contact-rows { padding-bottom: calc(90px + var(--safe-area-inset-bottom, 0px)); }
  }
  @media (min-width: 581px) {
    .swipe-actions-left, .swipe-actions-right { display: none !important; }
    .swipe-inner { transform: none !important; transition: none !important; cursor: pointer; }
  }
  .swipe-wrap:last-child { border-bottom: none; }
  .swipe-actions-left, .swipe-actions-right {
    position: absolute; top: 0; bottom: 0; width: min(176px, 60%); display: flex;
    gap: 5px; visibility: hidden; border-radius: inherit;
    pointer-events: none; transition: visibility 0s .25s;
  }
  .swipe-actions-left { left: 0; padding-right: 6px; }
  .swipe-actions-right { right: 0; padding-left: 6px; }
  .swipe-wrap[data-side="left"] .swipe-actions-left,
  .swipe-wrap[data-side="right"] .swipe-actions-right { visibility: visible; pointer-events: auto; transition: none; }
  .swipe-btn {
    flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; align-items: center;
    justify-content: center; gap: 4px; padding: 3px; font: inherit; font-size: 11px; font-weight: 500;
    color: color-mix(in srgb, var(--action-color) 45%, var(--text)); background: color-mix(in srgb, var(--action-color) 16%, var(--card));
    border: 0; border-radius: inherit; cursor: pointer;
  }
  .swipe-wrap .swipe-btn {
    opacity: var(--swipe-progress, 0);
    transform: scale(calc(.74 + .26 * var(--swipe-progress, 0)));
  }
  @media (prefers-reduced-motion: no-preference) {
    .swipe-wrap:has(.snapping) .swipe-btn { transition: transform .24s var(--spring), opacity .18s; }
  }
  .swipe-btn:active { background: color-mix(in srgb, var(--action-color) 28%, var(--card)); }
  .swipe-btn span { max-width: 100%; text-align: center; overflow-wrap: anywhere; }
  .swipe-btn.read { --action-color: var(--accent); }
  .swipe-btn.pin { --action-color: var(--success-color, #388e3c); }
  .swipe-btn.mute { --action-color: var(--sub); }
  .swipe-btn.swipe-del { --action-color: var(--danger); }
  .swipe-inner { position: relative; z-index: 2; background-color: var(--card) !important; }
  /* A long press opens the chat-folder menu.  Keep the browser from starting
     its native text-selection gesture while the press is pending. */
  .swipe-inner.long-press-pending,
  .swipe-inner.long-press-pending * {
    user-select: none !important;
    -webkit-user-select: none !important;
    -webkit-touch-callout: none !important;
  }
  .swipe-inner.long-press-pending::after {
    content: ''; position: absolute; inset: 0; border-radius: inherit;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 28%, transparent);
    pointer-events: none; animation: chat-press-in .14s ease-out;
  }
  @keyframes chat-press-in { from { opacity: 0; } to { opacity: 1; } }
  .swipe-inner.active { background-color: color-mix(in srgb, var(--accent) 14%, var(--card)) !important; }
  .swipe-inner.snapping { transition: transform 0.25s ease; }
  .contact-item {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 16px;
    cursor: pointer;
    border-bottom: 1px solid var(--line);
    transition: background .15s;
    position: relative;
  }
  .contact-item:hover { background: rgba(0,0,0,.03); }
  .contact-item.active { background: rgba(3,169,244,.1); }
  .pin-static-icon {
    position: absolute;
    top: 6px; left: 5px;
    width: 14px; height: 14px;
    color: var(--accent);
    display: flex; align-items: center; justify-content: center;
    z-index: 3; pointer-events: none;
  }
  .pin-hover-btn {
    position: absolute;
    top: 6px; left: 5px;
    width: 14px; height: 14px;
    background: none; border: none; cursor: pointer;
    color: var(--sub); padding: 0; border-radius: 4px;
    z-index: 4; display: none;
    align-items: center; justify-content: center;
    opacity: 0;
    transition: opacity .4s ease, color .4s ease;
  }
  @media (min-width: 581px) {
    .pin-hover-btn { display: flex; }
    .pin-hover-btn:hover { opacity: 1 !important; color: var(--accent); }
    .swipe-inner:hover .pin-hover-btn { opacity: 0.45; }
  }}
    .swipe-inner:hover .pin-hover-btn:hover { color: var(--accent); }
  }
  .contact-item.has-unread { background: var(--unread-bg); }
  .contact-item.has-unread::before {
    content: '';
    position: absolute;
    left: 0; top: 0; bottom: 0;
    width: 3px;
    background: var(--unread-border);
  }
  @media (max-width: 580px) {
    .contact-item.has-unread::before { display: none; }
    .swipe-inner.has-unread-wrap {
      box-shadow: inset 3px 0 0 var(--unread-border) !important;
    }
  }

  .avatar {
    width: 42px; height: 42px;
    border-radius: 50%;
    background: var(--accent);
    color: #fff;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 16px;
    font-weight: 700;
    flex-shrink: 0;
  }
  .avatar.alpha {
    background: #78909c;
    font-size: 12px;
    letter-spacing: -.5px;
  }
  .skeleton {
    display: flex; flex-direction: column; gap: 8px; padding: 8px 10px;
    pointer-events: none; overflow: hidden;
  }
  .skeleton-row {
    display: flex; align-items: center; gap: 14px; padding: 12px;
    background: var(--card); border-radius: 18px;
  }
  .skeleton-row::before, .skeleton-row::after {
    content: ""; border-radius: 99px;
    background: color-mix(in srgb, var(--sub) 17%, transparent);
  }
  .skeleton-row::before { width: 42px; height: 42px; }
  .skeleton-row::after { width: 48%; height: 10px; box-shadow: 0 16px 0 color-mix(in srgb, var(--sub) 10%, transparent); margin-bottom: 16px; }
  .skeleton-row:nth-child(even)::after { width: 33%; }
  .messages-area .skeleton-row { width: 64%; min-height: 60px; }
  .messages-area .skeleton-row::before { display:none; }
  .messages-area .skeleton-row:nth-child(3n) { align-self: flex-end; width: 48%; }
  .folder-tab-scroll .folder-tab, .folder-tab-actions .folder-tab {
    display:inline-flex; align-items:center; justify-content:center; gap:4px;
  }
  .folder-tab ha-icon, .folder-settings-row ha-icon, .contact-number ha-icon, .msg-meta ha-icon {
    --mdc-icon-size: 15px; line-height: 1; vertical-align: middle;
  }
  .folder-tab.add ha-icon, .folder-tab-actions ha-icon { --mdc-icon-size: 18px; }
  .folder-count {
    min-width: 17px; padding: 0 4px; line-height: 17px; border-radius: 12px;
    font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums;
    color: var(--text-primary-color, white); background: var(--accent);
  }
  .chat-folder-menu-icon ha-icon, .msg-ctx-item ha-icon, .profile-action-icon ha-icon { --mdc-icon-size: 20px; }
  .pinned-jump ha-icon { --mdc-icon-size: 15px; color: var(--accent); margin-right: 5px; }
  .msg-bubble, .date-divider { flex-shrink: 0; }
  .msg-bubble.grouped { margin-top: -7px; }
  .msg-bubble.group-next:not(.outgoing) { border-bottom-left-radius: 4px; }
  .msg-bubble.group-next.outgoing { border-bottom-right-radius: 4px; }
  .floating-date {
    position: absolute; top: 66px; left: 50%; transform: translateX(-50%);
    pointer-events: none; opacity: 0; z-index: 6; white-space: nowrap;
    background: var(--card); color: var(--text); border: 1px solid var(--line);
    padding: 4px 11px; border-radius: 16px; font-size: 12px;
    box-shadow: 0 2px 6px rgba(0,0,0,.12);
  }
  .pinned-banner.visible ~ .floating-date { top: 120px; }
  .floating-date.visible { opacity: 1; }
  @media (prefers-reduced-motion: no-preference) {
    .skeleton { animation: sms-pulse 1.15s ease-in-out infinite alternate; }
    .floating-date { transition: opacity .16s; }
    .msg-new { animation: sms-arrive .25s cubic-bezier(.2,.8,.25,1); }
  }
  @keyframes sms-pulse { to { opacity: .46; } }
  @keyframes sms-arrive { from { opacity: 0; transform: translateY(14px) scale(.98); } }
  .folder-tabs { display: flex; align-items: center; gap: 6px; padding: 7px 12px 5px; overflow: visible; }
  .folder-tab-shell { display: flex; align-items: center; gap: 6px; min-width: 0; width: auto; box-sizing: border-box; }
  @media (min-width: 581px) {
    .status-bar { padding-bottom: 3px; }
    .folder-tabs { padding-top: 3px; }
  }
  .folder-tab-scroll { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; overflow-x: auto; scrollbar-width: none; touch-action: pan-x; background: transparent; }
  .folder-tab-scroll::-webkit-scrollbar { display: none; }
  .folder-tab-scroll { cursor: grab; }
  .folder-tab-scroll:active { cursor: grabbing; }
  .folder-tab-actions { display: flex; flex: 0 0 30px; width: 30px; justify-content: center; align-items: center; padding-left: 0; background: transparent; }
  .folder-tab {
    flex: 0 0 auto; border: 1px solid var(--border); border-radius: 16px;
    background: transparent; color: var(--sub); padding: 5px 10px;
    font: inherit; font-size: 12px; cursor: pointer; white-space: nowrap;
    user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
    transition: color .22s ease, background-color .22s ease, border-color .22s ease, box-shadow .22s ease, transform .12s ease;
  }
  .folder-tab:active, .folder-tab.pressing { transform: scale(.95); background: color-mix(in srgb, var(--accent) 18%, var(--card)); box-shadow: 0 1px 2px rgba(0,0,0,.25) inset; }
  .folder-tab.active { color: var(--accent); border-color: var(--accent); background: rgba(3,169,244,.1); }
  .folder-tab.add { font-size: 17px; line-height: 15px; padding: 4px 9px; }
  .folder-editor-list { max-height: 260px; overflow: auto; margin-top: 12px; border-top: 1px solid var(--border); }
  .folder-editor-chat { display: flex; align-items: center; gap: 8px; padding: 8px 2px; border-bottom: 1px solid var(--border); }
  .folder-editor-chat input { width: 18px; height: 18px; }
  .folder-edit-field { display: flex; flex-direction: column; gap: 6px; margin-top: 12px; color: var(--sub); font-size: 12px; }
  .folder-edit-field input { width: 100%; box-sizing: border-box; border: 1px solid var(--line); border-radius: 12px; padding: 11px 12px; background: var(--bg); color: var(--text); font: inherit; }
  .folder-edit-field input:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 15%, transparent); }
  .folder-settings-list { max-height: 220px; overflow: auto; margin: 8px 0 10px; border-top: 1px solid var(--border); }
  .folder-settings-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 0; border-bottom: 1px solid var(--border); }
  .folder-settings-row > span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .folder-settings-row > span:last-child { display: flex; gap: 4px; flex: 0 0 auto; }
  .folder-settings-row button { padding: 4px 7px; }
  .contact-form > button, .contact-form-actions button, .folder-settings-row button {
    border: 0; border-radius: 12px; padding: 9px 13px; background: color-mix(in srgb, var(--accent) 13%, transparent);
    color: var(--accent); font: inherit; cursor: pointer;
  }
  .contact-form > button:hover, .contact-form-actions button:hover, .folder-settings-row button:hover { background: color-mix(in srgb, var(--accent) 22%, transparent); }
  .chat-folder-menu {
    position: fixed; z-index: 1000; min-width: 220px; max-width: min(300px, calc(100vw - 16px));
    max-height: min(420px, calc(100vh - 16px)); overflow: hidden; padding: 8px;
    border: 1px solid var(--line); border-radius: 16px; background: var(--card); color: var(--text);
    box-shadow: 0 8px 28px rgba(0,0,0,.35); contain: paint; isolation: isolate;
  }
  .chat-folder-menu-title { padding: 6px 8px 8px; font-size: 13px; font-weight: 600; border-bottom: 1px solid var(--line); }
  .chat-folder-menu-row:disabled { opacity: .55; cursor: default; }
  .chat-folder-menu-row input { width: 16px; height: 16px; accent-color: var(--accent); }
  .chat-folder-menu-icon { width: 26px; flex: 0 0 26px; text-align: center; font-size: 18px; }
  .chat-folder-menu-chevron { margin-left: auto; color: var(--sub); font-size: 22px; }
  .chat-folder-menu-row.danger { color: var(--danger); }
  .chat-folder-menu-new { margin-top: 6px; border-top: 1px solid var(--line); padding-top: 8px; color: var(--accent); }
  .chat-folder-menu-track { display: flex; width: 200%; align-items: flex-start; transform: translateX(0); transition: transform .24s cubic-bezier(.2,.7,.2,1); }
  .chat-folder-menu.folders-open .chat-folder-menu-track { transform: translateX(-50%); }
  .chat-folder-menu.folders-open .chat-folder-menu-main { pointer-events: none; visibility: hidden; }
  .chat-folder-menu:not(.folders-open) .chat-folder-menu-folders { pointer-events: none; visibility: hidden; }
  .chat-folder-menu-page { flex: 0 0 50%; width: 50%; min-width: 0; box-sizing: border-box; max-height: min(46vh, 420px); overflow-y: auto; overflow-x: hidden; }
  .chat-folder-menu-back { border-bottom: 1px solid var(--line); margin-bottom: 4px; font-weight: 600; }
  .chat-folder-preview-overlay {
    position: fixed; inset: 0; z-index: 1000; display: flex; flex-direction: column;
    justify-content: center; align-items: center; gap: 10px;
    padding: var(--popup-top) var(--popup-right) var(--popup-bottom) var(--popup-left);
    box-sizing: border-box; background: rgba(0,0,0,.42); backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px); animation: ctx-in .16s ease;
    user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
  }
  .chat-folder-preview-overlay * { user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  .chat-folder-preview-card {
    width: min(520px, 100%); height: min(42vh, 380px); max-height: min(42vh, 380px); margin: 0; overflow: hidden;
    border: 1px solid var(--line); border-radius: 24px; background: var(--card);
    box-shadow: 0 12px 38px rgba(0,0,0,.38); display: flex; flex-direction: column;
    user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
  }
  .chat-folder-preview-head { display: flex; align-items: center; gap: 12px; padding: 14px 16px 10px; }
  .chat-folder-preview-avatar { width: 52px; height: 52px; flex: 0 0 52px; }
  .chat-folder-preview-avatar .avatar { width: 52px; height: 52px; padding: 0; }
  .chat-folder-preview-name { min-width: 0; font-size: 16px; font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .chat-folder-preview-number { margin-top: 2px; color: var(--sub); font-size: 12px; }
  .chat-folder-preview-messages { min-height: 0; flex: 1 1 auto; overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; padding: 4px 16px 16px; display: flex; flex-direction: column; gap: 6px; }
  .chat-folder-preview-message { align-self: flex-start; max-width: 88%; padding: 8px 11px; border-radius: 5px 13px 13px 13px; background: color-mix(in srgb, var(--bg) 78%, var(--card)); color: var(--text); font-size: 13px; line-height: 1.35; white-space: pre-wrap; word-break: break-word; }
  .chat-folder-preview-message.unread-preview { box-shadow: inset 2px 0 var(--accent); }
  .chat-folder-preview-message.outgoing { align-self: flex-end; border-radius: 13px 5px 13px 13px; background: color-mix(in srgb, var(--accent) 18%, var(--card)); }
  .chat-folder-menu-sheet { position: static; flex: none; width: min(520px, 100%); max-width: none; max-height: none; margin: 0 auto; border-radius: 24px; }
  .chat-folder-preview-card { min-height: 0; }
  .chat-folder-menu-sheet .chat-folder-menu-title { padding: 8px 12px 10px; }
  @media (min-width: 581px) { .chat-folder-preview-overlay { display: none; } }
  .contact-form-actions button.primary { background: var(--accent); color: #fff; }
  .contact-form-actions button.secondary { background: transparent; color: var(--sub); }
  .contact-form-actions button.danger { margin-right: auto; background: color-mix(in srgb, var(--danger) 14%, transparent); color: var(--danger); }
  .contact-form-actions button.danger:hover { background: color-mix(in srgb, var(--danger) 24%, transparent); }
  .folder-settings-row button:disabled { opacity: .35; cursor: default; }
  /* Brand marks in the chat list use the same full circular treatment as the
     chat header; don't add the old white inset ring around the logo. */
  .avatar.brand-avatar { background: transparent; padding: 0; }
  .avatar img, .pb-avatar img, .chat-profile-avatar img,
  .profile-avatar img, .profile-avatar-edit img {
    width: 100%; height: 100%; border-radius: inherit;
    object-fit: cover; display: block;
  }

  .contact-info { flex: 1; min-width: 0; }

  .contact-row1 {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 2px;
  }

  .contact-number {
    font-size: 14px;
    font-weight: 500;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .contact-date {
    font-size: 11px;
    color: var(--sub);
    flex-shrink: 0;
    margin-left: 8px;
  }

  .contact-preview {
    font-size: 12px;
    color: var(--sub);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .contact-unread-cnt {
    background: var(--accent);
    color: #fff;
    border-radius: 10px;
    padding: 1px 6px;
    font-size: 11px;
    font-weight: 700;
    flex-shrink: 0;
    margin-left: 4px;
  }

  /* ─── Chat area ─── */
  .chat {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
      position: relative;
  }


  .chat-header {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 20px;
    background: var(--card);
    border-bottom: 1px solid var(--line);
    min-height: 58px;
  }
  .pinned-banner { display:none; position:absolute; top:58px; left:0; right:0; z-index:8; padding:0; pointer-events:none; background:transparent !important; border:0 !important; box-shadow:none !important; }
  .pinned-banner.visible { display:block; }
  #root.auxiliary-tab :is(.pinned-banner, .floating-date, .scroll-bottom-btn) { display:none; }
  .pinned-banner-shell { display:flex; align-items:center; gap:10px; min-height:40px; padding:6px 16px; background:var(--card); border-bottom:1px solid var(--line); }
  .pinned-banner button { position:relative; z-index:1; border:0; background:transparent; color:var(--text); cursor:pointer; min-width:0; pointer-events:auto; }
  .pinned-banner .pinned-jump { flex:1; overflow:hidden; text-align:left; white-space:nowrap; text-overflow:ellipsis; font-size:13px; }

  .pinned-banner .pinned-list { color:var(--accent); white-space:nowrap; font-size:12px; line-height:1; display:flex; align-items:center; justify-content:center; }
  .chat-header > svg { display:none; }
  .pinned-highlight { outline:2px solid var(--accent); outline-offset:2px; }
  @media (max-width: 580px) {
    .pinned-banner-shell { margin:8px 12px 0; padding:3px; min-height:38px; border:1px solid var(--line) !important; border-radius:999px !important; overflow:hidden; background:var(--card); box-shadow:0 2px 8px rgba(0,0,0,.18); }
    .pinned-banner-shell .pinned-jump { padding:7px 10px; }
    .pinned-banner-shell .pinned-list { padding:7px 10px; }
  }
  .chat-profile-trigger {
    flex: 1; min-width: 0; cursor: pointer;
  }
  .chat-profile-avatar {
    width: 36px; height: 36px; border-radius: 50%; border: 0;
    background: rgba(255,255,255,.22); color: #fff;
    display: none; align-items: center; justify-content: center;
    font-weight: 700; overflow: hidden; cursor: pointer; flex-shrink: 0;
  }

  .chat-title {
    flex: 1;
    font-size: 16px;
    font-weight: 600;
    color: var(--text);
  }

  .chat-subtitle {
    font-size: 12px;
    color: var(--sub);
    font-weight: 400;
  }

  .icon-btn {
    background: none;
    border: none;
    cursor: pointer;
    color: var(--sub);
    padding: 7px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    transition: background .15s, color .15s;
  }
  .icon-btn:hover { background: rgba(0,0,0,.06); color: var(--text); }
  .icon-btn.danger:hover { background: rgba(229,57,53,.1); color: var(--danger); }
  .icon-btn.muted-active { color: #ff9800; background: rgba(255,152,0,.12); }
  .icon-btn.calling-active { color: #4caf50; background: rgba(76,175,80,.12); animation: pulse-call 1s infinite; }
  @keyframes pulse-call { 0%,100%{opacity:1} 50%{opacity:.5} }
  .icon-btn.spin svg { animation: spin 1s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @keyframes ctx-in { from { opacity:0; transform: scale(.92); } to { opacity:1; transform: scale(1); } }
  .status-refresh-spin {
    display: inline-block; width: 8px; height: 8px;
    border: 1.5px solid rgba(255,255,255,.2); border-top-color: var(--accent);
    border-radius: 50%; animation: spin .7s linear infinite;
    margin-left: 6px; vertical-align: middle; flex-shrink: 0;
  }

  .messages-area {
    flex: 1;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    touch-action: pan-y;
    -webkit-overflow-scrolling: touch;
    padding: 16px 20px calc(80px + var(--safe-area-inset-bottom, 0px));
    display: flex;
    flex-direction: column;
    gap: 10px;
    -webkit-mask-image: linear-gradient(to bottom, black calc(100% - 60px), transparent 100%);
    mask-image: linear-gradient(to bottom, black calc(100% - 60px), transparent 100%);
  }
  .messages-area { overflow-anchor:none; }
  .db-tools { display:grid; gap:8px; margin:12px 0; }
  .db-tools small { color:var(--sub); line-height:1.4; }
  .db-tools .tool-all[hidden] { display:none; }
  .db-tools .tool-all:disabled { opacity:.5; }
  .history-gap { flex:none; pointer-events:none; }
  .messages-area.has-pinned-banner { padding-top:72px; scroll-padding-top:72px; }
  .scroll-bottom-btn { display:none; position:absolute; right:20px; bottom:86px; z-index:9; width:44px; height:44px; align-items:center; justify-content:center; border:1px solid var(--line); border-radius:50%; background:color-mix(in srgb, var(--card) 92%, var(--sub)); color:var(--text); box-shadow:0 4px 14px rgba(0,0,0,.28); cursor:pointer; }
  .scroll-bottom-btn.visible { display:flex; }
  @media (max-width: 580px) {
    .scroll-bottom-btn { right:16px; bottom:calc(104px + var(--safe-area-inset-bottom, 0px)); width:40px; height:40px; }
  }

  .msg-ctx-menu {
    position: fixed; z-index: 9999;
    animation: ctx-in .15s ease;
    background: var(--card); border: 1px solid var(--line);
    border-radius: 14px; overflow: hidden;
    box-shadow: 0 8px 32px rgba(0,0,0,.3);
    min-width: 180px;
  }
  .msg-ctx-item svg { flex-shrink: 0; }
  .msg-starred-icon { position: absolute; top: 4px; right: 4px; opacity: 0.7; }
  .msg-bubble {
    -webkit-user-select: none; user-select: none;
    -webkit-touch-callout: none;
    max-width: 72%;
    align-self: flex-start;
    background: var(--card);
    border-radius: 4px 16px 16px 16px;
    padding: 10px 14px;
    box-shadow: 0 1px 2px rgba(0,0,0,.08);
    position: relative;
  }

  .msg-text {
    font-size: 14px;
    color: var(--text);
    line-height: 1.6;
    white-space: pre-wrap;
    word-break: break-word;
    cursor: pointer;
  }
  .msg-text:active:not(:has(.msg-link:active)) { opacity: .7; }
  .msg-text .msg-link { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
  .msg-text .msg-link:active { opacity: .7; }
  @media (hover: hover) and (pointer: fine) {
    .msg-bubble { -webkit-user-select: text; user-select: text; -webkit-touch-callout: default; }
    .msg-meta, .msg-meta * { -webkit-user-select: none; user-select: none; }
    .msg-text { cursor: text; }
    .msg-text:active:not(:has(.msg-link:active)) { opacity: 1; }
  }
  .msg-bubble.copied {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .msg-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 6px;
  }

  .msg-date {
    font-size: 11px;
    color: var(--sub);
  }

  .msg-unread-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--accent);
  }

  .msg-delete {
    background: none;
    border: none;
    cursor: pointer;
    color: transparent;
    padding: 0 2px;
    border-radius: 4px;
    font-size: 14px;
    transition: color .15s;
    line-height: 1;
    margin-left: auto;
  }
  .msg-bubble:hover .msg-delete { color: var(--sub); }

  /* ─── Send bar ─── */
  .send-bar {
    display: flex; gap: 8px;
    padding: 8px 12px calc(16px + var(--safe-area-inset-bottom, 0px));
    background: transparent;
    align-items: flex-end;
    flex-shrink: 0;
    position: relative;
    z-index: 2;
  }
  .chat-pane { position: relative; }
  .send-bar-wrap {
    position: absolute;
    bottom: 0; left: 0; right: 0;
    z-index: 10;
  }



  .send-input {
    flex: 1; padding: 10px 16px;
    border: 1.5px solid var(--line); border-radius: 24px;
    background: var(--card); color: var(--text);
    font-size: 14px; font-family: inherit;
    outline: none; resize: none;
    max-height: 120px; line-height: 1.5;
    box-shadow: 0 2px 12px rgba(0,0,0,.15);
    transition: border-color .2s;
  }
  .send-input:focus { border-color: var(--accent); }
  .send-input::placeholder { color: var(--sub); }
  .send-btn {
    width: 38px; height: 38px; border-radius: 50%;
    background: var(--accent); color: #fff;
    border: none; cursor: pointer; flex-shrink: 0;
    display: flex; align-items: center; justify-content: center;
    transition: opacity .2s, transform .15s;
  }
  .send-btn:hover { opacity: .85; transform: scale(1.05); }
  .send-btn:disabled { opacity: .35; cursor: default; transform: none; }

  /* ─── Date divider ─── */
  .date-divider {
    display: flex; align-items: center; gap: 10px;
    margin: 10px 0 4px; user-select: none;
  }
  .date-divider::before,
  .date-divider::after {
    content: ''; flex: 1; height: 1px; background: var(--line);
  }
  .date-divider span {
    font-size: 11px; color: var(--sub);
    background: var(--bg); padding: 2px 8px;
    border-radius: 10px; white-space: nowrap;
    border: 1px solid var(--line);
  }
  .msg-delete:hover { color: var(--danger) !important; }

  /* ─── Исходящие сообщения ─── */
  .msg-bubble.outgoing {
    align-self: flex-end;
    background: var(--accent);
    border-radius: 16px 4px 16px 16px;
    color: #fff;
  }
  .msg-bubble.outgoing .msg-text { color: #fff; }
  .msg-bubble.outgoing .msg-date { color: rgba(255,255,255,.7); }
  .msg-bubble.outgoing .msg-delete { color: transparent; }
  .msg-bubble.outgoing:hover .msg-delete { color: rgba(255,255,255,.6); }
  .msg-bubble.outgoing .msg-delete:hover { color: #fff !important; }
  .msg-bubble.outgoing .msg-unread-dot { background: #fff; }

  /* ─── Счётчик символов ─── */
  .char-counter {
    font-size: 11px;
    color: var(--sub);
    text-align: right;
    padding: 0 14px 4px;
    flex-shrink: 0;
    transition: color .2s;
  }
  .char-counter.warn { color: #ff9800; }
  .char-counter.over { color: var(--danger); font-weight: 600; }

  /* ─── Empty / loading states ─── */
  .empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    color: var(--sub);
    gap: 14px;
    text-align: center;
    padding: 40px;
  }
  .empty svg { opacity: .25; }
  .empty p { font-size: 15px; }

  .err-box {
    margin: 12px 16px;
    padding: 12px 16px;
    background: rgba(229,57,53,.09);
    border: 1px solid rgba(229,57,53,.3);
    border-radius: 8px;
    color: #b71c1c;
    font-size: 13px;
    display: flex;
    gap: 8px;
    align-items: flex-start;
  }

  /* ─── Status page (main area) ─── */
  .status-main {
    flex: 1; overflow-y: auto;
    padding: 24px 24px calc(24px + var(--safe-area-inset-bottom, 0px));
    background: var(--bg);
  }
  .status-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 16px;
    max-width: 900px;
  }
  .stat-card {
    background: var(--card); border-radius: 14px;
    padding: 18px; box-shadow: 0 1px 4px rgba(0,0,0,.07);
  }
  .stat-card h3 {
    font-size: 11px; color: var(--sub);
    text-transform: uppercase; letter-spacing: .6px;
    margin-bottom: 12px; font-weight: 600;
  }
  .stat-row {
    display: flex; justify-content: space-between; align-items: baseline;
    padding: 6px 0; font-size: 13px;
    border-bottom: 1px solid var(--line); gap: 12px;
  }
  .stat-row:last-child { border-bottom: none; }
  .stat-key { color: var(--sub); white-space: nowrap; flex-shrink: 0; }
  .stat-val { color: var(--text); font-weight: 500; text-align: right; word-break: break-word; max-width: 65%; }
  .signal-bar-wrap { margin-top: 12px; }
  .signal-label { font-size: 11px; color: var(--sub); margin-bottom: 5px; }
  .signal-bar-bg { height: 8px; background: var(--line); border-radius: 4px; overflow: hidden; }
  .signal-bar-fill { height: 100%; border-radius: 4px; transition: width .6s; }
  .neutral-btn {
    margin-top: 20px; padding: 10px 24px;
    border: none; border-radius: 8px;
    background: rgba(255,255,255,.07); color: var(--text);
    cursor: pointer; font-size: 13px; font-weight: 500;
    transition: background .15s;
  }
  .neutral-btn:hover { background: rgba(255,255,255,.12); }
  .reset-btn {
    margin-top: 20px; padding: 10px 24px;
    border: none; border-radius: 8px;
    background: rgba(229,57,53,.1); color: #c62828;
    cursor: pointer; font-size: 13px; font-weight: 500;
    transition: background .2s;
  }
  .reset-btn:hover { background: rgba(229,57,53,.2); }
  .status-loading { padding: 60px; text-align: center; color: var(--sub); font-size: 14px; }

  /* ─── SIM phone number field ─── */
  .sim-number-row .stat-val { display: flex; align-items: center; gap: 6px; }
  .sim-edit-btn {
    background: none; border: none; cursor: pointer;
    color: var(--sub); padding: 3px; border-radius: 4px;
    display: flex; align-items: center; transition: color .15s, background .15s;
  }
  .sim-edit-btn:hover { color: var(--accent); background: rgba(3,169,244,.1); }
  .sim-number-edit {
    display: flex; gap: 6px; margin-top: 8px;
  }
  .sim-number-input {
    flex: 1; padding: 6px 10px;
    border: 1px solid var(--line); border-radius: 6px;
    background: var(--bg); color: var(--text);
    font-size: 13px; outline: none;
  }
  .sim-number-input:focus { border-color: var(--accent); }
  .sim-save-btn {
    padding: 6px 14px; border: none; border-radius: 6px;
    background: var(--accent); color: #fff; cursor: pointer;
    font-size: 12px; font-weight: 500;
  }

  /* ─── Voice port diagnostics ─── */
  .port-status-loading { font-size: 13px; color: var(--sub); }
  .port-status-ok { font-size: 13px; color: #4caf50; font-weight: 500; }
  .port-status-error { font-size: 13px; color: var(--danger); font-weight: 500; }
  .port-ms { color: var(--sub); font-weight: 400; }
  .port-check-btn {
    width: 100%; box-sizing: border-box; text-align: center;
  }

  /* ─── Mobile ─── */
  .back-btn { display: none; }

  /* ─── FAB new chat ─── */
  .fab {
    position: absolute;
    bottom: calc(18px + var(--safe-area-inset-bottom, 0px)); left: 16px;
    width: 50px; height: 50px;
    border-radius: 50%;
    background: var(--accent);
    color: #fff;
    border: none; cursor: pointer;
    display: flex; align-items: center; justify-content: center;
    box-shadow: 0 3px 10px rgba(0,0,0,.25);
    transition: transform .15s, box-shadow .15s, opacity .2s;
    z-index: 10;
  }
  .fab:hover { transform: scale(1.07); box-shadow: 0 5px 16px rgba(0,0,0,.3); }
  .fab-call {
    background: #4caf50;
  }
  .fab:active { transform: scale(.95); }

  /* ─── New chat modal ─── */
  .new-chat-overlay {
    display: none; position: absolute; inset: 0;
    background: rgba(0,0,0,.4); z-index: 20;
    align-items: flex-end; justify-content: center;
  }
  .new-chat-overlay.open { display: flex; }
  .new-chat-sheet, .ch-sheet {
    max-height: 100%; overflow-y: auto; overscroll-behavior: contain;
  }
  .new-chat-sheet {
    background: var(--card); border-radius: 18px 18px 0 0;
    padding: 20px 20px calc(32px + var(--safe-area-inset-bottom, 0px));
    width: 100%; max-width: 500px;
  }
  .new-chat-title {
    font-size: 16px; font-weight: 600; color: var(--text);
    margin-bottom: 16px;
  }
  .new-chat-input {
    width: 100%; padding: 10px 14px;
    border: 1px solid var(--line); border-radius: 10px;
    background: var(--bg); color: var(--text);
    font-size: 14px; font-family: inherit; outline: none;
    transition: border-color .2s; margin-bottom: 10px;
  }
  .new-chat-input:focus { border-color: var(--accent); }
  .new-chat-actions {
    display: flex; gap: 10px; justify-content: flex-end; margin-top: 14px; flex-wrap: wrap;
  }
  .btn-cancel {
    padding: 9px 18px; border-radius: 8px; border: 1px solid var(--line);
    background: none; color: var(--sub); cursor: pointer; font-size: 14px;
  }
  .btn-start {
    padding: 9px 18px; border-radius: 8px; border: none;
    background: var(--accent); color: #fff; cursor: pointer;
    font-size: 14px; font-weight: 500; transition: opacity .2s;
  }
  .btn-start:disabled { opacity: .4; cursor: default; }

  /* ─── Language picker ─── */
  .lang-picker {
    position: relative;
  }
  .lang-dropdown {
    display: none;
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 10px;
    box-shadow: 0 4px 16px rgba(0,0,0,.15);
    overflow: hidden;
    z-index: 100;
    min-width: 130px;
  }
  .lang-dropdown.open { display: block; }
  .lang-option {
    display: flex; align-items: center; gap: 8px;
    padding: 9px 14px; cursor: pointer;
    font-size: 13px; color: var(--text);
    transition: background .15s;
    white-space: nowrap;
  }
  .lang-option:hover { background: rgba(0,0,0,.05); }
  .lang-option.active { color: var(--accent); font-weight: 500; }

  /* ─── Call history dropdown ─── */
  .call-history-dropdown {
    display: none;
    position: absolute;
    inset: 0;
    background: rgba(0,0,0,.45);
    z-index: 20;
    align-items: flex-end;
    justify-content: center;
  }
  .call-history-dropdown.open { display: flex; }
  .ch-sheet {
    background: var(--card);
    border-radius: 18px 18px 0 0;
    padding: 20px 20px calc(32px + var(--safe-area-inset-bottom, 0px));
    width: 100%;
    max-width: 500px;
  }
  .ch-header {
    display: flex; align-items: center; justify-content: space-between;
    margin-bottom: 14px;
    font-size: 16px; font-weight: 600; color: var(--text);
  }
  .ch-clear-btn {
    background: none; border: none; cursor: pointer;
    color: var(--sub); font-size: 12px;
    padding: 4px 8px; border-radius: 6px;
    transition: color .15s, background .15s;
  }
  .ch-clear-btn:hover { color: var(--danger); background: rgba(229,57,53,.08); }
  .ch-new-input-row {
    display: flex; gap: 8px; margin-bottom: 12px;
  }
  .ch-new-input {
    min-width: 0;
    flex: 1; padding: 9px 13px;
    border: 1px solid var(--line); border-radius: 10px;
    background: var(--bg); color: var(--text);
    font-size: 14px; font-family: inherit; outline: none;
  }
  .ch-new-input:focus { border-color: #4caf50; }
  .ch-call-btn {
    width: 40px; height: 40px; border-radius: 50%;
    background: #4caf50; color: #fff; border: none;
    cursor: pointer; display: flex; align-items: center; justify-content: center;
    flex-shrink: 0; transition: opacity .15s;
  }
  .ch-call-btn:disabled { opacity: .4; cursor: default; }
  .ch-list {
    overflow-y: auto;
    max-height: 220px;
  }
  .ch-empty {
    padding: 24px 14px; text-align: center;
    color: var(--sub); font-size: 12px;
  }
  .ch-item {
    display: flex; align-items: center; gap: 10px;
    padding: 9px 14px; cursor: pointer;
    transition: background .15s;
    border-bottom: 1px solid var(--line);
  }
  .ch-item:last-child { border-bottom: none; }
  .ch-item:hover { background: rgba(0,0,0,.04); }
  .ch-icon {
    width: 28px; height: 28px; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0; font-size: 13px;
  }
  .ch-icon.incoming, .ch-icon.answered { background: rgba(76,175,80,.15); color: #4caf50; }
  .ch-icon.not_answered { background: rgba(255,152,0,.15); color: #ff9800; }
  .ch-icon.missed, .ch-icon.declined { background: rgba(229,57,53,.15); color: var(--danger); }
  .ch-icon.error { background: rgba(0,0,0,.08); color: var(--sub); }
  .ch-info { flex: 1; min-width: 0; }
  .ch-number {
    font-size: 13px; color: var(--text); font-weight: 500;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .ch-meta {
    font-size: 11px; color: var(--sub);
  }
  .ch-del-btn {
    background: none; border: none; cursor: pointer;
    color: var(--sub); padding: 4px; border-radius: 4px;
    opacity: 0; transition: opacity .15s, color .15s;
    flex-shrink: 0;
  }
  .ch-item:hover .ch-del-btn { opacity: 1; }
  .ch-del-btn:hover { color: var(--danger); }

  /* ─── Phonebook page ─── */
  .pb-page {
    padding: 20px;
    max-width: 600px;
  }
  .pb-add-btn {
    width: 100%;
    padding: 10px;
    margin-bottom: 14px;
    border: none;
    border-radius: 10px;
    background: var(--accent);
    color: #fff;
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
    transition: opacity .2s;
  }
  .pb-add-btn:hover { opacity: .9; }
  .pb-list {
    background: var(--card);
    border-radius: 12px;
    overflow: hidden;
    box-shadow: 0 1px 3px rgba(0,0,0,.07);
  }
  .pb-item {
    display: flex; align-items: center; gap: 12px;
    padding: 11px 14px; cursor: default;
    border-bottom: 1px solid var(--line);
    transition: background .15s;
  }
  .pb-item:last-child { border-bottom: none; }
  .pb-item:hover { background: rgba(0,0,0,.03); }
  .pb-avatar {
    width: 38px; height: 38px; border-radius: 50%;
    background: var(--accent); color: #fff;
    display: flex; align-items: center; justify-content: center;
    font-size: 15px; font-weight: 700; flex-shrink: 0;
  }
  .pb-info { flex: 1; min-width: 0; }
  .pb-name {
    font-size: 14px; font-weight: 500; color: var(--text);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .pb-meta {
    font-size: 12px; color: var(--sub);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .pb-action-btn {
    background: none; border: none; cursor: pointer;
    color: var(--sub); padding: 6px; border-radius: 6px;
    display: flex; align-items: center;
    transition: background .15s, color .15s;
    flex-shrink: 0;
  }
  .pb-action-btn:hover { background: rgba(0,0,0,.06); color: var(--text); }
  .pb-action-btn.danger:hover { background: rgba(229,57,53,.1); color: var(--danger); }
  .pb-action-btn.muted-active { color: #ff9800; }
  .pb-empty {
    padding: 30px 14px; text-align: center;
    color: var(--sub); font-size: 13px;
  }
  .pb-search {
    margin-bottom: 12px;
  }
  .pb-search input {
    width: 100%;
    padding: 9px 12px;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: var(--card);
    color: var(--text);
    font-size: 13px;
    box-sizing: border-box;
  }
  .pb-search input:focus {
    outline: none;
    border-color: var(--accent);
  }

  /* ─── Contact profile/editor ─── */
  .contact-modal-overlay {
    display: none; position: fixed; inset: 0; z-index: 120;
    background: rgba(0,0,0,.52); align-items: center; justify-content: center;
    padding: 20px; overflow-x: hidden;
  }
  .contact-modal-overlay.open { display: flex; }
  .contact-modal {
    width: min(460px, 100%); max-width: 100%; min-width: 0; max-height: min(760px, calc(100dvh - 40px));
    overflow: auto; background: var(--card); color: var(--text);
    border-radius: 18px; box-shadow: 0 18px 55px rgba(0,0,0,.32);
  }
  .profile-hero {
    position: relative; text-align: center; padding: 28px 24px 20px;
    background: linear-gradient(145deg, color-mix(in srgb, var(--accent) 88%, #fff), var(--accent));
    color: #fff; border-radius: 18px 18px 0 0;
  }
  .profile-close {
    position: absolute; right: 12px; top: 12px; width: 36px; height: 36px;
    border: 0; border-radius: 50%; color: #fff; background: rgba(0,0,0,.18);
    font-size: 24px; line-height: 1; cursor: pointer;
  }
  .profile-avatar, .profile-avatar-edit {
    width: 104px; height: 104px; border-radius: 50%; margin: 0 auto 13px;
    display: flex; align-items: center; justify-content: center; overflow: hidden;
    background: rgba(255,255,255,.22); color: #fff; font-size: 34px; font-weight: 700;
    border: 3px solid rgba(255,255,255,.78);
  }
  .profile-name { font-size: 23px; font-weight: 650; overflow-wrap: anywhere; }
  .profile-label { margin-top: 4px; opacity: .84; font-size: 13px; }
  .profile-actions { display: flex; justify-content: center; gap: 18px; padding: 16px; border-bottom: 1px solid var(--line); }
  .profile-action {
    min-width: 72px; border: 0; background: transparent; color: var(--accent);
    cursor: pointer; display: flex; flex-direction: column; align-items: center; gap: 5px;
    font-size: 12px;
  }
  .profile-action-icon {
    width: 42px; height: 42px; border-radius: 50%; display: flex;
    align-items: center; justify-content: center; background: color-mix(in srgb, var(--accent) 13%, transparent);
    font-size: 20px;
  }
  .profile-details { padding: 8px 20px 20px; }
  .profile-detail { padding: 11px 0; border-bottom: 1px solid var(--line); }
  #profile-wallpaper { display:flex; align-items:center; gap:12px; min-height:48px; width:100%;
    background:none; border:0; border-bottom:1px solid var(--line); color:var(--accent); cursor:pointer; font:inherit; }
  #profile-wallpaper ha-icon:last-child { margin-left:auto; }
  .profile-detail:last-child { border-bottom: 0; }
  .profile-detail-label { color: var(--sub); font-size: 11px; margin-bottom: 3px; }
  .profile-detail-value { font-size: 14px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .contact-form { padding: 18px 20px 20px; }
  .contact-form-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: -4px -4px 12px; }
  .contact-form-header h2 { margin: 0; min-width: 0; font-size: 19px; font-weight: 650; }
  .contact-form-header .icon-btn { width: 34px; height: 34px; flex: 0 0 auto; justify-content: center; padding: 0; font-size: 22px; line-height: 1; background: color-mix(in srgb, var(--text) 8%, transparent); }
  .contact-form-header .icon-btn:hover { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent); }
  .contact-form-title { font-size: 19px; font-weight: 600; margin-bottom: 16px; }
  .contact-form-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; min-width: 0; }
  .contact-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .contact-field.full { grid-column: 1 / -1; }
  .contact-field label { color: var(--sub); font-size: 12px; }
  .contact-field input, .contact-field textarea {
    width: 100%; padding: 10px 11px; border: 1px solid var(--line);
    border-radius: 9px; background: var(--bg); color: var(--text); font: inherit; box-sizing: border-box; min-width: 0;
  }
  .contact-field input:focus, .contact-field textarea:focus { outline: none; border-color: var(--accent); }
  .contact-date-wrap {
    position: relative; width: 100%; max-width: 100%; min-width: 0;
    overflow: hidden; box-sizing: border-box; border: 1px solid var(--line);
    border-radius: 9px; background: var(--bg); min-height: 43px;
    display: flex; align-items: center;
  }
  .contact-date-wrap:focus-within { border-color: var(--accent); }
  .contact-date-display { padding: 10px 11px; color: var(--text); font: inherit; pointer-events: none; }
  .contact-date-display.empty { color: var(--sub); }
  .contact-date-wrap input[type="date"] {
    position: absolute; inset: 0; z-index: 1; display: block;
    width: 100% !important; height: 100% !important; opacity: 0;
    cursor: pointer; min-width: 0 !important; margin: 0; padding: 0;
    box-sizing: border-box !important; border: 0 !important;
  }
  .contact-photo-actions { display: flex; justify-content: center; gap: 8px; margin: -5px 0 17px; }
  .contact-photo-btn, .contact-form-btn {
    border: 0; border-radius: 9px; padding: 9px 13px; cursor: pointer;
    background: color-mix(in srgb, var(--accent) 13%, transparent); color: var(--accent);
  }
  .contact-form-actions { display: flex; justify-content: flex-end; gap: 9px; margin-top: 18px; }
  .custom-methods { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 8px; }
  .custom-methods-title { color: var(--sub); font-size: 12px; }
  .custom-method-row { display: grid; grid-template-columns: minmax(0, .8fr) minmax(0, 1.4fr) auto; gap: 7px; align-items: center; }
  .custom-method-row input { min-width: 0; }
  .custom-method-remove { border: 0; background: transparent; color: var(--sub); cursor: pointer; font-size: 18px; padding: 5px; }
  .custom-method-add { align-self: flex-start; }
  .contact-form-btn.primary { background: var(--accent); color: #fff; }
  .contact-form-btn.secondary { background: transparent; color: var(--sub); }
  .brand-picker { padding: 18px 20px 22px; }
  .brand-picker-header { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; }
  .brand-picker-back {
    width: 36px; height: 36px; flex: 0 0 auto; border: 0; border-radius: 50%;
    background: color-mix(in srgb, var(--accent) 13%, transparent); color: var(--accent);
    font-size: 22px; cursor: pointer;
  }
  .brand-picker-title { min-width: 0; font-size: 19px; font-weight: 600; }
  .brand-picker-search {
    width: 100%; box-sizing: border-box; padding: 11px 12px; margin-bottom: 12px;
    border: 1px solid var(--line); border-radius: 10px; background: var(--bg);
    color: var(--text); font: inherit;
  }
  .brand-picker-search:focus { outline: none; border-color: var(--accent); }
  .brand-picker-auto {
    width: 100%; margin-bottom: 13px; padding: 11px 12px; border: 1px solid var(--line);
    border-radius: 10px; background: transparent; color: var(--text); cursor: pointer;
    text-align: left; font: inherit;
  }
  .brand-picker-auto.selected { border-color: var(--accent); color: var(--accent); }
  .brand-picker-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 9px; }
  .brand-option {
    min-width: 0; min-height: 112px; padding: 9px 7px; border: 1px solid var(--line);
    border-radius: 12px; background: var(--bg); color: var(--text); cursor: pointer;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 7px;
  }
  .brand-option:hover, .brand-option.selected { border-color: var(--accent); }
  .brand-option.selected { box-shadow: 0 0 0 1px var(--accent) inset; }
  .brand-option-logo {
    width: 54px; height: 54px; display: flex; align-items: center; justify-content: center;
    border-radius: 50%; overflow: hidden; background: #fff; padding: 5px; box-sizing: border-box;
  }
  .brand-option-logo img { width: 100%; height: 100%; object-fit: contain; }
  .brand-option-name { width: 100%; font-size: 11px; line-height: 1.2; text-align: center; overflow-wrap: anywhere; }
  .brand-picker-empty { padding: 24px 8px; color: var(--sub); text-align: center; }

  @media (max-width: 580px) {
    .folder-tabs {
      position: sticky; top: 3px; left: auto; right: auto; z-index: 8; display: block;
      padding-top: 3px;
    }
    .folder-tab-shell {
      width: auto; margin: 0 12px 7px; padding: 3px; gap: 3px; border: 1px solid var(--line);
      border-radius: 999px; overflow: hidden; background: var(--card);
    }
    .folder-tab-scroll { gap: 3px; padding: 0 1px; }
    .folder-tab { border-color: transparent; border-radius: 999px; padding: 7px 12px; }
    .folder-tab.active { color: var(--accent); border-color: var(--accent); background: color-mix(in srgb, var(--accent) 16%, transparent); box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 20%, transparent) inset; }
    .folder-tab.add { font-size: 16px; padding: 6px 10px; }
    .folder-tab-actions { flex-basis: 32px; width: 32px; padding-left: 0; }
    .folder-tab-actions .folder-tab { width: 32px; height: 32px; padding: 0; }
    .profile-actions { gap: 6px; padding: 13px 8px; flex-wrap: wrap; }
    .profile-action { min-width: 62px; flex: 1 1 62px; }
    .contacts { width: 100%; border-right: none; }
    /* The host reserves the iOS top safe-area with padding.  Absolute chat
       layers must start below that inset as well, otherwise chat, phonebook
       and modem pages slide under the status bar. */
    .chat { display: none; position: absolute; top: var(--safe-area-inset-top, 0px); right: 0; bottom: 0; left: 0; z-index: 10; background: var(--bg); }
    .root.chat-open .contacts { display: none; }
    .root.chat-open .chat { display: flex; }
    .root.chat-open .back-btn { display: flex !important; }
    .root.chat-swipe-preview .contacts { display: flex; position: absolute; top: var(--safe-area-inset-top, 0px); right: 0; bottom: 0; left: 0; z-index: 1; }
    .root.chat-swipe-preview .chat { z-index: 2; }
    .status-grid { grid-template-columns: 1fr; }
    .fab {
      width: 60px; height: 60px;
      bottom: calc(16px + var(--safe-area-inset-bottom, 0px)); left: 24px;
    }
    #fab-call-anchor {
      bottom: calc(16px + var(--safe-area-inset-bottom, 0px)) !important;
      right: 24px !important;
    }
    .fab-call {
      width: 60px; height: 60px;
    }
    .pb-actions-inline { display: none !important; }
    .pb-more-btn { display: flex !important; }
    .contact-modal-overlay { padding: 0; align-items: flex-end; }
    .contact-modal {
      width: 100%; max-height: calc(100dvh - var(--safe-area-inset-top, 0px));
      border-radius: 20px 20px 0 0;
      padding-bottom: var(--safe-area-inset-bottom, 0px);
      overflow-x: hidden;
    }
    .profile-hero { border-radius: 20px 20px 0 0; }
    .contact-form-grid { grid-template-columns: minmax(0, 1fr); }
    .contact-field.full { grid-column: 1; }
  }

  .pb-actions-inline { display: flex; align-items: center; }

  .pb-more-btn {
    display: none;
    align-items: center; justify-content: center;
    background: none; border: none; cursor: pointer;
    color: var(--sub); padding: 8px; border-radius: 6px;
    flex-shrink: 0; transition: color .15s;
  }
  .pb-more-btn:hover { color: var(--text); }

  .menu-btn {
    display: none;
    align-items: center;
    justify-content: center;
    width: 40px; height: 40px;
    background: none; border: none;
    cursor: pointer;
    color: var(--text);
    border-radius: 50%;
    flex-shrink: 0;
    transition: background .15s;
  }
  .menu-btn:hover { background: rgba(0,0,0,.06); }
  .menu-btn.visible { display: inline-flex; }
  .folder-tabs { display: block; padding: 4px 10px 8px; }
  .folder-tab-shell {
    margin: 0; padding: 3px; gap: 2px; border-radius: 24px;
    background: var(--card); border: 1px solid var(--line);
  }
  .folder-tab-scroll { position: relative; gap: 1px; padding: 0; isolation: isolate; }
  .folder-tab, .folder-tab.active, .folder-tab:active {
    background: transparent; border: 0; box-shadow: none; padding: 8px 10px; font-weight: 500;
  }
  .glass-lens {
    position: absolute; inset: 0 auto 0 0; pointer-events: none; z-index: -1;
    border-radius: 24px; background: color-mix(in srgb, var(--accent) 15%, transparent);
    transition: transform .36s var(--spring), width .32s var(--spring);
  }
  .search:focus, .send-input:focus { border-color: var(--accent); }
  .fab:active, .send-btn:enabled:active, .profile-action:active { transform: scale(.94); }
  .fab-call, .signal-dot { background: var(--success-color, #4caf50); }
  .signal-dot.bad { background: var(--danger); }
  .signal-dot.mid { background: var(--warning-color, #ff9800); }
  .pb-item:hover { background: color-mix(in srgb, var(--accent) 10%, transparent); }
  .msg-ctx-item.danger { color: var(--danger); }
  @media (max-width: 580px) {
    /* Keep the iOS safe area continuous with both mobile headers. */
    :host, .contacts, .chat-header { background: var(--bg); }
    .list-search { border-bottom: 0; padding-bottom: 5px; }
    .search { height: 32px; background: var(--card); pointer-events: auto; }
    .contact-scroll-chrome { will-change: transform; }
    .list-tools.collapsed { visibility: hidden; }
    .list-tools { height: var(--tools-height); }
    .search-clear { bottom: 5px; }
    .search, .send-input, .ch-new-input, .new-chat-input, .pb-search input,
    .sim-number-input, .contact-field input, .contact-field textarea { font-size: 16px; }
    .contact-list { position: relative; --tools-height: 54px; }
    .contact-scroll-chrome {
      position: absolute; inset: 0 0 auto; background: transparent; pointer-events: none;
      transform: translateY(calc(-1 * var(--tools-height)));
    }
    .folder-tabs { position: relative; top: 0; pointer-events: auto; }
    .contact-items {
      /* Keep iOS rubber-banding inside the chat list. */
      overscroll-behavior-y: contain;
      --fade-end: var(--tabs-height, 52px);
      padding-bottom: 0;
      --list-mask: linear-gradient(to bottom, transparent calc(var(--fade-end) - 9px),
        black calc(var(--fade-end) + 10px), black calc(100% - 60px), transparent);
      -webkit-mask-image: var(--list-mask);
      mask-image: var(--list-mask);
    }
    .folder-swipe-lock .contact-items { overscroll-behavior-y: none; }
    .contact-items::before {
      content: ""; display: block; height: var(--tools-height);
    }
    .contact-rows {
      min-height: 100%; padding-top: var(--tabs-height, 52px);
    }
    /* Clip sliding rows at the list edge, beyond the rounded card margins. */
    .swipe-wrap { overflow: visible; margin: 0 9px 6px; border-radius: 18px; background: transparent; }
    .swipe-inner.contact-item { border-radius: inherit; padding: 11px 12px; }
  }
  .contacts { container-type:inline-size; }
  .contacts-header { position:relative; }
  @container (max-width:290px) {
    .contacts .contacts-header { padding-inline:8px; }
    .contacts .contacts-header-row { gap:2px; }
    .contacts-header-row .icon-btn { padding:5px; }
    .contacts-header-row .menu-btn { width:32px; }
    .contacts-header-row .unread-badge { max-width:32px; overflow:hidden; padding-inline:4px; }
    .contacts .pick-header { inset-inline:6px; gap:2px; }
  }
  .contacts-header-row { gap:clamp(2px, .4vw, 8px); }
  .contacts-header-row .icon-btn { flex:none; }
  .contacts-header-row h2 { min-width:0; }
  .contacts:not(.picking) :is(.pick-header,.pick-actions),
  .picking :is(#fab-new-chat,#fab-call-anchor,.pin-hover-btn,#lookup),
  .pick-header button[hidden] { display:none !important; }
  .picking .contacts-header-row { visibility:hidden; pointer-events:none; }
  .pick-header {
    position:absolute; inset:10px 12px 6px; display:flex; gap:5px; align-items:center;
    color:var(--accent); font-weight:500;
  }
  .pick-header output { flex:1; white-space:nowrap; font-size:15px; }
  .pick-header button,.pick-actions button {
    background:none; color:inherit; border:0; cursor:pointer; padding:4px;
    min-width:36px; min-height:36px; border-radius:12px; font:inherit;
    display:flex; justify-content:center; align-items:center; --mdc-icon-size:22px;
  }
  .pick-header button:hover,.pick-actions button:hover {
    background:color-mix(in srgb,currentColor 8%,transparent);
  }
  .pick-actions {
    position:absolute; inset:auto 0 0; z-index:12; display:grid;
    grid-template-columns:repeat(3,minmax(0,1fr)); padding:5px 6px calc(5px + var(--safe-area-inset-bottom,0px));
    background:var(--card); border-top:1px solid var(--line); color:var(--accent);
  }
  .pick-actions button { min-width:0; gap:4px; flex-direction:column; font-size:12px; min-height:50px; }
  .pick-actions button:disabled,.pick-header button:disabled { opacity:.4; cursor:default; }
  .pick-actions #pick-delete { color:var(--danger); }
  .contact-item { user-select:none; -webkit-user-select:none; -webkit-touch-callout:none; }
  .chat-pick-avatar { flex:none; position:relative; border-radius:50%; }
  .chat-pick-avatar img { pointer-events:none; }
  .chat-pick-avatar::after {
    content:""; position:absolute; right:-2px; bottom:-2px; width:17px; height:17px;
    box-sizing:border-box; border:2px solid var(--sub); background:var(--card); border-radius:50%;
    box-shadow:0 0 0 2px var(--card); transform:scale(.6); opacity:0;
  }
  .picking .chat-pick-avatar::after { opacity:1; transform:scale(1); }
  @media (hover:hover) and (pointer:fine) {
    .chat-pick-avatar:hover::after { opacity:1; transform:scale(1); border-color:var(--accent); }
  }
  .picking .contact-item:not([aria-pressed=true]) { background-color:var(--card) !important; }
  .picking .contact-item[aria-pressed=true] {
    background-color:color-mix(in srgb,var(--accent) 16%,var(--card)) !important;
    box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--accent) 46%,transparent);
  }
  .contact-item[aria-pressed=true] .chat-pick-avatar::after {
    border-color:var(--accent); background:var(--accent) center/13px no-repeat url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M3 8l3 3 7-7' fill='none' stroke='white' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  }
  .contact-item:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
  @media (prefers-reduced-motion:no-preference) {
    .chat-pick-avatar::after { transition:opacity .12s, transform .18s cubic-bezier(.2,.8,.25,1.4); }
    .picking .pick-actions { animation:pick-rise .16s ease-out; }
    @keyframes pick-rise { from {opacity:0;transform:translateY(12px)} }
  }
  .msg-ctx-menu, .chat-folder-menu, .sms-tools {
    background: var(--card); color: var(--text); border: 1px solid var(--line);
    border-radius: var(--ha-card-border-radius, 16px); padding: 6px;
    box-shadow: var(--ha-dialog-box-shadow, 0 8px 26px rgb(0 0 0 / 24%));
  }
  .msg-ctx-menu, .chat-folder-menu:not(.chat-folder-menu-sheet) {
    max-height: var(--popup-height); max-width: min(300px, var(--popup-width));
    overflow-y: auto; overscroll-behavior: contain; overflow-wrap: anywhere;
    left: clamp(var(--popup-left), var(--menu-x), calc(100vw - var(--popup-right) - var(--menu-width)));
    top: clamp(var(--popup-top), var(--menu-y), calc(100dvh - var(--popup-bottom) - var(--menu-height)));
  }
  .msg-ctx-item, .chat-folder-menu-row {
    display:flex; align-items:center; cursor:pointer; transition:background .1s;
    border: 0; background: transparent; color: var(--text); font: inherit; font-size: 14px;
    min-height: 44px; width: 100%; gap: 12px; padding: 10px 12px; text-align: left; border-radius: 10px;
  }
  :is(.msg-ctx-item, .chat-folder-menu-row):is(:hover,:focus-visible,:active) {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  :is(.msg-ctx-item,.chat-folder-menu-row,.icon-btn,.code-copy) ha-icon { --mdc-icon-size: 20px; }
  .sms-tools {
    position: fixed; inset: var(--popup-top) var(--popup-right) var(--popup-bottom) var(--popup-left);
    margin: auto; width: min(390px, 92vw, var(--popup-width)); max-width: var(--popup-width);
    max-height: min(82dvh, var(--popup-height)); padding: 16px;
    overflow: auto; overscroll-behavior: contain; overflow-wrap: anywhere;
  }
  .sms-tools::backdrop { background: rgb(0 0 0 / 45%); }
  .sms-tools header { display:flex; align-items:center; justify-content:space-between; gap:8px; position:sticky; top:-16px; background:var(--card); }
  .sms-tools :is(form, article, section) { grid-template-columns: minmax(0, 1fr); }
  .sms-tools p { white-space: pre-wrap; color: var(--sub); margin: 8px 0; }
  .sms-tools form, .sms-tools article, .sms-tools section { display:grid; gap:8px; margin-top:12px; min-width:0; }
  .sms-tools article { border-top: 1px solid var(--line); padding-top: 12px; }
  .sms-tools output { display:block; color:var(--accent); margin:8px 0; }
  .sms-tools input, #message-tools input {
    border:1px solid var(--line); border-radius:10px; background:var(--bg); color:var(--text);
    font-size:16px; min-width:0; width:100%; padding:8px; box-sizing:border-box;
  }
  .code-copy, .tool-all {
    display:inline-flex; gap:6px; justify-content:center; align-items:center; cursor:pointer;
    background:color-mix(in srgb, var(--accent) 12%, var(--card)); color:var(--text);
    border:0; border-radius:12px; padding:8px 12px; font:inherit; font-size:14px;
  }
  .code-copy { margin-top:8px; }
  .link-preview {
    display:flex; flex-direction:column; gap:5px; width:100%; max-width:360px; min-width:0;
    border:0; border-inline-start:3px solid var(--accent); border-radius:8px;
    background:color-mix(in srgb,var(--accent) 8%,var(--card)); color:var(--text);
    text-align:start; font:inherit; font-size:14px; padding:9px 11px; margin:8px 0 0;
    cursor:pointer; overflow-wrap:anywhere; text-decoration:none; box-sizing:border-box;
  }
  .link-preview span { color:var(--sub); font-size:13px; }
  .link-preview small { color:var(--accent); font-size:12px; font-weight:500; }
  .link-preview img { width:100%; max-height:165px; border-radius:6px; object-fit:cover; }
  .link-preview:disabled { opacity:.7; cursor:progress; }
  .link-preview:is(:focus-visible,:hover) { outline:1px solid var(--accent); }
  .code-copy ha-icon, .tool-all { color:var(--accent); }
  #find-chat[hidden], .chat-header:has(+ #message-tools:not([hidden])) {display:none;}
  #message-tools:not([hidden]) {
    display:flex; align-items:center; gap:6px; padding:6px 10px; min-height:58px;
    background:var(--card); border-bottom:1px solid var(--line);
  }
  #message-tools output { flex:1; font-variant-numeric:tabular-nums; }
  #message-tools [data-tool=delete] { color:var(--danger); }
  #message-tools button:disabled { opacity:.4; }
  .msg-bubble.sms-marked { outline:2px solid var(--accent); outline-offset:-2px; background:color-mix(in srgb,var(--accent) 22%,var(--card)); }
  @media (max-width:580px) {
    .chat-header { gap:3px; padding:8px; }
    .chat-header .icon-btn { padding:6px; }
    .chat-title, .chat-subtitle { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .chat-folder-menu-page { max-height:min(422px, calc(var(--popup-height) * .52 - 14px)); }
  }
  @media (prefers-reduced-motion: reduce) {
    .glass-lens, .folder-tab, .swipe-inner, .contact-items { transition: none !important; }
  }

`;

const CHAT_SWIPE_EDGE = 48;

class SmsGammuPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._locale = null;
    this._contacts = [];
    this._messages = [];
    this._activeNumber = null;
    this._search = "";
    this._refreshing = false;
    this._error = null;
    this._status = null;
    this._previewMode = "manual";
    this._previewPending = new Set();
    this._visiblePreviews = new Set();
    this._statusLoading = true;
    this._pollInterval = 30;
    this._updates = null;
    this._lastEventId = null;
    this._activeTab = 'chats';
    this._sendText = '';
    // Черновики — грузим из localStorage, переживают перезагрузку браузера
    try {
      this._drafts = JSON.parse(localStorage.getItem("sms_gammu_drafts") || "{}");
    } catch {
      this._drafts = {};
    }
    this._sending = false;
    this._modemError = null;
    this._narrow = false;
    this._callHistory = [];
    this._phonebook = [];
    this._phonebookLoaded = false;
    this._profileContact = null;
    this._avatarDraft = undefined;
    this._brandCatalog = null;
    this._brandCatalogPromise = null;
    this._brandAssetPromises = new Map();
    this._brandAssets = {};
    this._brandAssignments = {};
    try {
      this._brandAssignments = JSON.parse(localStorage.getItem("sms_gammu_brand_assignments") || "{}");
    } catch (_) { this._brandAssignments = {}; }
    this._contactsLoaded = false;
    this._brandReady = false;
    this._brandPickerContact = null;
    this._chatFolders = [];
    this._activeFolderId = "all";
    this._folderOffsets = new Map();
    this._toolsHeight = 0;
    this._folderOptions = { show_all: true, people_enabled: false, brands_enabled: false, brands_manual: [], brands_excluded: [], people_manual: [], people_excluded: [], folder_order: [] };
    this._folderScrollLeft = 0;
    this._pinnedCycle = 0;
    this._pinnedCycleLockUntil = 0;
    this._pinnedScrollBound = false;
    this._chatGesturesBound = false;
    this._chatGestureToken = 0;
    this._chatGestureMoved = false;
  }

  _t(key, ...args) {
    if (!this._locale) return key;
    const val = this._locale[key];
    if (typeof val === "function") return val(...args);
    return val ?? key;
  }

  _getLangPref() {
    // Если пользователь явно выбрал язык через 🌐 — уважаем выбор.
    // Иначе берём из настроек интеграции (Options flow), и только
    // в последнюю очередь — язык самой Home Assistant.
    try {
      const explicit = localStorage.getItem("sms_gammu_lang");
      if (explicit) return explicit;
    } catch {}
    if (this._status?.language) return this._status.language;
    try { return this._hass?.language || "en"; }
    catch { return "en"; }
  }

  async _initLocale() {
    const lang = this._getLangPref();
    const code = AVAILABLE_LOCALES.includes(lang) ? lang
      : AVAILABLE_LOCALES.includes(lang.split("-")[0]) ? lang.split("-")[0]
      : "en";
    this._locale = await loadLocale(code);
    this._updateLocaleUI();
  }

  _updateLocaleUI() {
    // Обновляем динамические атрибуты после смены языка
    const search = this.shadowRoot?.getElementById("search");
    if (search) search.placeholder = this._t("search");
    this.shadowRoot.querySelector(".search-clear")?.setAttribute("aria-label", this._t("clear"));
    const sendInput = this.shadowRoot?.getElementById("send-input");
    if (sendInput) sendInput.placeholder = this._t("send_placeholder");
    const titleEl = this.shadowRoot?.getElementById("chat-title");
    if (titleEl && !this._activeNumber) titleEl.textContent = this._t("select_dialog");
    const fabBtn = this.shadowRoot?.getElementById("fab-new-chat");
    if (fabBtn) fabBtn.title = this._t("new_conversation");
    this._renderStatusBar();
    this._renderContacts();
    this._renderMessages();
  }

  set narrow(val) {
    this._narrow = val;
    if (this._ready) this._updateMenuBtn();
  }

  set hass(hass) {
    if (this._historyCache?.user !== hass.user?.id || !this._historyCache) {
      this._historyCache = new HistoryCache(hass.user?.id);
    }
    this._hass = hass;
    if (this._updates && this._updates.connection !== hass.connection) this._startUpdates();
    if (!this._ready) {
      this._ready = true;
      this._initLocale().then(() => {
        this._render();
        this._startUpdates();
      });
    } else if (this._chatLinkReady && !this._activeNumber && !this._restoreAttempted) {
      // Инстанс переиспользован (pull-to-refresh не пересоздал компонент) —
      // пробуем восстановить чат если ещё не пытались в этой сессии
      this._restoreAttempted = true;
      this._restoreActiveChat();
    }
  }

  connectedCallback() {
    if (this._ready) this._renderFolders();
    this._observeListHeader?.();
    this._onLocationChanged ||= () => this._openChatLink();
    window.addEventListener("location-changed", this._onLocationChanged);
    window.addEventListener("popstate", this._onLocationChanged);
    window.addEventListener("pageshow", this._onLocationChanged);
    this._openChatLink();
    if (this._hass && this.shadowRoot.getElementById("contact-list")) this._startUpdates();
  }

  set route(value) {
    this._route = value;
    this._openChatLink();
  }

  _openChatLink() {
    // HA navigate updates the URL before firing location-changed. Its detail
    // contains navigation options, not query parameters. Keep the URL pending
    // until initial loading completes instead of dropping an early event.
    if (!this._chatLinkReady || !this.isConnected) return false;
    const url = new URL(window.location.href);
    if (url.pathname.replace(/\/$/, "") !== "/sms-viewer") return false;
    const number = url.searchParams.get("chat");
    if (!number) return false;
    this._restoreGeneration = (this._restoreGeneration || 0) + 1;
    url.searchParams.delete("chat");
    window.history.replaceState(window.history.state, "", url);
    this._activeTab = "chats";
    this._switchTab();
    // Opening by number does not depend on the cached contact list: the SMS
    // may have arrived after that list was fetched. _selectContact loads it.
    this._selectContact(number);
    return true;
  }

  _restoreActiveChat() {
    this._chatLinkReady = true;
    this._restoreGeneration = (this._restoreGeneration || 0) + 1;
    if (this._openChatLink()) return;
    const generation = this._restoreGeneration;
    let saved = null;
    try { saved = localStorage.getItem("sms_gammu_active_number"); } catch {}
    if (!saved) return;

    const tryRestore = (attemptsLeft) => {
      if (generation !== this._restoreGeneration || !this.isConnected) return;
      const exists = this._contacts.some((c) => c.number === saved);
      if (exists) {
        this._selectContact(saved);
        return;
      }
      if (attemptsLeft <= 0) {
        try { localStorage.removeItem("sms_gammu_active_number"); } catch {}
        return;
      }
      // Контакты ещё не подгружены — пробуем ещё раз через паузу
      setTimeout(async () => {
        try { this._contacts = await this._api("contacts"); } catch {}
        tryRestore(attemptsLeft - 1);
      }, 400);
    };

    tryRestore(5);
  }

  disconnectedCallback() {
    clearTimeout(this._dateTimer);
    this._dismissPull?.();
    this._cancelHeaderSettle?.();
    this._listHeaderObserver?.disconnect();
    this._previewObserver?.disconnect();
    this._visiblePreviews.clear();
    this._folderView?.unmount();
    this._folderView = null;
    this._resizeCleanup?.();
    if (this._onLocationChanged) window.removeEventListener("location-changed", this._onLocationChanged);
    window.removeEventListener("popstate", this._onLocationChanged);
    window.removeEventListener("pageshow", this._onLocationChanged);
    this._updates?.stop();
    this._updates = null;
    clearTimeout(this._searchDelay);
    // Закрываем bottom sheet если панель убрана из DOM (переход на другую страницу)
    this._pbDialog?.close();
  }

  _token() {
    return this._hass?.auth?.data?.access_token || "";
  }

  async _refreshToken() {
    try {
      await this._hass.auth.refreshAccessToken();
    } catch (_) {}
  }

  async _ensureFreshToken() {
    // Превентивно обновляем токен за 2 минуты до истечения, чтобы
    // не доводить дело до 401 — это и засоряет логи HA (http.ban
    // фиксирует каждую такую попытку как неудачный логин), и создаёт
    // лишнюю задержку на повторный запрос.
    try {
      const auth = this._hass?.auth?.data;
      if (!auth?.expires) return;
      const msLeft = auth.expires - Date.now();
      if (msLeft < 120000) {
        await this._refreshToken();
      }
    } catch (_) {}
  }

  async _api(path, method = "GET", body = null) {
    await this._ensureFreshToken();
    const opts = {
      method,
      headers: { Authorization: `Bearer ${this._token()}` },
    };
    if (path === "restore") {
      opts.headers["Content-Type"] = "application/octet-stream";
      opts.headers["X-SMS-Restore"] = "replace";
      opts.body = body;
    } else if (body) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }

    if (path.startsWith("messages/") && !path.includes("?")) path += "?view=index";
    let r = await fetch(`/api/sms_gammu_viewer/${path}`, opts);

    // Токен истёк — обновляем и повторяем один раз
    if (r.status === 401) {
      await this._refreshToken();
      opts.headers["Authorization"] = `Bearer ${this._token()}`;
      r = await fetch(`/api/sms_gammu_viewer/${path}`, opts);
    }

    if (!r.ok) {
      const error = new Error(`HTTP ${r.status}`);
      error.status = r.status;
      if (r.headers.get("content-type")?.includes("application/json")) {
        error.body = await r.json().catch(() => null);
      }
      throw error;
    }
    if (path === "backup" || path === "backup_previous" || path.startsWith("export/")) return r.blob();
    const payload = await r.json();
    if (method === "GET" && (path === "contacts" || path.endsWith("?view=index"))) {
      const key = path === "contacts" ? path : path.split("?")[0];
      this._historyCache?.write(key,payload).catch(()=>{});
    }
    return payload;
  }

  async _load() {
    this._refreshing = true;
    this._error = null;
    this._updateRefreshBtn();
    let contactsChanged = true;
    if (!this._contactsLoaded) {
      this._historyCache?.read("contacts").then(rows=>{
        if (rows?.length && !this._contactsLoaded) {
          this._contacts = rows;
          this._renderContacts();
        }
      }).catch(()=>{});
    }
    try {
      const [contacts, folders, folderOptions] = await Promise.all([
        this._api("contacts"), this._api("chat_folders"), this._api("chat_folder_options"),
      ]);
      this._chatFolders = Array.isArray(folders) ? folders : [];
      if (folderOptions && typeof folderOptions === "object") {
        // Keep older gateways compatible: before independent switches,
        // brands_enabled controlled both system folders.
        this._folderOptions = {
          ...this._folderOptions,
          ...folderOptions,
          people_enabled: "people_enabled" in folderOptions
            ? Boolean(folderOptions.people_enabled)
            : Boolean(folderOptions.brands_enabled),
          brands_enabled: Boolean(folderOptions.brands_enabled),
        };
      }
      contactsChanged = !this._contactsCurrent || contacts.length !== this._contacts.length ||
        contacts.some((chat,i) => Object.keys(chat).some(key => chat[key] !== this._contacts[i][key]));
      this._contactsCurrent = true;
      this._contacts = contacts;
      this._contactsLoaded = true;
      // Фотографии не включаются в часто опрашиваемый список диалогов:
      // телефонную книгу загружаем один раз и обновляем только при изменениях.
      if (!this._phonebookLoaded) {
        try {
          this._phonebook = await this._api("phonebook");
          this._phonebookLoaded = true;
        } catch (_) {}
      }
      if (this._activeNumber) {
        const number = this._activeNumber;
        const messages = await this._api(`messages/${encodeURIComponent(number)}`);
        if (number === this._activeNumber) { this._cachedOnly=false; this._messages = messages; }
      }
    } catch (e) {
      this._error = e.message;
      throw e;
    } finally {
      this._refreshing = false;
      this._updateRefreshBtn();
      if (this._status?.use_brand_logos) void this._prepareBrandDisplay();
      else if (this._status) this._brandReady = true;
      if (contactsChanged || this.shadowRoot.querySelector("#contact-items .skeleton")) this._renderContacts();
      this._renderMessages();
      this._updateBadge();
    }
  }

  async _loadStatus() {
    const hadStatusBefore = !!this._status;
    this._statusLoading = true;
    try {
      const s = await this._api("status");
      this._status = s;
      this._setPreviewMode(s.link_preview_mode ?? "manual");
      this._pollInterval = s.poll_interval_hint || 30;
      if (s.cached) {
        // Показываем кеш со спиннером, делаем второй запрос за свежими данными
        this._renderStatusBar();
        await new Promise(r => setTimeout(r, 800));
        try {
          const s2 = await this._api("status");
          this._status = s2;
          this._setPreviewMode(s2.link_preview_mode ?? "manual");
          this._pollInterval = s2.poll_interval_hint || 30;
        } catch (_) {}
      }
    } catch (_) {}
    if (this._status?.use_brand_logos) {
      this._brandReady = false;
      void this._prepareBrandDisplay();
    } else {
      this._brandReady = true;
    }
    this._statusLoading = false;
    if (this._contactsLoaded && this.shadowRoot.querySelector("#contact-items .skeleton")) {
      this._renderContacts();
    }

    // Первая загрузка статуса — только теперь известна настройка языка
    // из конфигурации интеграции. Если пользователь не выбирал язык
    // явно через 🌐, применяем язык из настроек.
    if (!hadStatusBefore && this._status?.language) {
      let explicit = null;
      try { explicit = localStorage.getItem("sms_gammu_lang"); } catch {}
      if (!explicit) {
        const code = AVAILABLE_LOCALES.includes(this._status.language)
          ? this._status.language
          : null;
        if (code) {
          this._locale = await loadLocale(code);
          this._updateLocaleUI();
          this._renderContacts();
          this._renderMessages();
        }
      }
    }

    try {
      const pi = await this._api("poll_interval");
      this._pollInterval = pi.interval || 30;
    } catch (_) {}

    this._renderStatusBar();

    const fabCall = this.shadowRoot.getElementById("fab-call");
    if (fabCall) {
      // кнопка звонка всегда видна
    }

    if (this._activeTab === "status") {
      this._renderStatusPage();
    } else if (this._activeTab === "phonebook") {
      // Ничего не делаем — телефонная книга не зависит от call_enabled,
      // и не должна перезатираться сюда же зашедшим _renderMessages()
    } else if (this._activeTab === "chats" && this._activeNumber) {
      // Обновляем шапку чата — там зависит call_enabled от статуса
      this._renderMessages();
    }
  }

  _startUpdates() {
    if (!this.isConnected) return;
    this._updates?.stop();
    const connection = this._hass.connection;
    const unsubscribers = [];
    let batch;
    let fallback;
    const types = ["sms_received", "sms_sent", "panel_updated"];
    let online = connection?.connected !== false;
    const wake = () => {
      if (this._updates !== updates || batch) return;
      batch = setTimeout(() => {
        batch = null;
        this._requestSync();
      }, 50);
    };
    const updateFallback = () => {
      const live = online && unsubscribers.length === types.length && this._panelPush;
      if (live) {
        clearInterval(fallback);
        fallback = null;
      } else if (!fallback) {
        fallback = setInterval(wake, 4000);
      }
    };
    const ready = () => {
      online = true;
      this._requestSync(true);
    };
    const disconnected = () => {
      online = false;
      updateFallback();
    };
    const resume = () => {
      if (!document.hidden) this._requestSync(true);
    };
    const updates = this._updates = {
      connection,
      updateFallback,
      stop: () => {
        clearTimeout(batch);
        clearInterval(check);
        clearInterval(fallback);
        document.removeEventListener("visibilitychange", resume);
        connection?.removeEventListener("ready", ready);
        connection?.removeEventListener("disconnected", disconnected);
        for (const unsubscribe of unsubscribers) unsubscribe();
      },
    };
    // Modem polling is managed by the coordinator, independent of the UI.
    const check = setInterval(() => this._requestSync(!this._syncEpoch), 60000);
    updateFallback();
    document.addEventListener("visibilitychange", resume);
    this._loadStatus();
    this._requestSync(true).then(() => {
      if (this._updates === updates && !this._chatLinkReady) this._restoreActiveChat();
    });
    if (!connection?.subscribeEvents) return;
    connection.addEventListener("ready", ready);
    connection.addEventListener("disconnected", disconnected);
    // HA restores established subscriptions when this connection reconnects.
    for (const type of types) {
      connection.subscribeEvents(wake, "sms_gammu_viewer_" + type).then(unsubscribe => {
        if (this._updates !== updates) return unsubscribe();
        unsubscribers.push(unsubscribe);
        if (unsubscribers.length === types.length) {
          updateFallback();
          wake(); // Cover the gap between the initial snapshot and subscription.
        }
      }).catch(() => {
        // A denied subscription keeps the journal fallback active.
      });
    }
  }

  _requestSync(full = false) {
    // At most one request batch in flight and one coalesced follow-up.
    this._syncFull ||= full;
    if (!this._queuedSync) {
      this._queuedSync = Promise.resolve(this._syncRunning).then(() => {
        this._queuedSync = null;
        if (!this._updates) return;
        const refresh = this._syncFull;
        this._syncFull = false;
        this._syncRunning = this._syncPanel(refresh).catch(() => {
          this._syncFull ||= refresh || this._lastEventId === null;
          this._panelPush = false; // Retry via the short fallback interval.
        }).finally(() => this._updates?.updateFallback());
        return this._syncRunning;
      });
    }
    return this._queuedSync;
  }

  async _applyHistoryChanges(events, number) {
    if (!this._messages || this._cachedOnly || this._loadingChat) return false;
    const source=this._messages, changed=new Set(), removed=new Set();
    let readThrough=0;
    for(const {type,data} of events) {
      if(data.number && data.number!==number) continue;
      if(type==="contact_read" && data.last) readThrough=Math.max(readThrough,data.last);
      else if(type==="message_deleted" && data.ids) data.ids.forEach(id=>removed.add(id));
      else if(type==="message_deleted" && data.id) removed.add(data.id);
      else if(["new_message","message_read","message_changed"].includes(type) && data.id) changed.add(data.id);
      else if(["contact_unread","contact_read","contact_deleted","message_deleted","new_message"].includes(type)) return false;
    }
    const ids=[...changed].filter(id=>!removed.has(id));
    if(ids.length>96) return false;
    const rows=ids.length ? await this._api("history_page","POST",{number,ids}) : [];
    if(this._activeNumber!==number) return true;
    if(this._messages!==source) return false;
    const byId=new Map(rows.map(row=>[row.id,row]));
    const merged=[];
    for (const original of source) {
      if(removed.has(original.id)) continue;
      const row=byId.get(original.id)||original;
      byId.delete(row.id);
      merged.push(row.id<=readThrough && !row.is_read ? {...row,is_read:1} : row);
    }
    for (const row of byId.values()) {
      const prev=merged.at(-1);
      if (prev && (!prev.date || row.date<prev.date || (row.date===prev.date && row.id<=prev.id))) return false;
      merged.push(row);
    }
    this._messages=merged;
    this._historyCache?.write("messages/"+encodeURIComponent(number),merged).catch(()=>{});
    return true;
  }

  async _syncPanel(full) {
    const initial = this._lastEventId === null;
    const query = initial ? "cursor_only=1" : `since=${this._lastEventId}`;
    const data = await this._api(`events?${query}`).catch(() => null);
    this._panelPush = Boolean(data?.panel_push);
    if (!this._updates) return;
    if (!data) {
      if (full) {
        await this._load();
        this.shadowRoot?.querySelector(".sms-tools")?.refreshQueue?.();
      }
      return;
    }
    // Never replay old call toasts on first open or after a coordinator restart.
    const reset = !initial && (data.last_id < this._lastEventId || data.events[0]?.id > this._lastEventId + 1);
    const restarted = this._syncEpoch && data.epoch !== this._syncEpoch;
    this._syncEpoch = data.epoch;
    if (initial || reset || restarted) {
      if (!initial) {
        this._phonebookLoaded = false;
        this._historyCache?.clear().catch(()=>{});
      }
      await this._load();
      this._lastEventId = data.last_id;
      return;
    }
    const calls = [];
    if (data.events.length) {
      let needContacts = false;
      let needMessages = false;
      let needPhonebook = false;

      for (const ev of data.events) {
        if (["message_deleted","contact_deleted","database_restored"].includes(ev.type) && this._historyCache?.enabled)
          this._historyCache.clear().catch(()=>{});
        if (ev.type === "logos_updated") {
          this._fullBrands=false;
          this._brandCatalog=null;
          this._brandQuery=null;
          full=true;
        } else if (ev.type === "preview_mode") {
          this._setPreviewMode(ev.data.mode);
        } else if (ev.type === "database_restored") {
          this._phonebookLoaded = false;
          this._contactsCurrent = false;
          this._messageView = null;
          this._linkPreviews = null;
          this._messageTools();
          this.shadowRoot.querySelector(".sms-tools")?.close();
          full = true;
        } else if (ev.type === "queue_changed") {
          this.shadowRoot.querySelector(".sms-tools")?.refreshQueue?.();
        } else if (ev.type === "new_message") {
          needContacts = true;
          if (ev.data.number === this._activeNumber) {
            needMessages = true;
          }
        } else if (ev.type === "contact_pinned") {
          needContacts = true;
        } else if (ev.type === "message_changed") {
          needMessages = true;
        } else if ([
          "message_read", "message_deleted", "contact_deleted",
          "contact_read", "contact_unread", "contact_muted", "contact_archived",
        ].includes(ev.type)) {
          needContacts = true;
          if (ev.type === "contact_muted") needPhonebook = true;
          needMessages = true;
        } else if (["contact_saved", "contact_deleted_pb", "brand_logo_changed"].includes(ev.type)) {
          needContacts = true;
          needPhonebook = true;
        } else if (ev.type === "modem_status") {
          if (!ev.data.ok) {
            this._modemError = ev.data;
          } else {
            this._modemError = null;
          }
          this._renderStatusBar();
        } else if (ev.type === "incoming_call") {
          this._showToast(this._t("call_reason_"+ev.data.reason)+" · "+(ev.data.number||this._t("anonymous")));
          if (this.shadowRoot.getElementById("call-history-dropdown")?.classList.contains("open")) {
            this._callHistory=await this._api("call_history");
            this._renderCallHistory();
          }
        } else if (ev.type === "call_ended") {
          calls.push(ev.data);
        }
      }

      if (needPhonebook) {
        this._contactsCurrent = false;
        this._phonebook = await this._api("phonebook");
        this._phonebookLoaded = true;
        if (this._activeTab === "phonebook") this._renderPhonebook();
      }
      if (!full && needContacts) {
        this._contactsCurrent = false;
        const changes=data.events.filter(ev=>ev.type!=="modem_status");
        if(data.epoch && this._contactsLoaded && changes.every(ev=>ev.data.number)) {
          const numbers=new Set(changes.map(ev=>ev.data.number));
          const rows=await this._api("contact_changes","POST",{numbers:[...numbers]});
          this._contacts=[...rows,...this._contacts.filter(c=>!numbers.has(c.number))].sort((a,b)=>
            Number(b.is_pinned)-Number(a.is_pinned)||b.last_activity.localeCompare(a.last_activity));
          this._historyCache?.write("contacts",this._contacts).catch(()=>{});
        } else this._contacts=await this._api("contacts");
        if (this._status?.use_brand_logos) void this._prepareBrandDisplay();
        this._renderContacts();
        this._updateBadge();
      }
      if (!full && needMessages && this._activeNumber &&
          !(await this._applyHistoryChanges(data.events,this._activeNumber))) {
        const number = this._activeNumber;
        const messages = await this._api(`messages/${encodeURIComponent(number)}`);
        if (number === this._activeNumber) { this._cachedOnly=false; this._messages = messages; }
      }
      if (!full && (needMessages || needPhonebook)) this._renderMessages();
    }
    if (full) {
      await this._load();
      this.shadowRoot?.querySelector(".sms-tools")?.refreshQueue?.();
    }
    this._lastEventId = data.last_id;
    for (const call of calls) this._onCallEnded(call);
  }

  async _resolveChatNumber(number) {
    const raw = String(number || "").trim();
    if (!raw) return raw;
    const findMatch = () => {
      const all = [...this._contacts, ...this._phonebook];
      const exact = all.find((item) => String(item?.number || "").trim() === raw);
      if (exact) return String(exact.number).trim();
      if (!/^\+?[\d\s().-]+$/.test(raw)) {
        // Alphanumeric senders can arrive with a different letter case in
        // another SMS. Open the existing conversation instead of an empty one.
        const match = all.find((item) => String(item?.number || "").trim().toLowerCase() === raw.toLowerCase());
        return match ? String(match.number).trim() : raw;
      }
      const digits = raw.replace(/\D/g, "");
      if (!digits) return raw;
      const suffix = digits.slice(-10);
      const match = all.find((item) => {
        const candidate = String(item?.number || "").replace(/\D/g, "");
        return candidate && (candidate === digits || candidate.slice(-10) === suffix);
      });
      return match ? String(match.number).trim() : raw;
    };

    let resolved = findMatch();
    if (resolved !== raw) return resolved;
    // A notification can be tapped before the initial contact/phonebook
    // requests finish. Resolve the stored number before requesting messages,
    // otherwise a blank temporary chat is shown.
    try {
      if (!this._contactsLoaded) {
        this._contacts = await this._api("contacts");
        this._contactsLoaded = true;
        if (this._status?.use_brand_logos) void this._prepareBrandDisplay();
      }
      if (!this._phonebookLoaded) {
        this._phonebook = await this._api("phonebook");
        this._phonebookLoaded = true;
      }
      resolved = findMatch();
    } catch (_) {}
    return resolved;
  }

  async _selectContact(number) {
    this._endChatSelection();
    number = await this._resolveChatNumber(number);
    // Сохраняем черновик текущего чата перед переключением
    if (this._activeNumber && this._activeNumber !== number) {
      const ta = this.shadowRoot.getElementById("send-input");
      if (ta) this._saveDraft(this._activeNumber, ta.value);
    }

    const root = this.shadowRoot.getElementById("root");
    const opening = !root.classList.contains("chat-open");
    this._messageTools();
    this._activeNumber = number;
    const areaForWallpaper = this.shadowRoot.getElementById("messages-area");
    areaForWallpaper.style.background = "";
    const request = this._wallpaperRequest = Symbol();
    this._api("wallpaper?number=" + encodeURIComponent(number)).then(state => {
      if (this._wallpaperRequest !== request || this._activeNumber !== number) return;
      areaForWallpaper.style.background = wallpaper(state.value === "inherit" ? state.default : state.value);
    }).catch(() => {}); // Keep the theme background when offline.
    this._messages = [];
    this._firstRender = true;
    this._loadingChat = number;
    this._cachedOnly = false;
    const openingTicket = this._openTicket = Symbol();
    const cache = this._historyCache.read("messages/"+encodeURIComponent(number)).catch(()=>null);
    const showCache = rows => {
      if (rows?.length && this._openTicket === openingTicket && this._activeNumber===number && this._loadingChat===number) {
        this._messages=rows;
        this._cachedOnly=true;
        this._renderMessages();
      }
    };
    cache.then(showCache);
    this._openChatError = "";
    this._initChatGestures();
    this._pinnedCycle = 0;
    try { localStorage.setItem("sms_gammu_active_number", number); } catch {}
    root.classList.add("chat-open");
    this.shadowRoot.querySelector(".floating-date").classList.remove("visible");
    if (opening && matchMedia("(max-width: 580px) and (prefers-reduced-motion: no-preference)").matches) {
      root.classList.add("chat-swipe-preview");
      const chat = root.querySelector(".chat");
      const options = { duration: 300, easing: "cubic-bezier(.2,.8,.25,1)" };
      const entry = chat.animate([{ transform: "translateX(100%)" }, { transform: "translateX(0)" }], options);
      const behind = root.querySelector(".contacts").animate([
        { transform: "translateX(0)", opacity: 1 }, { transform: "translateX(-22%)", opacity: .68 },
      ], options);
      this._openingChat = [entry, behind];
      entry.onfinish = () => {
        root.classList.remove("chat-swipe-preview");
        this._openingChat = null;
      };
    }

    // Черновик восстанавливается в _restoreDraftUI — вызывается из _renderMessages
    // когда send-bar уже видим в DOM
    this._sendText = this._drafts[number] || "";
    this._renderMessages();
    try {
      const messages = await this._api(`messages/${encodeURIComponent(number)}`);
      if (number !== this._activeNumber || openingTicket!==this._openTicket) return;
      this._cachedOnly=false;
      this._messages = messages;
      this._loadingChat = null;
      this._renderMessages();
      const unreadIds = this._messages
        .filter((m) => !m.is_read)
        .map((m) => m.id);
      if (unreadIds.length) {
        const last = unreadIds.reduce((a,b) => Math.max(a,b), 0);
        await this._api("read_through", "POST", {number, last});
        const c = this._contacts.find((c) => c.number === number);
        if (c) c.unread = 0;
        this._updateBadge();
      }
    } catch (e) {
      if (number !== this._activeNumber) return;
      if (e.status===401 || e.status===403) {
        this._messages=[];
        this._cachedOnly=false;
      } else showCache(await cache);
      if (openingTicket!==this._openTicket) return;
      if (this._loadingChat === number) this._openChatError = e.message;
      this._loadingChat = null;
      this._error = e.message;
    }
    this._renderContacts();
    this._renderMessages();
  }

  async _deleteMsg(id) {
    const number = this._activeNumber;
    try {
      await this._api(`delete/${id}`, "POST");
      if (this._activeNumber === number) {
        this._messages = this._messages.filter(m => m.id !== id);
        this._renderMessages();
      }
      await this._refreshContacts();
    } catch (e) {
      this._showToast(e.message);
    }
  }

  async _deleteContact(number) {
    if (!confirm(this._t("delete_confirm", number))) return;
    try {
      await this._api(`delete_contact/${encodeURIComponent(number)}`, "POST");
      this._contacts = this._contacts.filter((c) => c.number !== number);
      if (this._activeNumber === number) {
        this._activeNumber = null;
        try { localStorage.removeItem("sms_gammu_active_number"); } catch {}
        this._messages = [];
        this.shadowRoot.querySelector(".root")?.classList.remove("chat-open");
      }
      this._renderContacts();
      this._renderMessages();
    } catch (e) {
      this._error = e.message;
      this._renderMessages();
    }
  }

  _toolDialog(title, content) {
    const dialog = document.createElement("dialog");
    dialog.className = "sms-tools";
    dialog.innerHTML = `<header><strong>${this._esc(title)}</strong>
      <button class="icon-btn" title="${this._t("cancel")}"><ha-icon icon="mdi:close"></ha-icon></button></header>${content}`;
    dialog.querySelector("header button").onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    this.shadowRoot.append(dialog);
    dialog.showModal();
    return dialog;
  }

  _toggleMute(number) {
    const contact = this._contacts.find(c => c.number === number) || this._phonebook.find(c => c.number === number);
    const apply = async (action, seconds) => {
      await this._api(seconds ? "mute_for" : `${action}/${encodeURIComponent(number)}`, "POST", {number, seconds});
      await this._refreshContacts();
      this._phonebook = await this._api("phonebook");
      if (this._activeTab === "phonebook") this._renderPhonebook();
      if (this._activeNumber === number) this._updateMuteBtn(action !== "unmute");
    };
    if (contact?.is_muted) return apply("unmute").catch(e => this._showToast(e.message));
    const choices = [[3600,"muteHour"],[28800,"muteEight"],[86400,"muteDay"],[604800,"muteWeek"],[0,"muteAlways"]];
    const dialog = this._toolDialog(this._t("notifications_off"), choices.map(([seconds,key]) =>
      `<button class="msg-ctx-item" data-seconds="${seconds}"><ha-icon icon="mdi:bell-off-outline"></ha-icon>${this._t(key)}</button>`).join(""));
    dialog.querySelectorAll("[data-seconds]").forEach(btn => btn.onclick = () => {
      dialog.close();
      apply("mute", Number(btn.dataset.seconds)).catch(e => this._showToast(e.message));
    });
  }

  _updateMuteBtn(isMuted) {
    const btn = this.shadowRoot.getElementById("mute-contact-btn");
    if (!btn) return;
    btn.classList.toggle("muted-active", isMuted);
    btn.title = isMuted ? this._t("unmute_chat") : this._t("mute_chat");
  }

  async _callNumber(number) {
    const btn = this.shadowRoot.getElementById("call-contact-btn");
    if (this._calling) {
      // Уже звоним — кнопка работает как "положить трубку"
      try {
        await this._api("hangup", "POST");
      } catch (_) {}
      return;
    }

    this._calling = true;
    btn?.classList.add("calling-active");
    if (btn) btn.title = this._t("hangup");
    this._showToast(this._t("calling", number));
    try {
      await this._api(`call/${encodeURIComponent(number)}`, "POST");
    } catch (e) {
      this._showToast(this._t("call_error") + ": " + e.message);
      this._calling = false;
      btn?.classList.remove("calling-active");
      if (btn) btn.title = this._t("call_number");
    }
  }

  _onCallEnded(data) {
    this._calling = false;
    const btn = this.shadowRoot.getElementById("call-contact-btn");
    btn?.classList.remove("calling-active");
    if (btn) btn.title = this._t("call_number");

    const reasonMap = {
      answered: this._t("call_answered"),
      not_answered: this._t("call_not_answered"),
      declined: this._t("call_declined"),
      error: this._t("call_failed"),
    };
    const text = reasonMap[data.reason] || data.reason;
    this._showToast(`${data.number}: ${text}`);

    const dd = this.shadowRoot.getElementById("call-history-dropdown");
    if (dd?.classList.contains("open")) {
      this._api("call_history").then((h) => {
        this._callHistory = h;
        this._renderCallHistory();
      }).catch(() => {});
    }
  }

  async _pollNow() {
    try {
      await this._api("poll_now", "POST");
      await new Promise((r) => setTimeout(r, 1500));
      await this._requestSync(true);
    } catch (e) {
      this._error = e.message;
      this._renderMessages();
    }
  }

  _dateLocale() {
    // Явный выбор в нашем UI → язык HA → fallback ru
    try {
      const explicit = localStorage.getItem("sms_gammu_lang");
      const lang = explicit || this._hass?.language || "ru";
      return lang.startsWith("en") ? "en-GB" : "ru-RU";
    } catch { return "ru-RU"; }
  }

  _formatShort(str) {
    if (!str) return "";
    try {
      const loc = this._dateLocale();
      const d = new Date(str);
      const now = new Date();
      if (now - d < 86400000)
        return d.toLocaleTimeString(loc, { hour: "2-digit", minute: "2-digit" });
      if (now - d < 604800000)
        return d.toLocaleDateString(loc, { weekday: "short" });
      return d.toLocaleDateString(loc, { day: "2-digit", month: "short" });
    } catch { return str; }
  }

  _fmtDateLabel(str) {
    if (!str) return "";
    try {
      const loc = this._dateLocale();
      const d   = new Date(str);
      const now = new Date();
      const today     = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const yesterday = new Date(today - 86400000);
      const msgDay    = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      if (msgDay.getTime() === today.getTime())     return this._t("today");
      if (msgDay.getTime() === yesterday.getTime()) return this._t("yesterday");
      return d.toLocaleDateString(loc, { day: "2-digit", month: "long", year: "numeric" });
    } catch { return str; }
  }

  _formatFull(str) {
    if (!str) return "";
    try {
      const loc = this._dateLocale();
      return new Date(str).toLocaleString(loc, {
        day: "2-digit", month: "short", year: "numeric",
        hour: "2-digit", minute: "2-digit",
      });
    } catch { return str; }
  }

  _avatar(number) {
    const s = (number || "?").trim();
    const digits = s.replace(/\D/g, "");
    if (digits.length > 0) {
      // Номер телефона — последние 2 цифры
      return digits.slice(-2);
    }
    // Текстовое имя — первые 2 буквы в верхнем регистре
    const letters = s.replace(/[^a-zA-Zа-яёА-ЯЁ]/g, "");
    return letters.slice(0, 2).toUpperCase() || s.slice(0, 2).toUpperCase() || "?";
  }

  async _ensureBrandCatalog() {
    if (this._fullBrands) return this._brandCatalog;
    if (this._brandCatalogPromise) return this._brandCatalogPromise;
    this._brandCatalogPromise = (async () => {
      try {
        const data = await this._api("brand_catalog");
        if (!Array.isArray(data.logos)) throw new Error("Invalid Trace Logo's catalog");
        this._fullBrands = true;
        this._brandCatalog = data.logos.filter((logo) =>
          logo && !logo.comingSoon && (logo.svgUrl || logo.pngUrl)
        );
      } catch (_) {
        this._brandCatalog = [];
      } finally {
        this._brandCatalogPromise = null;
      }
      return this._brandCatalog;
    })();
    return this._brandCatalogPromise;
  }

  async _prepareBrandDisplay() {
    if (!this._status) return;
    if (!this._status.use_brand_logos) {
      this._brandReady = true;
      return;
    }
    if (!this._contactsLoaded) return;
    this._brandReady = true;
    if (this._fullBrands) return;
    const contacts = this._contacts.filter(c => !c.brand_icon_data);
    const names = contacts.filter(c=>this._isAlphaTag(c.number)).map(c=>c.contact_name||c.number);
    const urls = contacts.map(c=>c.brand_logo_url||this._brandAssignments[c.number]).filter(Boolean);
    const key = JSON.stringify([names,urls]);
    if (this._brandQuery === key) return;
    this._brandQuery = key;
    const logos = [];
    for(let i=0;i<Math.max(names.length,urls.length);i+=500) {
      const match = await this._api("brand_match","POST",{names:names.slice(i,i+500),urls:urls.slice(i,i+500)})
        .catch(()=>null);
      if(this._brandQuery!==key || this._fullBrands) return;
      if(!match) { this._brandQuery=null; return; }
      logos.push(...match.logos);
    }
    this._brandCatalog = logos;
    this._renderContacts();
    this._renderMessages();
  }

  _brandLogoFor(contact) {
    if (!this._status?.use_brand_logos || !contact) return "";
    const value = String(contact.contact_name || contact.number || "").trim().toLowerCase();
    const alpha = this._isAlphaTag(contact.number);
    const manualBrand = this._folderOptions.brands_manual.includes(contact.number)
      && !this._folderOptions.brands_excluded.includes(contact.number);
    if (!value || (!alpha && !manualBrand)) return "";
    const custom = String(contact.brand_icon_data || "").trim();
    if (custom) return custom;
    const override = String(contact.brand_logo_url || "").trim();
    if (override) {
      const selected = (this._brandCatalog || []).find((logo) => this._brandSourceUrl(logo) === override);
      return selected?.localUrl || (this._brandCatalog ? override : "");
    }
    // Numbered senders use explicit choices only, never name-based matching.
    if (!alpha) return "";
    const cached = String(this._brandAssignments[contact.number] || "").trim();
    if (cached) {
      const cachedLogo = (this._brandCatalog || []).find((logo) => this._brandSourceUrl(logo) === cached);
      return cachedLogo?.localUrl || (this._brandCatalog ? cached : "");
    }
    if (!this._brandCatalog?.length) return "";
    const normalized = this._normalizeBrandText(value);
    const found = this._brandCatalog.find((logo) => {
      const haystack = this._normalizeBrandText(
        `${logo.name || ""} ${logo.name_en || ""} ${logo.tags || ""}`
      );
      const tokens = haystack.split(/\s+/).filter(Boolean);
      return Boolean(normalized && (
        haystack === normalized || haystack.includes(normalized) ||
        normalized.split(/\s+/).some((inputToken) =>
          inputToken.length >= 2 && tokens.includes(inputToken)
        )
      ));
    });
    const source = found?.localUrl || found?.pngUrl || found?.svgUrl || "";
    if (source && !found.localUrl) {
      this._brandAssignments[contact.number] = this._brandSourceUrl(found);
      try { localStorage.setItem("sms_gammu_brand_assignments", JSON.stringify(this._brandAssignments)); } catch (_) {}
    }
    return source;
  }

  _brandSourceUrl(logo) {
    return String(logo?.svgUrl || logo?.pngUrl || "");
  }

  _brandCandidates(query, limit = 36) {
    const needle = this._normalizeBrandText(query);
    if (!needle || !this._brandCatalog?.length) return [];
    const inputTokens = needle.split(/\s+/).filter((token) => token.length >= 2);
    return this._brandCatalog
      .map((logo, index) => {
        const primary = this._normalizeBrandText(logo.name || logo.name_en || "");
        const haystack = this._normalizeBrandText(
          `${logo.name || ""} ${logo.name_en || ""} ${logo.tags || ""}`
        );
        const tokens = haystack.split(/\s+/).filter(Boolean);
        let score = 0;
        if (primary === needle) score = 1000;
        else if (primary.startsWith(needle)) score = 800;
        else if (tokens.includes(needle)) score = 700;
        else if (haystack.includes(needle)) score = 500;
        else if (inputTokens.some((token) => tokens.includes(token))) score = 300;
        else if (inputTokens.some((token) => haystack.includes(token))) score = 100;
        return { logo, index, score };
      })
      .filter((item) => item.score > 0 && this._brandSourceUrl(item.logo))
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, limit)
      .map((item) => item.logo);
  }

  _normalizeBrandText(value) {
    return String(value || "")
      .toLowerCase()
      // Адресные суффиксы мешают сопоставлению «VK.RU» с «VK».
      .replace(/\.(?:ru|рф|com|net|org|io|su|me|tv|online)\b/gi, " ")
      .replace(/\b(?:ru|рф|com|net|org|io|su|me|tv|online)\b/gi, " ")
      .replace(/[«»"'’.,()\[\]{}_/\\-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  _brandAvatarFor(contact, className = "avatar") {
    const logo = this._brandLogoFor(contact);
    const src = this._brandAssetSrc(logo);
    if (logo && !src) this._ensureBrandAsset(logo);
    return src ? `<div class="${className} brand-avatar"><img loading="lazy" decoding="async" src="${this._esc(src)}" alt="" /></div>` : "";
  }

  _brandAssetSrc(logo) {
    return logo ? this._brandAssets[logo] || (logo.startsWith("/") || logo.startsWith("data:") ? logo : "") : "";
  }

  async _ensureBrandAsset(logo) {
    if (!logo || this._brandAssets[logo]) return this._brandAssets[logo] || "";
    if (this._brandAssetPromises.has(logo)) return this._brandAssetPromises.get(logo);
    const promise = (async () => {
      try {
        const response = await this._api(`brand_asset?url=${encodeURIComponent(logo)}`);
        if (!response?.url) throw new Error("brand asset URL missing");
        this._brandAssets[logo] = response.url;
        this._renderContacts();
        this._renderMessages();
        if (!this._brandPickerContact && this.shadowRoot.getElementById("contact-modal-overlay")?.classList.contains("open")) {
          this._renderContactProfile();
        }
        return response.url;
      } catch (_) {
        return "";
      } finally {
        this._brandAssetPromises.delete(logo);
      }
    })();
    this._brandAssetPromises.set(logo, promise);
    return promise;
  }

  _chatAvatarMarkup(contact) {
    if (this._avatarFor(contact)) return this._contactAvatar(contact, "avatar");
    const brand = this._brandAvatarFor(contact);
    if (brand) return brand;
    return `<div class="avatar ${this._isAlphaTag(contact.number) ? 'alpha' : ''}">${this._esc(contact.contact_name ? contact.contact_name.slice(0,1).toUpperCase() : this._avatar(contact.number))}</div>`;
  }

  _isAlphaTag(number) {
    return number && !/^[+\d\s\-()]+$/.test(number.trim());
  }

  _esc(s) {
    return String(s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  _filteredContacts(folderId = this._activeFolderId, search = this._search) {
    let contacts = this._contacts.filter(c => Boolean(c.is_archived) === (folderId === "archive"));
    if (folderId === "brands") {
      contacts = contacts.filter((contact) => this._isInBrandsFolder(contact));
    } else if (folderId === "people") {
      contacts = contacts.filter((contact) => this._isInPeopleFolder(contact));
    } else if (folderId !== "all" && folderId !== "archive") {
      const folder = this._chatFolders.find((item) => item.id === folderId);
      const numbers = new Set(folder?.numbers || []);
      contacts = contacts.filter((c) => numbers.has(c.number) || matchesRule(folder?.rule, c));
    }
    if (!search.trim()) return contacts;
    const q = search.toLowerCase();
    return contacts.filter(
      (c) =>
        c.number.toLowerCase().includes(q) ||
        (c.contact_name || "").toLowerCase().includes(q) ||
        (c.last_text || "").toLowerCase().includes(q)
    );
  }

  _isBrandChat(contact) {
    return this._isAlphaTag(contact.number) && Boolean(contact.brand_logo_url || contact.brand_icon_data || this._brandLogoFor(contact));
  }

  _isInBrandsFolder(contact) {
    const manual = new Set(this._folderOptions.brands_manual || []);
    const excluded = new Set(this._folderOptions.brands_excluded || []);
    return !excluded.has(contact?.number) && (manual.has(contact?.number) || this._isBrandChat(contact));
  }

  _isInPeopleFolder(contact) {
    const manual = new Set(this._folderOptions.people_manual || []);
    const excluded = new Set(this._folderOptions.people_excluded || []);
    return !excluded.has(contact?.number) && (manual.has(contact?.number) || !this._isInBrandsFolder(contact));
  }

  _updateMenuBtn() {
    const btn = this.shadowRoot.getElementById("menu-btn");
    if (!btn) return;
    if (this._narrow) {
      btn.classList.add("visible");
    } else {
      btn.classList.remove("visible");
    }
  }

  _openNewChat() {
    const overlay = this.shadowRoot.getElementById("new-chat-overlay");
    const numInput = this.shadowRoot.getElementById("new-chat-number");
    const txtInput = this.shadowRoot.getElementById("new-chat-text");
    const sendBtn  = this.shadowRoot.getElementById("new-chat-send");
    const titleEl  = this.shadowRoot.getElementById("new-chat-title");
    const cancelEl = this.shadowRoot.getElementById("new-chat-cancel");
    if (!overlay) return;
    if (titleEl) titleEl.textContent = this._t("new_conversation");
    if (cancelEl) cancelEl.textContent = this._t("cancel");
    if (sendBtn) sendBtn.textContent = this._t("send");
    numInput.value = "";
    numInput.placeholder = this._t("number_placeholder");
    txtInput.value = "";
    txtInput.placeholder = this._t("message_placeholder");
    sendBtn.disabled = true;
    overlay.classList.add("open");
    setTimeout(() => numInput.focus(), 50);
  }

  _closeNewChat() {
    this.shadowRoot.getElementById("new-chat-overlay")?.classList.remove("open");
  }

  async _openCallHistory() {
    const dd = this.shadowRoot.getElementById("call-history-dropdown");
    if (!dd) return;
    const isOpen = dd.classList.contains("open");
    if (isOpen) {
      dd.classList.remove("open");
      return;
    }

    const titleEl = this.shadowRoot.getElementById("ch-title");
    const clearBtn = this.shadowRoot.getElementById("ch-clear-btn");
    const numInput = this.shadowRoot.getElementById("ch-new-number");
    if (titleEl) titleEl.textContent = this._t("call_history");
    if (clearBtn) clearBtn.textContent = this._t("clear");
    if (numInput) numInput.placeholder = this._t("number_placeholder");

    dd.classList.add("open");
    numInput.value = "";
    this.shadowRoot.getElementById("ch-call-btn").disabled = true;

    try {
      this._callHistory = await this._api("call_history");
    } catch (_) {
      this._callHistory = [];
    }
    this._renderCallHistory();
    setTimeout(() => numInput.focus(), 50);
  }

  _closeCallHistory() {
    this.shadowRoot.getElementById("call-history-dropdown")?.classList.remove("open");
  }

  _renderCallHistory() {
    const list = this.shadowRoot.getElementById("ch-list");
    if (!list) return;

    const items = this._callHistory || [];
    if (!items.length) {
      list.innerHTML = `<div class="ch-empty">${this._t("no_calls")}</div>`;
      return;
    }

    const reasonIcon = { ringing:"☎", incoming:"↙", missed:"↙", answered: "✓", not_answered: "—", declined: "✕", error: "!" };

    list.innerHTML = items.map((c) => `
      <div class="ch-item" data-number="${this._esc(c.number)}">
        <div class="ch-icon ${c.reason}">${reasonIcon[c.reason] || "?"}</div>
        <div class="ch-info">
          <div class="ch-number">${this._esc(c.contact_name || c.number || this._t("anonymous"))}</div>
          <div class="ch-meta">${this._t("call_reason_" + c.reason)} · ${this._formatShort(c.called_at)}</div>
        </div>
        <button class="ch-del-btn" data-id="${c.id}" title="${this._t("delete_msg")}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"/>
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
          </svg>
        </button>
      </div>
    `).join("");

    list.querySelectorAll(".ch-item").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest(".ch-del-btn")) return;
        const number = el.dataset.number;
        if (!number || !this._status?.call_enabled) return;
        this._closeCallHistory();
        this._callNumber(number);
      });
    });
    list.querySelectorAll(".ch-del-btn").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const id = parseInt(btn.dataset.id);
        try {
          await this._api(`delete_call/${id}`, "POST");
          this._callHistory = this._callHistory.filter((c) => c.id !== id);
          this._renderCallHistory();
        } catch (_) {}
      });
    });
  }

  _setPreviewMode(mode) {
    if (mode === this._previewMode) return;
    this._previewMode = mode;
    this._linkPreviews = new Map();
    const area = this.shadowRoot.getElementById("messages-area");
    if (!area) return;
    const atBottom = area.scrollHeight - area.clientHeight - area.scrollTop < 24;
    area.querySelectorAll(".link-preview").forEach(el => el.remove());
    this._attachPreviews(area);
    if (atBottom) area.scrollTop = area.scrollHeight;
  }

  _drainPreviews() {
    for (const button of this._visiblePreviews) {
      if (this._previewPending.size >= 2 || this._previewMode !== "auto") break;
      this._visiblePreviews.delete(button);
      if (button.isConnected && !button.disabled) this._loadLinkPreview(button, true);
    }
  }

  _attachPreviews(area) {
    this._previewObserver?.disconnect();
    this._visiblePreviews.clear();
    if (this._previewMode === "off") return;
    if (this._previewMode === "auto") {
      this._previewObserver = new IntersectionObserver((entries, observer) => {
        if (observer !== this._previewObserver) return;
        for (const entry of entries) {
          if (entry.isIntersecting) this._visiblePreviews.add(entry.target);
          else this._visiblePreviews.delete(entry.target);
        }
        this._drainPreviews();
      }, {root:area});
    }
    this._linkPreviews ??= new Map();
    for (const text of area.querySelectorAll(".msg-text:has(a.msg-link)")) {
      const links = new Set(Array.from(text.querySelectorAll("a.msg-link"), a => a.href));
      for (const href of links) {
        const url = new URL(href);
        if (url.port || !url.hostname.includes(".") || href.length > 2048) continue;
        const cached = this._linkPreviews.get(href);
        if (cached) {
          this._linkPreviews.delete(href);
          if (cached.preview || cached.retryAt > Date.now()) {
            this._linkPreviews.set(href, cached);
            if (!cached.preview) continue;
          }
        }
        const preview = document.createElement("button");
        preview.className = "link-preview";
        preview.dataset.href = href;
        preview.textContent = this._t("previewLink") + " · " + url.hostname;
        preview.title = this._t("previewHint");
        text.parentNode.insertBefore(preview, text.parentNode.querySelector(".msg-meta"));
        if (cached?.preview) this._renderLinkCard(preview, cached.preview);
        else if (this._previewMode === "auto") this._previewObserver.observe(preview);
      }
    }
  }

  _renderLinkCard(button, preview) {
    const link = document.createElement("a");
    link.className = "link-preview";
    link.href = button.dataset.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const host = document.createElement("small");
    host.textContent = preview.host;
    link.append(host);
    if (preview.image) {
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.onerror = () => {
        if (preview.title || preview.description) img.remove();
        else link.remove();
      };
      img.src = preview.image;
      link.append(img);
    }
    for (const [tag, value] of [["strong", preview.title], ["span", preview.description]]) {
      if (!value) continue;
      const line = document.createElement(tag);
      line.textContent = value;
      link.append(line);
    }
    button.replaceWith(link);
  }

  async _loadLinkPreview(button, automatic = false) {
    const url = button.dataset.href;
    const cache = this._linkPreviews;
    if (!cache || this._previewMode === "off" || this._previewPending.has(url)) return;
    this._previewPending.add(url);
    const area = this.shadowRoot.getElementById("messages-area");
    const buttons = () => Array.from(area.querySelectorAll("button.link-preview")).filter(b => b.dataset.href === url);
    for (const item of buttons()) {
      this._previewObserver?.unobserve(item);
      item.disabled = true;
      item.textContent = this._t("previewLoading");
    }
    try {
      const preview = await this._api("link_preview", "POST", {url, automatic}).catch(() => null);
      if (cache !== this._linkPreviews) return;
      // Keep recently viewed links in panel memory only, including temporary misses.
      if (cache.size >= 32) cache.delete(cache.keys().next().value);
      const available = preview?.title || preview?.description || preview?.image;
      cache.set(url, available ? {preview} : {retryAt: Date.now() + 10 * 60_000});
      const atBottom = area.scrollHeight - area.clientHeight - area.scrollTop < 24;
      for (const item of buttons()) {
        if (available) this._renderLinkCard(item, preview);
        else item.remove();
      }
      if (atBottom) area.scrollTop = area.scrollHeight;
    } finally {
      this._previewPending.delete(url);
      this._drainPreviews();
    }
  }

  _messageTools(mode, id) {
    const bar = this.shadowRoot.getElementById("message-tools");
    clearTimeout(this._searchDelay);
    this._historyMatches = null;
    this._selectedIds = mode === "select" ? new Set([id]) : null;
    this._matchId = null;
    bar.hidden = !mode;
    bar.replaceChildren();
    this.shadowRoot.querySelectorAll(".sms-marked").forEach(el => el.classList.remove("sms-marked"));
    if (!mode) return;
    const icon = (action, name, key) => `<button class="icon-btn" data-tool="${action}" title="${this._t(key)}"><ha-icon icon="mdi:${name}"></ha-icon></button>`;
    bar.innerHTML = icon("close", "close", "cancel") + (this._selectedIds
      ? `<output></output><button class="tool-all"></button>${icon("forward","share","forward")}${icon("delete", "delete-outline", "removeSelected")}`
      : `<input type="search" placeholder="${this._t("findChat")}"><output></output>${icon("prev","chevron-up","prevMatch")}${icon("next","chevron-down","nextMatch")}`);
    bar.querySelector('[data-tool="close"]').onclick = () => this._messageTools();
    bar.onkeydown = e => {
      if (e.key === "Escape") this._messageTools();
      if (e.key === "Enter" && e.target.matches("input")) this._syncMessageTools(e.shiftKey ? -1 : 1);
    };
    if (this._selectedIds) {
      bar.querySelector(".tool-all").onclick = () => {
        const rows = this._messageView.rows;
        this._selectedIds = new Set(rows.length === this._selectedIds.size ? [] : rows.map(r => r.id));
        this._syncMessageTools();
      };
      bar.querySelector('[data-tool="forward"]').onclick=()=>library(this,"forward",this._activeNumber,[...this._selectedIds]).catch(e=>this._showToast(e.message));
      bar.querySelector('[data-tool="delete"]').onclick = async e => {
        const ids = [...this._selectedIds], number = this._activeNumber;
        if (!ids.length || !confirm(`${this._t("removeSelected")} (${ids.length})?`)) return;
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          await this._api("delete_selected", "POST", {number, ids});
          if (this._activeNumber === number) {
            this._messageTools();
            const removed = new Set(ids);
            this._messages = this._messages.filter(m => !removed.has(m.id));
            this._renderMessages();
          }
          await this._refreshContacts();
        } catch (error) {
          btn.disabled = false;
          this._showToast(error.message);
        }
      };
    } else {
      const field = bar.querySelector("input");
      field.oninput = () => { this._matchId = null; this._syncMessageTools(0); };
      bar.querySelector('[data-tool="prev"]').onclick = () => this._syncMessageTools(-1);
      bar.querySelector('[data-tool="next"]').onclick = () => this._syncMessageTools(1);
      field.focus();
    }
    this._syncMessageTools();
  }

  _syncMessageTools(step) {
    const bar = this.shadowRoot.getElementById("message-tools");
    if (bar.hidden) return;
    const rows = [...this.shadowRoot.querySelectorAll("#messages-area .msg-bubble")];
    const out = bar.querySelector("output");
    if (this._selectedIds) {
      rows.forEach(r => r.classList.toggle("sms-marked", this._selectedIds.has(Number(r.dataset.id))));
      out.textContent = this._selectedIds.size;
      bar.querySelector(".tool-all").textContent = this._t(this._messageView.rows.length === this._selectedIds.size ? "clearSelection" : "selectAllMsg");
      bar.querySelector('[data-tool="forward"]').disabled=!this._selectedIds.size;
      bar.querySelector('[data-tool="delete"]').disabled = !this._selectedIds.size;
      return;
    }
    const query = bar.querySelector("input").value.trim().toLowerCase();
    const view = this._messageView;
    if (!view) return;
    if (this._historyMatches?.query !== query || this._historyMatches.view !== view) {
      clearTimeout(this._searchDelay);
      const search = this._historyMatches = {query, view, ids: []};
      if (query && view.rows.length > 96 && !view.starred) {
        search.pending = true;
        this._searchDelay = setTimeout(async () => {
          try {
            const ids = await this._api("history_search", "POST", {number:view.number, query});
            if (search !== this._historyMatches || view !== this._messageView) return;
            search.pending = false;
            search.ids = ids;
            this._syncMessageTools(step);
          } catch (error) {
            if (search === this._historyMatches) out.textContent = "!";
          }
        }, 180);
      } else if (query) {
        search.ids = view.rows.filter(r => r.text.toLowerCase().includes(query)).map(r => r.id);
      }
    }
    const {pending, ids} = this._historyMatches;
    if (pending) { out.textContent = "…"; return; }
    const n = ids.length;
    const old = ids.indexOf(this._matchId);
    const index = old < 0 ? n - 1 : (old + (step ?? 0) + n) % n;
    this._matchId = ids[index];
    rows.forEach(r => r.classList.toggle("sms-marked", Number(r.dataset.id) === this._matchId));
    out.textContent = query ? `${index + 1}/${n}` : "";
    if (step !== undefined && n) this._jumpToMessage(this._matchId);
  }

  _openSchedule(fresh) {
    const field = this.shadowRoot.getElementById(fresh ? "new-chat-text" : "send-input");
    const number = fresh ? this.shadowRoot.getElementById("new-chat-number").value.trim() : this._activeNumber;
    const text = field.value.trim();
    const ready = text && text.length <= 4096 && /^\+?[0-9]+$/.test(number);
    const dialog = this._toolDialog(this._t("queueTitle"), `
      <p>${this._t("scheduleHint")}</p>
      ${ready ? `<form><strong>${this._esc(number)}</strong><p>${this._esc(text)}</p>
      <label>${this._t("queueDate")}<input type="datetime-local" required></label>
      <button class="tool-all">${this._t("scheduleSms")}</button></form>` : ""}
      <output></output><section></section>`);
    const output = dialog.querySelector("output");
    const section = dialog.querySelector("section");
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      const jobs = await this._api("scheduled");
      if (current !== revision || !dialog.open) return;
      section.innerHTML = jobs.map(job => `<article>
        <strong>${this._esc(job.number)}</strong> · ${new Date(job.due * 1000).toLocaleString()}
        <p>${this._esc(job.text)}</p>${this._t("queue_" + job.state)}
        ${job.attempts && job.state==="pending" ? this._t("queuedOffline") : ""}
        ${["failed","unknown","missed","restored"].includes(job.state)?`<button class="tool-all" data-retry data-job="${job.id}">${this._t("retrySms")}</button>`:""}
        ${job.state === "sending" ? "" : `<button class="tool-all" data-job="${job.id}">${this._t(job.state === "pending" ? "queueCancel" : "queueClear")}</button>`}
      </article>`).join("") || this._t("queueEmpty");
    };
    const fail = err => { output.textContent = err.message; };
    dialog.refreshQueue = () => refresh().catch(fail);
    dialog.refreshQueue();
    section.onclick = e => {
      const btn = e.target.closest("[data-job]");
      if (!btn || !confirm(btn.hasAttribute("data-retry") ? this._t("retryConfirm") : btn.textContent + "?")) return;
      btn.disabled = true;
      this._api(btn.hasAttribute("data-retry")?"retry_sms":"cancel_scheduled", "POST", {id: Number(btn.dataset.job)}).catch(fail).then(dialog.refreshQueue);
    };
    if (!ready) {
      if (text) output.textContent = this._t("queueInvalid");
      return;
    }
    const form = dialog.querySelector("form");
    const date = form.querySelector("input");
    const later = new Date(Date.now() + 3600000);
    date.value = new Date(later.getTime() - later.getTimezoneOffset() * 60000).toISOString().slice(0,16);
    form.onsubmit = async e => {
      e.preventDefault();
      const when = new Date(date.value);
      if (!(when > new Date()) || when - Date.now() > 366 * 86400000) {
        output.textContent = this._t("queueInvalid");
        return;
      }
      const btn = form.querySelector("button");
      if (btn.disabled || !confirm(`${this._t("scheduleSms")} · ${number} · ${when.toLocaleString()}?`)) return;
      btn.disabled = true;
      try {
        await this._api("schedule", "POST", {number, text, due: Math.floor(when.getTime()/1000)});
        if ((fresh || number === this._activeNumber) && field.value.trim() === text) {
          field.value = "";
          field.dispatchEvent(new Event("input"));
          if (fresh) this._closeNewChat();
        }
        form.remove();
        output.textContent = this._t("queueSaved");
        dialog.refreshQueue();
      } catch (err) {
        btn.disabled = false;
        fail(err);
      }
    };
  }

  async _sendSms() {
    const number = this._activeNumber;
    const text = this._sendText.trim();
    if (!number || !text || this._sending) return;

    this._sending = true;
    const btn = this.shadowRoot.getElementById("send-btn");
    const ta  = this.shadowRoot.getElementById("send-input");
    const counter = this.shadowRoot.getElementById("char-counter");
    if (btn) { btn.disabled = true; btn.style.opacity = "0.5"; }

    // Оптимистично очищаем поле сразу — не ждём ответа сервера
    const savedText = text;
    this._sendText = "";
    if (ta) { ta.value = ""; ta.style.height = "auto"; }
    if (counter) counter.style.display = "none";

    try {
      const res = await this._api("send", "POST", { number, text: savedText });
      if (res.queued || res.unknown) {
        this._showToast(this._t(res.queued ? "queuedOffline" : "queue_unknown"));
        this._saveDraft(number, "");
        return;
      }
      if (res.ok) {
        // Удаляем черновик — сообщение отправлено
        this._saveDraft(number, "");
        // Перезагружаем историю и контакты
        const messages = await this._api(`messages/${encodeURIComponent(number)}`);
        if (number !== this._activeNumber) {
          await this._refreshContacts();
          return;
        }
        this._messages = messages;
        this._renderMessages();
        await this._refreshContacts();
        // Финальная очистка поля
        const taFresh = this.shadowRoot.getElementById("send-input");
        const counterFresh = this.shadowRoot.getElementById("char-counter");
        if (taFresh) { taFresh.value = ""; taFresh.style.height = "auto"; }
        if (counterFresh) counterFresh.style.display = "none";
      } else {
        // Возвращаем текст обратно если не отправился
        this._sendText = savedText;
        if (ta) { ta.value = savedText; }
        this._showToast(this._t("send_error"));
      }
    } catch (e) {
      // Возвращаем текст если сеть упала
      this._sendText = savedText;
      if (ta) { ta.value = savedText; }
      this._showToast(this._t("send_error") + ": " + e.message);
    } finally {
      this._sending = false;
      if (btn) { btn.disabled = !this._sendText.trim(); btn.style.opacity = ""; }
    }
  }

  _restoreDraftUI() {
    // Восстанавливает черновик в поле ввода для текущего активного чата.
    // Вызывается из _renderMessages после того как send-bar уже отображён.
    const number = this._activeNumber;
    if (!number) return;
    const draft = this._drafts[number] || "";
    const ta = this.shadowRoot.getElementById("send-input");
    const sendBtn = this.shadowRoot.getElementById("send-btn");
    const counter = this.shadowRoot.getElementById("char-counter");
    if (ta && ta.value !== draft) {
      ta.value = draft;
      ta.style.height = "auto";
      if (draft) ta.style.height = Math.min(ta.scrollHeight, 120) + "px";
    }
    if (sendBtn) sendBtn.disabled = !draft.trim();
    if (counter) {
      if (!draft) {
        counter.style.display = "none";
      } else {
        const hasCyrillic = /[а-яёА-ЯЁ]/.test(draft);
        const singleSize = hasCyrillic ? 70 : 160;
        const partSize = hasCyrillic ? 67 : 153;
        const isMulti = draft.length > singleSize;
        const parts = isMulti ? Math.ceil(draft.length / partSize) : 1;
        const limit = isMulti ? parts * partSize : singleSize;
        const left = limit - draft.length;
        counter.style.display = "";
        counter.textContent = isMulti ? `${draft.length} / ${limit} · ${parts} SMS` : `${left}`;
        counter.className = "char-counter" + (left < 10 ? " over" : left < 30 ? " warn" : "");
      }
    }
  }

  _saveDraft(number, text) {
    if (text) {
      this._drafts[number] = text;
    } else {
      delete this._drafts[number];
    }
    try { localStorage.setItem("sms_gammu_drafts", JSON.stringify(this._drafts)); } catch {}
  }

  async _refreshContacts() {
    try {
      this._contacts = await this._api("contacts");
      if (this._status?.use_brand_logos) void this._prepareBrandDisplay();
      this._renderContacts();
      this._updateBadge();
    } catch (_) {}
  }

  _openPbSheet(number, name, isMuted) {
    if (!this._pbDialog) return;
    this._pbSheetNumber = number;
    this._pbDialog.querySelector("#pb-d-name").textContent = name;
    this._pbDialog.querySelector("#pb-d-num").textContent = number;
    this._pbDialog.querySelector("#pb-d-open-lbl").textContent = this._t("open_chat");
    this._pbDialog.querySelector("#pb-d-call-lbl").textContent = this._t("call_number");
    this._pbDialog.querySelector("#pb-d-mute-lbl").textContent = isMuted ? this._t("unmute_chat") : this._t("mute_chat");
    this._pbDialog.querySelector("#pb-d-edit-lbl").textContent = this._t("edit");
    this._pbDialog.querySelector("#pb-d-delete-lbl").textContent = this._t("delete_msg");
    this._pbDialog.showModal();
    // Убираем автофокус с первой кнопки — иначе браузер рисует outline
    this._pbDialog.querySelector(".pb-d-btn").blur();
  }

  _closePbSheet() {
    this._pbDialog?.close();
    this._pbSheetNumber = null;
  }

  _initPbSheet() {
    const dialog = document.createElement("dialog");
    dialog.id = "pb-dialog";
    // Позиционируем через margin:auto auto 0 — прижимаем к низу экрана
    dialog.style.cssText = [
      "border:none; padding:0; background:transparent;",
      "width:100%; max-width:480px;",
      "margin: auto auto 0 auto;",   // bottom sheet — прижат к низу
      "max-height: min(90dvh, calc(100dvh - var(--safe-area-inset-top, env(safe-area-inset-top, 0px)))); overflow-y:auto;",
    ].join(" ");

    const style = document.createElement("style");
    style.textContent = [
      "dialog#pb-dialog, dialog#pb-dialog * { outline:none; }",
      "dialog#pb-dialog::backdrop { background: rgba(0,0,0,.55); }",
      ".pb-d-sheet {",
      "  background: var(--card-background-color, #fff);",
      "  border-radius: 18px 18px 0 0;",
      "  padding-bottom: max(var(--safe-area-inset-bottom,0px), env(safe-area-inset-bottom,0px), 16px);",
      "  font-family: var(--paper-font-body1_-_font-family, Roboto, sans-serif);",
      "}",
      ".pb-d-handle {",
      "  width:36px; height:4px; border-radius:2px;",
      "  background: var(--divider-color, #ddd);",
      "  margin: 12px auto 6px;",
      "}",
      ".pb-d-header {",
      "  padding: 6px 20px 14px; overflow-wrap:anywhere;",
      "  border-bottom: 1px solid var(--divider-color, #eee);",
      "}",
      ".pb-d-name { font-size:16px; font-weight:600; color: var(--primary-text-color, #111); }",
      ".pb-d-num  { font-size:13px; color: var(--secondary-text-color, #666); margin-top:2px; }",
      ".pb-d-btn {",
      "  display:flex; align-items:center; gap:12px;",
      "  width:100%; min-height:44px; padding:10px 18px;",
      "  border:none; background:none; cursor:pointer;",
      "  font-size:14px; color: var(--primary-text-color, #111);",
      "  font-family:inherit; text-align:left;",
      "  transition: background .15s;",
      "}",
      ".pb-d-btn:is(:hover,:focus-visible,:active) { background: color-mix(in srgb,var(--primary-color) 12%,transparent); }",
      ".pb-d-btn.danger { color: var(--error-color, #e53935); }",
    ].join(" ");

    const svgPhone = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';
    const svgChat = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
    const svgMute = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
    const svgEdit = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';
    const svgDel  = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>';

    dialog.innerHTML =
      '<div class="pb-d-sheet">' +
        '<div class="pb-d-handle"></div>' +
        '<div class="pb-d-header">' +
          '<div class="pb-d-name" id="pb-d-name"></div>' +
          '<div class="pb-d-num" id="pb-d-num"></div>' +
        '</div>' +
        '<button class="pb-d-btn" id="pb-d-open">' + svgChat + '<span id="pb-d-open-lbl"></span></button>' +
        '<button class="pb-d-btn" id="pb-d-call">' + svgPhone + '<span id="pb-d-call-lbl"></span></button>' +
        '<button class="pb-d-btn" id="pb-d-mute">' + svgMute + '<span id="pb-d-mute-lbl"></span></button>' +
        '<button class="pb-d-btn" id="pb-d-edit">' + svgEdit + '<span id="pb-d-edit-lbl"></span></button>' +
        '<button class="pb-d-btn danger" id="pb-d-delete">' + svgDel + '<span id="pb-d-delete-lbl"></span></button>' +
      '</div>';

    this.shadowRoot.append(style, dialog);

    dialog.addEventListener("click", (e) => {
      const rect = dialog.querySelector(".pb-d-sheet").getBoundingClientRect();
      if (e.clientY < rect.top) dialog.close();
    });
    dialog.querySelector("#pb-d-open").addEventListener("click", () => {
      const n = this._pbSheetNumber; dialog.close();
      this._activeTab = "chats";
      this.shadowRoot.getElementById("phonebook-btn").style.color = "";
      this._switchTab(); this._selectContact(n);
    });
    dialog.querySelector("#pb-d-call").addEventListener("click", () => {
      const number = this._pbSheetNumber;
      this._closePbSheet();
      this._callNumber(number);
    });
    dialog.querySelector("#pb-d-mute").addEventListener("click", () => {
      const n = this._pbSheetNumber; dialog.close(); this._toggleMute(n);
    });
    dialog.querySelector("#pb-d-edit").addEventListener("click", () => {
      const n = this._pbSheetNumber; dialog.close();
      const c = this._phonebook.find((x) => x.number === n);
      this._openContactEditor(c);
    });
    dialog.querySelector("#pb-d-delete").addEventListener("click", () => {
      const n = this._pbSheetNumber; dialog.close(); this._deleteContactFromBook(n);
    });

    this._pbDialog = dialog;


  }

  async _copyToClipboard(text) {
    // Современный API — работает только на HTTPS / localhost
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {
        // падаем дальше на fallback
      }
    }

    // Fallback для http:// — execCommand('copy')
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.top = "0";
      textarea.style.left = "0";
      textarea.style.width = "1px";
      textarea.style.height = "1px";
      textarea.style.padding = "0";
      textarea.style.border = "none";
      textarea.style.outline = "none";
      textarea.style.boxShadow = "none";
      textarea.style.background = "transparent";
      textarea.style.opacity = "0";
      this.shadowRoot.appendChild(textarea);
      textarea.focus();
      textarea.select();
      textarea.setSelectionRange(0, textarea.value.length);
      const ok = document.execCommand("copy");
      this.shadowRoot.removeChild(textarea);
      return ok;
    } catch (_) {
      return false;
    }
  }

  _showToast(msg, duration = 2500) {
    let toast = this.shadowRoot.getElementById("toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "toast";
      toast.style.cssText = "position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:#323232;color:#fff;padding:8px 18px;border-radius:20px;font-size:13px;z-index:9999;transition:opacity .3s;opacity:0;pointer-events:none;";
      this.shadowRoot.appendChild(toast);
    }
    toast.textContent = msg;
    toast.style.opacity = "1";
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => { toast.style.opacity = "0"; }, duration);
  }

  // ─── Tab switching ───

  _switchTab() {
    this._endChatSelection();
    const isStatus = this._activeTab === "status";
    const isPhonebook = this._activeTab === "phonebook";
    const isOverlay = isStatus || isPhonebook;
    const root         = this.shadowRoot.getElementById("root");
    const contactList  = this.shadowRoot.getElementById("contact-list");
    const messagesArea = this.shadowRoot.getElementById("messages-area");
    const statusMain   = this.shadowRoot.getElementById("status-main");
    const chatHeader   = this.shadowRoot.getElementById("chat-header");

    root.classList.toggle("auxiliary-tab", isOverlay);
    if (isOverlay) {
      if (contactList)  contactList.style.display = "none";
      if (messagesArea) messagesArea.style.display = "none";
      if (statusMain)   statusMain.style.display = "";
      const sendBarEl = this.shadowRoot.getElementById("send-bar");
      if (sendBarEl) sendBarEl.style.display = "none";
      // Показываем хедер с заголовком и кнопкой назад
      if (chatHeader)   chatHeader.style.display = "";
      const titleEl = this.shadowRoot.getElementById("chat-title");
      const subEl   = this.shadowRoot.getElementById("chat-subtitle");
      if (titleEl) titleEl.textContent = isStatus ? this._t("modem_status") : this._t("phonebook_title");
      if (subEl)   subEl.textContent = "";
      const delBtn = this.shadowRoot.getElementById("delete-contact-btn");
      if (delBtn) delBtn.style.display = "none";
      const callBtn = this.shadowRoot.getElementById("call-contact-btn");
      if (callBtn) callBtn.style.display = "none";
      const muteBtn = this.shadowRoot.getElementById("mute-contact-btn");
      this._messageTools();
      this.shadowRoot.getElementById("find-chat").hidden = true;
      if (muteBtn) muteBtn.style.display = "none";
      const profileAvatar = this.shadowRoot.getElementById("chat-profile-avatar");
      if (profileAvatar) profileAvatar.style.display = "none";
      const profileTrigger = this.shadowRoot.getElementById("chat-profile-trigger");
      if (profileTrigger) profileTrigger.style.pointerEvents = "none";
      // На мобилке показываем правую область
      root?.classList.add("chat-open");
      if (isStatus) {
        this._renderStatusPage();
      } else {
        this._loadPhonebook();
      }
    } else {
      if (contactList)  contactList.style.display = "";
      if (messagesArea) messagesArea.style.display = "";
      if (statusMain)   statusMain.style.display = "none";
      if (chatHeader)   chatHeader.style.display = "";
      const profileTrigger = this.shadowRoot.getElementById("chat-profile-trigger");
      if (profileTrigger) profileTrigger.style.pointerEvents = "";
      // Восстанавливаем заголовок чата
      this._renderMessages();
      if (!this._activeNumber) {
        root?.classList.remove("chat-open");
      }
    }
  }

  async _loadPhonebook() {
    const page = this.shadowRoot.getElementById("status-main");
    if (!page || this._activeTab !== "phonebook") return;
    page.innerHTML = `<div class="status-loading">${this._t("loading_phonebook")}</div>`;
    try {
      this._phonebook = await this._api("phonebook");
      this._phonebookLoaded = true;
    } catch (e) {
      this._phonebook = [];
      this._phonebookError = e.message;
    }
    this._renderPhonebook();
  }

  _renderPhonebook() {
    const page = this.shadowRoot.getElementById("status-main");
    if (!page || this._activeTab !== "phonebook") return;

    const all = this._phonebook || [];
    const q = (this._phonebookFilter || "").trim().toLowerCase();
    const items = q
      ? all.filter((c) =>
          (c.name || "").toLowerCase().includes(q) ||
          (c.number || "").toLowerCase().includes(q) ||
          (c.label || "").toLowerCase().includes(q) ||
          (c.email || "").toLowerCase().includes(q) ||
          (c.company || "").toLowerCase().includes(q)
        )
      : all;

    const rows = items.length
      ? items.map((c) => `
          <div class="pb-item" data-number="${this._esc(c.number)}">
            ${this._contactAvatar(c, "pb-avatar")}
            <div class="pb-info">
              <div class="pb-name">${this._esc(c.name)}</div>
              <div class="pb-meta">
                ${this._esc(c.number)}${c.label ? " · " + this._esc(c.label) : ""}${c.company ? " · " + this._esc(c.company) : ""}
              </div>
            </div>
            <div class="pb-actions-inline">
              <button class="pb-action-btn" data-action="open" data-number="${this._esc(c.number)}" title="${this._t("open_chat")}">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
                </svg>
              </button>
              <button class="pb-action-btn" data-action="call" data-number="${this._esc(c.number)}" title="${this._t("call_number")}">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>
                </svg>
              </button>
              <button class="pb-action-btn ${c.is_muted ? "muted-active" : ""}" data-action="mute" data-number="${this._esc(c.number)}" title="${c.is_muted ? this._t("unmute_chat") : this._t("mute_chat")}">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  ${c.is_muted
                    ? '<path d="M11 5 6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>'
                    : '<path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/>'}
                </svg>
              </button>
              <button class="pb-action-btn" data-action="edit" data-number="${this._esc(c.number)}" title="${this._t("edit")}">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                </svg>
              </button>
              <button class="pb-action-btn danger" data-action="delete" data-number="${this._esc(c.number)}" title="${this._t("delete_msg")}">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="3 6 5 6 21 6"/>
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
                </svg>
              </button>
            </div>
            <button class="pb-more-btn" data-number="${this._esc(c.number)}" data-name="${this._esc(c.name)}" data-muted="${c.is_muted ? "1" : "0"}">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                <circle cx="12" cy="5" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="19" r="1.5"/>
              </svg>
            </button>
          </div>
        `).join("")
      : `<div class="pb-empty">${all.length ? this._t("no_search_results") : this._t("no_contacts")}</div>`;

    page.innerHTML = `
      <div class="pb-page">
        <button class="pb-add-btn" id="pb-add-btn">+ ${this._t("add_contact")}</button>
        ${all.length ? `
          <div class="pb-search">
            <input type="text" id="pb-search-input" placeholder="${this._t("search_contacts")}" value="${this._esc(this._phonebookFilter || "")}" />
          </div>
        ` : ""}
        <div class="pb-list">${rows}</div>
      </div>
    `;

    page.querySelector("#pb-add-btn")?.addEventListener("click", () => this._openContactEditor());

    const searchInput = page.querySelector("#pb-search-input");
    if (searchInput) {
      searchInput.addEventListener("input", (e) => {
        this._phonebookFilter = e.target.value;
        const cursorPos = e.target.selectionStart;
        this._renderPhonebook();
        // Восстанавливаем фокус и позицию курсора после перерисовки списка
        const newInput = page.querySelector("#pb-search-input");
        if (newInput) {
          newInput.focus();
          newInput.setSelectionRange(cursorPos, cursorPos);
        }
      });
    }

    page.querySelectorAll(".pb-more-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this._openPbSheet(btn.dataset.number, btn.dataset.name, btn.dataset.muted === "1");
      });
    });

    // Как в мессенджерах: нажатие по контакту открывает полноценный профиль.
    page.querySelectorAll(".pb-item").forEach((item) => {
      item.addEventListener("click", (e) => {
        if (e.target.closest(".pb-action-btn") || e.target.closest(".pb-more-btn")) return;
        this._openContactProfile(item.dataset.number);
      });
    });

    page.querySelectorAll(".pb-action-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const number = btn.dataset.number;
        const action = btn.dataset.action;
        if (action === "call") {
          this._callNumber(number);
          return;
        }
        if (action === "open") {
          this._activeTab = "chats";
          const pbBtn = this.shadowRoot.getElementById("phonebook-btn");
          if (pbBtn) pbBtn.style.color = "";
          this._switchTab();
          this._selectContact(number);
        } else if (action === "edit") {
          const contact = this._phonebook.find((c) => c.number === number);
          this._openContactEditor(contact);
        } else if (action === "mute") {
          this._toggleMute(number);
        } else if (action === "delete") {
          this._deleteContactFromBook(number);
        }
      });
    });
  }

  _avatarFor(contact) {
    if (!contact) return "";
    if (contact.avatar) return contact.avatar;
    return this._phonebook.find((c) => c.number === contact.number)?.avatar || "";
  }

  _contactMethodValue(value) {
    const text = String(value || "");
    const escaped = this._esc(text);
    if (/^(https?:\/\/|mailto:|tel:)/i.test(text)) {
      return `<a href="${escaped}" target="_blank" rel="noopener noreferrer">${escaped}</a>`;
    }
    return escaped;
  }

  _formatDateInput(value) {
    const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return match ? `${match[3]}.${match[2]}.${match[1]}` : String(value || "");
  }

  _contactAvatar(contact, className = "profile-avatar") {
    const avatar = this._avatarFor(contact);
    const brand = avatar ? "" : this._brandLogoFor(contact);
    const brandSrc = this._brandAssetSrc(brand);
    if (brand && !brandSrc) this._ensureBrandAsset(brand);
    const name = contact?.name || contact?.contact_name || contact?.number || "?";
    const fallback = this._esc(name.slice(0, 1).toUpperCase() || "?");
    return `<div class="${className}">${avatar
      ? `<img src="${this._esc(avatar)}" alt="" />`
      : brandSrc
        ? `<img src="${this._esc(brandSrc)}" alt="" />`
      : fallback}</div>`;
  }

  async _contactForNumber(number) {
    const cached = this._phonebook.find((c) => c.number === number);
    if (cached) return { ...cached, _saved: true };
    try {
      const contact = await this._api(`phonebook/${encodeURIComponent(number)}`);
      return { ...contact, _saved: true };
    } catch (_) {
      const chat = this._contacts.find((c) => c.number === number);
      return {
        number,
        name: chat?.contact_name || number,
        label: chat?.contact_label || "",
        avatar: this._avatarFor(chat),
        brand_logo_url: chat?.brand_logo_url || "",
        brand_icon_data: chat?.brand_icon_data || "",
        email: "", company: "", birthday: "", notes: "",
        _saved: false,
      };
    }
  }

  async _openContactProfile(number) {
    if (!number) return;
    this._profileContact = await this._contactForNumber(number);
    this._renderContactProfile();
    this.shadowRoot.getElementById("contact-modal-overlay")?.classList.add("open");
  }

  _closeContactModal() {
    this.shadowRoot.getElementById("contact-modal-overlay")?.classList.remove("open");
    this._avatarDraft = undefined;
  }

  _renderContactProfile() {
    const modal = this.shadowRoot.getElementById("contact-modal");
    const c = this._profileContact;
    if (!modal || !c) return;
    const details = [
      [this._t("contact_number"), c.number],
      [this._t("contact_email"), c.email],
      [this._t("contact_company"), c.company],
      [this._t("contact_birthday"), c.birthday],
      [this._t("contact_notes"), c.notes],
    ].filter(([, value]) => value);
    const customMethods = Array.isArray(c.custom_methods) ? c.custom_methods.filter((item) => item?.method && item?.value) : [];
    modal.innerHTML = `
      <div class="profile-hero">
        <button class="profile-close" id="profile-close" title="${this._t("close")}">×</button>
        ${this._contactAvatar(c)}
        <div class="profile-name">${this._esc(c.name || c.number)}</div>
        <div class="profile-label">${this._esc(c.label || c.number)}</div>
      </div>
      <div class="profile-actions">
        <button class="profile-action" id="profile-message">
          <span class="profile-action-icon"><ha-icon aria-hidden="true" icon="mdi:message-text-outline"></ha-icon></span><span>${this._t("open_chat")}</span>
        </button>
        ${this._status?.call_enabled ? `<button class="profile-action" id="profile-call">
          <span class="profile-action-icon"><ha-icon aria-hidden="true" icon="mdi:phone-outline"></ha-icon></span><span>${this._t("call_number")}</span>
        </button>` : ""}
        <button class="profile-action" id="profile-edit">
          <span class="profile-action-icon"><ha-icon aria-hidden="true" icon="mdi:pencil-outline"></ha-icon></span><span>${c._saved ? this._t("edit") : this._t("add_to_contacts")}</span>
        </button>
        ${this._status?.use_brand_logos && (this._isAlphaTag(c.number) || this._isInBrandsFolder(c)) ? `<button class="profile-action" id="profile-brand">
          <span class="profile-action-icon">▣</span><span>${this._t("change_brand_logo")}</span>
        </button>` : ""}
      </div>
      <div class="profile-details">
        <div class="profile-library">
          ${["calendar","links","csv","html",...(this._hass?.user?.is_admin?["block"]:[])].map(key=>`<button data-library="${key}">${["html","csv"].includes(key)?key.toUpperCase():this._t(key)}</button>`).join("")}
        </div>
        <button id="profile-wallpaper"><ha-icon icon="mdi:image-outline"></ha-icon>
          ${this._getLangPref().startsWith("ru") ? "Фон чата" : "Chat background"}
          <ha-icon icon="mdi:chevron-right"></ha-icon></button>
        ${details.length || customMethods.length ? `${details.map(([label, value]) => `
          <div class="profile-detail">
            <div class="profile-detail-label">${this._esc(label)}</div>
            <div class="profile-detail-value">${this._esc(value)}</div>
          </div>`).join("")}${customMethods.map((item) => `
          <div class="profile-detail">
            <div class="profile-detail-label">${this._esc(item.method)}</div>
            <div class="profile-detail-value">${this._contactMethodValue(item.value)}</div>
          </div>`).join("")}` : `<div class="pb-empty">${this._t("contact_details")}</div>`}
      </div>`;
    modal.querySelector("#profile-close")?.addEventListener("click", () => this._closeContactModal());
    modal.querySelector("#profile-message")?.addEventListener("click", async () => {
      this._closeContactModal();
      this._activeTab = "chats";
      this.shadowRoot.getElementById("phonebook-btn").style.color = "";
      this._switchTab();
      await this._selectContact(c.number);
    });
    modal.querySelector("#profile-call")?.addEventListener("click", () => {
      this._closeContactModal();
      this._callNumber(c.number);
    });
    modal.querySelector("#profile-edit")?.addEventListener("click", () => this._openContactEditor(c));
    for(const button of modal.querySelectorAll("[data-library]")) {
      button.onclick=()=>library(this,button.dataset.library,c.number).catch(e=>this._showToast(e.message));
    }
    modal.querySelector("#profile-wallpaper").onclick = () => {
      const path = "wallpaper?number=" + encodeURIComponent(c.number);
      editWallpaper(modal, {
        chat: true, ru: this._getLangPref().startsWith("ru"),
        api: value => value === undefined ? this._api(path + "&preview=1") : this._api(path, "POST", {value}),
        cancel: () => this._renderContactProfile(),
        saved: value => {
          if (this._activeNumber === c.number) {
            this._wallpaperRequest = null;
            this.shadowRoot.getElementById("messages-area").style.background = wallpaper(value);
          }
          this._closeContactModal();
        },
      });
    };
    modal.querySelector("#profile-brand")?.addEventListener("click", () => this._openBrandLogoPicker(c));
  }

  async _openBrandLogoPicker(contact) {
    if (!contact?.number) return;
    if (contact._saved && !confirm(this._t("brand_saved_contact_confirm"))) return;
    await this._ensureBrandCatalog();
    this._brandPickerContact = contact;
    this._renderBrandLogoPicker(String(contact.contact_name || contact.name || contact.number));
  }

  _renderBrandLogoPicker(query) {
    const modal = this.shadowRoot.getElementById("contact-modal");
    if (!modal || !this._brandPickerContact) return;
    const contact = this._brandPickerContact;
    modal.innerHTML = `
      <div class="brand-picker">
        <div class="brand-picker-header">
          <button class="brand-picker-back" id="brand-picker-back" title="${this._t("back")}">‹</button>
          <div class="brand-picker-title">${this._t("choose_brand_logo")}</div>
        </div>
        <input class="brand-picker-search" id="brand-picker-search" value="${this._esc(query || "")}" placeholder="${this._esc(this._t("search_brand_logos"))}" />
        <button class="brand-picker-auto ${contact.brand_logo_url || contact.brand_icon_data ? "" : "selected"}" id="brand-picker-auto">${this._t("brand_logo_auto")}</button>
        <div class="brand-picker-custom">
          <button class="brand-picker-auto ${contact.brand_icon_data ? "selected" : ""}" id="brand-picker-upload">${this._t("upload_brand_icon")}</button>
          <input id="brand-picker-file" type="file" accept="image/*" hidden />
          ${contact.brand_icon_data ? `<button class="brand-picker-auto" id="brand-picker-clear">${this._t("remove_brand_icon")}</button>` : ""}
        </div>
        <div class="brand-picker-grid" id="brand-picker-grid"></div>
      </div>`;
    modal.querySelector("#brand-picker-back")?.addEventListener("click", () => {
      const c = this._brandPickerContact;
      this._brandPickerContact = null;
      this._profileContact = c;
      this._renderContactProfile();
    });
    const search = modal.querySelector("#brand-picker-search");
    search?.addEventListener("input", (event) => {
      // Do not replace the focused input while typing. Recreating it made
      // mobile keyboards close whenever polling or a logo request completed.
      this._renderBrandLogoOptions(event.target.value);
    });
    modal.querySelector("#brand-picker-auto")?.addEventListener("click", () => this._saveBrandLogoOverride(contact, ""));
    modal.querySelector("#brand-picker-upload")?.addEventListener("click", () => modal.querySelector("#brand-picker-file")?.click());
    modal.querySelector("#brand-picker-file")?.addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        await this._saveBrandCustomIcon(contact, await this._prepareAvatar(file));
      } catch (error) {
        this._showToast(`${this._t("send_error")}: ${error.message}`);
      }
    });
    modal.querySelector("#brand-picker-clear")?.addEventListener("click", () => this._saveBrandCustomIcon(contact, ""));
    this._renderBrandLogoOptions(query);
  }

  _renderBrandLogoOptions(query) {
    const modal = this.shadowRoot.getElementById("contact-modal");
    const grid = modal?.querySelector("#brand-picker-grid");
    const contact = this._brandPickerContact;
    if (!grid || !contact) return;
    const selectedUrl = String(contact.brand_logo_url || "");
    const candidates = this._brandCandidates(query);
    grid.innerHTML = candidates.length ? candidates.map((logo) => {
      const source = this._brandSourceUrl(logo);
      const src = this._brandAssetSrc(logo.localUrl || source);
      const name = logo.name || logo.name_en || this._t("brand_logo");
      return `<button class="brand-option ${selectedUrl === source ? "selected" : ""}" data-brand-source="${this._esc(source)}">
        <span class="brand-option-logo">${src ? `<img loading="lazy" decoding="async" src="${this._esc(src)}" alt="" />` : "…"}</span>
        <span class="brand-option-name">${this._esc(name)}</span>
      </button>`;
    }).join("") : `<div class="brand-picker-empty">${this._t("no_brand_logos")}</div>`;
    grid.querySelectorAll("[data-brand-source]").forEach((button) => {
      button.addEventListener("click", () => this._saveBrandLogoOverride(contact, button.dataset.brandSource || ""));
    });

    // Загружаем только варианты, видимые в окне выбора, а не весь каталог.
    const remote = candidates
      .filter((logo) => !logo.localUrl)
      .map((logo) => this._brandSourceUrl(logo))
      .filter((source) => source && !this._brandAssetSrc(source));
    if (remote.length) {
      Promise.all(remote.map((source) => this._ensureBrandAsset(source))).then(() => {
        const search = modal.querySelector("#brand-picker-search");
        if (this._brandPickerContact === contact && search) {
          this._renderBrandLogoOptions(search.value);
        }
      });
    }
  }

  async _saveBrandLogoOverride(contact, sourceUrl) {
    const button = this.shadowRoot.querySelector("#brand-picker-auto") || this.shadowRoot.querySelector("[data-brand-source]");
    if (button) button.disabled = true;
    try {
      if (sourceUrl) await this._ensureBrandAsset(sourceUrl);
      await this._api("brand_logo_override", "POST", { number: contact.number, url: sourceUrl });
      const update = (item) => item && item.number === contact.number ? { ...item, brand_logo_url: sourceUrl, brand_icon_data: "" } : item;
      this._contacts = this._contacts.map(update);
      this._phonebook = this._phonebook.map(update);
      this._profileContact = { ...contact, brand_logo_url: sourceUrl, brand_icon_data: "" };
      this._brandPickerContact = null;
      this._renderContacts();
      this._renderMessages();
      this._renderContactProfile();
      this._showToast(this._t("brand_logo_saved"));
    } catch (error) {
      this._showToast(`${this._t("send_error")}: ${error.message}`);
      if (button) button.disabled = false;
    }
  }

  async _saveBrandCustomIcon(contact, dataUrl) {
    const button = this.shadowRoot.querySelector("#brand-picker-upload");
    if (button) button.disabled = true;
    try {
      await this._api("brand_icon_override", "POST", { number: contact.number, data: dataUrl });
      const update = (item) => item && item.number === contact.number
        ? { ...item, brand_logo_url: "", brand_icon_data: dataUrl }
        : item;
      this._contacts = this._contacts.map(update);
      this._phonebook = this._phonebook.map(update);
      this._profileContact = { ...contact, brand_logo_url: "", brand_icon_data: dataUrl };
      this._brandPickerContact = null;
      this._renderContacts();
      this._renderMessages();
      this._renderContactProfile();
      this._showToast(this._t("brand_logo_saved"));
    } catch (error) {
      this._showToast(`${this._t("send_error")}: ${error.message}`);
      if (button) button.disabled = false;
    }
  }

  _openContactEditor(contact = null) {
    const modal = this.shadowRoot.getElementById("contact-modal");
    const overlay = this.shadowRoot.getElementById("contact-modal-overlay");
    if (!modal || !overlay) return;
    const c = contact || {
      number: "", name: "", label: "", email: "", company: "",
      birthday: "", notes: "", avatar: "", _saved: false,
      custom_methods: [],
    };
    this._profileContact = c;
    this._avatarDraft = undefined;
    const readonly = c._saved ? "readonly" : "";
    modal.innerHTML = `
      <div class="contact-form">
        <div class="contact-form-title">${c._saved ? this._t("edit_contact") : this._t("add_contact")}</div>
        <div id="contact-avatar-preview">${this._contactAvatar(c, "profile-avatar-edit")}</div>
        <div class="contact-photo-actions">
          <button class="contact-photo-btn" id="contact-photo-choose">${this._t("choose_photo")}</button>
          <button class="contact-photo-btn" id="contact-photo-remove" ${c.avatar ? "" : "style=\"display:none\""}>${this._t("remove_photo")}</button>
          <input id="contact-photo-input" type="file" accept="image/jpeg,image/png,image/webp" hidden />
        </div>
        <div class="contact-form-grid">
          <div class="contact-field full"><label>${this._t("contact_name")} *</label><input id="contact-name" maxlength="120" value="${this._esc(c.name || "")}" /></div>
          <div class="contact-field full"><label>${this._t("contact_number")} *</label><input id="contact-number" maxlength="64" value="${this._esc(c.number || "")}" ${readonly} /></div>
          <div class="contact-field"><label>${this._t("contact_label")}</label><input id="contact-label" maxlength="80" value="${this._esc(c.label || "")}" /></div>
          <div class="contact-field"><label>${this._t("contact_company")}</label><input id="contact-company" maxlength="120" value="${this._esc(c.company || "")}" /></div>
          <div class="contact-field"><label>${this._t("contact_email")}</label><input id="contact-email" type="email" maxlength="254" value="${this._esc(c.email || "")}" /></div>
          <div class="contact-field"><label>${this._t("contact_birthday")}</label><div class="contact-date-wrap"><span id="contact-birthday-display" class="contact-date-display ${c.birthday ? "" : "empty"}">${this._esc(c.birthday ? this._formatDateInput(c.birthday) : this._t("choose_birthday"))}</span><input id="contact-birthday" type="date" value="${this._esc(c.birthday || "")}" aria-label="${this._esc(this._t("contact_birthday"))}" /></div></div>
          <div class="custom-methods"><div class="custom-methods-title">${this._t("contact_custom_methods")}</div><div id="custom-method-list"></div><button type="button" class="contact-photo-btn custom-method-add" id="custom-method-add">＋ ${this._t("add_custom_method")}</button></div>
          <div class="contact-field full"><label>${this._t("contact_notes")}</label><textarea id="contact-notes" rows="4" maxlength="4000">${this._esc(c.notes || "")}</textarea></div>
        </div>
        <div class="contact-form-actions">
          <button class="contact-form-btn secondary" id="contact-cancel">${this._t("cancel")}</button>
          <button class="contact-form-btn primary" id="contact-save">${this._t("save")}</button>
        </div>
      </div>`;
    overlay.classList.add("open");
    const methodList = modal.querySelector("#custom-method-list");
    const addMethodRow = (item = {}) => {
      const row = document.createElement("div"); row.className = "custom-method-row";
      row.innerHTML = `<input class="custom-method-name" maxlength="80" placeholder="${this._esc(this._t("custom_method_placeholder"))}" value="${this._esc(item.method || "")}"><input class="custom-method-value" maxlength="500" placeholder="${this._esc(this._t("custom_value_placeholder"))}" value="${this._esc(item.value || "")}"><button type="button" class="custom-method-remove" title="${this._t("remove_custom_method")}">×</button>`;
      row.querySelector(".custom-method-remove")?.addEventListener("click", () => row.remove());
      methodList?.appendChild(row);
    };
    (Array.isArray(c.custom_methods) ? c.custom_methods : []).forEach(addMethodRow);
    modal.querySelector("#custom-method-add")?.addEventListener("click", () => addMethodRow());
    const birthdayInput = modal.querySelector("#contact-birthday");
    birthdayInput?.addEventListener("click", () => {
      try { birthdayInput.showPicker?.(); } catch (_) {}
    });
    birthdayInput?.addEventListener("change", (event) => {
      const input = event.currentTarget;
      const display = modal.querySelector("#contact-birthday-display");
      if (!display) return;
      display.textContent = input.value ? this._formatDateInput(input.value) : this._t("choose_birthday");
      display.classList.toggle("empty", !input.value);
    });
    modal.querySelector("#contact-cancel")?.addEventListener("click", () => this._closeContactModal());
    const fileInput = modal.querySelector("#contact-photo-input");
    modal.querySelector("#contact-photo-choose")?.addEventListener("click", () => fileInput?.click());
    fileInput?.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        this._avatarDraft = await this._prepareAvatar(file);
        const preview = modal.querySelector("#contact-avatar-preview");
        if (preview) preview.innerHTML = this._contactAvatar({ ...c, avatar: this._avatarDraft }, "profile-avatar-edit");
        const remove = modal.querySelector("#contact-photo-remove");
        if (remove) remove.style.display = "";
      } catch (_) {
        this._showToast(this._t("photo_too_large"));
      }
    });
    modal.querySelector("#contact-photo-remove")?.addEventListener("click", () => {
      this._avatarDraft = "";
      const preview = modal.querySelector("#contact-avatar-preview");
      if (preview) preview.innerHTML = this._contactAvatar({ ...c, avatar: "" }, "profile-avatar-edit");
      modal.querySelector("#contact-photo-remove").style.display = "none";
    });
    modal.querySelector("#contact-save")?.addEventListener("click", () => this._saveContactForm(modal));
    setTimeout(() => modal.querySelector("#contact-name")?.focus(), 30);
  }

  _prepareAvatar(file) {
    return new Promise((resolve, reject) => {
      if (!file.type.startsWith("image/") || file.size > 12 * 1024 * 1024) return reject(new Error("invalid image"));
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => {
        const image = new Image();
        image.onerror = reject;
        image.onload = () => {
          const side = Math.min(image.naturalWidth, image.naturalHeight);
          // Keep contact photos lightweight: avatars are rendered at 42–64px
          // in the UI and do not need the original camera resolution.
          const size = Math.min(384, side);
          const canvas = document.createElement("canvas");
          canvas.width = size; canvas.height = size;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(
            image,
            (image.naturalWidth - side) / 2,
            (image.naturalHeight - side) / 2,
            side, side, 0, 0, size, size,
          );
          const data = canvas.toDataURL("image/jpeg", .78);
          data.length <= 350000 ? resolve(data) : reject(new Error("image too large"));
        };
        image.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async _saveContactForm(modal) {
    const value = (id) => modal.querySelector(`#${id}`)?.value.trim() || "";
    const payload = {
      number: value("contact-number"), name: value("contact-name"),
      label: value("contact-label"), email: value("contact-email"),
      company: value("contact-company"), birthday: value("contact-birthday"),
      notes: value("contact-notes"),
      custom_methods: [...modal.querySelectorAll(".custom-method-row")].map((row) => ({
        method: row.querySelector(".custom-method-name")?.value.trim() || "",
        value: row.querySelector(".custom-method-value")?.value.trim() || "",
      })).filter((item) => item.method || item.value),
    };
    if (!payload.name) return this._showToast(this._t("name_required"));
    if (!payload.number) return this._showToast(this._t("number_required"));
    if (payload.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) {
      return this._showToast(this._t("invalid_email"));
    }
    if (this._avatarDraft !== undefined) payload.avatar = this._avatarDraft;
    const save = modal.querySelector("#contact-save");
    if (save) save.disabled = true;
    try {
      const result = await this._api("add_contact", "POST", payload);
      this._profileContact = { ...(result.contact || payload), _saved: true };
      this._phonebook = await this._api("phonebook");
      await this._refreshContacts();
      this._showToast(this._t("saved"));
      this._renderContactProfile();
    } catch (e) {
      this._showToast(this._t("send_error") + ": " + e.message);
      if (save) save.disabled = false;
    }
  }

  async _deleteContactFromBook(number) {
    if (!confirm(this._t("delete_contact_confirm"))) return;
    try {
      await this._api(`delete_phonebook_contact/${encodeURIComponent(number)}`, "POST");
      this._phonebook = this._phonebook.filter((c) => c.number !== number);
      this._renderPhonebook();
      this._refreshContacts();
    } catch (e) {
      this._showToast(this._t("send_error") + ": " + e.message);
    }
  }

  _renderStatusPage() {
    const page = this.shadowRoot.getElementById("status-main");
    if (!page || this._activeTab !== "status") return;

    const s = this._status;
    if (!s) {
      page.innerHTML = `<div class="status-loading">${this._t("loading_modem")}</div>`;
      return;
    }

    const pct = signalPercent(s.signal?.SignalPercent);
    const barColor = pct >= 50 ? "var(--success-color, #4caf50)" : pct >= 20 ? "var(--warning-color, #ff9800)" : "var(--danger)";

    const row = (label, val) => val != null
      ? `<div class="stat-row"><span class="stat-key">${label}</span><span class="stat-val">${this._esc(String(val))}</span></div>`
      : "";

    const card = (title, rows) => `
      <div class="stat-card">
        <h3>${title}</h3>
        ${rows}
      </div>`;

    const signalCard = card('<ha-icon aria-hidden="true" icon="mdi:signal"></ha-icon> ' + this._t("signal"), `
      ${row(this._t("signal_level"), pct != null ? pct + "%" : null)}
      ${row(this._t("signal_dbm"), s.signal?.SignalStrength)}
      ${row(this._t("ber"), s.signal?.BitErrorRate)}
      <div class="signal-bar-wrap">
        <div class="signal-label">${pct}%</div>
        <div class="signal-bar-bg">
          <div class="signal-bar-fill" style="width:${pct}%;background:${barColor}"></div>
        </div>
      </div>
    `);

    const networkCard = card('<ha-icon aria-hidden="true" icon="mdi:access-point-network"></ha-icon> ' + this._t("network"), `
      ${row(this._t("operator"), s.network?.NetworkName)}
      ${row(this._t("net_status"), s.network?.State)}
      ${row(this._t("network_code"), s.network?.NetworkCode)}
      ${row("Cell ID", s.network?.CID)}
      ${row("LAC", s.network?.LAC)}
    `);

    const modem = s.modem || {};
    const modemValue = (upper, ...lower) => modem[upper] ?? lower.map((key) => modem[key]).find((value) => value != null);
    const modemCard = card('<ha-icon aria-hidden="true" icon="mdi:router-wireless"></ha-icon> ' + this._t("modem_card"), `
      ${row(this._t("manufacturer"), modemValue("Manufacturer", "manufacturer", "vendor"))}
      ${row(this._t("model"), modemValue("Model", "model", "device"))}
      ${row(this._t("firmware"), modemValue("Firmware", "firmware", "firmware_version", "revision"))}
      ${row("IMEI", modemValue("IMEI", "imei"))}
    `);

    const fmt = (b) => b < 1024*1024 ? (b/1024).toFixed(1)+" KB" : (b/1024/1024).toFixed(2)+" MB";
    const storageCard = `
      <div class="stat-card db-stat-card">
        <h3>${this._t("storage")}</h3>
        <div class="stat-row"><span class="stat-key">${this._t("db_size")}</span><span class="stat-val db-size-val">...</span></div>
        <div class="stat-row"><span class="stat-key">${this._t("msg_count")}</span><span class="stat-val db-msg-val">...</span></div>
        ${this._hass?.user?.is_admin ? `<div class="db-tools">
          <button class="tool-all" data-backup="backup"><ha-icon icon="mdi:database-export-outline"></ha-icon>${this._t("dbBackup")}</button>
          <button class="tool-all" data-backup="backup_previous" hidden>${this._t("dbPrevious")}</button>
          <button class="tool-all" id="db-import"><ha-icon icon="mdi:database-import-outline"></ha-icon>${this._t("dbRestore")}</button>
          <input type="file" id="db-file" accept=".db,.sqlite,.sqlite3" hidden>
          <small>${this._t("dbPrivacy")}</small>
        </div>` : ""}
        <button class="reset-btn" id="clear-storage-btn" style="margin-top:10px;color:#e53935;width:100%">${this._t("clear_storage")}</button>
      </div>`;

    const simCapacity = s.capacity;
    const simUsed = simCapacity ? `${simCapacity.SIMUsed}/${simCapacity.SIMSize}` : null;
    const phoneUsed = simCapacity ? `${simCapacity.PhoneUsed}/${simCapacity.PhoneSize}` : null;
    const simNumber = s.sim_phone_number || "";
    const memCard = `
      <div class="stat-card">
        <h3><ha-icon aria-hidden="true" icon="mdi:database-outline"></ha-icon> ${this._t("memory")}</h3>
        ${row(this._t("sim_used"), simUsed)}
        ${row(this._t("phone_used"), phoneUsed)}
        ${row("IMSI", s.sim?.IMSI)}
        <div class="stat-row sim-number-row">
          <span class="stat-key">${this._t("sim_phone_number")}</span>
          <span class="stat-val">
            <span id="sim-number-display">${simNumber ? this._esc(simNumber) : this._t("not_set")}</span>
            <button class="sim-edit-btn" id="sim-edit-btn" title="${this._t("edit")}">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
              </svg>
            </button>
          </span>
        </div>
        <div class="sim-number-edit" id="sim-number-edit" style="display:none">
          <input class="sim-number-input" id="sim-number-input" type="tel" placeholder="+79001234567" value="${this._esc(simNumber)}" />
          <button class="sim-save-btn" id="sim-save-btn">${this._t("save")}</button>
        </div>
      </div>`;

    let portCard = "";
    if (s.call_enabled) {
      portCard = `
        <div class="stat-card">
          <h3><ha-icon aria-hidden="true" icon="mdi:phone-outline"></ha-icon> ${this._t("voice_port")}</h3>
          <div id="voice-port-status" class="port-status-loading">${this._t("checking")}</div>
          <button class="neutral-btn port-check-btn" id="check-port-btn" style="margin-top:10px">
            ${this._t("check_port")}
          </button>
        </div>`;
    }

    page.innerHTML = `
      <div class="status-grid">
        ${signalCard}
        ${networkCard}
        ${modemCard}
        ${memCard}
        ${portCard}
        <div class="stat-card">
          <h3>${this._t("toolsTitle")}</h3>
          <div class="db-tools">
            ${this._hass?.user?.is_admin ? '<button class="tool-all" id="open-ussd">USSD</button>' : ""}
            <button class="tool-all" id="outbox">${this._t("queueTitle")}</button>
            <label><input id="cache-history" type="checkbox"> ${this._t("cacheHistory")}</label>
            <small>${this._t("cacheHint")}</small>
            <button class="tool-all" id="cache-clear">${this._t("cacheClear")}</button>
          </div>
        </div>
        ${storageCard}
      </div>
      <button class="reset-btn" id="reset-modem-btn"><ha-icon aria-hidden="true" icon="mdi:restart"></ha-icon> ${this._t("reset_modem")}</button>`;

    page.querySelector("#open-ussd")?.addEventListener("click",()=>{
      const dialog=this._toolDialog("USSD", '<div class="ussd-content" style="padding:14px"></div>');
      modemTools(dialog.querySelector(".ussd-content"),"ussd",
        (path,data)=>this._api(path,data?"POST":"GET",data),this._getLangPref().startsWith("ru"));
    });
    page.querySelector("#outbox").onclick=()=>this._openSchedule(false);
    const cacheSwitch=page.querySelector("#cache-history");
    cacheSwitch.checked=this._historyCache.enabled;
    cacheSwitch.onchange=async()=>{
      await this._historyCache.toggle(cacheSwitch.checked).catch(()=>this._showToast(this._t("cacheError")));
      cacheSwitch.checked=this._historyCache.enabled;
    };
    page.querySelector("#cache-clear").onclick=()=>this._historyCache.clear()
      .then(()=>this._showToast(this._t("cacheCleared")),()=>this._showToast(this._t("cacheError")));
    // Загружаем статистику БД
    this._api("db_stats").then(db => {
      if (!db) return;
      const fmt2 = (b) => b < 1024*1024 ? (b/1024).toFixed(1)+" KB" : (b/1024/1024).toFixed(2)+" MB";
      const dbCard = page.querySelector(".db-stat-card");
      if (dbCard) {
        dbCard.querySelector(".db-size-val").textContent = fmt2(db.db_size);
        dbCard.querySelector(".db-msg-val").textContent = db.msg_count;
        const previous = dbCard.querySelector('[data-backup="backup_previous"]');
        if (previous) previous.hidden = !db.has_previous;
      }
    }).catch(() => {});

    page.querySelectorAll("[data-backup]").forEach(button => button.onclick = async () => {
      button.disabled = true;
      try {
        const blob = await this._api(button.dataset.backup);
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = `sms-gammu-${button.dataset.backup}-${new Date().toISOString().replace(/[:.]/g, "-")}.db`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      } catch (error) {
        this._showToast(error.message);
      } finally {
        button.disabled = false;
      }
    });
    const picker = page.querySelector("#db-file");
    const restore = page.querySelector("#db-import");
    if (picker) {
      restore.onclick = () => picker.click();
      picker.onchange = async () => {
        const file = picker.files[0];
        picker.value = "";
        if (!file || !confirm(`${file.name}\n\n${this._t("dbConfirm")}`)) return;
        restore.disabled = true;
        try {
          await this._api("restore", "POST", file);
          this._phonebookLoaded = false;
          this._contactsCurrent = false;
          this._messageView = null;
          this._linkPreviews = null;
          this._showToast(this._t("dbDone"));
          this._requestSync(true);
          this._renderStatusPage();
        } catch (error) {
          this._showToast(this._t("dbFailed") + " · " + error.message, 6000);
        } finally {
          restore.disabled = false;
        }
      };
    }

    page.querySelector("#clear-storage-btn")?.addEventListener("click", async () => {
      if (!confirm(this._t("clear_storage_confirm"))) return;
      try {
        await this._api("clear_storage", "POST");
        this._linkPreviews = null;
        this._contacts = [];
        this._messages = [];
        this._activeNumber = null;
        await this._requestSync(true);
        this._renderContacts();
        this._renderStatusPage();
      } catch (e) {
        alert(this._t("error") + ": " + e.message);
      }
    });

    page.querySelector("#reset-modem-btn")?.addEventListener("click", async () => {
      if (!confirm(this._t("reset_confirm"))) return;
      try {
        await this._api("reset_modem", "POST");
        const btn = page.querySelector("#reset-modem-btn");
        if (btn) { btn.textContent = this._t("resetting"); btn.disabled = true; }
        setTimeout(() => this._loadStatus(), 6000);
      } catch (e) {
        alert(this._t("reset_error") + e.message);
      }
    });

    // SIM номер — inline редактирование
    const simEditBtn = page.querySelector("#sim-edit-btn");
    const simEditBox = page.querySelector("#sim-number-edit");
    const simDisplay = page.querySelector("#sim-number-display");
    const simInput   = page.querySelector("#sim-number-input");
    const simSaveBtn = page.querySelector("#sim-save-btn");

    simEditBtn?.addEventListener("click", () => {
      simEditBox.style.display = simEditBox.style.display === "none" ? "flex" : "none";
      if (simEditBox.style.display !== "none") {
        setTimeout(() => simInput.focus(), 30);
      }
    });
    simInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") simSaveBtn.click();
    });
    simSaveBtn?.addEventListener("click", async () => {
      const number = simInput.value.trim();
      try {
        await this._api("set_sim_phone_number", "POST", { number });
        simDisplay.textContent = number || this._t("not_set");
        simEditBox.style.display = "none";
        if (this._status) this._status.sim_phone_number = number;
        this._showToast(this._t("saved"));
      } catch (e) {
        this._showToast(this._t("send_error") + ": " + e.message);
      }
    });

    // Диагностика голосового порта
    if (s.call_enabled) {
      this._runPortCheck(page);
      page.querySelector("#check-port-btn")?.addEventListener("click", () => {
        this._runPortCheck(page);
      });
    }
  }

  async _runPortCheck(page) {
    const statusEl = page.querySelector("#voice-port-status");
    const btn = page.querySelector("#check-port-btn");
    if (!statusEl) return;

    statusEl.className = "port-status-loading";
    statusEl.textContent = this._t("checking");
    if (btn) btn.disabled = true;

    try {
      const result = await this._api("check_call_port");
      if (result.ok) {
        statusEl.className = "port-status-ok";
        statusEl.innerHTML = `✓ ${this._t("port_ok")} <span class="port-ms">(${result.response_time_ms} ms)</span>`;
      } else {
        const errorMap = {
          not_configured: this._t("port_not_configured"),
          device_not_found: this._t("port_not_found"),
          permission_denied: this._t("port_permission_denied"),
          connection_failed: this._t("port_connection_failed"),
          no_ok_response: this._t("port_no_response"),
        };
        statusEl.className = "port-status-error";
        statusEl.textContent = `✕ ${errorMap[result.error] || result.error}`;
      }
    } catch (e) {
      statusEl.className = "port-status-error";
      statusEl.textContent = `✕ ${this._t("port_check_failed")}`;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ─── Render ───

  _loadingRows(count) {
    return `<div class="skeleton" role="status" aria-label="${this._esc(this._t("loading_status"))}">${'<div class="skeleton-row"></div>'.repeat(count)}</div>`;
  }

  _render() {
    this._resizeCleanup?.();
    this._folderView?.unmount();
    this._folderView = null;
    this.shadowRoot.innerHTML = `
      <style>${CSS}</style>
      <div class="root" id="root">

        <div class="contact-modal-overlay" id="contact-modal-overlay">
          <div class="contact-modal" id="contact-modal"></div>
        </div>

        <div class="contacts">
          <div class="contacts-header">
            <div class="contacts-header-row">
              <button class="menu-btn" id="menu-btn" title="Меню">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                  <line x1="3" y1="6" x2="21" y2="6"/>
                  <line x1="3" y1="12" x2="21" y2="12"/>
                  <line x1="3" y1="18" x2="21" y2="18"/>
                </svg>
              </button>
              <h2>SMS</h2>
              <span class="unread-badge" id="unread-badge"></span>
              <button class="icon-btn" id="phonebook-btn" title="Телефонная книга">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>
                  <circle cx="12" cy="7" r="4"/>
                </svg>
              </button>
              <button class="icon-btn" id="modem-btn" title="Modem status">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="5" y="2" width="14" height="20" rx="2" ry="2"/>
                  <line x1="12" y1="18" x2="12.01" y2="18"/>
                </svg>
              </button>
              <button class="icon-btn" id="refresh-btn" title="Обновить">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="23 4 23 10 17 10"/>
                  <polyline points="1 20 1 14 7 14"/>
                  <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
                </svg>
              </button>
            </div>
            <div class="pick-header">
              <button id="pick-cancel" title="${this._t("cancel")}"><ha-icon icon="mdi:close"></ha-icon></button>
              <output id="pick-count" aria-live="polite"></output>
              <button id="pick-all"><ha-icon></ha-icon></button>
              <button id="pick-more" title="${this._t("pickMore")}"><ha-icon icon="mdi:dots-horizontal"></ha-icon></button>
            </div>
          </div>
          <div class="contact-list" id="contact-list">
            <div class="pull-refresh" aria-hidden="true">
              <svg width="26" height="26" viewBox="0 0 26 26" fill="none" stroke="currentColor"
                   stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                ${Array.from({ length: 10 }, (_, i) =>
                  `<path class="pull-tick" style="--tick:${i}" transform="rotate(${i * 36} 13 13)" d="M13 2v3.8"/>`
                ).join("")}
                <path class="pull-arrow" d="M13 9.5v7m-3-3 3 3 3-3" stroke-width="1.6"/>
              </svg>
            </div>
            <div class="contact-scroll-chrome">
              <div class="list-tools">
                <div class="list-search">
                  <input class="search" id="search" type="text" placeholder="${this._esc(this._t("search"))}" />
                  <button class="search-clear" type="button" aria-label="${this._esc(this._t("clear"))}">
                    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                      <circle cx="12" cy="12" r="11" fill="currentColor" opacity=".2"/>
                      <path d="M8 8l8 8M16 8l-8 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                    </svg>
                  </button>
                  <button class="search-clear-btn icon-btn" id="lookup" style="position:absolute;top:0;bottom:8px;height:auto;width:38px" title="${this._t("lookup")}"><ha-icon icon="mdi:magnify"></ha-icon></button>
                </div>
                <div class="status-bar" id="status-bar">${this._t("loading_status")}</div>
              </div>
              <div class="folder-tabs" id="folder-tabs"></div>
            </div>
            <div class="folder-viewport">
              <div class="contact-items" id="contact-items"><div class="contact-rows">${this._loadingRows(9)}</div></div>
            </div>
          </div>

          <div class="pick-actions">
            <button id="pick-archive"><ha-icon></ha-icon><span></span></button>
            <button id="pick-folder"><ha-icon icon="mdi:folder-move-outline"></ha-icon>${this._t("pickFolder")}</button>
            <button id="pick-delete"><ha-icon icon="mdi:trash-can-outline"></ha-icon>${this._t("delete_msg")}</button>
          </div>
          <button class="fab" id="fab-new-chat" title="New message">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
              <line x1="12" y1="5" x2="12" y2="19"/>
              <line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
          </button>

          <div id="fab-call-anchor" style="position:absolute; bottom:calc(18px + var(--safe-area-inset-bottom, 0px)); right:16px; z-index:10">
            <button class="fab fab-call" id="fab-call" title="Call" style="position:static">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>
              </svg>
            </button>
          </div>

          <div class="call-history-dropdown" id="call-history-dropdown">
            <div class="ch-sheet">
              <div class="ch-header">
                <span id="ch-title">История звонков</span>
                <button class="ch-clear-btn" id="ch-clear-btn">Очистить</button>
              </div>
              <div class="ch-new-input-row">
                <input class="ch-new-input" id="ch-new-number" type="tel" placeholder="+79001234567" />
                <button class="ch-call-btn" id="ch-call-btn" disabled title="Позвонить">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>
                  </svg>
                </button>
              </div>
              <div class="ch-list" id="ch-list"></div>
            </div>
          </div>

          <!-- Modal: новый чат -->
          <div class="new-chat-overlay" id="new-chat-overlay">
            <div class="new-chat-sheet">
              <div class="new-chat-title" id="new-chat-title">Новое сообщение</div>
              <input class="new-chat-input" id="new-chat-number" type="tel"
                placeholder="+79001234567" />
              <textarea class="new-chat-input" id="new-chat-text" rows="3"
                placeholder="Текст сообщения…" style="resize:none"></textarea>
              <div class="new-chat-actions">
                <button class="btn-cancel" id="new-chat-cancel">Отмена</button>
                <button class="icon-btn" id="new-schedule" title="${this._t('queueTitle')}"><ha-icon icon="mdi:clock-outline"></ha-icon></button>
                <button class="btn-start" id="new-chat-send" disabled>Отправить</button>
              </div>
            </div>
          </div>

        </div>

        <div class="sidebar-resizer" id="sidebar-resizer" role="separator" aria-orientation="vertical" aria-label="Chat list width" aria-valuemin="240" tabindex="0"></div>
        <div class="chat" id="chat">
          <div class="chat-header" id="chat-header">
            <button class="icon-btn back-btn" id="back-btn" title="Назад">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="15 18 9 12 15 6"/>
              </svg>
            </button>
            <button class="chat-profile-avatar" id="chat-profile-avatar" title="${this._t('contact_profile')}">?</button>
            <div class="chat-profile-trigger" id="chat-profile-trigger" title="${this._t('contact_profile')}">
              <div class="chat-title" id="chat-title">Выберите диалог</div>
              <div class="chat-subtitle" id="chat-subtitle"></div>
            </div>
            <button class="icon-btn" id="find-chat" hidden title="${this._t('findChat')}"><ha-icon icon="mdi:magnify"></ha-icon></button>
            <button class="icon-btn" id="call-contact-btn" title="Позвонить" style="display:none">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>
              </svg>
            </button>
            <button class="icon-btn" id="mute-contact-btn" title="Без звука" style="display:none">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M11 5L6 9H2v6h4l5 4V5z"/>
                <line x1="23" y1="9" x2="17" y2="15"/>
                <line x1="17" y1="9" x2="23" y2="15"/>
              </svg>
            </button>
            <button class="icon-btn danger" id="delete-contact-btn" title="Удалить переписку" style="display:none">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="3 6 5 6 21 6"/>
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
                <path d="M10 11v6M14 11v6"/>
                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
              </svg>
            </button>
          </div>
          <div id="message-tools" hidden></div>
          <div class="pinned-banner" id="pinned-banner"><div class="pinned-banner-shell"><button class="pinned-jump" id="pinned-jump"><ha-icon icon="mdi:pin-outline"></ha-icon><span id="pinned-text"></span></button><button class="pinned-list" id="pinned-list" aria-label="Все закреплённые"><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 4.5v5l-2 2h6l-2-2v-5"/><path d="M9.5 11.5v5"/><path d="M15 7h6M15 11h6M15 15h6"/></svg></button></div></div>
          <div class="floating-date" aria-hidden="true"></div>
          <div class="messages-area" id="messages-area">
            <div class="empty">
              <svg width="60" height="60" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
              </svg>
              <p>${this._t("select_dialog_left")}</p>
            </div>
          </div>
          <button class="scroll-bottom-btn" id="scroll-bottom-btn" title="Вниз"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></button>
          <div class="status-main" id="status-main" style="display:none"></div>
          <div class="send-bar-wrap">
          <div class="send-bar" id="send-bar" style="display:none; flex-wrap:wrap">
            <div class="char-counter" id="char-counter" style="width:100%; display:none"></div>
            <textarea class="send-input" id="send-input" rows="1" placeholder="Написать сообщение…"></textarea>
            <button class="icon-btn" id="chat-schedule" title="${this._t('queueTitle')}"><ha-icon icon="mdi:clock-outline"></ha-icon></button>
            <button class="send-btn" id="send-btn" disabled title="Отправить">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="22" y1="2" x2="11" y2="13"/>
                <polygon points="22 2 15 22 11 13 2 9 22 2"/>
              </svg>
            </button>
          </div>
          </div>
        </div>
      </div>
    `;

    this.shadowRoot.getElementById("refresh-btn").addEventListener("click", () => {
      this._pollNow();
    });

    this.shadowRoot.getElementById("modem-btn").addEventListener("click", () => {
      this._activeTab = this._activeTab === "status" ? "chats" : "status";
      const btn = this.shadowRoot.getElementById("modem-btn");
      btn.style.color = this._activeTab === "status" ? "var(--accent)" : "";
      // Сбрасываем подсветку phonebook при переходе на статус
      this.shadowRoot.getElementById("phonebook-btn").style.color = "";
      this._switchTab();
    });

    this.shadowRoot.getElementById("phonebook-btn").addEventListener("click", () => {
      this._activeTab = this._activeTab === "phonebook" ? "chats" : "phonebook";
      const btn = this.shadowRoot.getElementById("phonebook-btn");
      btn.style.color = this._activeTab === "phonebook" ? "var(--accent)" : "";
      const modemBtn = this.shadowRoot.getElementById("modem-btn");
      if (modemBtn) modemBtn.style.color = "";
      this._switchTab();
    });

    this.shadowRoot.getElementById("menu-btn").addEventListener("click", () => {
      this.dispatchEvent(new Event("hass-toggle-menu", { bubbles: true, composed: true }));
    });

    // FAB — новый чат
    this.shadowRoot.getElementById("fab-new-chat").addEventListener("click", (e) => {
      e.stopPropagation();
      this._openNewChat();
    });
    this.shadowRoot.getElementById("new-chat-overlay").addEventListener("click", (e) => {
      if (e.target === this.shadowRoot.getElementById("new-chat-overlay")) {
        this._closeNewChat();
      }
    });
    this.shadowRoot.getElementById("new-chat-cancel").addEventListener("click", () => {
      this._closeNewChat();
    });
    this.shadowRoot.getElementById("contact-modal-overlay").addEventListener("click", (e) => {
      if (e.target === this.shadowRoot.getElementById("contact-modal-overlay")) {
        this._closeContactModal();
      }
    });
    this.shadowRoot.getElementById("chat-profile-trigger").addEventListener("click", () => {
      if (this._activeNumber) this._openContactProfile(this._activeNumber);
    });
    this.shadowRoot.getElementById("chat-profile-avatar").addEventListener("click", () => {
      if (this._activeNumber) this._openContactProfile(this._activeNumber);
    });

    const numInput  = this.shadowRoot.getElementById("new-chat-number");
    const txtInput  = this.shadowRoot.getElementById("new-chat-text");
    const sendBtn2  = this.shadowRoot.getElementById("new-chat-send");
    this.shadowRoot.getElementById("new-schedule").onclick = () => this._openSchedule(true);
    this.shadowRoot.getElementById("chat-schedule").onclick = () => this._openSchedule(false);
    this.shadowRoot.getElementById("find-chat").onclick = () => this._messageTools("search");
    const messageList = this.shadowRoot.getElementById("messages-area");
    for (const type of ["pointerdown", "contextmenu", "click"]) {
      messageList.addEventListener(type, event => {
        const bubble = event.target.closest(".msg-bubble");
        const button = event.target.closest(".code-copy, .link-preview");
        if (!this._selectedIds && button?.matches("a.link-preview")) {
          event.stopPropagation();
          return;
        }
        if (!bubble || (!button && !this._selectedIds)) return;
        event.stopPropagation();
        if (type !== "pointerdown") event.preventDefault();
        if (type !== "click") return;
        if (this._selectedIds) {
          const id = Number(bubble.dataset.id);
          if (!this._selectedIds.delete(id)) this._selectedIds.add(id);
          this._syncMessageTools();
        } else if (button.matches(".link-preview")) {
          this._loadLinkPreview(button);
        } else {
          this._copyToClipboard(button.dataset.code).then(ok => this._showToast(this._t(ok ? "copied" : "copy_failed")));
        }
      }, true);
    }

    const checkReady = () => {
      sendBtn2.disabled = !numInput.value.trim() || !txtInput.value.trim();
    };
    numInput.addEventListener("input", checkReady);
    txtInput.addEventListener("input", checkReady);

    sendBtn2.addEventListener("click", async () => {
      const number = numInput.value.trim();
      const text   = txtInput.value.trim();
      if (!number || !text) return;
      sendBtn2.disabled = true;
      try {
        const res = await this._api("send", "POST", { number, text });
        if (res.queued || res.unknown) {
          this._closeNewChat();
          this._showToast(this._t(res.queued ? "queuedOffline" : "queue_unknown"));
        } else if (res.ok) {
          this._closeNewChat();
          await this._selectContact(number);
          await this._refreshContacts();
        } else {
          this._showToast(this._t("send_error"));
          sendBtn2.disabled = false;
        }
      } catch (e) {
        this._showToast(this._t("send_error") + ": " + e.message);
        sendBtn2.disabled = false;
      }
    });

    // FAB — история звонков (независимо от существующих чатов)
    this.shadowRoot.getElementById("fab-call").addEventListener("click", (e) => {
      e.stopPropagation();
      this._openCallHistory();
    });
    this.shadowRoot.getElementById("call-history-dropdown").addEventListener("click", (e) => {
      if (!e.target.closest(".ch-sheet")) this._closeCallHistory();
    });
    this.shadowRoot.getElementById("ch-clear-btn").addEventListener("click", async () => {
      try {
        await this._api("clear_call_history", "POST");
        this._callHistory = [];
        this._renderCallHistory();
      } catch (_) {}
    });

    const chInput   = this.shadowRoot.getElementById("ch-new-number");
    const chCallBtn = this.shadowRoot.getElementById("ch-call-btn");

    chInput.addEventListener("input", () => {
      chCallBtn.disabled = !chInput.value.trim();
    });
    chInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && chInput.value.trim()) {
        e.preventDefault();
        chCallBtn.click();
      }
    });
    chCallBtn.addEventListener("click", async () => {
      const number = chInput.value.trim();
      if (!number) return;
      this._closeCallHistory();
      await this._callNumber(number);
    });

    // Применяем состояние narrow если уже знаем
    this._updateMenuBtn();

    const ta = this.shadowRoot.getElementById("send-input");
    ta.addEventListener("input", () => {
      this._sendText = ta.value;
      // Сохраняем черновик на лету
      if (this._activeNumber) this._saveDraft(this._activeNumber, ta.value);
      const btn = this.shadowRoot.getElementById("send-btn");
      if (btn) btn.disabled = !this._sendText.trim() || this._sending;
      ta.style.height = "auto";
      ta.style.height = Math.min(ta.scrollHeight, 120) + "px";
      // Счётчик символов — GSM лимиты
      const counter = this.shadowRoot.getElementById("char-counter");
      if (counter) {
        const len = ta.value.length;
        if (len === 0) {
          counter.style.display = "none";
        } else {
          // Определяем кириллица или нет (кириллица = 70 символов на часть)
          const hasCyrillic = /[а-яёА-ЯЁ]/.test(ta.value);
          const partSize = hasCyrillic ? 67 : 153; // multipart лимиты
          const singleSize = hasCyrillic ? 70 : 160;
          const isMulti = len > singleSize;
          const parts = isMulti ? Math.ceil(len / partSize) : 1;
          const limit = isMulti ? parts * partSize : singleSize;
          const left = limit - len;
          counter.style.display = "";
          counter.textContent = isMulti
            ? `${len} / ${limit} · ${parts} SMS`
            : `${left}`;
          counter.className = "char-counter" + (left < 10 ? " over" : left < 30 ? " warn" : "");
        }
      }
    });
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        this._sendSms();
      }
    });
    this.shadowRoot.getElementById("send-btn").addEventListener("click", () => this._sendSms());

    this._resizeCleanup = installSidebarResize(this.shadowRoot.getElementById("root"), this.shadowRoot.getElementById("sidebar-resizer"));
    const search = this.shadowRoot.getElementById("search");
    const lookup=this.shadowRoot.getElementById("lookup");
    lookup.onclick=()=>library(this,"lookup").catch(e=>this._showToast(e.message));
    search.onkeydown=e=>{if(e.key==="Enter" && !this._chatSelection) lookup.click();};
    const clearSearch = this.shadowRoot.querySelector(".search-clear");
    clearSearch.addEventListener("pointerdown", event => event.preventDefault());
    clearSearch.addEventListener("click", () => {
      search.value = "";
      search.focus({ preventScroll: true });
      search.dispatchEvent(new Event("input"));
    });
    search.addEventListener("input", () => {
      this._search = search.value;
      this._renderContacts();
    });
    this._initChatSelection();
    this._initFolderSwipe();


    this._initPbSheet();

    this._starFilterActive = false;
    this.shadowRoot.getElementById("star-filter-btn")?.addEventListener("click", () => {
      this._starFilterActive = !this._starFilterActive;
      const btn = this.shadowRoot.getElementById("star-filter-btn");
      if (btn) {
        btn.style.color = this._starFilterActive ? "var(--accent)" : "";
        btn.querySelector("svg").setAttribute("fill", this._starFilterActive ? "currentColor" : "none");
      }
      this._renderMessages();
    });
    this.shadowRoot.getElementById("pinned-jump")?.addEventListener("click", () => {
      const pins = this._messages
        .filter(m => m.is_message_pinned)
        .sort((a, b) => new Date(b.date) - new Date(a.date) || Number(b.id) - Number(a.id));
      if (!pins.length) return;
      const index = this._pinnedCycle % pins.length;
      const target = pins[index];
      this._jumpToMessage(target.id, true);
      this._pinnedCycle = (index + 1) % pins.length;
      this._pinnedCycleLockUntil = performance.now() + 1600;
      const next = pins[this._pinnedCycle];
      const jump = this.shadowRoot.getElementById("pinned-text");
      if (jump) jump.textContent = next?.text || this._t("pinned_messages");
    });
    this.shadowRoot.getElementById("pinned-list")?.addEventListener("click", () => this._showPinnedMessages());
    this.shadowRoot.getElementById("scroll-bottom-btn")?.addEventListener("click", () => {
      const area = this.shadowRoot.getElementById("messages-area");
      if (this._messageView?.rows.length > 96) {
        this._renderHistoryWindow(area, this._messageView.rows.length - 96, "bottom");
      } else area?.scrollTo({ top: area.scrollHeight, behavior: "smooth" });
    });

    this.shadowRoot.getElementById("back-btn").addEventListener("click", () => {
      if (this._activeTab === "status" || this._activeTab === "phonebook") {
        // Закрываем оверлей (модем/телефонная книга) — возврат к списку
        this._activeTab = "chats";
        const modemBtn = this.shadowRoot.getElementById("modem-btn");
        const pbBtn = this.shadowRoot.getElementById("phonebook-btn");
        if (modemBtn) modemBtn.style.color = "";
        if (pbBtn) pbBtn.style.color = "";
        this._switchTab();
      } else {
        this._finishChatEntry();
        this._activeNumber = null;
        this._loadingChat = null;
        try { localStorage.removeItem("sms_gammu_active_number"); } catch {}
        this.shadowRoot.getElementById("root").classList.remove("chat-open");
        this._renderContacts();
        this._renderMessages();
      }
    });

    this.shadowRoot.getElementById("delete-contact-btn").addEventListener("click", () => {
      if (this._activeNumber) this._deleteContact(this._activeNumber);
    });

    this.shadowRoot.getElementById("mute-contact-btn").addEventListener("click", () => {
      if (this._activeNumber) this._toggleMute(this._activeNumber);
    });

    this.shadowRoot.getElementById("call-contact-btn").addEventListener("click", () => {
      if (this._activeNumber) this._callNumber(this._activeNumber);
    });
  }

  _updateRefreshBtn() {
    const btn = this.shadowRoot.getElementById("refresh-btn");
    if (btn) btn.classList.toggle("spin", this._refreshing);
  }

  _updateBadge() {
    const badge = this.shadowRoot.getElementById("unread-badge");
    if (!badge) return;
    const total = this._contacts.reduce((s, c) => s + (c.unread || 0), 0);
    if (total > 0) {
      badge.textContent = total;
      badge.style.display = "";
    } else {
      badge.style.display = "none";
    }
  }

  _renderStatusBar() {
    const _srch = this.shadowRoot?.getElementById("search");
    if (_srch) _srch.placeholder = this._t("search");
    const bar = this.shadowRoot.getElementById("status-bar");
    if (!bar) return;

    if (this._modemError) {
      const streak = this._modemError.streak || "";
      bar.innerHTML = `
        <span class="signal-dot bad"></span>
        <span>${streak ? this._t("modem_unavailable_streak", streak) : this._t("modem_unavailable")}</span>
      `;
      return;
    }

    const s = this._status;
    if (s?.collecting) {
      bar.innerHTML = `
        <span class="signal-dot collecting"></span>
        <span>${this._t("collecting")}</span>
      `;
      return;
    }
    if (!s?.signal) {
      const _sp = this._statusLoading ? '<span class="status-refresh-spin"></span>' : "";
      bar.innerHTML = `<span class="signal-dot bad"></span><span>${this._t("no_modem")}</span>${_sp}`;
      return;
    }
    const pct = signalPercent(s.signal?.SignalPercent, "?");
    const net = s.network?.NetworkName ?? "";
    const interval = this._pollInterval;
    const dotClass = pct >= 50 ? "" : pct >= 20 ? "mid" : "bad";
    const _spin = this._statusLoading ? '<span class="status-refresh-spin"></span>' : "";
    bar.innerHTML = `
      <span class="signal-dot ${dotClass}"></span>
      <span>${net ? this._esc(String(net)) + " · " : ""}${this._esc(String(pct))}% · ${this._t("poll_every", interval)}</span>
      ${_spin}
    `;
  }

  _syncChatSelection() {
    const root=this.shadowRoot;
    const contacts=root.querySelector(".contacts");
    const rows=root.querySelectorAll("#contact-items .contact-item");
    const selection=this._chatSelection;
    if (selection) {
      const visible=new Set(Array.from(rows,row=>row.parentElement.dataset.number));
      for (const number of selection.numbers) if (!visible.has(number)) selection.numbers.delete(number);
      if (selection.folder!==this._activeFolderId || !selection.numbers.size) this._chatSelection=null;
    }
    const selected=this._chatSelection?.numbers;
    contacts.classList.toggle("picking", Boolean(selected));
    for (const row of rows) {
      if (selected) row.setAttribute("aria-pressed",selected.has(row.parentElement.dataset.number));
      else row.removeAttribute("aria-pressed");
    }
    if (!selected) return;
    const count=selected.size;
    const all=count===rows.length;
    root.getElementById("pick-count").textContent=this._t("chatsSelected",count);
    const toggle=root.getElementById("pick-all");
    toggle.title=this._t(all?"clearSelection":"selectAllMsg");
    toggle.setAttribute("aria-label",toggle.title);
    toggle.setAttribute("aria-pressed",String(all));
    toggle.firstElementChild.setAttribute("icon",all?"mdi:checkbox-multiple-marked":"mdi:checkbox-multiple-blank-outline");
    root.getElementById("pick-more").hidden=count!==1;
    const archived=selection.folder==="archive";
    const archive=root.getElementById("pick-archive");
    archive.firstElementChild.setAttribute("icon",archived?"mdi:archive-arrow-up-outline":"mdi:archive-arrow-down-outline");
    archive.lastElementChild.textContent=this._t(archived?"pickReturn":"pickArchive");
    for (const button of contacts.querySelectorAll(".pick-actions button")) {
      button.disabled=!count || count>1000 || selection.busy;
    }
    toggle.disabled=rows.length>1000 || selection.busy;
    if (count>1000) root.getElementById("pick-count").textContent=this._t("pickLimit");
  }

  _endChatSelection() {
    if (!this._chatSelection) return;
    this._chatSelection=null;
    this._syncChatSelection();
  }

  _pickChat(number, range=false) {
    if (this._openSwipe) this._swipeClose(this._openSwipe);
    const selection=this._chatSelection ??= {folder:this._activeFolderId,numbers:new Set()};
    if (selection.busy) return;
    const {numbers,anchor}=selection;
    if (range && anchor && numbers.has(anchor)) {
      const ids=this._filteredContacts().map(c=>c.number);
      const start=ids.indexOf(anchor), end=ids.indexOf(number);
      for (const id of ids.slice(Math.min(start,end),Math.max(start,end)+1)) numbers.add(id);
    } else {
      if (numbers.has(number)) {
        numbers.delete(number);
        if (selection.anchor===number) selection.anchor=[...numbers].at(-1);
      } else {
        numbers.add(number);
        selection.anchor=number;
      }
    }
    this._syncChatSelection();
  }

  _initChatSelection() {
    const root=this.shadowRoot;
    const byId=id=>root.getElementById(id);
    byId("pick-cancel").onclick=()=>{
      const row=root.querySelector('#contact-items [aria-pressed="true"]');
      this._endChatSelection();
      row?.focus({preventScroll:true});
    };
    byId("pick-all").onclick=()=>{
      const selection=this._chatSelection;
      const ids=this._filteredContacts().map(c=>c.number);
      if (selection.numbers.size===ids.length) return byId("pick-cancel").click();
      selection.numbers=new Set(ids);
      selection.anchor=null;
      this._syncChatSelection();
    };
    byId("pick-more").onclick=event=>{
      const [number]=this._chatSelection.numbers;
      this._endChatSelection();
      this._showChatFolderMenu(event,number);
    };
    byId("pick-archive").onclick=()=>this._moderateChats(this._activeFolderId==="archive"?"unarchive":"archive");
    byId("pick-delete").onclick=()=>this._moderateChats("delete");
    byId("pick-folder").onclick=()=>{
      const source=this._chatFolders.find(f=>f.id===this._activeFolderId);
      const dialog=this._toolDialog(this._t("add_to_folder"),'<section class="library"></section>');
      const body=dialog.querySelector("section");
      const move=document.createElement("input");
      if (source) {
        const label=document.createElement("label");
        label.textContent=this._t("removeFromCurrent");
        move.type="checkbox";
        move.checked=true;
        label.append(move);
        body.append(label);
        if (source.rule) {
          const note=document.createElement("small");
          note.textContent=this._t("autoFolderNote");
          body.append(note);
        }
      }
      for (const folder of this._chatFolders) {
        if (folder===source) continue;
        const button=document.createElement("button");
        button.textContent=[folder.icon,folder.name].filter(Boolean).join(" ");
        button.onclick=()=>{
          dialog.close();
          this._moderateChats("folder",folder.id,move.checked?source.id:undefined);
        };
        body.append(button);
      }
      const create=document.createElement("button");
      create.textContent="＋ "+this._t("new_folder");
      create.onclick=()=>{
        const form=document.createElement("form");
        const name=document.createElement("input");
        name.placeholder=this._t("folder_name");
        name.maxLength=80;
        name.required=true;
        const save=document.createElement("button");
        save.textContent=this._t("save");
        form.append(name,save);
        create.replaceWith(form);
        name.focus();
        form.onsubmit=async event=>{
          event.preventDefault();
          if (!name.value.trim() || save.disabled) return;
          const numbers=[...this._chatSelection.numbers];
          const next={id:"folder-"+Date.now(),name:name.value.trim(),numbers,rule:"",icon:""};
          const folders=this._chatFolders.map(f=>move.checked && f===source
            ? {...f,numbers:f.numbers.filter(n=>!numbers.includes(n))}:f);
          folders.push(next);
          save.disabled=true;
          try {
            await this._api("save_chat_folders","POST",{folders});
            dialog.close();
            this._chatFolders=folders;
            this._endChatSelection();
            this._renderContacts();
          } catch(error) {
            save.disabled=false;
            this._showToast(error.message);
          }
        };
      };
      body.append(create);
    };
    root.querySelector(".contacts").addEventListener("keydown",event=>{
      if (!this._chatSelection || event.target.matches("input,textarea")) return;
      if (event.key==="Escape") byId("pick-cancel").click();
      else if ((event.ctrlKey||event.metaKey) && event.key.toLowerCase()==="a") byId("pick-all").click();
      else return;
      event.preventDefault();
      event.stopPropagation();
    });
  }

  async _moderateChats(mode,folder,source) {
    const selection=this._chatSelection;
    if (!selection || selection.busy || !selection.numbers.size) return;
    const numbers=[...selection.numbers];
    if (mode==="delete" && !confirm(this._t("confirmDeleteChats",numbers.length))) return;
    selection.busy=true;
    this._syncChatSelection();
    try {
      await this._api("bulk","POST",{numbers,mode,folder,source});
      if (selection===this._chatSelection) this._endChatSelection();
      if (mode==="delete" && numbers.includes(this._activeNumber)) {
        this._activeNumber=null;
        this._messages=[];
        this.shadowRoot.getElementById("root").classList.remove("chat-open");
      }
      await this._load();
    } catch (error) {
      selection.busy=false;
      this._syncChatSelection();
      this._showToast(error.message);
    }
  }

  _renderContacts(skipFolders = false) {
    const scrollList = this.shadowRoot.getElementById("contact-list");
    const list = this.shadowRoot.getElementById("contact-items");
    if (!scrollList || !list) return;
    const loading = (!this._contactsLoaded && !this._contacts.length) ||
      (!this._status && this._statusLoading && !this._contacts.length);
    if (loading && !this._error) return;
    if (!skipFolders) this._renderFolders();

    const rows = list.querySelector(".contact-rows");
    const previous = list.dataset.folderId;
    if (previous && !list.dataset.searching && list.clientHeight) {
      this._folderOffsets.set(previous, Math.max(0, list.scrollTop - this._toolsHeight));
    }
    const searching = Boolean(this._search.trim());
    const changed = previous !== this._activeFolderId || searching !== Boolean(list.dataset.searching);
    list.dataset.folderId = this._activeFolderId;
    list.dataset.searching = searching ? "1" : "";
    if (changed || !this._contacts.length) this._openSwipe = null;
    const oldRows = new Map();
    if (!changed && !searching && list.clientHeight && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const bounds = list.getBoundingClientRect();
      for (const row of rows.children) {
        const rect = row.getBoundingClientRect();
        if (rect.top >= bounds.bottom) break;
        if (rect.bottom > bounds.top) oldRows.set(row.dataset.number, rect.top);
      }
    }
    const restoreTop = changed ? this._folderScrollTop(this._activeFolderId) : 0;
    this._cancelChatPress?.();
    this._renderContactItems(rows, this._activeFolderId);
    if (this._chatSelection) this._syncChatSelection();
    if (oldRows.size) {
      const bounds = list.getBoundingClientRect();
      const moves = [];
      for (const row of rows.children) {
        const rect = row.getBoundingClientRect();
        if (rect.top >= bounds.bottom) break;
        if (rect.bottom <= bounds.top) continue;
        const previousTop = oldRows.get(row.dataset.number);
        if (previousTop !== rect.top) moves.push([row, previousTop === undefined ? null : previousTop - rect.top]);
      }
      for (const [row, delta] of moves) {
        const from = delta !== null ? { transform: `translateY(${delta}px)` } : { opacity: 0, transform: "translateY(12px)" };
        row.animate([from, { opacity: 1, transform: "translateY(0)" }], { duration: 280, easing: "cubic-bezier(.2,.8,.25,1)" });
      }
    }
    if (changed) list.scrollTop = restoreTop;
    this._syncListHeader();
  }

  _renderContactItems(list, folderId, preview = false) {
    // Локальная сортировка: закреплённые вверху
    this._contacts.sort((a, b) => (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0) || new Date(b.last_activity) - new Date(a.last_activity));

    if (this._error && this._contacts.length === 0) {
      list.innerHTML = `<div class="err-box"><ha-icon aria-hidden="true" icon="mdi:alert-outline"></ha-icon> ${this._esc(this._error)}</div>`;
      return;
    }

    const items = this._filteredContacts(folderId);
    if (items.length === 0) {
      if (!preview) this._openSwipe = null;
      list.innerHTML = `<div class="empty" style="height:120px"><p>${
        this._search ? this._t("nothing_found") : this._t("no_messages")
      }</p></div>`;
      return;
    }

    const svgCheck = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>';
    const svgPin   = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg>';
    const svgMute  = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 8a6 6 0 0 0-9.33-5"/><path d="m10 10-1.33 1.33A6 6 0 0 0 6 14v2m14-6v2a6 6 0 0 1-.67 2.74"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';
    const svgDel   = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>';

    list.innerHTML = items.map((c) => `
      <div class="swipe-wrap" data-number="${this._esc(c.number)}">
        <div class="swipe-actions-left">
          <button class="swipe-btn read" data-action="read" data-number="${this._esc(c.number)}">${svgCheck}<span>${this._t(c.unread > 0 ? "mark_read_short" : "mark_unread_short")}</span></button>
          <button class="swipe-btn pin" data-action="pin" data-number="${this._esc(c.number)}" data-pinned="${c.is_pinned ? '1' : '0'}">${svgPin}<span>${c.is_pinned ? this._t("unpin") : this._t("pin")}</span></button>
        </div>
        <div class="swipe-actions-right">
          <button class="swipe-btn mute" data-action="mute" data-number="${this._esc(c.number)}">${svgMute}<span>${c.is_muted ? this._t("unmute_chat") : this._t("mute_chat")}</span></button>
          <button class="swipe-btn swipe-del" data-action="delete" data-number="${this._esc(c.number)}">${svgDel}<span>${this._t("delete_msg")}</span></button>
        </div>
        <div role="button" tabindex="0" class="swipe-inner contact-item ${c.unread > 0 ? "has-unread has-unread-wrap" : ""} ${
          c.number === this._activeNumber ? "active" : ""
        } ${c.is_pinned ? "pinned-active" : ""}">
          <div class="chat-pick-avatar">${this._chatAvatarMarkup(c)}</div>
          <div class="contact-info">
            <div class="contact-row1">
              <span class="contact-number">${c.is_muted ? '<ha-icon icon="mdi:bell-off-outline" aria-hidden="true"></ha-icon> ' : ""}${this._esc(c.contact_name || c.number)}</span>
              <span class="contact-date">${this._formatShort(c.last_date)}</span>
              ${c.is_pinned ? '<span class="pin-static-icon"><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M16 12V4h1a1 1 0 0 0 0-2H7a1 1 0 0 0 0 2h1v8l-2 2v2h5v5l1 1 1-1v-5h5v-2l-2-2z"/></svg></span>' : ''}
              <button class="pin-hover-btn" data-action="pin-hover" data-number="${this._esc(c.number)}" data-pinned="${c.is_pinned ? '1' : '0'}" title="${c.is_pinned ? this._t('unpin') : this._t('pin')}">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="${c.is_pinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M16 12V4h1a1 1 0 0 0 0-2H7a1 1 0 0 0 0 2h1v8l-2 2v2h5v5l1 1 1-1v-5h5v-2l-2-2z"/></svg>
              </button>
            </div>
            <div class="contact-preview">
              ${this._drafts[c.number]
                ? '<span style="color:var(--accent);font-weight:500">' + this._t("draft") + ':</span> ' + this._esc(this._drafts[c.number].slice(0, 50))
                : this._esc((c.last_text || "").slice(0, 60))}
            </div>
          </div>
          ${c.unread > 0 ? `<span class="contact-unread-cnt">${c.unread}</span>` : ""}
        </div>
      </div>
    `).join("");

    if (!preview) this._bindContactItems(list);
  }

  _bindContactItems(list) {
    this._initSwipe(list);
    // Показываем кнопки пина для закреплённых чатов напрямую через JS
    list.querySelectorAll(".swipe-inner.pinned-active .pin-hover-btn").forEach(btn => {
      btn.style.opacity = "1";
      btn.style.color = "var(--accent)";
    });
    list.querySelectorAll(".swipe-inner").forEach((el) => {
      const pinBtn = el.querySelector(".pin-hover-btn");
      if (pinBtn && !el.classList.contains("pinned-active")) {
        el.addEventListener("mouseenter", () => { pinBtn.style.opacity = "0.4"; });
        el.addEventListener("mouseleave", () => { pinBtn.style.opacity = "0"; });
      }
    });

    list.querySelectorAll(".swipe-inner").forEach(el=>{
      const number=el.parentElement.dataset.number;
      let timer,pressX,pressY,held=false,touch=false;
      const cancel=()=>{
        if (this._cancelChatPress===cancel) this._cancelChatPress=null;
        clearTimeout(timer);
        timer=null;
        el.classList.remove("long-press-pending");
      };
      const hold=()=>{
        cancel();
        if (!el.isConnected) return;
        held=true;
        fireHaptic("medium");
        this._pickChat(number);
      };
      el.addEventListener("pointerdown",event=>{
        held=false;
        touch=event.pointerType!=="mouse";
        this._cancelChatPress?.();
        if (!touch || event.button!==0 || !event.isPrimary || this._chatSelection || this._openSwipe) return;
        pressX=event.clientX;
        pressY=event.clientY;
        this._cancelChatPress=cancel;
        el.classList.add("long-press-pending");
        timer=setTimeout(hold,450);
      },{passive:true});
      el.addEventListener("pointermove",event=>{
        if (timer && Math.hypot(event.clientX-pressX,event.clientY-pressY)>9) cancel();
      },{passive:true});
      for (const name of ["pointerup","pointercancel","pointerleave"]) el.addEventListener(name,cancel,{passive:true});
      el.addEventListener("contextmenu",event=>{
        event.preventDefault();
        if (touch) {
          if (timer) hold();
          return;
        }
        this._showChatFolderMenu(event,number);
      });
      el.addEventListener("keydown",event=>{
        if (event.target!==el || ![" ","Enter"].includes(event.key)) return;
        event.preventDefault();
        if (event.repeat) return;
        if (event.key===" " || this._chatSelection) this._pickChat(number,event.shiftKey);
        else this._selectContact(number);
      });
      el.addEventListener("click",event=>{
        if (held || event.target.closest(".swipe-btn")) return;
        if (this._suppressNextChatClick) { this._suppressNextChatClick=false; return; }
        if (this._openSwipe) return this._swipeClose(this._openSwipe);
        if (this._chatSelection || event.ctrlKey || event.metaKey || event.shiftKey ||
            (!touch && event.target.closest(".chat-pick-avatar"))) {
          this._pickChat(number,event.shiftKey);
        } else this._selectContact(number);
      });
    });

    list.querySelectorAll(".pin-hover-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const number = btn.dataset.number;
        const isPinned = btn.dataset.pinned === "1";
        const endpoint = isPinned ? `unpin/${encodeURIComponent(number)}` : `pin/${encodeURIComponent(number)}`;
        const c = this._contacts.find(x => x.number === number);
        if (c) c.is_pinned = !isPinned;
        this._renderContacts();
        this._api(endpoint, "POST").catch(() => {
          if (c) c.is_pinned = isPinned;
          this._renderContacts();
        });
      });
    });

    list.querySelectorAll(".swipe-btn").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const number = btn.dataset.number;
        const action = btn.dataset.action;
        const wrap = btn.closest(".swipe-wrap");
        if (wrap) this._swipeClose(wrap);
        if (action === "read") {
          const contact = this._contacts.find(x => x.number === number);
          const shouldMarkRead = Number(contact?.unread || 0) > 0;
          await this._api(`${shouldMarkRead ? "mark_read" : "mark_unread"}/${encodeURIComponent(number)}`, "POST").catch(() => {});
          // Обновляем локально
          const c = contact;
          if (c) c.unread = shouldMarkRead ? 0 : Math.max(1, c.unread || 0);
          this._renderContacts();
        } else if (action === "mute") {
          this._toggleMute(number);
        } else if (action === "delete") {
          if (confirm(this._t("delete_msg") + "?")) {
            await this._api(`delete_contact/${encodeURIComponent(number)}`, "POST").catch(() => {});
            this._renderContacts();
          }
        } else if (action === "pin") {
          const c = this._contacts.find(x => x.number === number);
          const isPinned = btn.dataset.pinned === "1";
          const endpoint = isPinned ? `unpin/${encodeURIComponent(number)}` : `pin/${encodeURIComponent(number)}`;
          // Optimistic update — сначала UI, потом API
          if (c) c.is_pinned = !isPinned;
          this._renderContacts();
          this._api(endpoint, "POST").catch(() => {
            // Откат если ошибка
            if (c) c.is_pinned = isPinned;
            this._renderContacts();
          });
        }
      });
    });
  }

  _renderFolders(selected) {
    const host = this.shadowRoot.getElementById("folder-tabs");
    if (!host) return;
    const tabs = this._folderTabDefinitions();
    if (!tabs.some(tab => tab.id === this._activeFolderId)) this._activeFolderId = tabs[0]?.id || "all";
    this._folderView ??= mountFolders(host, this);
    for (const tab of tabs) {
      tab.unread = this._filteredContacts(tab.id, "").reduce((total, c) => total + (c.unread || 0), 0);
    }
    this._folderView.render(tabs, selected ?? this._activeFolderId);
  }

  _initFolderSwipe() {
    const list = this.shadowRoot.getElementById("contact-list");
    if (!list || list.dataset.folderSwipeBound === "1") return;
    list.dataset.folderSwipeBound = "1";
    let startX = 0;
    let startY = 0;
    let tracking = false;
    let horizontalIntent = false;
    let offsetX = 0;
    let animating = false;
    let preview = null;
    let previewFolderId = null;
    let previewSource = null;
    let previewDirection = 0;
    let swipeWidth = 0;
    let lastMove = 0;
    let velocity = 0;
    let indicator = null;
    let pendingFolder = null;
    let slides = [];
    const scroller = list.querySelector("#contact-items");
    const header = list.querySelector(".contact-scroll-chrome");
    const tools = list.querySelector(".list-tools");
    const rows = scroller.querySelector(".contact-rows");
    const mobile = window.matchMedia("(max-width: 580px)");
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    this._folderScrollTop = id => {
      const offset = this._search.trim() ? 0 : this._folderOffsets.get(id) ?? 0;
      return offset ? this._toolsHeight + offset : Math.min(this._toolsHeight, Math.max(0, scroller.scrollTop));
    };
    // Use only the first header-height of travel, independent of total scroll range.
    let lastHidden;
    this._syncListHeader = () => {
      const height = this._toolsHeight;
      const hidden = Math.max(0, Math.min(height, scroller.scrollTop));
      if (lastHidden === hidden) return;
      lastHidden = hidden;
      header.style.transform = height ? `translate3d(0,${-hidden}px,0)` : "";
      tools.style.opacity = height ? String(1 - hidden / height) : "";
      tools.classList.toggle("collapsed", height > 0 && hidden === height);
    };
    this._cancelHeaderSettle?.();
    this._listHeaderObserver?.disconnect();
    this._listHeaderObserver = new ResizeObserver(() => {
      if (!header.offsetHeight) return;
      if (this._openSwipe && !this._openSwipe.querySelector(".swipe-actions-left").offsetWidth) {
        this._swipeClose(this._openSwipe);
      }
      const height = mobile.matches ? tools.offsetHeight : 0;
      const previous = this._toolsHeight;
      const offset = scroller.scrollTop - previous;
      list.style.setProperty("--tabs-height", header.offsetHeight - tools.offsetHeight + "px");
      if (previous !== height) {
        this._cancelHeaderSettle?.();
        lastHidden = undefined;
        this._toolsHeight = height;
        scroller.scrollTop = offset < 0 ? height * (1 + offset / previous) : height + offset;
      }
      this._syncListHeader();
    });
    this._observeListHeader = () => {
      this._listHeaderObserver.observe(header);
      this._listHeaderObserver.observe(tools);
    };
    this._observeListHeader();
    scroller.addEventListener("scroll", this._syncListHeader, { passive: true });
    // Telegram iOS ChatListControllerNode.shouldStopScrolling / contentScrollingEnded:
    // slow releases inside search stop here, fast gestures keep native inertia.
    let frame = 0;
    let idleTimer;
    let touching = false;
    const pullThreshold = 72;
    const pullIndicator = list.querySelector(".pull-refresh");
    let pull = null;
    let pullLoading = false;
    const positionPull = (travel, progress, scrollTop) => {
      // WebKit can already have moved the rows during native overscroll.
      const bounce = Math.max(0, -scrollTop);
      const gap = Math.max(0, travel - bounce);
      // The header sits outside the native scroller. Follow the full displacement
      // while leaving its search-collapse transform independent.
      const offset = gap + bounce;
      header.style.translate = `0 ${offset}px`;
      rows.style.transform = gap ? `translate3d(0,${gap}px,0)` : "";
      const visible = Math.min(1, Math.max(0, (travel - 8) / 24));
      pullIndicator.style.opacity = visible;
      pullIndicator.style.transform = `translate3d(0,${offset / 2}px,0) scale(${.6 + .4 * visible})`;
      pullIndicator.style.setProperty("--pull-progress", progress);
    };
    const dismissPull = this._dismissPull = () => {
      pull = null;
      if (!pullIndicator.style.transform) return;
      list.classList.remove("pull-tracking");
      header.style.translate = "";
      rows.style.transform = "";
      pullIndicator.style.transform = "";
      pullIndicator.style.opacity = "";
      pullIndicator.classList.remove("ready");
      // Let the spinner finish fading before restoring the arrow.
      if (pullIndicator.classList.contains("loading")) {
        const transitions = pullIndicator.getAnimations().map(animation => animation.finished);
        Promise.allSettled(transitions).then(() => {
          if (!pullIndicator.style.transform) pullIndicator.classList.remove("loading");
        });
      }
    };
    const holdSpinner = () => {
      const top = scroller.scrollTop;
      if (top > 0) {
        dismissPull();
        return;
      }
      // Keep the gap steady as WebKit releases its own rubber-band offset.
      list.classList.toggle("pull-tracking", top < 0);
      positionPull(48, 1, top);
    };
    let lastY = 0;
    let lastTime = 0;
    let velocityY = 0;
    const cancelSettle = this._cancelHeaderSettle = () => {
      clearTimeout(idleTimer);
      if (!frame) return;
      cancelAnimationFrame(frame);
      frame = 0;
      scroller.style.overflowY = "";
    };
    const settleSearch = () => {
      const height = this._toolsHeight;
      const from = scroller.scrollTop;
      if (touching || frame || horizontalIntent || animating || from <= 0 || from >= height) return;
      const target = from < height / 2 ? 0 : height;
      if (reducedMotion.matches || Math.abs(target - from) < 1) {
        scroller.scrollTop = target;
        return;
      }
      // Suspend momentum only while completing the remaining half-header at most.
      scroller.style.overflowY = "hidden";
      const start = performance.now();
      const duration = 75 + 90 * Math.abs(target - from) / height;
      const tick = now => {
        const t = Math.max(0, Math.min(1, (now - start) / duration));
        scroller.scrollTop = target + (from - target) * (1 - t) ** 2;
        this._syncListHeader();
        if (t < 1) frame = requestAnimationFrame(tick);
        else cancelSettle();
      };
      frame = requestAnimationFrame(tick);
    };
    const hasScrollEnd = "onscrollend" in scroller;
    scroller.addEventListener("scroll", () => {
      if (pullLoading && pullIndicator.style.transform) holdSpinner();
      if (pull && !pull.active && scroller.scrollTop > 0) {
        // Account for the native drag threshold when starting with search hidden.
        pull.origin = Math.max(pull.origin, lastY + scroller.scrollTop);
      }
    }, { passive: true });
    const waitForIdle = () => {
      clearTimeout(idleTimer);
      if (!touching && !frame && scroller.scrollTop > 0 && scroller.scrollTop < this._toolsHeight) {
        idleTimer = setTimeout(settleSearch, 90);
      }
    };
    scroller.addEventListener("touchstart", event => {
      cancelSettle();
      touching = true;
      const touch = event.touches[0];
      lastY = touch.clientY;
      if (pull) dismissPull();
      if (mobile.matches && !pullLoading && !animating && !this._openSwipe
          && event.touches.length === 1 && scroller.scrollTop <= this._toolsHeight) {
        // Consume any remaining search header travel before measuring the pull.
        pull = {
          x: touch.clientX, startY: lastY, origin: lastY + Math.max(0, scroller.scrollTop),
          active: false, ready: false, signalled: false,
        };
      }
      lastTime = event.timeStamp;
      velocityY = 0;
    }, { passive: true });
    scroller.addEventListener("touchmove", event => {
      if (!mobile.matches || event.touches.length !== 1 || horizontalIntent || event.defaultPrevented) {
        if (pull) dismissPull();
        return;
      }
      const elapsed = event.timeStamp - lastTime;
      const touch = event.touches[0];
      const y = touch.clientY;
      if (pull) {
        const dy = y - pull.startY;
        const dx = Math.abs(touch.clientX - pull.x);
        const distance = Math.max(0, y - pull.origin);
        const top = scroller.scrollTop;
        if (!pull.active && (dy < -6 || (dx > 6 && dx >= Math.abs(dy)))) {
          dismissPull();
        } else if (top <= 0 && (pull.active || (distance > 4 && dy > dx))) {
          if (event.cancelable) event.preventDefault();
          if (!pull.active) {
            this._cancelChatPress?.();
            pull.active = true;
            pullIndicator.classList.remove("loading");
            list.classList.add("pull-tracking");
          }
          pull.ready = distance >= (pull.ready ? pullThreshold - 6 : pullThreshold);
          if (pull.ready && !pull.signalled) {
            pull.signalled = true;
            fireHaptic("light");
          }
          pullIndicator.classList.toggle("ready", pull.ready);
          // The indicator fills at the threshold. The list continues to yield.
          const travel = distance / (1 + distance / 160);
          positionPull(travel, Math.min(1, distance / pullThreshold), top);
        }
      }
      if (elapsed > 0) velocityY = (y - lastY) / elapsed;
      lastY = y;
      lastTime = event.timeStamp;
    }, { passive: false });
    scroller.addEventListener("touchend", event => {
      touching = event.touches.length > 0;
      if (!touching && pull) {
        if (pull.ready && scroller.scrollTop <= 0) {
          pull = null;
          pullLoading = true;
          pullIndicator.classList.add("loading");
          holdSpinner();
          void this._pollNow().finally(() => {
            pullLoading = false;
            dismissPull();
          });
        } else {
          dismissPull();
        }
      }
      if (event.timeStamp - lastTime > 80 || Math.abs(velocityY) <= .8) settleSearch();
      else if (!hasScrollEnd) waitForIdle();
    }, { passive: true });
    scroller.addEventListener("touchcancel", () => {
      touching = false;
      if (pull) dismissPull();
    }, { passive: true });
    scroller.addEventListener("wheel", cancelSettle, { passive: true });
    if (hasScrollEnd) scroller.addEventListener("scrollend", settleSearch);
    else scroller.addEventListener("scroll", waitForIdle, { passive: true });

    const removePreview = () => {
      preview?.remove();
      preview = null;
      previewFolderId = null;
      previewSource = null;
      previewDirection = 0;
      if (indicator) {
        indicator.node.style.transition = "";
        indicator = null;
      }
    };
    const preparePreview = (direction, requestedId) => {
      cancelSettle();
      dismissPull();
      if (previewDirection === direction) return;
      const tabs = this._folderTabDefinitions();
      if (tabs.length < 2) return;
      const current = Math.max(0, tabs.findIndex((tab) => tab.id === this._activeFolderId));
      const nextId = requestedId ?? tabs[(current + (direction < 0 ? 1 : -1) + tabs.length) % tabs.length]?.id;
      if (!nextId) return;
      removePreview();
      // Measure the rail once per destination, outside the per-frame drag updates.
      const rail = header.querySelector(".folder-tab-scroll");
      const from = rail?.querySelector(".active");
      const to = rail?.querySelector(`[data-folder-id="${window.CSS.escape(nextId)}"]`);
      if (from && to && !reducedMotion.matches) {
        const node = rail.querySelector(".glass-lens");
        const x = from.offsetLeft, width = from.offsetWidth;
        const deltaX = to.offsetLeft - x, deltaWidth = to.offsetWidth - width;
        node.style.transition = "none";
        indicator = {
          node,
          at: progress => ({
            transform: `translateX(${x + deltaX * progress}px)`,
            width: `${width + deltaWidth * progress}px`,
          }),
        };
      }
      const holder = document.createElement("div");
      holder.className = "contact-items folder-swipe-preview";
      holder.inert = true;
      const previewRows = document.createElement("div");
      previewRows.className = "contact-rows";
      holder.append(previewRows);
      this._renderContactItems(previewRows, nextId, true);
      scroller.after(holder);
      previewSource = rows.firstChild;
      previewDirection = direction;
      holder.scrollTop = this._folderScrollTop(nextId);
      preview = holder;
      previewFolderId = nextId;
    };
    const reset = () => {
      tracking = false; horizontalIntent = false; offsetX = 0;
      list.classList.remove("folder-swipe-lock");
    };
    const begin = (x, y, target) => {
      if (animating || tracking) return;
      if (this._chatSelection || this._openSwipe || target.closest(".folder-tabs, .list-search") || this._folderTabDefinitions().length < 2) return;
      const row = target.closest(".swipe-wrap");
      if (row && this._isChatSwipeEdge(row, x)) return;
      startX = x; startY = y;
      tracking = true;
      horizontalIntent = false;
      offsetX = 0;
      velocity = 0;
      lastMove = performance.now();
    };
    const move = (x, y, event) => {
      if (this._chatSelection && tracking) { reset(); return; }
      if (!tracking || animating) return;
      const dx = x - startX;
      const dy = y - startY;
      if (!horizontalIntent) {
        const ax = Math.abs(dx);
        const ay = Math.abs(dy);
        if (ax < 6 && ay < 6) return;
        if (ay >= ax) { reset(); return; }
        horizontalIntent = true;
        this._cancelChatPress?.();
        swipeWidth = list.clientWidth;
        list.classList.add("folder-swipe-lock");
      }
      if (event.cancelable) event.preventDefault();
      event.stopPropagation();
      const nextX = Math.max(-swipeWidth, Math.min(swipeWidth, dx));
      if (offsetX === nextX) return;
      const now = performance.now();
      const dt = now - lastMove;
      if (dt > 0) velocity = velocity * .35 + (nextX - offsetX) / dt * .65;
      lastMove = now;
      offsetX = nextX;
      const direction = offsetX < 0 ? -1 : 1;
      preparePreview(direction);
      if (indicator) Object.assign(indicator.node.style, indicator.at(Math.abs(offsetX) / swipeWidth));
      scroller.style.transform = `translate3d(${offsetX}px,0,0)`;
      if (preview) preview.style.transform = `translate3d(${offsetX - direction * swipeWidth}px,0,0)`;
    };
    const settleFolder = async (commit, dx, speed) => {
      const currentFolder = this._activeFolderId;
      animating = true;
      const endX = commit ? previewDirection * swipeWidth : 0;
      const remaining = Math.abs(endX - dx) / swipeWidth;
      // Preserve the release velocity, then decelerate without overshooting the edge.
      const duration = reducedMotion.matches || remaining === 0 ? 0 :
        Math.max(130, Math.round(160 + 190 * remaining - Math.min(90, Math.abs(speed) * 55)));
      const slope = Math.max(0, Math.min(.85, speed * duration * .25 / (endX - dx || 1)));
      const timing = { duration, easing: `cubic-bezier(.25,${Math.max(.32, slope)},.28,1)` };
      const slide = (pane, x) => {
        const from = pane.style.transform;
        const to = `translate3d(${x}px,0,0)`;
        pane.style.transform = to;
        return pane.animate([{ transform: from }, { transform: to }], timing);
      };
      slides = [slide(scroller, endX), slide(preview, endX - previewDirection * swipeWidth)];
      if (indicator) {
        const from = indicator.at(Math.abs(dx) / swipeWidth);
        const to = indicator.at(commit ? 1 : 0);
        Object.assign(indicator.node.style, to);
        slides.push(indicator.node.animate([from, to], timing));
      }
      if (commit) this._renderFolders(previewFolderId);
      await Promise.allSettled(slides.map(animation => animation.finished));
      slides = [];
      scroller.style.transform = "";
      if (commit && this._activeFolderId === currentFolder) {
        this._activeFolderId = previewFolderId;
        // A poll or search may have refreshed the list during the gesture.
        if (previewSource === rows.firstChild) {
          if (!scroller.dataset.searching) this._folderOffsets.set(currentFolder, Math.max(0, scroller.scrollTop - this._toolsHeight));
          const top = preview.scrollTop;
          scroller.dataset.folderId = previewFolderId;
          rows.replaceChildren(...preview.firstElementChild.childNodes);
          scroller.scrollTop = top;
          this._openSwipe = null;
          this._bindContactItems(rows);
        } else {
          this._renderContacts();
        }
      }
      removePreview();
      animating = false;
      this._syncListHeader();
      if (pendingFolder !== null) {
        const next = pendingFolder;
        pendingFolder = null;
        this._selectFolder(next);
      }
    };
    const finish = (cancel = false) => {
      if (!tracking) return;
      const dx = offsetX;
      const intent = horizontalIntent;
      reset();
      if (!intent || !preview) return;
      const speed = performance.now() - lastMove > 90 ? 0 : velocity;
      const projected = Math.abs(dx) + speed * Math.sign(dx) * 90;
      const commit = !cancel && Math.abs(dx) >= 16 && projected >= Math.min(90, swipeWidth * .22);
      settleFolder(commit, dx, speed);
    };
    this._selectFolder = id => {
      if (id!==this._activeFolderId) this._endChatSelection();
      if (animating) {
        pendingFolder = id;
        for (const animation of slides) animation.finish();
        return;
      }
      if (tracking || id === this._activeFolderId) return;
      const tabs = this._folderTabDefinitions();
      const from = tabs.findIndex(tab => tab.id === this._activeFolderId);
      const to = tabs.findIndex(tab => tab.id === id);
      if (to < 0) return;
      swipeWidth = list.clientWidth;
      if (reducedMotion.matches || !swipeWidth) {
        this._activeFolderId = id;
        this._renderContacts();
        return;
      }
      const direction = to > from ? -1 : 1;
      preparePreview(direction, id);
      scroller.style.transform = "translate3d(0,0,0)";
      preview.style.transform = `translate3d(${-direction * swipeWidth}px,0,0)`;
      settleFolder(true, 0, 0);
    };
    list.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse" || event.button !== 0) return;
      begin(event.clientX, event.clientY, event.target);
    }, { capture: true, passive: true });
    list.addEventListener("pointermove", (event) => move(event.clientX, event.clientY, event), { capture: true, passive: false });
    // Do not treat pointerleave as cancellation: mobile browsers can emit it
    // while the finger is still down, which used to reduce the gesture to a
    // small initial nudge. Pointer capture keeps the stream alive.
    ["pointerup", "pointercancel"].forEach((name) => list.addEventListener(name, (event) => finish(name !== "pointerup"), { capture: true, passive: name !== "pointerup" }));
    // Keep a touch-event fallback even where PointerEvent exists. iOS Safari
    // and some Android WebViews may start a touch stream but cancel its
    // pointer stream when native scrolling is negotiated.
    list.addEventListener("touchstart", (event) => { const t = event.touches[0]; if (t) begin(t.clientX, t.clientY, event.target); }, { capture: true, passive: true });
    list.addEventListener("touchmove", (event) => { const t = event.touches[0]; if (t) move(t.clientX, t.clientY, event); }, { capture: true, passive: false });
    list.addEventListener("touchend", () => finish(false), { capture: true, passive: true });
    list.addEventListener("touchcancel", () => finish(true), { capture: true, passive: true });
    // Telegram-iOS attaches its interactive transition recognizer to the
    // container above the scrolling list.  Do the same in the DOM capture
    // phase: iOS may not deliver touchstart to a decelerating scroll element,
    // while its ancestor still sees the new touch that stops the momentum.
    window.addEventListener("touchstart", (event) => {
      const path = event.composedPath?.() || [];
      if (!path.includes(list) && !list.contains(event.target)) return;
      const t = event.touches[0];
      const target = path.find(node => node?.nodeType === 1 && list.contains(node)) || event.target;
      if (t) begin(t.clientX, t.clientY, target);
    }, { capture: true, passive: true });
    // Some mobile WebViews retarget/cancel the list's touch stream as soon
    // as native vertical momentum scrolling starts.  Keep a window-level
    // capture fallback so a horizontal direction can still be recognized
    // immediately while that momentum is running.
    window.addEventListener("touchmove", (event) => {
      const path = event.composedPath?.() || [];
      if (!tracking || (!path.includes(list) && !list.contains(event.target))) return;
      const t = event.touches[0];
      if (t) move(t.clientX, t.clientY, event);
    }, { capture: true, passive: false });
    window.addEventListener("touchend", (event) => {
      const path = event.composedPath?.() || [];
      if (tracking && (path.includes(list) || list.contains(event.target))) finish(false);
    }, { capture: true, passive: true });
  }

  _folderTabDefinitions() {
    const tabs = [];
    if (this._folderOptions.show_all !== false) tabs.push({ id: "all", name: this._t("all_chats"), icon: "", system: true });
    if (this._folderOptions.people_enabled) {
      tabs.push({ id: "people", name: this._t("people_folder"), icon: "mdi:account-outline", system: true });
    }
    if (this._folderOptions.brands_enabled) {
      tabs.push({ id: "brands", name: this._t("brands_folder"), icon: "mdi:tag-outline", system: true });
    }
    if (this._contacts.some(c => c.is_archived)) {
      tabs.push({ id: "archive", name: this._t("archiveTab"), icon: "mdi:archive-outline", system: true });
    }
    tabs.push(...this._chatFolders.map((folder) => ({ ...folder, system: false })));
    const byId = new Map(tabs.map((folder) => [folder.id, folder]));
    const ordered = [];
    for (const id of (Array.isArray(this._folderOptions.folder_order) ? this._folderOptions.folder_order : [])) {
      if (byId.has(id)) { ordered.push(byId.get(id)); byId.delete(id); }
    }
    return [...ordered, ...byId.values()];
  }

  _openFolderSettings() {
    const overlay = this.shadowRoot.getElementById("contact-modal-overlay");
    const modal = this.shadowRoot.getElementById("contact-modal");
    if (!overlay || !modal) return;
    modal.innerHTML = `<div class="contact-form" style="padding:20px">
      <div class="contact-form-header"><h2>${this._esc(this._t("folder_settings"))}</h2></div>
      <label class="folder-editor-chat"><input type="checkbox" id="folder-show-all" ${this._folderOptions.show_all !== false ? "checked" : ""}/> ${this._esc(this._t("show_all_chats"))}</label>
      <label class="folder-editor-chat"><input type="checkbox" id="folder-people-enabled" ${this._folderOptions.people_enabled ? "checked" : ""}/> ${this._esc(this._t("enable_people_folder"))}</label>
      <label class="folder-editor-chat"><input type="checkbox" id="folder-brands-enabled" ${this._folderOptions.brands_enabled ? "checked" : ""}/> ${this._esc(this._t("enable_brands_folder"))}</label>
      <button id="folder-manage-people" ${this._folderOptions.people_enabled ? "" : "disabled"}>${this._esc(this._t("manage_people_folder"))}</button>
      <button id="folder-manage-brands" ${this._folderOptions.brands_enabled ? "" : "disabled"}>${this._esc(this._t("manage_brands_folder"))}</button>
      <h3>${this._esc(this._t("custom_folders"))}</h3>
      <div class="folder-settings-list">${this._folderTabDefinitions().length ? this._folderTabDefinitions().map((folder, index, all) => `<div class="folder-settings-row"><span>${folder.system && folder.icon ? `<ha-icon icon="${folder.icon}"></ha-icon>` : this._esc(folder.icon || "") + " "}${this._esc(folder.name)}</span><span><button data-move-folder-up="${this._esc(folder.id)}" ${index === 0 ? "disabled" : ""} aria-label="${this._esc(this._t("move_folder_up"))}">↑</button><button data-move-folder-down="${this._esc(folder.id)}" ${index === all.length - 1 ? "disabled" : ""} aria-label="${this._esc(this._t("move_folder_down"))}">↓</button>${folder.system ? "" : `<button data-edit-folder="${this._esc(folder.id)}">${this._esc(this._t("edit_folder"))}</button><button data-delete-folder="${this._esc(folder.id)}">${this._esc(this._t("delete_folder"))}</button>`}</span></div>`).join("") : `<p class="form-help">${this._esc(this._t("no_custom_folders"))}</p>`}</div>
      <button id="folder-create">＋ ${this._esc(this._t("new_folder"))}</button>
      <div class="contact-form-actions"><button id="folder-settings-cancel">${this._esc(this._t("cancel"))}</button><button class="primary" id="folder-settings-save">${this._esc(this._t("save"))}</button></div>
    </div>`;
    overlay.classList.add("open");
    const close = () => overlay.classList.remove("open");
    modal.querySelector("#folder-settings-close")?.addEventListener("click", close);
    modal.querySelector("#folder-settings-cancel")?.addEventListener("click", close);
    modal.querySelector("#folder-create")?.addEventListener("click", () => {
      close();
      this._openFolderEditor();
    });
    const moveFolder = async (folderId, direction) => {
      const currentTabs = this._folderTabDefinitions();
      const index = currentTabs.findIndex((item) => item.id === folderId);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= currentTabs.length) return;
      const order = currentTabs.map((item) => item.id);
      [order[index], order[nextIndex]] = [order[nextIndex], order[index]];
      const options = { ...this._folderOptions, folder_order: order };
      await this._api("save_chat_folder_options", "POST", options);
      this._folderOptions = options;
      close();
      this._renderContacts();
    };
    modal.querySelectorAll("[data-move-folder-up]").forEach((button) => button.addEventListener("click", () => moveFolder(button.dataset.moveFolderUp, -1)));
    modal.querySelectorAll("[data-move-folder-down]").forEach((button) => button.addEventListener("click", () => moveFolder(button.dataset.moveFolderDown, 1)));
    modal.querySelectorAll("[data-edit-folder]").forEach((button) => button.addEventListener("click", () => {
      const folder = this._chatFolders.find((item) => item.id === button.dataset.editFolder);
      if (!folder) return;
      close();
      this._openFolderEditor(folder);
    }));
    modal.querySelectorAll("[data-delete-folder]").forEach((button) => button.addEventListener("click", async () => {
      const folder = this._chatFolders.find((item) => item.id === button.dataset.deleteFolder);
      if (!folder || !window.confirm(this._t("delete_folder_confirm"))) return;
      const folders = this._chatFolders.filter((item) => item.id !== folder.id);
      await this._api("save_chat_folders", "POST", { folders });
      this._chatFolders = folders;
      if (this._activeFolderId === folder.id) this._activeFolderId = this._folderTabDefinitions()[0]?.id || "all";
      close();
      this._renderContacts();
    }));
    modal.querySelector("#folder-brands-enabled")?.addEventListener("change", (event) => {
      const button = modal.querySelector("#folder-manage-brands");
      if (button) button.disabled = !event.target.checked;
    });
    modal.querySelector("#folder-people-enabled")?.addEventListener("change", (event) => {
      const button = modal.querySelector("#folder-manage-people");
      if (button) button.disabled = !event.target.checked;
    });
    modal.querySelector("#folder-manage-people")?.addEventListener("click", async () => {
      const options = { ...this._folderOptions,
        show_all: modal.querySelector("#folder-show-all")?.checked !== false,
        people_enabled: modal.querySelector("#folder-people-enabled")?.checked === true,
        brands_enabled: modal.querySelector("#folder-brands-enabled")?.checked === true,
      };
      await this._api("save_chat_folder_options", "POST", options);
      this._folderOptions = options;
      close();
      this._openPeopleEditor();
    });
    modal.querySelector("#folder-manage-brands")?.addEventListener("click", async () => {
      const options = { ...this._folderOptions,
        show_all: modal.querySelector("#folder-show-all")?.checked !== false,
        people_enabled: modal.querySelector("#folder-people-enabled")?.checked === true,
        brands_enabled: modal.querySelector("#folder-brands-enabled")?.checked === true,
      };
      await this._api("save_chat_folder_options", "POST", options);
      this._folderOptions = options;
      close();
      this._openBrandsEditor();
    });
    modal.querySelector("#folder-settings-save")?.addEventListener("click", async () => {
      const options = { ...this._folderOptions,
        show_all: modal.querySelector("#folder-show-all")?.checked !== false,
        people_enabled: modal.querySelector("#folder-people-enabled")?.checked === true,
        brands_enabled: modal.querySelector("#folder-brands-enabled")?.checked === true,
      };
      await this._api("save_chat_folder_options", "POST", options);
      this._folderOptions = options;
      close(); this._renderContacts();
    });
  }

  _openBrandsEditor() {
    const overlay = this.shadowRoot.getElementById("contact-modal-overlay");
    const modal = this.shadowRoot.getElementById("contact-modal");
    if (!overlay || !modal) return;
    const manual = new Set(this._folderOptions.brands_manual || []);
    const excluded = new Set(this._folderOptions.brands_excluded || []);
    modal.innerHTML = `<div class="contact-form" style="padding:20px">
      <div class="contact-form-header"><h2><ha-icon aria-hidden="true" icon="mdi:tag-outline"></ha-icon> ${this._esc(this._t("brands_folder"))}</h2></div>
      <label class="folder-editor-chat folder-editor-enabled"><input type="checkbox" id="brands-enabled-toggle" ${this._folderOptions.brands_enabled ? "checked" : ""}/> <span>${this._esc(this._t("enable_brands_folder"))}</span></label>
      <p class="form-help">${this._esc(this._t("brands_folder_help"))}</p>
      <div class="folder-editor-list">${this._contacts.map((chat) => { const checked = !excluded.has(chat.number) && (manual.has(chat.number) || this._isBrandChat(chat)); return `<label class="folder-editor-chat"><input type="checkbox" data-brand-number="${this._esc(chat.number)}" ${checked ? "checked" : ""}/><span>${this._esc(chat.contact_name || chat.number)}</span></label>`; }).join("")}</div>
      <div class="contact-form-actions"><button id="brands-cancel">${this._esc(this._t("cancel"))}</button><button class="primary" id="brands-save">${this._esc(this._t("save"))}</button></div>
    </div>`;
    overlay.classList.add("open");
    const close = () => overlay.classList.remove("open");
    modal.querySelector("#brands-close")?.addEventListener("click", close);
    modal.querySelector("#brands-cancel")?.addEventListener("click", close);
    modal.querySelector("#brands-save")?.addEventListener("click", async () => {
      const selected = new Set([...modal.querySelectorAll("[data-brand-number]:checked")].map((el) => el.dataset.brandNumber));
      const auto = new Set(this._contacts.filter((chat) => this._isBrandChat(chat)).map((chat) => chat.number));
      const options = { ...this._folderOptions,
        brands_enabled: modal.querySelector("#brands-enabled-toggle")?.checked === true,
        brands_manual: [...selected].filter((number) => !auto.has(number)),
        brands_excluded: [...auto].filter((number) => !selected.has(number)),
      };
      await this._api("save_chat_folder_options", "POST", options);
      this._folderOptions = options; close(); this._renderContacts();
    });
  }

  _positionMenu(menu, x, y) {
    menu.style.setProperty("--menu-width", menu.offsetWidth + "px");
    menu.style.setProperty("--menu-height", menu.offsetHeight + "px");
    menu.style.setProperty("--menu-x", x + "px");
    menu.style.setProperty("--menu-y", y + "px");
  }

  _showChatFolderMenu(event, number) {
    if (!number) return;
    this.shadowRoot.querySelector(".chat-folder-menu")?.remove();
    this.shadowRoot.querySelector(".chat-folder-preview-overlay")?.remove();
    const contact = this._contacts.find((item) => item.number === number);
    if (!contact) return;
    const fromContextMenu = event.type === "contextmenu";
    const mobile = !fromContextMenu && window.matchMedia("(max-width: 580px)").matches;
    const folders = this._folderTabDefinitions().filter((folder) => folder.id !== "all" && folder.id !== "archive");
    const brandSelected = this._isInBrandsFolder(contact);
    const rows = folders.map((folder) => {
      const isPeople = folder.id === "people";
      const isBrands = folder.id === "brands";
      const custom = !isPeople && !isBrands ? this._chatFolders.find((item) => item.id === folder.id) : null;
      const automatic = matchesRule(custom?.rule, contact);
      const checked = isPeople ? this._isInPeopleFolder(contact) : isBrands ? brandSelected : automatic || Boolean(custom?.numbers?.includes(number));
      return `<label class="chat-folder-menu-row"><input type="checkbox" data-menu-folder="${this._esc(folder.id)}" ${automatic ? "disabled" : ""} ${checked ? "checked" : ""}/><span>${folder.system && folder.icon ? `<ha-icon icon="${folder.icon}"></ha-icon>` : this._esc(folder.icon || "") + " "}${this._esc(folder.name)}</span></label>`;
    }).join("");
    const menu = document.createElement("div");
    menu.className = mobile ? "chat-folder-menu chat-folder-menu-sheet" : "chat-folder-menu";
    const pinLabel = contact.is_pinned ? this._t("unpin") : this._t("pin");
    const muteLabel = contact.is_muted ? this._t("notifications_on") : this._t("notifications_off");
    menu.innerHTML = `<div class="chat-folder-menu-track">
      <div class="chat-folder-menu-page chat-folder-menu-main">
        ${fromContextMenu ? `<button class="chat-folder-menu-row" id="chat-action-select">
          <span class="chat-folder-menu-icon"><ha-icon aria-hidden="true" icon="mdi:checkbox-multiple-marked-outline"></ha-icon></span>
          <span>${this._t(this._chatSelection?.numbers.has(number) ? "deselectChat" : "selectChats")}</span>
        </button>` : ""}
        <button class="chat-folder-menu-row" id="chat-action-folders"><span class="chat-folder-menu-icon"><ha-icon aria-hidden="true" icon="mdi:folder-outline"></ha-icon></span><span>${this._esc(this._t("add_to_folder"))}</span><span class="chat-folder-menu-chevron">›</span></button>
        <button class="chat-folder-menu-row" id="chat-action-unread"><span class="chat-folder-menu-icon"><ha-icon aria-hidden="true" icon="${contact.unread > 0 ? 'mdi:email-open-outline' : 'mdi:email-outline'}"></ha-icon></span><span>${this._esc(this._t(contact.unread > 0 ? "mark_read" : "mark_unread"))}</span></button>
        <button class="chat-folder-menu-row" id="chat-action-pin"><span class="chat-folder-menu-icon"><ha-icon aria-hidden="true" icon="mdi:pin-outline"></ha-icon></span><span>${this._esc(pinLabel)}</span></button>
        <button class="chat-folder-menu-row" id="chat-action-archive"><span class="chat-folder-menu-icon"><ha-icon icon="mdi:archive-outline"></ha-icon></span><span>${this._t(contact.is_archived ? "restoreChat" : "archiveChat")}</span></button>
        <button class="chat-folder-menu-row" id="chat-action-mute"><span class="chat-folder-menu-icon"><ha-icon aria-hidden="true" icon="${contact.is_muted ? 'mdi:bell-outline' : 'mdi:bell-off-outline'}"></ha-icon></span><span>${this._esc(muteLabel)}</span></button>
        <button class="chat-folder-menu-row danger" id="chat-action-delete"><span class="chat-folder-menu-icon"><ha-icon aria-hidden="true" icon="mdi:delete-outline"></ha-icon></span><span>${this._esc(this._t("delete_msg"))}</span></button>
      </div>
      <div class="chat-folder-menu-page chat-folder-menu-folders">
        <button class="chat-folder-menu-row chat-folder-menu-back" id="chat-folder-back"><span class="chat-folder-menu-icon">‹</span><span>${this._esc(this._t("back"))}</span></button>
        <div class="chat-folder-menu-title">${this._esc(this._t("add_to_folder"))}</div>
        ${rows || `<div class="form-help">${this._esc(this._t("no_custom_folders"))}</div>`}
        <button class="chat-folder-menu-row chat-folder-menu-new" id="chat-folder-create"><span class="chat-folder-menu-icon">＋</span><span>${this._esc(this._t("new_folder_with_contact"))}</span></button>
      </div>
    </div>`;
    let host = menu;
    let previewMessages = null;
    if (mobile) {
      const overlay = document.createElement("div");
      overlay.className = "chat-folder-preview-overlay";
      const preview = document.createElement("div");
      preview.className = "chat-folder-preview-card";
      preview.innerHTML = `<div class="chat-folder-preview-head"><div class="chat-folder-preview-avatar">${this._chatAvatarMarkup(contact)}</div><div><div class="chat-folder-preview-name">${this._esc(contact.contact_name || number)}</div><div class="chat-folder-preview-number">${this._esc(number)}</div></div></div><div class="chat-folder-preview-messages" id="chat-folder-preview-messages"><div class="chat-folder-preview-message">${this._esc((contact.last_text || this._t("no_messages")).slice(0, 220))}</div></div>`;
      previewMessages = preview.querySelector("#chat-folder-preview-messages");
      overlay.appendChild(preview);
      overlay.appendChild(menu);
      this.shadowRoot.appendChild(overlay);
      host = overlay;
    } else {
      this.shadowRoot.appendChild(menu);
      const point = event?.clientX != null ? { x: event.clientX, y: event.clientY } : { x: 20, y: 80 };
      this._positionMenu(menu, point.x, point.y);
    }
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      host.remove();
      this.shadowRoot.removeEventListener("pointerdown", onOutside);
    };
    const onOutside = (pointerEvent) => {
      if (!mobile && !menu.contains(pointerEvent.target)) {
        close();
      }
    };
    setTimeout(() => this.shadowRoot.addEventListener("pointerdown", onOutside), 0);
    if (mobile) {
      let backdropPointer = null;
      const beginBackdropDismiss = (pointerEvent) => {
        if (pointerEvent.target !== host) return;
        pointerEvent.preventDefault();
        pointerEvent.stopPropagation();
        backdropPointer = pointerEvent.pointerId;
        try { host.setPointerCapture?.(pointerEvent.pointerId); } catch (_) {}
        this._suppressNextChatClick = true;
        clearTimeout(this._suppressNextChatClickTimer);
        this._suppressNextChatClickTimer = setTimeout(() => { this._suppressNextChatClick = false; }, 700);
      };
      const finishBackdropDismiss = (pointerEvent) => {
        if (backdropPointer == null || pointerEvent.pointerId !== backdropPointer) return;
        pointerEvent.preventDefault();
        pointerEvent.stopPropagation();
        try { host.releasePointerCapture?.(pointerEvent.pointerId); } catch (_) {}
        backdropPointer = null;
        // Keep the overlay mounted until pointerup has fully finished so the
        // release cannot be retargeted to Search or another control below.
        setTimeout(close, 80);
      };
      host.addEventListener("pointerdown", beginBackdropDismiss, { capture: true });
      host.addEventListener("pointerup", finishBackdropDismiss, { capture: true });
      host.addEventListener("pointercancel", finishBackdropDismiss, { capture: true });
      host.addEventListener("click", (clickEvent) => {
        if (clickEvent.target !== host) return;
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
        setTimeout(close, 0);
      }, { capture: true });
      const preview = host.querySelector(".chat-folder-preview-card");
      preview?.addEventListener("click", (clickEvent) => {
        if (clickEvent.target.closest(".chat-folder-menu")) return;
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
        close();
        this._selectContact(number);
      });
      const renderPreviewMessages = (messages) => {
        if (!previewMessages || !previewMessages.isConnected || !Array.isArray(messages) || !messages.length) return;
        let lastLabel = "";
        previewMessages.innerHTML = messages.map((message, index) => {
          const outgoing = message.direction === "out" || message.direction === "outgoing" || message.type === "sent";
          const unread = !outgoing && !message.is_read;
          const text = String(message.text || message.body || message.Text || message.message || "").slice(0, 220);
          const label = this._fmtDateLabel(message.date);
          const divider = label && label !== lastLabel ? `<div class="date-divider"><span>${this._esc(label)}</span></div>` : "";
          if (label) lastLabel = label;
          return `${divider}<div class="chat-folder-preview-message ${outgoing ? "outgoing" : ""} ${unread ? "unread-preview" : ""}" data-preview-index="${index}">${this._esc(text)}</div>`;
        }).join("");
        // Keep unread state untouched: this is a read-only preview. Position
        // the scroll at the latest unread message, or at the newest message
        // when the conversation has no unread incoming messages.
        const lastUnread = messages.reduce((index, message, current) => {
          const outgoing = message.direction === "out" || message.direction === "outgoing" || message.type === "sent";
          return !outgoing && !message.is_read ? current : index;
        }, -1);
        requestAnimationFrame(() => {
          const target = lastUnread >= 0
            ? previewMessages.querySelector(`[data-preview-index="${lastUnread}"]`)
            : previewMessages.querySelector("[data-preview-index]:last-of-type");
          if (target) previewMessages.scrollTop = Math.max(0, target.offsetTop - previewMessages.clientHeight + target.offsetHeight + 8);
          else previewMessages.scrollTop = previewMessages.scrollHeight;
        });
      };
      // Reuse an already loaded chat immediately, avoiding an empty frame
      // while the network request for the preview is in flight.
      if (this._activeNumber === number && Array.isArray(this._messages) && this._messages.length) {
        renderPreviewMessages(this._messages.slice(-12));
      }
      this._api(`messages/${encodeURIComponent(number)}?view=preview`).then(renderPreviewMessages).catch(() => {});
    }
    menu.querySelector("#chat-action-select")?.addEventListener("click", () => {
      close();
      this._pickChat(number);
    });
    menu.querySelector("#chat-action-folders")?.addEventListener("click", (event) => {
      event.currentTarget.blur();
      menu.classList.add("folders-open");
    });
    menu.querySelector("#chat-folder-back")?.addEventListener("click", () => menu.classList.remove("folders-open"));
    menu.querySelector("#chat-action-unread")?.addEventListener("click", async () => {
      close();
      const shouldMarkRead = Number(contact.unread || 0) > 0;
      await this._api(`${shouldMarkRead ? "mark_read" : "mark_unread"}/${encodeURIComponent(number)}`, "POST").catch(() => {});
      const item = this._contacts.find((entry) => entry.number === number);
      if (item) item.unread = shouldMarkRead ? 0 : Math.max(1, item.unread || 0);
      this._updateBadge();
      this._renderContacts();
    });
    menu.querySelector("#chat-action-pin")?.addEventListener("click", async () => {
      const wasPinned = Boolean(contact.is_pinned);
      contact.is_pinned = !wasPinned;
      close();
      this._renderContacts();
      await this._api(`${wasPinned ? "unpin" : "pin"}/${encodeURIComponent(number)}`, "POST").catch(() => {
        contact.is_pinned = wasPinned;
        this._renderContacts();
      });
    });
    menu.querySelector("#chat-action-archive").onclick = () => {
      close();
      this._api("archive", "POST", { number, enabled: !contact.is_archived })
        .then(() => this._refreshContacts()).catch(e => this._showToast(e.message));
    };
    menu.querySelector("#chat-action-mute")?.addEventListener("click", () => {
      close();
      this._toggleMute(number);
    });
    menu.querySelector("#chat-action-delete")?.addEventListener("click", () => {
      close();
      this._deleteContact(number);
    });
    menu.querySelector("#chat-folder-create")?.addEventListener("click", () => { close(); this._openFolderEditor(null, number); });
    menu.querySelectorAll("[data-menu-folder]").forEach((input) => input.addEventListener("change", async () => {
      const folderId = input.dataset.menuFolder;
      if (folderId === "people") {
        const manual = new Set(this._folderOptions.people_manual || []);
        const excluded = new Set(this._folderOptions.people_excluded || []);
        if (input.checked) {
          excluded.delete(number);
          if (this._isBrandChat(contact)) manual.add(number); else manual.delete(number);
        } else if (this._isBrandChat(contact)) {
          manual.delete(number);
          excluded.add(number);
        } else {
          manual.delete(number);
          excluded.add(number);
        }
        this._folderOptions = { ...this._folderOptions, people_manual: [...manual], people_excluded: [...excluded] };
        await this._api("save_chat_folder_options", "POST", this._folderOptions);
      } else if (folderId === "brands") {
        const manual = new Set(this._folderOptions.brands_manual || []);
        const excluded = new Set(this._folderOptions.brands_excluded || []);
        if (input.checked) {
          if (this._isBrandChat(contact)) excluded.delete(number); else manual.add(number);
        } else if (this._isBrandChat(contact)) {
          excluded.add(number);
        } else {
          manual.delete(number);
        }
        this._folderOptions = { ...this._folderOptions, brands_manual: [...manual], brands_excluded: [...excluded] };
        await this._api("save_chat_folder_options", "POST", this._folderOptions);
      } else {
        const folder = this._chatFolders.find((item) => item.id === folderId);
        if (!folder) return;
        const numbers = new Set(folder.numbers || []);
        if (input.checked) numbers.add(number); else numbers.delete(number);
        const foldersNext = this._chatFolders.map((item) => item.id === folderId ? { ...item, numbers: [...numbers] } : item);
        await this._api("save_chat_folders", "POST", { folders: foldersNext });
        this._chatFolders = foldersNext;
      }
      this._renderContacts();
    }));
  }

  _openFolderEditor(folder = null, preselectedNumber = null) {
    const overlay = this.shadowRoot.getElementById("contact-modal-overlay");
    const modal = this.shadowRoot.getElementById("contact-modal");
    if (!overlay || !modal) return;
    const current = folder || { id: `folder-${Date.now()}`, name: "", icon: "", numbers: [] };
    const selected = new Set(current.numbers || []);
    if (preselectedNumber) selected.add(preselectedNumber);
    const folderTabs = this._folderTabDefinitions();
    const currentPosition = Math.max(0, folderTabs.findIndex(item => item.id === current.id));
    modal.innerHTML = `<div class="contact-form" style="padding:20px">
      <div class="contact-form-header"><h2>${this._esc(folder ? this._t("edit_folder") : this._t("new_folder"))}</h2></div>
      <label class="folder-edit-field">${this._esc(this._t("folder_name"))}<input id="folder-name" maxlength="80" value="${this._esc(current.name)}" /></label>
      <label class="folder-edit-field">${this._esc(this._t("folder_icon"))}<input id="folder-icon" maxlength="8" placeholder="…" value="${this._esc(current.icon || "")}" /></label>
      <label class="folder-edit-field">${this._t("autoRule")}<input id="folder-rule" maxlength="256" value="${this._esc(current.rule || "")}" /></label>
      ${folder ? `<label class="folder-edit-field">Позиция в списке папок<select id="folder-position">${folderTabs.map((item, index) => `<option value="${index}" ${index === currentPosition ? "selected" : ""}>${index + 1}. ${this._esc(item.name)}</option>`).join("")}</select></label>` : ""}
      <div class="folder-editor-list">${this._contacts.map((chat) => `<label class="folder-editor-chat"><input type="checkbox" data-folder-number="${this._esc(chat.number)}" ${selected.has(chat.number) ? "checked" : ""}/><span>${this._esc(chat.contact_name || chat.number)}</span></label>`).join("")}</div>
      <div class="contact-form-actions">${folder ? `<button class="danger" id="folder-delete">${this._esc(this._t("delete_folder"))}</button>` : ""}<button id="folder-cancel">${this._esc(this._t("cancel"))}</button><button class="primary" id="folder-save">${this._esc(this._t("save"))}</button></div>
    </div>`;
    overlay.classList.add("open");
    const close = () => overlay.classList.remove("open");
    modal.querySelector("#folder-close")?.addEventListener("click", close);
    modal.querySelector("#folder-cancel")?.addEventListener("click", close);
    modal.querySelector("#folder-delete")?.addEventListener("click", async () => {
      if (!folder || !window.confirm(this._t("delete_folder_confirm"))) return;
      const folders = this._chatFolders.filter((item) => item.id !== folder.id);
      await this._api("save_chat_folders", "POST", { folders });
      this._chatFolders = folders;
      this._folderOptions = { ...this._folderOptions, folder_order: (this._folderOptions.folder_order || []).filter((id) => id !== folder.id) };
      if (this._activeFolderId === folder.id) this._activeFolderId = this._folderTabDefinitions()[0]?.id || "all";
      close(); this._renderContacts();
    });
    modal.querySelector("#folder-save")?.addEventListener("click", async () => {
      const name = modal.querySelector("#folder-name")?.value.trim();
      if (!name) return;
      const numbers = [...modal.querySelectorAll("[data-folder-number]:checked")].map((el) => el.dataset.folderNumber);
      const next = { id: current.id, name, rule: modal.querySelector("#folder-rule").value.trim(), icon: modal.querySelector("#folder-icon")?.value.trim() || "", numbers };
      const folders = folder ? this._chatFolders.map((item) => item.id === folder.id ? next : item) : [...this._chatFolders, next];
      await this._api("save_chat_folders", "POST", { folders });
      this._chatFolders = folders;
      if (folder) {
        const order = this._folderTabDefinitions().map(item => item.id).filter(id => id !== folder.id);
        const position = Math.max(0, Math.min(order.length, Number(modal.querySelector("#folder-position")?.value || 0)));
        order.splice(position, 0, folder.id);
        this._folderOptions = { ...this._folderOptions, folder_order: order };
        await this._api("save_chat_folder_options", "POST", this._folderOptions).catch(() => {});
      }
      this._activeFolderId = next.id;
      close(); this._renderContacts();
    });
  }

  _isChatSwipeEdge(row, x) {
    const rect = row.getBoundingClientRect();
    return x <= rect.left + CHAT_SWIPE_EDGE || x >= rect.right - CHAT_SWIPE_EDGE;
  }

  _swipeClose(wrap) {
    const inner = wrap.querySelector(".swipe-inner");
    inner.classList.add("snapping");
    inner.style.transform = "";
    wrap.style.removeProperty("--swipe-progress");
    delete wrap.dataset.side;
    this._openSwipe = null;
  }

  _initSwipe(list) {
    const previous = this._openSwipe;
    this._openSwipe = null;
    list.querySelectorAll(".swipe-wrap").forEach(wrap => {
      const inner = wrap.querySelector(".swipe-inner");
      const actions = wrap.querySelector(".swipe-actions-left");
      let startX, startY, initial, width, offset;
      let tracking = false, horizontal = false;
      const position = x => {
        wrap.dataset.side = x > 0 ? "left" : "right";
        const progress = Math.min(1, Math.abs(x) / width);
        wrap.style.setProperty("--swipe-progress", progress);
        inner.style.transform = `translateX(${x}px)`;
      };
      if (previous?.dataset.number === wrap.dataset.number) {
        this._openSwipe = wrap;
        width = actions.offsetWidth;
        if (width) position((previous.dataset.side === "left" ? 1 : -1) * width);
        else this._openSwipe = null;
      }
      inner.addEventListener("touchstart", event => {
        const touch = event.touches[0];
        startX = touch.clientX;
        startY = touch.clientY;
        width = actions.offsetWidth;
        initial = this._openSwipe === wrap ? (wrap.dataset.side === "left" ? width : -width) : 0;
        tracking = !this._chatSelection && width > 0 && (initial !== 0 || this._isChatSwipeEdge(wrap, startX));
        horizontal = false;
      }, { passive: true });
      inner.addEventListener("touchmove", event => {
        if (!tracking || this._chatSelection) return;
        const touch = event.touches[0];
        const dx = touch.clientX - startX;
        if (!horizontal) {
          const dy = touch.clientY - startY;
          if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
          if (Math.abs(dy) >= Math.abs(dx)) { tracking = false; return; }
          horizontal = true;
          this._cancelChatPress?.();
          if (this._openSwipe && this._openSwipe !== wrap) this._swipeClose(this._openSwipe);
          inner.classList.remove("snapping");
        }
        if (event.cancelable) event.preventDefault();
        offset = Math.max(-width, Math.min(width, initial + dx));
        position(offset);
      }, { passive: false });
      const finish = cancelled => {
        tracking = false;
        if (!horizontal) return;
        horizontal = false;
        const snap = cancelled ? initial : Math.abs(offset) > width * .4 ? Math.sign(offset) * width : 0;
        if (!snap) return this._swipeClose(wrap);
        this._openSwipe = wrap;
        inner.classList.add("snapping");
        position(snap);
      };
      inner.addEventListener("touchend", () => finish(false));
      inner.addEventListener("touchcancel", () => finish(true));
    });
  }

  _showMsgCtxMenu(e, bubble) {
    try {
      this.shadowRoot.querySelector(".msg-ctx-menu")?.remove();
      if (!bubble) { console.error("no bubble"); return; }
      const msgId = parseInt(bubble.dataset.id);

      const isMessagePinned = bubble.dataset.messagePinned === "1";
      const isOut = bubble.classList.contains("outgoing");
      const text = bubble.querySelector(".msg-text")?.textContent || "";

      const menu = document.createElement("div");
      menu.className = "msg-ctx-menu";
      menu.innerHTML = `
        <button class="msg-ctx-item" data-action="forward"><ha-icon icon="mdi:share"></ha-icon> ${this._t("forward")}</button>
        <button class="msg-ctx-item" data-action="select"><ha-icon icon="mdi:checkbox-marked-circle-outline"></ha-icon> ${this._t("selectMsg")}</button>
        <button class="msg-ctx-item" data-action="copy"><ha-icon aria-hidden="true" icon="mdi:content-copy"></ha-icon> ${this._t("copy")}</button>
        <button class="msg-ctx-item" data-action="pin-message"><ha-icon icon="${isMessagePinned ? 'mdi:pin-off-outline' : 'mdi:pin-outline'}" aria-hidden="true"></ha-icon> ${this._t(isMessagePinned ? "unpin" : "pin")}</button>
        <button class="msg-ctx-item danger" data-action="delete"><ha-icon aria-hidden="true" icon="mdi:delete-outline"></ha-icon> ${this._t("delete_msg")}</button>
      `;

      const rect = bubble.getBoundingClientRect();
      this.shadowRoot.appendChild(menu);
      const mw = menu.offsetWidth, mh = menu.offsetHeight;

      // Чужие — меню справа от пузырька, свои — меню слева от пузырька
      const x = isOut ? rect.left - mw + 20 : rect.right - 20;
      let y = rect.bottom - 10;
      if (y + mh > window.innerHeight - 8) y = rect.top - mh + (mh * 0.25);
      this._positionMenu(menu, x, y);

      menu.querySelectorAll(".msg-ctx-item").forEach(item => {
        item.addEventListener("click", async () => {
          menu.remove();
          const action = item.dataset.action;
          if (action === "forward") {
            await library(this,"forward",this._activeNumber,[msgId]).catch(e=>this._showToast(e.message));
          } else if (action === "select") {
            this._messageTools("select", msgId);
          } else if (action === "copy") {
            const ok = await this._copyToClipboard(text);
            this._showToast(this._t(ok ? "copied" : "copy_failed"));
          } else if (action === "pin-message") {
            try {
              await this._api(`${isMessagePinned ? "unpin_message" : "pin_message"}/${msgId}`, "POST");
            } catch (error) {
              this._showToast(error.message);
              return;
            }
            const msg = this._messages.find(m => m.id === msgId);
            if (msg) {
              const updated = {...msg, ...this._messageView?.page.get(msgId), is_message_pinned: isMessagePinned ? 0 : 1};
              this._messages = this._messages.map(m => m.id === msgId ? updated : m);
            }
            this._renderMessages();
          } else if (action === "delete") {
            if (!confirm(this._t("delete_msg") + "?")) return;
            await this._deleteMsg(msgId);
          }
        });
      });

      const close = (ev) => {
        if (!ev.composedPath().includes(menu)) { menu.remove(); document.removeEventListener("pointerdown", close); }
      };
      document.addEventListener("pointerdown", close);
      menu.addEventListener("click", () => document.removeEventListener("pointerdown", close), {once:true});
      menu.onkeydown = event => {
        if (event.key === "Escape") {
          document.removeEventListener("pointerdown", close);
          menu.remove();
        }
      };
      menu.querySelector("button").focus({preventScroll:true});
    } catch(err) {
      console.error("_showMsgCtxMenu error:", err);
    }
  }


  _showPinnedMessages() {
    this.shadowRoot.querySelector(".pinned-dialog")?.remove();
    const pins = this._messages.filter(m => m.is_message_pinned);
    if (!pins.length) return;
    const overlay = document.createElement("div");
    overlay.className = "pinned-dialog";
    overlay.style.cssText = "position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.62);display:flex;align-items:center;justify-content:center;padding:var(--popup-top) var(--popup-right) var(--popup-bottom) var(--popup-left)";
    const sheet = document.createElement("div");
    sheet.style.cssText = "position:relative;width:min(720px,100%);max-height:min(85dvh,760px,var(--popup-height));display:flex;flex-direction:column;background:var(--card,#202020);color:var(--text,#fff);border:1px solid var(--line,#444);border-radius:16px;overflow:hidden;box-shadow:0 16px 50px rgba(0,0,0,.5)";
    const head = document.createElement("div");
    head.style.cssText = "display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--line,#444);font-weight:600";
    head.innerHTML = `<span><ha-icon aria-hidden="true" icon="mdi:pin-outline"></ha-icon> ${this._t("pinned_messages")} · ${pins.length}</span><button style="border:0;background:none;color:inherit;font-size:24px;cursor:pointer">×</button>`;
    const list = document.createElement("div");
    list.style.cssText = "overflow:auto;overflow-wrap:anywhere;padding:12px;display:flex;flex-direction:column;gap:8px";
    let last = "";
    for (const m of pins) {
      const day = this._fmtDateLabel(m.date);
      if (day !== last) { const d = document.createElement("div"); d.textContent = day; d.style.cssText = "text-align:center;color:var(--sub);font-size:12px;margin:8px"; list.appendChild(d); last = day; }
      const item = document.createElement("button");
      item.textContent = m.text || "";
      item.style.cssText = `text-align:left;border:0;border-radius:12px;padding:10px 12px;background:${m.direction === "out" ? "var(--accent)" : "var(--bg,#151515)"};color:var(--text,#fff);cursor:pointer;white-space:pre-wrap`;
      item.addEventListener("click", () => { overlay.remove(); this._jumpToMessage(m.id, true); });
      list.appendChild(item);
    }
    head.querySelector("button").addEventListener("click", () => overlay.remove());
    overlay.addEventListener("click", e => { if (e.target === overlay) overlay.remove(); });
    const toBottom = document.createElement("button");
    toBottom.type = "button";
    toBottom.title = "К последнему закрепу";
    toBottom.setAttribute("aria-label", "К последнему закрепу");
    toBottom.innerHTML = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
    toBottom.style.cssText = "display:none;position:absolute;right:18px;bottom:16px;width:42px;height:42px;align-items:center;justify-content:center;border:1px solid rgba(255,255,255,.22);border-radius:50%;background:rgba(110,110,110,.72);color:#fff;box-shadow:0 4px 14px rgba(0,0,0,.3);cursor:pointer;z-index:2";
    const updateBottomButton = () => { toBottom.style.display = list.scrollTop < list.scrollHeight - list.clientHeight - 80 ? "flex" : "none"; };
    list.addEventListener("scroll", updateBottomButton, { passive: true });
    toBottom.addEventListener("click", () => list.scrollTo({ top: list.scrollHeight, behavior: "smooth" }));
    sheet.append(head, list, toBottom); overlay.appendChild(sheet); this.shadowRoot.appendChild(overlay);
    requestAnimationFrame(() => {
      list.scrollTop = list.scrollHeight;
      requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
      updateBottomButton();
    });
  }

  _openPeopleEditor() {
    const overlay = this.shadowRoot.getElementById("contact-modal-overlay");
    const modal = this.shadowRoot.getElementById("contact-modal");
    if (!overlay || !modal) return;
    const manual = new Set(this._folderOptions.people_manual || []);
    const excluded = new Set(this._folderOptions.people_excluded || []);
    modal.innerHTML = `<div class="contact-form" style="padding:20px">
      <div class="contact-form-header"><h2><ha-icon aria-hidden="true" icon="mdi:account-outline"></ha-icon> ${this._esc(this._t("people_folder"))}</h2></div>
      <label class="folder-editor-chat folder-editor-enabled"><input type="checkbox" id="people-enabled-toggle" ${this._folderOptions.people_enabled ? "checked" : ""}/> <span>${this._esc(this._t("enable_people_folder"))}</span></label>
      <p class="form-help">${this._esc(this._t("people_folder_help"))}</p>
      <div class="folder-editor-list">${this._contacts.map((chat) => { const checked = !excluded.has(chat.number) && (manual.has(chat.number) || this._isInPeopleFolder(chat)); return `<label class="folder-editor-chat"><input type="checkbox" data-people-number="${this._esc(chat.number)}" ${checked ? "checked" : ""}/><span>${this._esc(chat.contact_name || chat.number)}</span></label>`; }).join("")}</div>
      <div class="contact-form-actions"><button id="people-cancel">${this._esc(this._t("cancel"))}</button><button class="primary" id="people-save">${this._esc(this._t("save"))}</button></div>
    </div>`;
    overlay.classList.add("open");
    const close = () => overlay.classList.remove("open");
    modal.querySelector("#people-cancel")?.addEventListener("click", close);
    modal.querySelector("#people-save")?.addEventListener("click", async () => {
      const selected = new Set([...modal.querySelectorAll("[data-people-number]:checked")].map((el) => el.dataset.peopleNumber));
      const auto = new Set(this._contacts.filter((chat) => !this._isBrandChat(chat)).map((chat) => chat.number));
      const options = { ...this._folderOptions,
        people_enabled: modal.querySelector("#people-enabled-toggle")?.checked === true,
        people_manual: [...selected].filter((number) => !auto.has(number)),
        people_excluded: [...auto].filter((number) => !selected.has(number)),
      };
      await this._api("save_chat_folder_options", "POST", options);
      this._folderOptions = options; close(); this._renderContacts();
    });
  }
  _updatePinnedBanner() {
    const area = this.shadowRoot?.getElementById("messages-area");
    const banner = this.shadowRoot?.getElementById("pinned-banner");
    if (!area || !banner) return;
    // Keep the banner synchronized with the message that has just been
    // passed while scrolling.  The list is rendered chronologically, so the
    // last pinned bubble above the viewport is the current Telegram-style
    // pinned item (at the bottom this naturally becomes the newest pin).
    const pins = this._messageView?.pins;
    if (!pins?.length) { banner.classList.remove("visible"); return; }
    if (performance.now() >= this._pinnedCycleLockUntil) {
      const boundary = area.getBoundingClientRect().top + 16;
      const visible = [...area.querySelectorAll(".msg-bubble")].find(r => r.getBoundingClientRect().top > boundary);
      const position = visible ? Number(visible.dataset.position) : this._messageView.end;
      let passed = pins.findLastIndex(m => this._messageView.positions.get(m.id) < position);
      // At the very top, point to the first (oldest) pinned message that is
      // still ahead of the user; otherwise use the last one already passed.
      const target = pins[Math.max(0, passed)];
      const descendingIndex = pins.length - 1 - Math.max(0, passed);
      this._pinnedCycle = descendingIndex;
      this._pinnedCurrentId = target?.id;
    }
    const descendingPins = [...pins].reverse();
    const current = descendingPins[this._pinnedCycle % descendingPins.length];
    const jump = this.shadowRoot.getElementById("pinned-text");
    if (jump) jump.textContent = current?.text || this._t("pinned_messages");
    const list = this.shadowRoot.getElementById("pinned-list");
    if (list) { list.title = `${this._t("pinned_messages")} (${pins.length})`; list.setAttribute("aria-label", list.title); }
  }

  _updateScrollBottomButton() {
    const area = this.shadowRoot?.getElementById("messages-area");
    const button = this.shadowRoot?.getElementById("scroll-bottom-btn");
    if (!area || !button) return;
    const away = area.scrollHeight - area.scrollTop - area.clientHeight;
    button.classList.toggle("visible", away > 180);
  }

  _finishChatEntry() {
    this._openingChat?.forEach(animation => animation.cancel());
    this._openingChat = null;
    this.shadowRoot.getElementById("root").classList.remove("chat-swipe-preview");
  }

  _initChatGestures() {
    const chat = this.shadowRoot?.getElementById("chat");
    const area = this.shadowRoot?.getElementById("messages-area");
    if (!chat || !area || this._chatGesturesBound) return;
    this._chatGesturesBound = true;
    let startX = 0;
    let startY = 0;
    let mode = null;
    let backOffset = 0;
    let pointerActive = false;
    const root = this.shadowRoot?.getElementById("root");

    const mobile = () => window.matchMedia?.("(max-width: 580px)")?.matches !== false;
    const contacts = root.querySelector(".contacts");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let settling = false;
    const setProgress = progress => {
      chat.style.transform = `translate3d(${progress * 100}%,0,0)`;
      if (!reduced.matches) {
        contacts.style.transform = `translate3d(${(progress - 1) * 22}%,0,0)`;
        contacts.style.opacity = .68 + .32 * progress;
      }
    };
    const reset = async (complete = false) => {
      this._chatGestureToken++;
      this._chatGestureMoved = false;
      const wasBack = mode === "back";
      mode = null;
      if (!wasBack) return;
      settling = true;
      const target = complete ? 1 : 0;
      const timing = { duration: reduced.matches ? 0 : 120 + 160 * Math.abs(target - backOffset), easing: "cubic-bezier(.2,.8,.25,1)" };
      const layers = [chat, contacts];
      const frames = layers.map(el => ({ transform: el.style.transform || "none", opacity: el.style.opacity || "1" }));
      setProgress(target);
      await Promise.allSettled(layers.map((el, i) => el.animate([frames[i], {
        transform: el.style.transform || "none", opacity: el.style.opacity || "1",
      }], timing).finished));
      if (complete) this.shadowRoot.getElementById("back-btn").click();
      root.classList.remove("chat-swipe-preview");
      chat.style.transform = contacts.style.transform = contacts.style.opacity = "";
      backOffset = 0;
      settling = false;
    };
    const begin = (event) => {
      const touch = event.touches?.[0] || event;
      if (settling || !mobile() || !this._activeNumber || !touch) return;
      const target = event.target;
      if (target?.closest?.("a.msg-link")) { mode = "link"; return; }
      if (target?.closest?.("textarea, input, button, .pinned-banner")) { mode = "native"; return; }
      startX = touch.clientX;
      startY = touch.clientY;
      mode = null;
      this._chatGestureMoved = false;
    };
    const move = (event) => {
      const touch = event.touches?.[0] || event;
      if (settling || !mobile() || !this._activeNumber || !touch) return;
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      if (!mode) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        this._chatGestureMoved = true;
        // The whole chat surface participates, like folder paging. Vertical
        // movement remains native scrolling; horizontal intent is captured
        // only once it is clearly dominant.
        if (dx > 8 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          mode = "back";
          // The capture-phase swipe handler can stop bubble pointermove
          // events before a message cancels its long-press timer.
          this.shadowRoot.querySelectorAll(".msg-bubble").forEach((bubble) => {
            if (bubble.__longPressTimer) {
              clearTimeout(bubble.__longPressTimer);
              bubble.__longPressTimer = null;
            }
          });
          this._finishChatEntry();
          root.classList.add("chat-swipe-preview");
        } else {
          mode = "native";
        }
      }
      if (mode === "back") {
        event.preventDefault();
        event.stopPropagation();
        backOffset = Math.min(1, Math.max(0, dx / chat.clientWidth));
        setProgress(backOffset);
      }
    };
    const end = () => {
      if (mode === "back") reset(backOffset >= .28);
      else mode = null;
    };
    chat.addEventListener("touchstart", (event) => { if (!pointerActive) begin(event); }, { capture: true, passive: true });
    chat.addEventListener("touchmove", (event) => { if (!pointerActive) move(event); }, { capture: true, passive: false });
    chat.addEventListener("touchend", () => { if (!pointerActive) end(); }, { capture: true, passive: true });
    chat.addEventListener("touchcancel", () => { if (!pointerActive) reset(); }, { capture: true, passive: true });
    // Pointer Events are more reliable in modern iOS/Android WebViews. Keep
    // touch listeners above as a fallback for older embedded browsers, but
    // never process both streams for the same gesture.
    chat.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "touch" || pointerActive) return;
      pointerActive = true;
      begin(event);
    }, { capture: true, passive: true });
    chat.addEventListener("pointermove", (event) => {
      if (event.pointerType === "touch" && pointerActive) move(event);
    }, { capture: true, passive: false });
    chat.addEventListener("pointerup", (event) => {
      if (event.pointerType !== "touch" || !pointerActive) return;
      pointerActive = false;
      end();
    }, { capture: true, passive: true });
    chat.addEventListener("pointercancel", (event) => {
      if (event.pointerType !== "touch" || !pointerActive) return;
      pointerActive = false;
      reset();
    }, { capture: true, passive: true });
  }

  _showScrollDate(area) {
    const badge = this.shadowRoot.querySelector(".floating-date");
    const dates = this._dateDividers;
    const top = area.getBoundingClientRect().top + (area.classList.contains("has-pinned-banner") ? 62 : 0);
    let lo = 0, hi = dates.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (dates[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
      else hi = mid;
    }
    clearTimeout(this._dateTimer);
    const visible = lo > 0 && area.scrollHeight - area.clientHeight - area.scrollTop > 4;
    badge.classList.toggle("visible", visible);
    if (!visible) return;
    badge.textContent = dates[lo - 1].textContent;
    this._dateTimer = setTimeout(() => badge.classList.remove("visible"), 850);
  }

  _renderMessages() {
    // Защита от гонки: пока показан оверлей (статус модема/телефонная
    // книга), эта функция не должна трогать шапку/send-bar вообще —
    // не важно откуда её вызвали (таймер статуса, event-поллинг, прямой
    // вызов). Раньше каждое место вызова проверялось отдельно, и было
    // легко забыть какой-то один — теперь проверка тут, в одном месте.
    if (this._activeTab === "status" || this._activeTab === "phonebook") return;

    const area = this.shadowRoot.getElementById("messages-area");
    this._initChatGestures();
    const titleEl = this.shadowRoot.getElementById("chat-title");
    const subEl = this.shadowRoot.getElementById("chat-subtitle");
    const delBtn = this.shadowRoot.getElementById("delete-contact-btn");
    const muteBtn = this.shadowRoot.getElementById("mute-contact-btn");
    const callBtn = this.shadowRoot.getElementById("call-contact-btn");
    const profileAvatar = this.shadowRoot.getElementById("chat-profile-avatar");
    if (!area) return;

    const sendBar = this.shadowRoot.getElementById("send-bar");

    this.shadowRoot.getElementById("find-chat").hidden = !this._activeNumber;
    if (!this._activeNumber) {
      area.style.background = "";
      this._previewObserver?.disconnect();
      this._visiblePreviews.clear();
      this._messages = [];
      this._messageTools();
      this._dateDividers = [];
      this._messageView = null;
      this.shadowRoot.querySelector(".floating-date").classList.remove("visible");
      this.shadowRoot.getElementById("pinned-banner")?.classList.remove("visible");
      this.shadowRoot.getElementById("scroll-bottom-btn")?.classList.remove("visible");
      area.classList.remove("has-pinned-banner");
      titleEl && (titleEl.textContent = this._t("select_dialog"));
      subEl && (subEl.textContent = "");
      delBtn && (delBtn.style.display = "none");
      muteBtn && (muteBtn.style.display = "none");
      callBtn && (callBtn.style.display = "none");
      profileAvatar && (profileAvatar.style.display = "none");
      sendBar && (sendBar.style.display = "none");
      area.innerHTML = `
        <div class="empty">
          <svg width="60" height="60" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
          </svg>
          <p>${this._t("select_dialog_left")}</p>
        </div>`;
      return;
    }

    sendBar && (sendBar.style.display = "");
    this._restoreDraftUI();
    const contact = this._contacts.find((c) => c.number === this._activeNumber);
    const count = contact?.total ?? this._messages.length;
    titleEl && (titleEl.textContent = contact?.contact_name || this._activeNumber);
    if (subEl) subEl.textContent = this._loadingChat ? this._t("loading_status") : this._t("messages_count", count);
    if (profileAvatar) {
      const avatar = this._avatarFor(contact);
      const brand = avatar ? "" : this._brandLogoFor(contact);
      const brandSrc = this._brandAssetSrc(brand);
      if (brand && !brandSrc) this._ensureBrandAsset(brand);
      profileAvatar.style.display = "flex";
      profileAvatar.innerHTML = avatar
        ? `<img src="${this._esc(avatar)}" alt="" />`
        : brandSrc
          ? `<img src="${this._esc(brandSrc)}" alt="" />`
        : this._esc((contact?.contact_name || this._activeNumber).slice(0, 1).toUpperCase());
    }
    delBtn && (delBtn.style.display = "");
    muteBtn && (muteBtn.style.display = "");
    this._updateMuteBtn(contact?.is_muted || false);
    if (callBtn) {
      callBtn.style.display = this._status?.call_enabled ? "" : "none";
    }
    const starFilterBtn = this.shadowRoot.getElementById("star-filter-btn");
    if (starFilterBtn) starFilterBtn.style.display = "";
    const pinned = this._messages
      .filter(m => m.is_message_pinned)
      .sort((a, b) => new Date(b.date) - new Date(a.date) || Number(b.id) - Number(a.id));
    const pinnedBanner = this.shadowRoot.getElementById("pinned-banner");
    if (pinnedBanner) {
      pinnedBanner.classList.toggle("visible", pinned.length > 0);
      const jump = this.shadowRoot.getElementById("pinned-text");
      const list = this.shadowRoot.getElementById("pinned-list");
      const item = pinned[this._pinnedCycle % Math.max(1, pinned.length)];
      if (jump) jump.textContent = item?.text || this._t("pinned_messages");
      if (list) { list.title = `${this._t("pinned_messages")} (${pinned.length})`; list.setAttribute("aria-label", list.title); }
    }
    area.classList.toggle("has-pinned-banner", pinned.length > 0);

    if (this._cachedOnly && subEl) subEl.textContent = this._t("cachedHistory");
    if (this._loadingChat === this._activeNumber && !this._cachedOnly) {
      this._messageView = null;
      this._dateDividers = [];
      area.innerHTML = this._loadingRows(5);
      return;
    }
    const messages = this._starFilterActive ? this._messages.filter(m => m.is_starred) : this._messages;
    const previous = this._messageView;
    const sameView = previous && previous.number === this._activeNumber &&
      previous.starred === this._starFilterActive && !this._firstRender;
    const day = this._fmtDateLabel(messages.at(-1)?.date);
    if (sameView && previous.day === day && previous.locale === this._locale?.code) {
      if (previous.source === this._messages) return;
      if (previous.rows.length === messages.length && previous.start !== undefined &&
          messages.every((m,i) => {
            const old = previous.rows[i];
            return old.id === m.id && old.is_read === m.is_read && old.text === m.text &&
              old.date === m.date && old.is_starred === m.is_starred && old.is_message_pinned === m.is_message_pinned;
          })) {
        if (!this._starFilterActive) this._messages = previous.rows;
        return;
      }
    }
    const atBottom = !sameView || area.scrollHeight - area.scrollTop - area.clientHeight < 80;
    const positions = new Map(messages.map((m,i) => [m.id,i]));
    this._messageView = {
      number:this._activeNumber, starred:this._starFilterActive, source:this._messages,
      rows:messages, positions, pins:pinned, page:new Map(), day, locale:this._locale?.code,
      lastId:messages.at(-1)?.id ?? 0, previousId:sameView ? previous.lastId : null,
    };
    if (this._selectedIds) {
      for (const id of this._selectedIds) if (!positions.has(id)) this._selectedIds.delete(id);
    }
    if (!messages.length) {
      this._messageTools();
      this._dateDividers = [];
      this.shadowRoot.querySelector(".floating-date").classList.remove("visible");
      this._firstRender = false;
      area.innerHTML = `<div class="empty"><p>${this._esc(this._openChatError || this._t("no_messages"))}</p></div>`;
      return;
    }
    const start = atBottom ? messages.length - 96 : positions.get(previous.rows[previous.start]?.id) ?? previous.start ?? 0;
    this._renderHistoryWindow(area, start, atBottom ? "bottom" : "anchor");
  }

  _jumpToMessage(id, highlight = false) {
    const view = this._messageView;
    const index = view?.positions.get(id);
    if (index === undefined) return;
    const area = this.shadowRoot.getElementById("messages-area");
    const bubble = area.querySelector(`.msg-bubble[data-id="${id}"]`);
    if (!bubble) {
      this._renderHistoryWindow(area, index - 48, {id, highlight});
      return;
    }
    bubble.scrollIntoView({block:"center"});
    if (highlight) {
      bubble.classList.add("pinned-highlight");
      setTimeout(() => bubble.classList.remove("pinned-highlight"), 1000);
    }
  }

  _shiftHistory(area) {
    const view = this._messageView;
    if (!view || view.loading || view.rows.length <= 96 || !area.clientHeight || this._activeTab !== "chats") return;
    const first = area.querySelector(".msg-bubble");
    if (!first) return;
    const top = area.getBoundingClientRect().top;
    const firstY = first.getBoundingClientRect().top - top;
    const lastY = area.lastElementChild.matches(".history-gap") ? area.lastElementChild.previousElementSibling : area.lastElementChild;
    const endY = lastY.getBoundingClientRect().bottom - top;
    if (view.start > 0 && firstY > -700) {
      const skip = firstY > area.clientHeight ? Math.floor(firstY / 94) : 0;
      this._renderHistoryWindow(area, view.start - 40 - skip, "anchor");
    } else if (view.end < view.rows.length && endY < area.clientHeight + 700) {
      const skip = endY < 0 ? Math.floor(-endY / 94) : 0;
      this._renderHistoryWindow(area, view.start + 40 + skip, "anchor");
    }
  }

  async _renderHistoryWindow(area, requested, mode) {
    const view = this._messageView;
    const total = view.rows.length;
    const start = Math.max(0, Math.min(requested, total - 96));
    const end = Math.min(start + 96, total);
    const windowRows = view.rows.slice(start, end);
    const missing = windowRows.filter(m => m.text === undefined && !view.page.has(m.id));
    const ticket = view.loading = {};
    if (missing.length) {
      try {
        const records = await this._api("history_page", "POST", {number:view.number, ids:missing.map(m => m.id)});
        if (this._messageView !== view || view.loading !== ticket) return;
        for (const row of records) view.page.set(row.id, row);
        if (records.length !== missing.length) {
          view.loading = null;
          this._requestSync(true);
          return;
        }
      } catch (error) {
        if (this._messageView === view && view.loading === ticket) {
          view.loading = null;
          this._showToast(error.message);
        }
        return;
      }
    }
    const messages = windowRows.map(m => m.text === undefined ? view.page.get(m.id) : m);
    view.page = new Map(messages.map(m => [m.id,m]));
    const oldTop = area.scrollTop;
    const atBottom = mode === "bottom";
    const appended = atBottom && view.previousId !== null && view.lastId > view.previousId;
    const previousId = view.previousId;
    view.previousId = null;
    const boundsTop = area.getBoundingClientRect().top;
    const anchor = mode === "anchor" && [...area.querySelectorAll(".msg-bubble")].find(el =>
      el.getBoundingClientRect().bottom > boundsTop && el.getBoundingClientRect().top < boundsTop + area.clientHeight);
    const y = anchor ? anchor.getBoundingClientRect().top : 0;
    view.start = start;
    view.end = end;
    view.loading = null;
    const labels = messages.map(m => this._fmtDateLabel(m.date));
    const grouped = messages.map((m, i) => {
      if (!i || labels[i] !== labels[i-1] || m.direction !== messages[i-1].direction) return false;
      const gap = Date.parse(m.date) - Date.parse(messages[i-1].date);
      return gap >= 0 && gap <= 300000;
    });
    let html = start ? `<div class="history-gap" style="height:${start*94}px"></div>` : "";
    for (const [i, m] of messages.entries()) {
      if (labels[i] && labels[i] !== labels[i-1]) {
        html += `<div class="date-divider"><span>${this._esc(labels[i])}</span></div>`;
      }
      const isOut = m.direction === "out";
      const code = !isOut && confirmationCode(m.text);
      const arrival = appended && m.id > previousId;
      html += `
        <div class="msg-bubble ${isOut ? "outgoing" : (!m.is_read ? "unread" : "")}${grouped[i] ? " grouped" : ""}${grouped[i+1] ? " group-next" : ""}${arrival ? " msg-new" : ""}" data-position="${start+i}" data-id="${m.id}" data-starred="${m.is_starred ? '1' : '0'}" data-message-pinned="${m.is_message_pinned ? '1' : '0'}">
          <div class="msg-text">${linkifyMessage(m.text, (value) => this._esc(value))}</div>
          ${code ? `<button class="code-copy" data-code="${code}"><ha-icon icon="mdi:content-copy"></ha-icon>${this._t("copyCode")} · ${code}</button>` : ""}
          <div class="msg-meta">
            ${!isOut && !m.is_read ? '<span class="msg-unread-dot"></span>' : ""}
            ${m.is_message_pinned ? '<span style="font-size:11px;margin-right:2px"><ha-icon aria-hidden="true" icon="mdi:pin-outline"></ha-icon></span>' : ''}${m.is_starred ? '<span style="font-size:11px;margin-right:2px"><ha-icon aria-hidden="true" icon="mdi:star"></ha-icon></span>' : ''}<span class="msg-date">${this._formatFull(m.date)}</span>
            ${isOut ? '<span style="font-size:11px;color:rgba(255,255,255,.7)"><ha-icon aria-hidden="true" icon="mdi:check"></ha-icon></span>' : ""}
          </div>
        </div>`;
    }
    if (end < total) html += `<div class="history-gap" style="height:${(total-end)*94}px"></div>`;
    area.innerHTML = html;
    this._syncMessageTools();
    this._attachPreviews(area);
    this._dateDividers = area.querySelectorAll(".date-divider");
    if (!this._pinnedScrollBound) {
      area.addEventListener("scroll", () => {
        this._shiftHistory(area);
        this._updatePinnedBanner();
        this._updateScrollBottomButton();
        this._showScrollDate(area);
      }, { passive: true });
      this._pinnedScrollBound = true;
    }
    requestAnimationFrame(() => { this._updatePinnedBanner(); this._updateScrollBottomButton(); });



    area.querySelectorAll(".msg-bubble").forEach((bubble) => {
      let ltimer = null, startX = 0, startY = 0, longPressed = false;

      bubble.querySelectorAll("a.msg-link").forEach((link) => {
        // Link taps must not trigger message copy or the long-press menu.
        link.addEventListener("pointerdown", (event) => event.stopPropagation());
        link.addEventListener("click", (event) => event.stopPropagation());
        link.addEventListener("contextmenu", (event) => event.stopPropagation());
      });

      bubble.addEventListener("pointerdown", (e) => {
        longPressed = false;
        if (e.pointerType === "mouse" || e.button !== 0) return;
        startX = e.clientX; startY = e.clientY;
        const gestureToken = this._chatGestureToken;
        ltimer = setTimeout(() => {
          if (gestureToken !== this._chatGestureToken || this._chatGestureMoved || !this._activeNumber || !bubble.isConnected) return;
          longPressed = true;
          bubble.__longPressTimer = null;
          fireHaptic("medium");
          this._showMsgCtxMenu(e, bubble);
        }, 700);
        bubble.__longPressTimer = ltimer;
      });
      bubble.addEventListener("pointermove", (e) => {
        if (Math.abs(e.clientX - startX) > 10 || Math.abs(e.clientY - startY) > 10) {
          clearTimeout(ltimer);
          bubble.__longPressTimer = null;
        }
      });
      bubble.addEventListener("pointerup", () => { clearTimeout(ltimer); bubble.__longPressTimer = null; });
      bubble.addEventListener("pointercancel", () => { clearTimeout(ltimer); bubble.__longPressTimer = null; });
      bubble.addEventListener("click", async (event) => {
        if (longPressed) return;
        if (event.target.closest("a.msg-link")) return;
        // Mouse clicks are for selecting text; touch taps still copy the
        // complete message as before.
        if (event.pointerType === "mouse" || (event.pointerType !== "touch" && window.matchMedia?.("(hover: hover) and (pointer: fine)")?.matches)) return;
        const text = bubble.querySelector(".msg-text")?.textContent || "";
        try {
          if (navigator.clipboard && location.protocol === "https:") {
            await navigator.clipboard.writeText(text);
          } else {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.style.cssText = "position:fixed;top:-999px;left:-999px";
            document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove();
          }
          bubble.classList.add("copied");
          setTimeout(() => bubble.classList.remove("copied"), 800);
          this._showToast(this._t("copied"));
        } catch { this._showToast(this._t("copy_failed")); }
      });
      bubble.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        if (e.button === 2 && e.pointerType !== "touch") this._showMsgCtxMenu(e, bubble);
      });
    });



    // Скроллим вниз при первом открытии чата или если пользователь уже внизу
    if (atBottom) area.scrollTop = area.scrollHeight;
    else if (mode === "anchor") {
      const next = anchor && area.querySelector(`.msg-bubble[data-id="${anchor.dataset.id}"]`);
      area.scrollTop = next ? area.scrollTop + next.getBoundingClientRect().top - y : oldTop;
    } else this._jumpToMessage(mode.id, mode.highlight);
    this._firstRender = false;
    if (mode === "anchor" && missing.length) {
      requestAnimationFrame(() => { if (view === this._messageView) this._shiftHistory(area); });
    }
    if (appended && atBottom && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const shift = Math.min(area.scrollTop - oldTop, area.clientHeight);
      if (shift > 0) {
        const bounds = area.getBoundingClientRect();
        const visible = [];
        for (const row of Array.from(area.children).reverse()) {
          if (row.getBoundingClientRect().bottom < bounds.top - shift) break;
          if (!row.classList.contains("msg-new")) visible.push(row);
        }
        for (const row of visible) {
          row.animate([{ transform: `translateY(${shift}px)` }, { transform: "translateY(0)" }],
            { duration: 250, easing: "cubic-bezier(.2,.8,.25,1)" });
        }
      }
    }
  }
}

customElements.define("sms-gammu-panel", SmsGammuPanel);







































