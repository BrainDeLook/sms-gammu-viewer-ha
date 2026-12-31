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
        : route.fulfill({contentType:"text/html", body:"<sms-gammu-settings></sms-gammu-settings>"}));
      await page.goto("http://fixture/sms_gammu_viewer");
      await page.addScriptTag({path:dir+"/frontend/settings.js"});
      await page.evaluate(() => {
        const panel = document.querySelector("sms-gammu-settings");
        panel.panel = {config:{entry_id:"test"}};
        window.writes = [];
        let step;
        panel.hass = {language:"ru",async callApi(method,path,data) {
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
      assert.deepEqual(failures,[]);
      console.log(width,"OK");
    }
  } finally { await browser.close(); }
})();
