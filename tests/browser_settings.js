// Run with node tests/browser_settings.js. All settings writes stay in this fixture.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const dir = "custom_components/sms_gammu_viewer";

(async () => {
  const browser = await chromium.launch({channel:"chrome"});
  try {
    for (const width of [375, 1440]) {
      const page = await browser.newPage({viewport:{width,height:812}});
      page.setDefaultTimeout(3000);
      const failures = [];
      page.on("pageerror", e => failures.push(e.message));
      await page.route("http://fixture/**", route => route.request().url().endsWith(".json")
        ? route.fulfill({path:dir+"/translations/ru.json"})
        : route.request().url().endsWith(".js") || route.request().url().endsWith(".mjs")
          ? route.fulfill({contentType:"text/javascript",path:dir+"/frontend/"+new URL(route.request().url()).pathname.slice(1)})
          : route.fulfill({contentType:"text/html", body:"<sms-gammu-settings></sms-gammu-settings>"}));
      await page.goto("http://fixture/sms_gammu_viewer");
      await page.evaluate(() => import("/settings.js"));
      await page.evaluate(() => {
        const panel = document.querySelector("sms-gammu-settings");
        panel.panel = {config:{entry_id:"test"}};
        window.writes = [];
        let step;
        panel.hass = {language:"ru",async callApi(method,path,data) {
          if (path.endsWith("/system")) {
            if(data) window.savedSystem=data;
            return {status:{gateway:true,modem:true,network:true},calls:"disabled",removed:0,backups:[],
              options:{alerts:false,incoming:false,delay:90,retention:0,keep_unread:true,keep_starred:true,
                keep_pinned:true,hour:3,backup_days:0,copies:7}};
          }
          if (path.endsWith("/spam")) return [{number:"123",total:2}];
          if (path.endsWith("/ussd")) return {reading:{},options:{code:"*102#",auto:false,
            currency:"RUB",hours:6,threshold:100,prefix:"",favorites:[]}};
          if (path.endsWith("/ussd_settings")) { window.options=data; return {ok:true}; }
          if (path.endsWith("/logo_update")) return {version:"aaaa",latest:data?"bbbb":null,count:10,bundled:true};
          if (path === "sms_gammu_viewer/wallpaper") {
            if (method === "GET") return {value:window.background || "theme"};
            window.background = data.value;
            return {ok:true};
          }
          if (method === "DELETE") return;
          if (data.handler) return {type:"menu",flow_id:"test"};
          if (!data.next_step_id) {
            window.writes.push({...data});
            if (step === "connection") return {type:"form",step_id:step,errors:{base:"invalid_auth"},
              data_schema:[{name:"password",selector:{text:{type:"password"}}}]};
            return {type:"create_entry"};
          }
          step = data.next_step_id;
          return {type:"form",step_id:step,data_schema:step === "connection"
            ? [{name:"password",default:"a",selector:{text:{type:"password"}}}]
            : [{name:"poll_interval",default:10,selector:{number:{min:5,max:120}}},
              {name:"notify_images",default:false,selector:{boolean:{}}},
              {name:"notify_targets",default:[],selector:{select:{multiple:true,options:[{label:"Device",value:"test"}]}}}]};
        }};
      });
      if (width === 375) await page.click("#sms");
      await page.fill("input[type=number]","15");
      await page.check("[name=notify_images]");
      await page.getByLabel("Device").check();
      await page.click("[type=submit]");
      await page.waitForSelector("[role=status]");
      assert.deepEqual(await page.evaluate(()=>window.writes),[{poll_interval:15,notify_images:true,notify_targets:["test"]}]);
      if (width === 375) await page.click("header button");
      await page.click("#connection");
      await page.fill("input[type=password]", "changed");
      await page.click("[type=submit]");
      await page.waitForSelector("[role=alert]");
      assert.equal(await page.inputValue("[name=password]"),"changed");
      page.once("dialog", dialog => dialog.accept());
      await page.click("footer button[type=button]");
      assert.equal(await page.inputValue("[name=password]"),"a");
      assert.ok(await page.locator("article").evaluate(el=>el.scrollWidth<=el.clientWidth));
      if (width === 375) await page.click("header button");
      await page.click("#wallpaper");
      await page.click('[value="lagoon"]');
      assert.match(await page.locator(".preview").evaluate(el=>el.style.background), /gradient/);
      await page.click("#save");
      await page.waitForSelector("[role=status]:not(:empty)");
      assert.equal(await page.evaluate(()=>window.background),"lagoon");
      const png = await page.locator(".preview").screenshot();
      await page.locator("#photo").setInputFiles({name:"test.png",mimeType:"image/png",buffer:png});
      await page.click("#save");
      await page.waitForFunction(()=>window.background.startsWith("data:image/jpeg;base64,"));
      assert.ok(await page.evaluate(()=>window.background.length<=400000));
      assert.ok(await page.locator("article").evaluate(el=>el.scrollWidth<=el.clientWidth));
      if (width === 375) await page.click("header button");
      await page.click("#balance");
      await page.fill("[name=hours]","8");
      await page.click("form button.primary");
      await page.waitForFunction(()=>window.options?.hours===8);
      assert.equal(await page.evaluate(()=>window.options.auto),false);
      if (width === 375) await page.click("header button");
      await page.click("#logos");
      await page.getByRole("button",{name:"Проверить",exact:true}).click();
      await page.getByRole("button",{name:"Обновить",exact:true}).waitFor();
      assert.ok(await page.locator("article").evaluate(el=>el.scrollWidth<=el.clientWidth));
      for(const id of ["monitor","storage","spam","transfer"]) {
        if(width===375) await page.click("header button");
        await page.click("#"+id);
        await page.locator("article section h2").waitFor();
        if(id==="monitor") {
          await page.check("[name=alerts]");
          await page.click("button[type=submit]");
          await page.waitForFunction(()=>window.savedSystem?.alerts);
        }
        if(id==="storage") assert.equal(await page.inputValue("[name=retention]"),"0");
        if(id==="spam") await page.locator("details summary").waitFor();
        assert.ok(await page.locator("article").evaluate(el=>el.scrollWidth<=el.clientWidth));
      }
      assert.deepEqual(failures,[]);
      console.log(width,"OK");
    }
  } finally { await browser.close(); }
})();
