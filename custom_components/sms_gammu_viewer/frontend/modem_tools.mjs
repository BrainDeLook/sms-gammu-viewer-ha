// Shared by the modem dialog and the administrator settings page.
export async function modemTools(host, mode, api, ru, dirty) {
  const t = (a,b) => ru ? a : b;
  const container = document.createElement("div");
  host.replaceChildren(container);
  const root = container.attachShadow({mode:"open"});
  root.innerHTML = `<style>
    *{box-sizing:border-box}
    main,form{display:grid;gap:14px;min-width:0;color:var(--primary-text-color);font:14px/1.45 Roboto,sans-serif}
    h2,p{margin:0}h2{font-size:19px;font-weight:500}
    p,time{color:var(--secondary-text-color)}time{font-size:12px}
    label{display:grid;gap:6px;min-width:0}
    label:has(input[type=checkbox]){grid-template-columns:1fr auto;align-items:center}
    input,button{font:inherit;border:1px solid var(--divider-color,#9996);color:inherit;min-width:0}
    input{padding:10px;font-size:16px;background:var(--primary-background-color);border-radius:8px;width:100%}
    input[type=checkbox]{width:22px;height:22px;accent-color:var(--primary-color)}
    button{min-height:42px;padding:8px 14px;border-radius:22px;cursor:pointer;background:var(--secondary-background-color)}
    button.primary{background:var(--primary-color,#039be5);color:var(--text-primary-color,white)}
    [hidden]{display:none!important}
    .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
    .row label,.row input{flex:1 1 98px}
    section{border-top:1px solid var(--divider-color,#9996);padding:10px 0;white-space:pre-wrap;overflow-wrap:anywhere}
    output{color:var(--primary-color);white-space:pre-wrap;overflow-wrap:anywhere}
    output:empty{display:none}
  </style><main><h2></h2><div id="body"></div><output role="status"></output></main>`;
  const q = sel => root.querySelector(sel);
  const body = q("#body"), result = q("output");
  const button = (text, run, primary=false) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    if (primary) b.className = "primary";
    b.onclick = run;
    return b;
  };
  async function request(path, data) {
    q("main").inert = true;
    result.textContent = data && (path === "ussd" || path === "balance")
      ? t("Ждём ответ USSD от оператора…","Waiting for the carrier’s USSD response…")
      : t("Подождите…","Please wait…");
    try {
      const response = await api(path,data);
      result.textContent = "";
      return response;
    } catch (e) {
      const message = e.body?.error || e.message || t("Ошибка запроса","Request failed");
      const messages = {
        "No USSD response from modem": "Модем не вернул ответ USSD за 30 секунд. Проверьте, не пришёл ли ответ по SMS.",
        "Gateway response timed out": "Истекло время ожидания шлюза. Команда могла быть отправлена.",
        "USSD gateway unavailable": "Нет связи с SMS-шлюзом.",
        "Gateway authentication failed": "Проверьте логин и пароль SMS-шлюза.",
        "Gateway does not support USSD": "Обновите SMS Modem Gateway для поддержки USSD.",
        "Modem rejected USSD": "Шлюз не смог выполнить команду USSD.",
        "Invalid USSD command": "Проверьте формат USSD-команды.",
        "Invalid USSD settings": "Проверьте формат команды и параметры USSD.",
        "USSD session expired or busy": "Сеанс USSD истёк или занят.",
        "Modem busy": "Модем занят.",
        "Balance not recognized": "В ответе не найдена сумма. Проверьте валюту и текст перед суммой в настройках.",
        "USSD menu instead of balance": "Вместо баланса оператор вернул меню.",
        NotSupported: "USSD не поддерживается.",
        Timeout: "Время ожидания ответа оператора истекло.",
        AnotherClient: "Сеанс USSD занят."
      };
      result.textContent = ru ? messages[message] || message : message;
      return null;
    } finally { q("main").inert = false; }
  }
  if (mode === "logos") {
    q("h2").textContent = t("База логотипов","Logo database");
    const show = async action => {
      const data = await request("logo_update", action ? {action} : undefined);
      if (!data) return;
      body.innerHTML = `<form><strong>Trace Logos · ${data.count}</strong>
        <p>${t("Версия","Version")} · ${data.version.slice(0,12)} ${data.bundled?t("(встроенная)","(bundled)"):""}</p>
        <p>${t("Проверено","Checked")} · ${data.checked?new Date(data.checked*1000).toLocaleString():"—"}</p>
        <label>${t("Устанавливать обновления автоматически","Install updates automatically")}<input type="checkbox"></label>
        <p>${t("Проверка GitHub раз в день. Перезапуск HA не требуется.","GitHub is checked daily. No HA restart required.")}</p>
        <div class="row"></div></form>`;
      const auto = q("input");
      auto.checked = data.auto;
      auto.onchange = () => show(auto.checked?"enable":"disable");
      const row = q(".row");
      row.append(button(t("Проверить","Check"),()=>show("check")));
      if (data.latest && data.latest !== data.version) row.append(button(t("Обновить","Update"),()=>show("install"),true));
      else if (data.latest) result.textContent = t("База актуальна","Up to date");
      if (!data.bundled) row.append(button(t("Вернуть встроенную","Restore bundled"),()=>{
        if (confirm(t("Вернуть встроенную базу и выключить автообновление?","Restore bundled logos and disable auto updates?"))) show("restore");
      }));
    };
    return show();
  }
  if (mode==="ussd") q("h2").remove();
  else q("h2").textContent=t("Баланс и USSD","Balance & USSD");
  const state = await request("ussd");
  if (!state || !container.isConnected) return;
  const {options,reading,history} = state;
  const balance = document.createElement("div");
  const display = r => {
    balance.textContent = t("Баланс","Balance")+" · "+ (r.updated ?
      r.value+" "+options.currency+" · "+new Date(r.updated*1000).toLocaleString() : "—") +
      (r.stale?t(" · устарел"," · stale"):"");
  };
  display(reading);
  body.append(balance);
  const form = document.createElement("form");
  body.append(form);
  if (mode==="ussd") {
    form.innerHTML = `<div class="row"></div><label>USSD<input type="tel" maxlength="62" placeholder="*102#" required></label>
      <p>${t("Команда может подключить платную услугу. Не отправляйте незнакомые коды.","Commands can activate paid services. Only send known codes.")}</p>
      <button class="primary">${t("Отправить","Send")}</button>`;
    const field=q("input");
    const log=document.createElement("div");
    q("main").append(log);
    function record(item) {
      const line=document.createElement("section"), date=document.createElement("time");
      date.textContent=new Date(item.time*1000).toLocaleString()+" · "+item.code+(item.via==="sms"?" · SMS":"");
      line.append(date,document.createElement("br"),item.text);
      log.prepend(line);
    }
    history.slice().reverse().forEach(record);
    async function waitForSms(pending) {
      q("main").inert=true;
      result.textContent=t("Прямого ответа нет. Ждём SMS от Билайна. Окно можно закрыть.",
        "No direct response. Waiting for a Beeline SMS. You can close this dialog.");
      try {
        const deadline=performance.now()+Math.min(85000, Math.max(0, pending.expires*1000-Date.now()));
        do {
          await new Promise(resolve=>setTimeout(resolve,3000));
          if(!container.isConnected) return;
          const state=await api("ussd");
          const item=state.history.find(entry=>entry.request_id===pending.request_id);
          if(!item) continue;
          record(item);
          display(state.reading);
          result.textContent=state.reading.updated>=pending.started
            ? t("Баланс обновлён по SMS","Balance updated from SMS")
            : t("Получено SMS от Билайна. Баланс не обновлён.","Beeline SMS received. Balance unchanged.");
          return;
        } while(performance.now()<deadline);
        result.textContent=t("Ответ не получен. Проверьте чат Билайна.","No response. Check your Beeline chat.");
      } catch {
        result.textContent=t("Нет связи с HA. Проверьте чат Билайна.","HA disconnected. Check your Beeline chat.");
      } finally { q("main").inert=false; }
    }
    let session=null;
    const row=q(".row");
    row.append(button(t("Обновить баланс","Refresh balance"),async()=>{
      if (!confirm(t("Запросить баланс ","Request balance ")+options.code+"?")) return;
      const r=await request("balance",{});
      if (r?.status==="PendingSms") return waitForSms(r);
      if(r) display(r);
    }));
    for (const fav of options.favorites) row.append(button(fav.name,()=>{field.value=fav.code;field.focus();}));
    form.onsubmit=async e=>{
      e.preventDefault();
      const code=field.value.trim();
      if(!confirm(t("Отправить оператору ","Send to operator ")+code+"?")) return;
      const reply=await request("ussd",session?{code,session}:{code});
      if (!reply) {
        session=null;
        field.placeholder="*102#";
        row.hidden=false;
        return;
      }
      if(reply.status==="PendingSms") {
        field.value="";
        return waitForSms(reply);
      }
      session=reply.session || null;
      record({code,text:reply.text,time:Date.now()/1000});
      field.value="";
      field.placeholder=session?t("Ответ на меню","Menu reply"):"*102#";
      row.hidden=!!session;
      result.textContent=session?t("Введите номер пункта меню","Enter a menu option"):reply.status;
    };
    return;
  }
  form.innerHTML=`
    <p>${t("Нужен SMS Modem Gateway 0.2.0b1 или новее. Проверьте код у оператора. Команды могут быть платными.","Requires SMS Modem Gateway 0.2.0b1 or later. Check your operator’s code and fees.")}</p>
    <label>${t("USSD для баланса","Balance USSD")}<input name="code" type="tel" required maxlength="62"></label>
    <label>${t("Автоматический запрос","Automatic requests")}<input name="auto" type="checkbox"></label>
    <div class="row"><label>${t("Интервал, ч","Interval, h")}<input name="hours" type="number" min="1" max="168" required></label>
    <label>${t("Валюта","Currency")}<input name="currency" pattern="[A-Z]{3}" required></label>
    <label>${t("Порог","Threshold")}<input name="threshold" type="number" step="0.01" required></label></div>
    <label>${t("Текст перед суммой (необязательно)","Text before amount (optional)")}<input name="prefix" maxlength="60" placeholder="${t("Баланс","Balance")}"></label>
    <p>${t("Оставьте пустым для поиска суммы по валюте.","Leave blank to match by currency.")}</p>
    <strong>${t("Избранные команды","Favorite commands")}</strong><div id="favorites"></div>
    <button class="primary">${t("Сохранить","Save")}</button>`;
  for(const field of form.querySelectorAll("input")) {
    if(field.type==="checkbox") field.checked=options.auto;
    else field.value=options[field.name];
  }
  const favorites=q("#favorites");
  function add(item) {
    const row=document.createElement("div");
    row.className="row";
    row.innerHTML='<input required maxlength="48"><input type="tel" required placeholder="*102#">';
    row.children[0].placeholder=t("Название","Name");
    row.children[0].value=item.name;
    row.children[1].value=item.code;
    row.append(button("×",()=>{row.remove();dirty(true);}));
    favorites.append(row);
  }
  options.favorites.forEach(add);
  favorites.after(button(t("+ Добавить команду","+ Add command"),()=>{add({name:"",code:""});dirty(true);}));
  form.oninput=()=>{dirty(true);result.textContent="";};
  form.onsubmit=async e=>{
    e.preventDefault();
    const data=Object.fromEntries(new FormData(form));
    data.auto=form.elements.auto.checked;
    data.hours=Number(data.hours);
    data.threshold=Number(data.threshold);
    data.favorites=Array.from(favorites.children,row=>({name:row.children[0].value,code:row.children[1].value}));
    if(data.auto&&!confirm(t("Разрешить регулярную отправку ","Enable recurring requests for ")+data.code+"?"))return;
    if(await request("ussd_settings",data)){
      dirty(false);
      result.textContent=t("Сохранено","Saved");
    }
  };
}
