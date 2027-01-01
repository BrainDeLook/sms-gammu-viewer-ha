import {systemTools} from "./system_tools.mjs";
import { modemTools } from "./modem_tools.mjs";
import { editWallpaper } from "./wallpaper.mjs";

// Standard HA options use the options flow. Wallpapers live in the SMS database.
const FLOW = "config/config_entries/options/flow";
const ICONS = {
  sms: "message-badge-outline", interface: "view-dashboard-outline",
  wallpaper: "image-outline", balance:"cash", logos:"image-multiple-outline",
  monitor:"access-point-network", storage:"database-clock-outline", spam:"shield-off-outline", transfer:"file-swap-outline",
  connection: "access-point", calls: "phone-outline",
  call_entities: "gate", advanced: "tune",
};

function element(tag, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

class SmsSettings extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({mode: "open"});
  }

  set hass(value) { this.ha = value; this.start(); }
  set panel(value) { this.entry = value.config.entry_id; this.start(); }
  connectedCallback() { this.start(); }
  disconnectedCallback() {
    this.session = null;
    this.abort();
    this.shadowRoot.replaceChildren();
    this.dirty = false;
  }

  abort() {
    this.draft = null;
    if (this.flow) {
      this.ha.callApi("DELETE", FLOW + "/" + this.flow).catch(() => {});
      this.flow = null;
    }
  }

  async start() {
    if (!this.isConnected || !this.ha || !this.entry || this.session) return;
    const session = this.session = {};
    const ru = this.ha.language.startsWith("ru");
    this.t = (r, e) => ru ? r : e;
    const root = this.shadowRoot;
    root.innerHTML = `
      <style>
        :host{display:block;height:100%;overflow:auto;background:var(--primary-background-color);color:var(--primary-text-color);font:var(--ha-font-body-medium,14px/1.45 Roboto,sans-serif);--line:1px solid var(--divider-color)}
        *{box-sizing:border-box}
        header,button,label,footer{display:flex;align-items:center;gap:12px}
        header{position:sticky;top:0;z-index:2;background:var(--app-header-background-color,var(--card-background-color));color:var(--app-header-text-color,var(--primary-text-color));height:56px;padding:0 12px;border-bottom:var(--line);font-size:19px}
        main{display:grid;grid-template-columns:minmax(260px,34%) minmax(0,1fr);align-items:start;gap:24px;max-width:1080px;padding:24px;margin:auto}
        nav,article{background:var(--ha-card-background,var(--card-background-color));border:var(--line);border-radius:var(--ha-card-border-radius,14px);padding:8px}
        article{padding:20px;overflow-wrap:anywhere}
        h2{margin:0;font-size:19px;font-weight:500}
        p,small,ha-icon{color:var(--secondary-text-color)}
        small{display:block;margin-top:5px;font-size:13px}
        button{font:inherit;text-align:left;cursor:pointer;background:none;color:inherit;border:0;border-radius:10px;padding:12px;min-height:44px}
        button:hover{background:var(--secondary-background-color)}
        nav button,form button{width:100%;overflow-wrap:anywhere}
        button[aria-current],button[aria-current] ha-icon{color:var(--primary-color);background:color-mix(in srgb,var(--primary-color) 12%,transparent)}
        button[aria-current] ha-icon{background:transparent}
        header ha-icon{color:inherit}
        label{padding:16px 0;border-top:var(--line);justify-content:space-between}
        label.stack{display:block}
        input,select{font:inherit;font-size:16px;background:var(--primary-background-color);color:inherit;border:var(--line);width:100%;padding:11px;border-radius:9px;margin-top:8px}
        input[type=checkbox]{appearance:none;flex:none;width:44px;height:24px;padding:3px;margin:0;border:none;border-radius:16px;background:var(--disabled-text-color);cursor:pointer}
        input[type=checkbox]:before{display:block;content:"";width:18px;height:18px;background:white;border-radius:50%}
        input:checked{background:var(--primary-color)}
        input:checked:before{transform:translateX(20px)}
        footer{justify-content:flex-end;border-top:var(--line);padding-top:16px;color:var(--primary-color)}
        footer button{width:auto;padding:0 20px;border-radius:24px}
        button[type=submit]{background:var(--primary-color);color:var(--text-primary-color,#fff)}
        [role=alert]{color:var(--error-color)}
        [role=status]{color:var(--success-color)}
        [hidden]{display:none}
        @media(max-width:740px){
          main{display:block;padding:12px 12px calc(24px + env(safe-area-inset-bottom))}
          main:has(article:not([hidden])) nav{display:none}
          article{padding:16px}
        }
      </style>
      <header><button><ha-icon icon="mdi:arrow-left"></ha-icon></button>SMS Gammu Viewer</header>
      <main><nav></nav><article hidden></article></main>`;
    this.main = root.querySelector("main");
    this.card = root.querySelector("article");
    const back = root.querySelector("header button");
    back.ariaLabel = this.t("Назад", "Back");
    back.onclick = () => {
      if (this.main.inert || !this.discard()) return;
      if (this.step === "call_entity_form") return this.open("call_entities");
      if (!this.card.hidden && matchMedia("(max-width:740px)").matches) {
        this.abort();
        this.card.hidden = true;
        this.card.replaceChildren();
        root.querySelector("[aria-current]")?.removeAttribute("aria-current");
        return;
      }
      history.pushState(null, "", "/config/integrations/integration/sms_gammu_viewer");
      window.dispatchEvent(new Event("location-changed"));
    };
    const nav = root.querySelector("nav");
    nav.textContent = this.t("Загрузка…", "Loading…");
    const labels = await fetch("/sms-viewer/settings-" + (ru ? "ru" : "en") + ".json")
      .then(response => response.json()).catch(() => null);
    if (this.session !== session) return;
    nav.replaceChildren();
    if (!labels) {
      nav.textContent = this.t("Не удалось загрузить настройки. Обновите страницу.", "Settings unavailable. Reload the page.");
      return;
    }
    this.labels = labels;
    for (const [id, icon] of Object.entries(ICONS)) {
      const title = {wallpaper:this.t("Фон чатов","Chat background"), balance:this.t("Баланс и USSD","Balance & USSD"),
        monitor:this.t("Связь и входящие","Network and incoming calls"),storage:this.t("Хранение и копии","Storage and backups"),
        spam:this.t("Спам","Spam"),transfer:this.t("Импорт и экспорт","Import and export"),
        logos:this.t("База логотипов","Logo database")};
      const button = element("button", title[id] || labels.options.step.init.menu_options[id]);
      const glyph = element("ha-icon");
      glyph.setAttribute("icon", "mdi:" + icon);
      button.prepend(glyph);
      button.id = id;
      button.onclick = () => this.open(id);
      nav.append(button);
    }
    if (!matchMedia("(max-width:740px)").matches) this.open("sms");
  }

  discard() {
    if (this.dirty && !confirm(this.t("Отменить несохранённые изменения?", "Discard unsaved changes?"))) return false;
    this.dirty = false;
    return true;
  }

  open(id, saved = false) {
    if (!this.discard()) return;
    this.abort();
    this.step = id;
    this.shadowRoot.querySelector("[aria-current]")?.removeAttribute("aria-current");
    this.shadowRoot.getElementById(id).setAttribute("aria-current", "page");
    this.card.hidden = false;
    if (["monitor","storage","spam","transfer"].includes(id)) return systemTools(this,id);
    if (id === "balance" || id === "logos") {
      return modemTools(this.card,id,(path,data)=>this.ha.callApi(data?"POST":"GET","sms_gammu_viewer/"+path,data),
        this.ha.language.startsWith("ru"),changed=>{this.dirty=changed;});
    }
    if (id === "wallpaper") {
      return editWallpaper(this.card, {
        ru: this.ha.language.startsWith("ru"),
        api: value => value === undefined
          ? this.ha.callApi("GET", "sms_gammu_viewer/wallpaper")
          : this.ha.callApi("POST", "sms_gammu_viewer/wallpaper", {value}),
        dirty: changed => { this.dirty = changed; },
        cancel: () => matchMedia("(max-width:740px)").matches
          ? this.shadowRoot.querySelector("header button").click() : this.open("sms"),
      });
    }
    this.card.textContent = this.t("Загрузка…", "Loading…");
    return this.progress({next_step_id:id}, saved);
  }

  async progress(data, saved = false) {
    const session = this.session;
    this.main.inert = true;
    try {
      if (!this.flow) {
        const menu = await this.ha.callApi("POST", FLOW, {handler:this.entry});
        if (session !== this.session) return this.ha.callApi("DELETE", FLOW + "/" + menu.flow_id);
        this.flow = menu.flow_id;
      }
      const result = await this.ha.callApi("POST", FLOW + "/" + this.flow, data);
      if (session !== this.session) return;
      if (result.type === "create_entry") {
        this.flow = null;
        this.dirty = false;
        return await this.open(this.step, true);
      }
      if (result.type !== "form") throw new Error("Unexpected options step");
      const entitySaved = this.step === "call_entity_form" && result.step_id === "call_entities";
      this.step = result.step_id;
      this.render(result, saved || entitySaved);
    } catch {
      if (session !== this.session) return;
      if (this.dirty) {
        const error = element("p", this.t("Сохранение не подтверждено. Проверьте соединение и откройте раздел заново.", "Save not confirmed. Check your connection and reopen this section."));
        error.role = "alert";
        this.card.querySelector("footer").before(error);
        this.card.querySelector("[type=submit]").disabled = true;
        return;
      }
      this.abort();
      const retry = element("button", this.t("Не удалось загрузить настройки. Повторить", "Settings unavailable. Retry"));
      retry.onclick = () => this.open(this.step === "call_entity_form" ? "call_entities" : this.step);
      this.card.replaceChildren(retry);
    } finally {
      if (session === this.session) this.main.inert = false;
    }
  }

  render(result, saved) {
    const {options, config, selector} = this.labels;
    const section = options.step[this.step];
    const form = element("form");
    this.card.replaceChildren(element("h2", section.title), element("p", section.description), form);
    this.scrollTop = 0;
    if (saved) {
      const message = element("p", this.t("Сохранено", "Saved"));
      message.role = "status";
      form.append(message);
    }
    if (this.step === "call_entities") {
      this.dirty = false;
      for (const item of result.data_schema[0].selector.select.options) {
        if (item.value === "done") continue;
        const button = element("button", item.label);
        button.type = "button";
        button.onclick = () => this.progress({action:item.value});
        form.append(button);
      }
      return;
    }
    const errors = Object.entries(result.errors || {});
    for (const [key, code] of errors) {
      const message = element("p", (section.data[key] ? section.data[key] + " — " : "") +
        (options.error[code] || config.error[code] || code));
      message.role = "alert";
      form.append(message);
    }
    const data = errors.length ? this.draft : {};
    this.draft = data;
    this.dirty = !!errors.length;
    for (const field of result.data_schema) {
      const {name, selector:spec = {}} = field;
      data[name] ??= field.default;
      const title = element("span", section.data[name]);
      const help = section.data_description?.[name];
      if (help) title.append(element("small", help));
      const row = element("label");
      row.append(title);
      form.append(row);
      if (spec.select?.multiple) {
        for (const item of spec.select.options) {
          const label = element("label", item.label);
          const box = element("input");
          box.type = "checkbox";
          box.checked = data[name].includes(item.value);
          box.onchange = () => {
            data[name] = data[name].filter(v => v !== item.value);
            if (box.checked) data[name].push(item.value);
          };
          label.append(box);
          form.append(label);
        }
        continue;
      }
      const input = element(spec.select ? "select" : "input");
      if (spec.select) {
        for (const item of spec.select.options) {
          const value = item.value ?? item;
          input.add(new Option(item.label ?? selector?.[spec.select.translation_key]?.options[value] ?? value, value));
        }
      } else if (spec.number || field.type === "integer") {
        input.type = "number";
        input.min = spec.number?.min ?? 1;
        input.max = spec.number?.max ?? 65535;
        input.step = spec.number?.step ?? 1;
      } else if (spec.boolean || field.type === "boolean") {
        input.type = "checkbox";
        input.checked = data[name];
      } else {
        input.type = spec.text?.type || "text";
        input.autocomplete = input.type === "password" ? "new-password" : "off";
      }
      input.name = name;
      if (input.type !== "checkbox") {
        row.className = "stack";
        input.required = field.required || input.type === "number";
        input.value = data[name] ?? "";
      }
      row.append(input);
    }
    form.oninput = () => {
      this.dirty = true;
      form.querySelector("[role=status]")?.remove();
    };
    const footer = element("footer");
    const cancel = element("button", this.t("Отмена", "Cancel"));
    cancel.type = "button";
    cancel.onclick = () => this.open(this.step === "call_entity_form" ? "call_entities" : this.step);
    const submit = element("button", this.t("Сохранить", "Save"));
    submit.type = "submit";
    footer.append(cancel, submit);
    form.append(footer);
    form.onsubmit = event => {
      event.preventDefault();
      for (const input of form.elements) {
        if (!input.name) continue;
        data[input.name] = input.type === "checkbox" ? input.checked :
          input.type === "number" ? input.valueAsNumber : input.value;
      }
      if (data._delete && !confirm(this.t("Удалить сущность звонка?", "Delete call entity?"))) return;
      this.progress(data);
    };
  }
}
customElements.define("sms-gammu-settings", SmsSettings);
