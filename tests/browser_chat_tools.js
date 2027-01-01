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
      let misses = 0, pendingSms = false;
      let polls = 0;
      const calls = [], bulk=[];
      const backgrounds = new Map();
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
        if (cmd === "bulk") { bulk.push(body);return route.fulfill({json:{ok:true}}); }
        if (cmd === "phonebook" && path.endsWith("/1234")) return route.fulfill({json:chat});
        if (cmd === "wallpaper") {
          const number = url.searchParams.get("number");
          if (body) backgrounds.set(number, body.value);
          return route.fulfill({json:{ok:true,value:backgrounds.get(number) || "inherit",default:"lagoon"}});
        }
        if (cmd === "ussd") {
          if (body?.code==="*000#") return route.fulfill({status:504,json:{error:"No USSD response from modem"}});
          if (body && pendingSms) return route.fulfill({json:{status:"PendingSms",request_id:"abc",
            started:Date.now()/1000,expires:Date.now()/1000+60}});
          return route.fulfill({json:body?{text:"demo reply",status:"NoActionNeeded"}:
            {history:pendingSms?[{request_id:"abc",via:"sms",text:"test package reply",time:Date.now()/1000,code:"*102#"}]:[],
             reading:{},options:{code:"*102#",favorites:[]}}});
        }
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
          calendar:{"2026-12-15":1},links:messages,lookup:{messages,contacts:[],more:false},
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
        panel.hass = {connection,user:{id:"test",is_admin:true},language:"ru",auth:{data:{access_token:"test"}}};
        panel._copyToClipboard = async value => { window.copied = value; return true; };
        document.body.appendChild(panel);
      });
      assert.deepEqual(await page.evaluate(async chat=>{
        await import("/sms-gammu-viewer-card.js");
        const card=document.createElement("sms-gammu-viewer-card");
        return ["compact","standard","expanded","latest","modem"].map(layout=>{
          card.setConfig({layout});
          card.hass={states:{"sensor.sms_chats":{attributes:{chats:[chat,chat],panel_url:"/sms-viewer"}}}};
          return card.querySelectorAll(".sgv-item").length;
        });
      },chat),[2,2,2,1,4]);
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
      await tap("#lookup");
      await el(".library input[type=search]").fill("hello");
      await el(".library button").waitFor();
      await tap("dialog.sms-tools header button");
      await page.evaluate(()=>{
        const panel=document.querySelector("sms-gammu-panel");
        const chat=panel._contacts[0];
        panel._contacts=[chat,{...chat,number:"5678"},{...chat,number:"9012"}];
        panel._renderContacts();
      });
      const rowFor=n=>'.swipe-wrap[data-number="'+n+'"] .contact-item';
      const selected=()=>page.locator('.contact-item[aria-pressed=true]').count();
      const startSelection=n=>mobile?context(rowFor(n)):tap(rowFor(n)+" .avatar");
      assert.equal(await page.locator("#chat-pick, #chat-action-select").count(),0);
      assert.equal(await el(".pick-header").isVisible(),false);
      if (!mobile) {
        await context(rowFor("1234")+" .contact-preview");
        assert.equal(await selected(),0);
        assert.equal(await el(".pick-header").isVisible(),false);
        assert.equal((await el("#chat-action-select").textContent()).trim(),"Выбрать чаты");
        await tap("#chat-action-select");
        assert.equal(await el(rowFor("1234")).getAttribute("aria-pressed"),"true");
        assert.equal(await page.locator(".chat-folder-menu").count(),0);
        await tap(rowFor("5678"));
        assert.equal(await selected(),2);
        await context(rowFor("1234"));
        assert.equal(await selected(),2);
        await tap("#chat-action-select");
        assert.equal(await selected(),1);
        assert.equal(await el(rowFor("5678")).getAttribute("aria-pressed"),"true");
        await tap(rowFor("5678"));
        assert.equal(await selected(),0);
        assert.equal(await el(".pick-header").isVisible(),false);
        assert.equal(await page.evaluate(()=>document.querySelector("sms-gammu-panel")._activeNumber || null),null);
      }
      await startSelection("1234");
      assert.equal(await selected(),1);
      assert.equal(await page.locator(".chat-folder-menu").count(),0);
      assert.match(await el("#pick-count").textContent(),/1$/);
      await tap(rowFor("5678"));
      assert.equal(await selected(),2);
      await page.evaluate(()=>document.querySelector("sms-gammu-panel")._renderContacts());
      assert.equal(await selected(),2);
      assert.equal(await el("#fab-new-chat").isVisible(),false);
      await tap(rowFor("5678"));
      if (!mobile) {
        await el(rowFor("9012")).click({modifiers:["Shift"]});
        assert.equal(await selected(),3);
        await page.keyboard.press("Escape");
        assert.equal(await selected(),0);
        await el(rowFor("1234")).click({modifiers:["Control"]});
        assert.equal(await selected(),1);
      }
      await tap("#pick-all");
      assert.equal(await selected(),3);
      await tap("#pick-folder");
      await tap("dialog.sms-tools header button");
      assert.equal(await selected(),3);
      await tap("#pick-cancel");
      await el("#search").fill("1");
      await startSelection("1234");
      await tap("#pick-all");
      assert.equal(await selected(),2);
      await tap("#pick-all");
      assert.equal(await el(".pick-header").isVisible(),false);
      await el("#search").fill("");
      await startSelection("1234");
      await tap(rowFor("1234"));
      assert.equal(await el(".pick-actions").isVisible(),false);
      await startSelection("1234");
      await tap(rowFor("5678"));
      await tap("#pick-archive");
      await el(".contacts.picking").waitFor({state:"detached"});
      assert.deepEqual(bulk,[{mode:"archive",numbers:["1234","5678"]}]);
      await page.waitForFunction(()=>document.querySelector("sms-gammu-panel")._contacts.length===1);
      await tap(".contact-item");
      await tap(".code-copy");
      assert.equal(await page.evaluate(()=>window.copied),"001234");
      await page.evaluate(()=>document.querySelector("sms-gammu-panel")._openContactProfile("1234"));
      await tap("[data-library=links]");
      await el(".library a").waitFor();
      await tap("dialog.sms-tools header button");
      await tap("[data-library=calendar]");
      await tap(".calendar-grid button:enabled");
      await page.evaluate(async()=>{
        const {library}=await import("/library.mjs");
        await library(document.querySelector("sms-gammu-panel"),"forward","1234",[1,2]);
      });
      await el(".library input[type=tel]").fill("1234");
      await tap(".library button");
      await page.waitForFunction(()=>document.querySelector("sms-gammu-panel")._sendText.length>0);
      assert.match(await el("#send-input").inputValue(),/001234\nhello/);
      await el("#send-input").fill("");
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
      if (mobile) await tap("#pick-more");
      await tap("#chat-action-archive");
      await el(".contact-item").waitFor({state:"detached"});
      assert.equal(chat.is_archived, true);
      await tap('[data-folder-id="archive"]');
      await el(".contact-item").waitFor();
      await page.waitForTimeout(500);
      await context(".contact-item");
      if (mobile) await tap("#pick-more");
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
      const background = () => el("#messages-area").evaluate(area=>area.style.background);
      assert.match(await background(), /gradient/);
      await tap("#chat-profile-trigger");
      await tap("#profile-wallpaper");
      await tap('#contact-modal [value="forest"]');
      await tap("#contact-modal #save");
      await el("#contact-modal-overlay").waitFor({state:"hidden"});
      assert.equal(backgrounds.get("1234"),"forest");
      const custom = await background();
      await tap("#chat-profile-trigger");
      await tap("#profile-wallpaper");
      await tap('#contact-modal [value="inherit"]');
      await tap("#contact-modal #save");
      await el("#contact-modal-overlay").waitFor({state:"hidden"});
      assert.equal(backgrounds.get("1234"),"inherit");
      assert.notEqual(await background(), custom);
      assert.equal(await page.locator("#messages-area .msg-bubble").count(),96);
      await el("#messages-area").evaluate(area => area.scrollTop = 0);
      await el('[data-id="1"]').waitFor();
      await tap("#find-chat");
      await el("#message-tools input").fill("needle");
      await el('.sms-marked[data-id="4000"]').waitFor();
      await tap('[data-tool="close"]');
      if (!mobile) {
        for (const selector of ["#phonebook-btn", "#modem-btn"]) {
          await tap(selector);
          await page.evaluate(() => document.querySelector("sms-gammu-panel")._renderMessages());
          for (const item of ["#pinned-banner", ".floating-date", "#scroll-bottom-btn"]) {
            assert.equal(await el(item).isVisible(), false, selector+" "+item);
          }
          await tap(selector);
          assert.equal(await el("#pinned-banner").isVisible(), true);
        }
      }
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
      await tap("#cache-history");
      await page.waitForFunction(()=>localStorage.getItem("sms-cache:test")==="on");
      assert.deepEqual(await page.evaluate(async()=>{
        const {HistoryCache} = await import("/history_cache.mjs");
        const c=new HistoryCache("test");
        await c.write("messages/1",Array.from({length:110},(_,i)=>({text:String(i)})));
        const rows=await new HistoryCache("test").read("messages/1");
        await c.toggle(false);
        await c.toggle(true);
        return [rows.length,rows[0].text,!!await c.read("messages/1")];
      }),[100,"10",false]);
      await tap("#open-ussd");
      await page.fill(".ussd-content input","*102#");
      await page.click(".ussd-content button.primary");
      await page.getByText("demo reply",{exact:false}).waitFor();
      await page.fill(".ussd-content input","*000#");
      await page.click(".ussd-content button.primary");
      await page.getByText(/Модем не вернул ответ USSD/).waitFor();
      pendingSms=true;
      await page.fill(".ussd-content input","*102#");
      await page.click(".ussd-content button.primary");
      await page.getByText(/Ждём SMS/).waitFor();
      await page.getByText(/test package reply/).waitFor({timeout:6000});
      assert.deepEqual(errors, []);
      console.log(mobile ? "Mobile touch OK" : "Desktop mouse OK");
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch(err => {console.error(err); process.exitCode = 1;});
