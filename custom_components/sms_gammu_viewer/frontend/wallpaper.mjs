const theme = "var(--primary-background-color, #f0f2f5)";
const backgrounds = {
  theme,
  lagoon: "linear-gradient(145deg,#79e5d6,#3573a3 65%,#263c68)",
  dusk: "linear-gradient(155deg,#ffb78b,#ae6080 52%,#483672)",
  forest: "linear-gradient(145deg,#95ba91,#32625a 55%,#173334)",
  sand: "linear-gradient(150deg,#fff1ce,#d8ab85 60%,#ae7968)",
  iris: "linear-gradient(140deg,#b7b4fc,#6771bd 55%,#36375e)",
  dots: "radial-gradient(circle,color-mix(in srgb,var(--primary-color,#039be5) 32%,transparent) 1.4px,transparent 1.6px) center/18px 18px " + theme,
};

export function wallpaper(value) {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  if (/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(value)) {
    return 'url("' + value + '") center/cover no-repeat';
  }
  return Object.hasOwn(backgrounds, value) ? backgrounds[value] : theme;
}

async function compress(file) {
  const image = new Image();
  const url = URL.createObjectURL(file);
  image.src = url;
  await image.decode().finally(() => URL.revokeObjectURL(url));
  const canvas = document.createElement("canvas");
  let scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
  for (const quality of [.86, .8, .75, .7, .65]) {
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    const result = canvas.toDataURL("image/jpeg", quality);
    if (result.startsWith("data:image/jpeg;") && result.length <= 400000) return result;
    scale *= .78;
  }
  throw new Error("Image too large");
}

export async function editWallpaper(host, {chat, ru, api, cancel, saved, dirty}) {
  const t = (r, e) => ru ? r : e;
  const editor = document.createElement("div");
  host.replaceChildren(editor);
  host.scrollTop = 0;
  const root = editor.attachShadow({mode:"open"});
  root.textContent = t("Загрузка…", "Loading…");
  const state = await api().catch(() => null);
  if (!editor.isConnected) return;
  if (!state) {
    const back = document.createElement("button");
    back.textContent = t("Ошибка загрузки. Назад", "Failed to load. Back");
    back.onclick = cancel;
    root.replaceChildren(back);
    return;
  }
  let draft = state.value;
  const names = {
    inherit:t("Общий фон","Default"), theme:t("Тема HA","HA theme"),
    lagoon:t("Лагуна","Lagoon"), dusk:t("Закат","Sunset"), forest:t("Лес","Forest"),
    sand:t("Песок","Sand"), iris:t("Ирис","Iris"), dots:t("Точки","Dots"),
  };
  root.innerHTML = `
    <style>
      *{box-sizing:border-box}
      section{display:grid;gap:14px;padding:${chat ? "18px" : "0"};color:var(--primary-text-color);font-size:14px}
      h2,p{margin:0}h2{font-size:19px;font-weight:500}p{color:var(--secondary-text-color);line-height:1.45}
      .preview{border-radius:16px;min-height:clamp(135px,24dvh,230px);display:flex;flex-direction:column;justify-content:center;padding:16px;gap:12px;border:1px solid var(--divider-color)}
      .bubble{align-self:flex-start;border-radius:4px 16px 16px;padding:10px 14px;max-width:85%;background:var(--card-background-color,#fff);box-shadow:0 1px 2px #0002}
      .out{align-self:flex-end;background:var(--primary-color,#039be5);color:white;border-radius:16px 4px 16px 16px}
      time{display:block;text-align:right;font-size:11px;opacity:.72;margin-top:4px}
      .grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 6px}
      button,label{border:0;background:none;color:inherit;font:inherit;cursor:pointer;min-height:44px;padding:0}
      .grid button{font-size:12px;overflow-wrap:anywhere}
      i{display:block;border-radius:12px;height:46px;margin:4px 4px 7px;border:1px solid var(--divider-color)}
      [aria-pressed=true] i{outline:2px solid var(--primary-color);outline-offset:2px}
      .tools,footer{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
      label,footer button{display:flex;gap:7px;align-items:center;border-radius:24px;padding:0 14px;background:var(--secondary-background-color)}
      input[type=color]{width:28px;height:28px;padding:0;border:0;background:none}
      footer{justify-content:flex-end;border-top:1px solid var(--divider-color);padding-top:12px}
      #save{background:var(--primary-color,#039be5);color:var(--text-primary-color,#fff)}
      button:disabled{opacity:.55;cursor:default}
      [role=status]:empty{display:none}
      label:focus-within{outline:2px solid var(--primary-color)}
      #photo{position:absolute;width:1px;height:1px;opacity:0}
    </style>
    <section>
      <h2>${chat ? t("Фон чата","Chat background") : t("Фон чатов по умолчанию","Default chat background")}</h2>
      <p>${chat ? t("Только для вас в этом чате.","Only for you in this chat.") : t("Для всех пользователей и чатов без своего фона.","For all users and chats without a custom background.")}</p>
      <div class="preview">
        <div class="bubble">${t("Встретимся в 18:00?","Meet at 6 pm?")}<time>15:24</time></div>
        <div class="bubble out">${t("Договорились!","Sounds good!")}<time>15:25</time></div>
      </div>
      <div class="grid"></div>
      <div class="tools">
        <label><input id="color" type="color" value="#407885">${t("Свой цвет","Custom color")}</label>
        <label><input id="photo" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif"><ha-icon icon="mdi:image-plus"></ha-icon>${t("Фото","Photo")}</label>
      </div>
      <p role="status"></p>
      <footer><button id="cancel">${t("Назад","Back")}</button><button id="save">${t("Сохранить","Save")}</button></footer>
    </section>`;
  const get = selector => root.querySelector(selector);
  const status = get("[role=status]");
  const save = get("#save");
  function choose(value) {
    draft = value;
    status.textContent = "";
    get(".preview").style.background = wallpaper(value === "inherit" ? state.default : value);
    if (value.startsWith("#")) get("#color").value = value;
    root.querySelectorAll(".grid button").forEach(b => b.setAttribute("aria-pressed", b.value === value));
    save.disabled = draft === state.value;
    dirty?.(!save.disabled);
  }
  for (const [id, name] of Object.entries(names)) {
    if (!chat && id === "inherit") continue;
    const button = document.createElement("button");
    button.value = id;
    const swatch = document.createElement("i");
    swatch.style.background = wallpaper(id === "inherit" ? state.default : id);
    button.append(swatch, name);
    button.onclick = () => choose(id);
    get(".grid").append(button);
  }
  choose(draft);
  get("#color").oninput = e => choose(e.target.value);
  get("#photo").onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = "";
    get("section").inert = true;
    status.textContent = t("Подготовка фото…","Preparing photo…");
    const image = await compress(file).catch(() => null);
    if (!editor.isConnected) return;
    get("section").inert = false;
    if (image) choose(image);
    else status.textContent = t("Не удалось открыть фото. Попробуйте JPEG или PNG.","Could not open photo. Try JPEG or PNG.");
  };
  get("#cancel").onclick = cancel;
  save.onclick = async () => {
    get("section").inert = true;
    const result = await api(draft).catch(() => null);
    get("section").inert = false;
    if (!result?.ok) {
      status.textContent = t("Не удалось сохранить фон.","Could not save background.");
      return;
    }
    state.value = draft;
    if (!editor.isConnected) return;
    choose(draft);
    status.textContent = t("Сохранено","Saved");
    saved?.(draft === "inherit" ? state.default : draft);
  };
}
