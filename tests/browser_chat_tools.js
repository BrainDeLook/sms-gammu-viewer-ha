// From the repository root, with Playwright and Chrome installed: node tests/browser_chat_tools.js
// All HTTP requests are intercepted. No connections to HA or a modem.
const {chromium} = require("playwright");
const fs = require("node:fs");
const assert = require("node:assert/strict");

(async () => {
  const browser = await chromium.launch({channel: "chrome"});
  try {
    for (const mobile of [true, false]) {
      const page = await browser.newPage({viewport:{width: mobile ? 375 : 1440, height: 812}, isMobile: mobile, hasTouch: mobile});
      page.setDefaultTimeout(3500);
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      page.on("dialog", dialog => dialog.accept());
      const chat = {number:"1234", last_text:"hello", last_incoming:"HELLO", last_date:"2026-12-15 12:00:00", unread:0, total:3};
      let messages = ["Код подтверждения: 001234","hello","HELLO again example.org/page"].map((text,i) => ({
        text, id:i+1, date:chat.last_date, is_read:1, direction:"in", number:chat.number
      }));
      let jobs = [], folders = [], previews = 0, mode = "manual";
      let misses = 0;
      let polls = 0;
      const calls = [];
      let finishPoll;
      await page.route("**/*", async route => {
        const url = new URL(route.request().url()), path = url.pathname.slice(1);
        if (url.hostname !== "panel.test") return route.abort();
        if (!path) return route.fulfill({contentType:"text/html", body:'<meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0"></body>'});
        if (!path.startsWith("api/")) return route.fulfill({contentType:"text/javascript", body: fs.readFileSync("custom_components/sms_gammu_viewer/frontend/"+path)});
        const cmd = path.split("/")[2];
        if (cmd === "call") calls.push(path.split("/")[3]);
        if (cmd === "delete") messages = messages.filter(m => m.id !== Number(path.split("/")[3]));
        if (cmd === "poll_now") {
          polls++;
          await new Promise(resolve => { finishPoll = resolve; });
          return route.fulfill({json:{ok:true}});
        }
        if (cmd === "backup") return route.fulfill({contentType:"application/octet-stream",body:"test snapshot"});
        if (cmd === "restore") {
          if (route.request().headers()["x-sms-restore"] !== "replace" || route.request().postData() !== "test snapshot")
            errors.push("invalid upload");
          return route.fulfill({json:{ok:true}});
        }
        const body = route.request().postDataJSON();
        if (cmd === "send") errors.push("unexpected immediate send");
        if (cmd === "save_chat_folders") folders = body.folders;
        if (cmd === "archive") chat.is_archived = body.enabled;
        if (cmd === "mute_for") chat.is_muted = body.seconds === 3600;
        if (cmd === "schedule") jobs.push({...body,id:1,state:"pending"});
        if (cmd === "cancel_scheduled") jobs = jobs.filter(j => j.id !== body.id);
        if (cmd === "delete_selected") messages = messages.filter(m => !body.ids.includes(m.id));
        if (cmd === "link_preview") {
          if (body.url === "https://example.org/missing") {
            misses++;
            return route.fulfill({status:422, json:{error:"unavailable"}});
          }
          previews++;
          assert.equal(body.automatic, mode === "auto");
          if (body.url !== "https://example.org/page") errors.push("wrong link");
        }
        if (cmd === "history_page") {
          if (body.ids.length > 96) errors.push("oversized page");
          const ids = new Set(body.ids);
          return route.fulfill({json:messages.filter(m => ids.has(m.id))});
        }
        if (cmd === "history_search") {
          return route.fulfill({json:messages.filter(m => m.text.includes(body.query)).map(m => m.id)});
        }
        if (cmd === "messages" && url.searchParams.get("view") === "index") {
          return route.fulfill({json:messages.map((m,i) =>
            i >= messages.length - 96 || m.is_message_pinned ? m : {id:m.id,is_read:1})});
        }
        const values = {
          link_preview: {host:"example.org", title:"<b>Title</b>", description:"Description",
            image:"data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="},
          contacts:[chat], chat_folders:folders, messages, scheduled:jobs, events:{events:[],last_id:0,panel_push:true},
          status:{link_preview_mode:mode,use_brand_logos:false,signal:{SignalPercent:80},network:{NetworkName:"Test"}},
          chat_folder_options:{brands_enabled:true,people_enabled:true},poll_interval:{interval:10}
        };
        return route.fulfill({json:values[cmd] ?? []});
      });
      await page.goto("http://panel.test/");
      await page.evaluate(async () => {
        await import("/panel.js");
        customElements.define("ha-icon", class extends HTMLElement {
          connectedCallback() {
            this.style.cssText = "display:inline-block;width:var(--mdc-icon-size,24px);height:var(--mdc-icon-size,24px)";
          }
        });
        const panel = document.createElement("sms-gammu-panel");
        const connection = Object.assign(new EventTarget(), {connected:true,async subscribeEvents(){return () => {}}});
        panel.hass = {connection,user:{is_admin:true},language:"ru",auth:{data:{access_token:"test"}}};
        panel._copyToClipboard = async value => { window.copied = value; return true; };
        document.body.appendChild(panel);
      });
      const el = selector => page.locator(selector).first();
      const tap = selector => mobile ? el(selector).tap() : el(selector).click();
      const checkDialog = async (top, bottom) => {
        const {width, height} = page.viewportSize();
        const box = await el("dialog.sms-tools[open]").boundingBox();
        assert.ok(Math.abs(box.x * 2 + box.width - width) < 2);
        assert.ok(Math.abs(box.y * 2 + box.height - height - top + bottom) < 2);
        assert.ok(box.y >= top && box.y + box.height <= height - bottom);
      };
      const context = async selector => {
        if (!mobile) return el(selector).click({button:"right"});
        const box = await el(selector).boundingBox();
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Input.dispatchTouchEvent", {type:"touchStart",touchPoints:[{x:box.x+box.width/2,y:box.y+box.height/2}]});
        await page.waitForTimeout(820);
        await cdp.send("Input.dispatchTouchEvent", {type:"touchEnd",touchPoints:[]});
        await page.waitForTimeout(200);
        await cdp.detach();
      };
      if (mobile) {
        await el(".contact-item").waitFor();
        await page.waitForFunction(() => document.querySelector("sms-gammu-panel")._toolsHeight > 0);
        await el("#contact-items").evaluate(scroller => { scroller.scrollTop = 0; });
        await el(".contact-item").tap({trial:true});
        const row = await el(".contact-item").boundingBox();
        const cdp = await page.context().newCDPSession(page);
        const touch = (type, dy) => cdp.send("Input.dispatchTouchEvent", {
          type, touchPoints: dy === undefined ? [] : [{x:row.x+row.width/2,y:row.y+row.height/2+dy}]
        });
        const pull = el(".pull-refresh");
        const initialY = row.y;
        const searchY = (await el("#search").boundingBox()).y;
        const header = await el(".contacts-header").boundingBox();
        const checkPullPosition = async () => {
          const icon = await pull.boundingBox();
          const search = await el("#search").boundingBox();
          const firstChat = await el(".contact-item").boundingBox();
          assert.ok(icon.y >= header.y + header.height);
          assert.ok(icon.y + icon.height <= search.y);
          assert.ok(Math.abs((firstChat.y - search.y) - (initialY - searchY)) < 1);
        };
        await touch("touchStart", 0);
        await touch("touchMove", 24);
        await page.waitForFunction(() => Number(getComputedStyle(
          document.querySelector("sms-gammu-panel").shadowRoot.querySelector(".pull-refresh")
        ).opacity) > 0);
        assert.equal(await pull.evaluate(icon => icon.classList.contains("ready")), false);
        await touch("touchMove", 46);
        await touch("touchMove", 84);
        await el(".pull-refresh.ready").waitFor();
        const armedY = (await el(".contact-item").boundingBox()).y;
        assert.ok(armedY > initialY + 35);
        await touch("touchMove", 156);
        await page.waitForFunction(y =>
          document.querySelector("sms-gammu-panel").shadowRoot.querySelector(".contact-item")
            .getBoundingClientRect().y > y + 10, armedY);
        const stretched = await el(".contact-item").boundingBox();
        assert.ok(stretched.y < armedY + 72);
        await checkPullPosition();
        assert.equal(polls, 0);
        const requested = page.waitForRequest(r => r.url().endsWith("/poll_now"));
        await touch("touchEnd");
        await requested;
        await el(".pull-refresh.loading").waitFor();
        assert.equal(await pull.evaluate(icon => getComputedStyle(icon.querySelector("svg")).animationName), "spin");
        await el("#search").evaluate(input => Promise.all(
          input.closest(".contact-scroll-chrome").getAnimations().map(animation => animation.finished)
        ));
        await checkPullPosition();
        assert.equal(polls, 1);
        finishPoll();
        await el(".pull-refresh.loading").waitFor({state:"detached"});
        assert.equal(await pull.evaluate(icon => getComputedStyle(icon).opacity), "0");
        assert.ok(Math.abs((await el(".contact-item").boundingBox()).y - initialY) < 1);
        assert.ok(Math.abs((await el("#search").boundingBox()).y - searchY) < 1);
        await cdp.detach();
      }
      await tap(".contact-item");
      await tap(".code-copy");
      assert.equal(await page.evaluate(()=>window.copied),"001234");
      assert.equal(previews, 0);
      await tap("button.link-preview");
      await el("a.link-preview strong").waitFor();
      assert.equal(await el("a.link-preview strong").textContent(), "<b>Title</b>");
      assert.equal(await el("a.link-preview span").textContent(), "Description");
      assert.equal(await el("a.link-preview").getAttribute("href"), "https://example.org/page");
      assert.equal(await page.locator("a.link-preview b").count(), 0);
      await el("a.link-preview img").waitFor({state:"attached"});
      assert.equal(previews, 1);
      const reopen = async () => {
        if (mobile) await tap("#back-btn");
        await tap(".contact-item");
        await el("a.link-preview strong").waitFor();
      };
      await reopen();
      assert.equal(previews, 1);
      const refreshStatus = () => page.evaluate(() => document.querySelector("sms-gammu-panel")._loadStatus());
      mode = "off";
      await refreshStatus();
      assert.equal(await page.locator(".link-preview").count(),0);
      assert.equal(await el(".msg-link").getAttribute("href"),"https://example.org/page");
      assert.equal(previews,1);
      mode = "auto";
      await refreshStatus();
      await el("a.link-preview strong").waitFor();
      assert.equal(previews,2);
      messages[2].text += " example.org/missing";
      const missed = page.waitForResponse(r => r.status() === 422);
      await reopen();
      await missed;
      await el("button.link-preview").waitFor({state:"detached"});
      await reopen();
      await el('a.msg-link[href="https://example.org/missing"]').waitFor();
      assert.equal(await page.locator(".link-preview").count(), 1);
      assert.equal(misses, 1);
      assert.equal(previews, 2);
      messages[2].text = messages[2].text.replace(" example.org/missing", "");
      mode = "manual";
      await refreshStatus();
      await el("button.link-preview").waitFor();
      assert.equal(previews,2);
      await tap("#find-chat");
      await el("#message-tools input").fill("hello");
      assert.equal(await el("#message-tools output").textContent(),"2/2");
      await tap("[data-tool=prev]");
      assert.equal(await el(".sms-marked").getAttribute("data-id"),"2");
      await tap("[data-tool=close]");
      await context(".msg-text");
      await tap("[data-action=select]");
      await tap('.msg-bubble[data-id="2"]');
      assert.equal(await el("#message-tools output").textContent(),"2");
      await tap("[data-tool=delete]");
      await el("#message-tools").waitFor({state:"hidden"});
      assert.deepEqual(messages.map(m => m.id), [3]);
      const top = mobile ? 59 : 0, bottom = mobile ? 34 : 0;
      await page.evaluate(([top,bottom]) => {
        const panel = document.querySelector("sms-gammu-panel");
        panel.style.setProperty("--safe-area-inset-top", top + "px");
        panel.style.setProperty("--safe-area-inset-bottom", bottom + "px");
      }, [top,bottom]);
      await tap("#mute-contact-btn");
      await checkDialog(top,bottom);
      if (mobile) {
        await page.setViewportSize({width:568,height:320});
        await checkDialog(top,bottom);
        await el('[data-seconds="0"]').tap({trial:true});
        await page.setViewportSize({width:375,height:812});
      }
      await tap('[data-seconds="3600"]');
      await el("#mute-contact-btn.muted-active").waitFor();
      assert.ok(chat.is_muted);
      await el("#send-input").fill("Test");
      await tap("#chat-schedule");
      await checkDialog(top,bottom);
      await tap(".sms-tools form button");
      await el("[data-job]").waitFor();
      assert.equal(jobs[0].text, "Test");
      assert.equal(await el("#send-input").inputValue(), "");
      await tap("[data-job]");
      await el("[data-job]").waitFor({state:"detached"});
      assert.equal(jobs.length, 0);
      await tap(".sms-tools header button");
      await context(".msg-meta");
      await tap('.msg-ctx-menu [data-action="delete"]');
      await el(".msg-bubble").waitFor({state:"detached"});
      assert.equal(await page.evaluate(()=>document.querySelector("sms-gammu-panel")._messages.length),0);
      if (mobile) {
        await page.evaluate(()=>document.querySelector("sms-gammu-panel")._openPbSheet("1234","Test",false));
        await Promise.all([page.waitForResponse(r=>r.url().endsWith("/call/1234")), tap("#pb-d-call")]);
        assert.deepEqual(calls, ["1234"]);
      }
      if (mobile) await tap("#back-btn");
      await el(".contact-item").waitFor();
      await page.waitForTimeout(400);
      await context(".contact-item");
      await tap("#chat-action-archive");
      await el(".contact-item").waitFor({state:"detached"});
      assert.equal(chat.is_archived, true);
      await tap('[data-folder-id="archive"]');
      await el(".contact-item").waitFor();
      await page.waitForTimeout(500);
      await context(".contact-item");
      await tap("#chat-action-archive");
      await el('[data-folder-id="archive"]').waitFor({state:"detached"});
      assert.equal(chat.is_archived, false);
      await tap("#folder-add");
      await el("#folder-name").fill("Test");
      await el("#folder-rule").fill("hello, test");
      await tap("#folder-save");
      await el('.folder-tab.active[data-folder-id^="folder-"]').waitFor();
      await el(".contact-item").waitFor();
      assert.equal(folders[0].rule,"hello, test");
      assert.deepEqual(folders[0].numbers,[]);
      await tap("#fab-new-chat");
      await el("#new-chat-number").fill("+1234567890");
      await el("#new-chat-text").fill("Later");
      await tap("#new-schedule");
      await tap(".sms-tools form button");
      await el("[data-job]").waitFor();
      assert.equal(jobs[0].number,"+1234567890");
      await tap(".sms-tools header button");
      messages = Array.from({length:10000}, (_,i) => ({
        id:i+1, date:chat.last_date, is_read:1, direction:"in", number:chat.number,
        is_message_pinned:i===123, text:i===3999 ? "needle" : "Message "+i+" extra".repeat(i%35)
      }));
      chat.total = messages.length;
      await page.evaluate(() => document.querySelector("sms-gammu-panel")._selectContact("1234"));
      await el('[data-id="10000"]').waitFor();
      assert.equal(await page.locator("#messages-area .msg-bubble").count(),96);
      await el("#messages-area").evaluate(area => area.scrollTop = 0);
      await el('[data-id="1"]').waitFor();
      await tap("#find-chat");
      await el("#message-tools input").fill("needle");
      await el('.sms-marked[data-id="4000"]').waitFor();
      await tap('[data-tool="close"]');
      await tap("#pinned-jump");
      await el('[data-id="124"]').waitFor();
      await tap("#scroll-bottom-btn");
      await el('[data-id="10000"]').waitFor();
      await page.waitForTimeout(300);
      assert.equal(await page.locator("#messages-area .msg-bubble").count(),96);
      assert.equal(await page.evaluate(() => document.querySelector("sms-gammu-panel")._messageView.page.size),96);
      await context('[data-id="10000"]');
      await tap('[data-action=select]');
      await tap("#message-tools .tool-all");
      assert.equal(await el("#message-tools output").textContent(),"10000");
      await tap('[data-tool="close"]');
      if (mobile) await tap("#back-btn");
      await tap("#modem-btn");
      const [download] = await Promise.all([page.waitForEvent("download"),tap('[data-backup="backup"]')]);
      assert.match(download.suggestedFilename(), /sms-gammu-backup-.*\.db$/);
      const restored = page.waitForResponse(r => r.url().endsWith("/restore"));
      await el("#db-file").setInputFiles(await download.path());
      assert.equal((await restored).status(),200);
      assert.deepEqual(errors, []);
      console.log(mobile ? "Mobile touch OK" : "Desktop mouse OK");
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch(err => {console.error(err); process.exitCode = 1;});
