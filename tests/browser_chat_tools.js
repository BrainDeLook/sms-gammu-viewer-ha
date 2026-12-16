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
      let jobs = [], folders = [], previews = 0;
      await page.route("**/*", async route => {
        const url = new URL(route.request().url()), path = url.pathname.slice(1);
        if (url.hostname !== "panel.test") return route.abort();
        if (!path) return route.fulfill({contentType:"text/html", body:'<meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0"></body>'});
        if (!path.startsWith("api/")) return route.fulfill({contentType:"text/javascript", body: fs.readFileSync("custom_components/sms_gammu_viewer/frontend/"+path)});
        const cmd = path.split("/")[2], body = route.request().postDataJSON();
        if (cmd === "send") errors.push("unexpected immediate send");
        if (cmd === "save_chat_folders") folders = body.folders;
        if (cmd === "archive") chat.is_archived = body.enabled;
        if (cmd === "mute_for") chat.is_muted = body.seconds === 3600;
        if (cmd === "schedule") jobs.push({...body,id:1,state:"pending"});
        if (cmd === "cancel_scheduled") jobs = jobs.filter(j => j.id !== body.id);
        if (cmd === "delete_selected") messages = messages.filter(m => !body.ids.includes(m.id));
        if (cmd === "link_preview") {
          previews++;
          if (body.url !== "https://example.org/page") errors.push("wrong link");
        }
        const values = {
          link_preview: {host:"example.org", title:"<b>Title</b>", description:"Description",
            image:"data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="},
          contacts:[chat], chat_folders:folders, messages, scheduled:jobs, events:{events:[],last_id:0,panel_push:true},
          status:{use_brand_logos:false,signal:{SignalPercent:80},network:{NetworkName:"Test"}},
          chat_folder_options:{brands_enabled:true,people_enabled:true},poll_interval:{interval:10}
        };
        return route.fulfill({json:values[cmd] ?? []});
      });
      await page.goto("http://panel.test/");
      await page.evaluate(async () => {
        await import("/panel.js");
        const panel = document.createElement("sms-gammu-panel");
        const connection = Object.assign(new EventTarget(), {connected:true,async subscribeEvents(){return () => {}}});
        panel.hass = {connection,language:"ru",auth:{data:{access_token:"test"}}};
        panel._copyToClipboard = async value => { window.copied = value; return true; };
        document.body.appendChild(panel);
      });
      const el = selector => page.locator(selector).first();
      const tap = selector => mobile ? el(selector).tap() : el(selector).click();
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
      await tap("#mute-contact-btn");
      await tap('[data-seconds="3600"]');
      await el("#mute-contact-btn.muted-active").waitFor();
      assert.ok(chat.is_muted);
      await el("#send-input").fill("Test");
      await tap("#chat-schedule");
      await tap(".sms-tools form button");
      await el("[data-job]").waitFor();
      assert.equal(jobs[0].text, "Test");
      assert.equal(await el("#send-input").inputValue(), "");
      await tap("[data-job]");
      await el("[data-job]").waitFor({state:"detached"});
      assert.equal(jobs.length, 0);
      await tap(".sms-tools header button");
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
      assert.deepEqual(errors, []);
      console.log(mobile ? "Mobile touch OK" : "Desktop mouse OK");
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch(err => {console.error(err); process.exitCode = 1;});
