import {download} from "./library.mjs";

export async function systemTools(panel,id) {
  const {ha,t,card}=panel;
  const root=document.createElement("section");
  card.replaceChildren(root);
  const api=(path,data)=>ha.callApi(data?"POST":"GET","sms_gammu_viewer/"+path,data);
  function add(parent,tag,text="") {
    const el=document.createElement(tag);
    el.textContent=text;
    parent.append(el);
    return el;
  }
  add(root,"h2",panel.shadowRoot.getElementById(id).textContent);
  const status=add(root,"p",t("Загрузка…","Loading…"));
  const fail=e=>{
    status.role="alert";
    status.textContent=t("Операция не выполнена. ","Operation failed. ")+(e.message||e.error||"");
    status.scrollIntoView({block:"nearest"});
  };
  const again=()=>{if(root.isConnected) panel.open(id);};
  function button(parent,text,fn) {
    const el=add(parent,"button",text);
    el.type="button";
    el.style.color="var(--primary-color)";
    el.onclick=async()=>{
      el.disabled=true;
      await fn().catch(fail);
      el.disabled=false;
    };
    return el;
  }
  async function save(path,name) {
    const response=await ha.fetchWithAuth("/api/sms_gammu_viewer/"+path);
    if(!response.ok) throw Error(response.status);
    download(await response.blob(),name);
  }
  if(id==="transfer") {
    status.textContent=t("Файлы содержат личные данные без шифрования.","Files contain unencrypted personal data.");
    for(const fmt of ["html","csv","vcf"]) {
      const title=fmt==="vcf"?t("Контакты · vCard","Contacts · vCard"):t("Все сообщения · ","All messages · ")+fmt.toUpperCase();
      button(root,title,async()=>save("export/"+fmt,"sms."+fmt));
    }
    const label=add(root,"label",t("Импорт vCard","Import vCard"));
    label.className="stack";
    const file=add(label,"input");
    file.type="file";
    file.accept=".vcf,text/vcard";
    add(root,"small",t("UTF-8, до 1 МБ. Совпадающие номера пропускаются.","UTF-8, up to 1 MB. Existing numbers are skipped."));
    const run=button(root,t("Импортировать","Import"),async()=>{
      const f=file.files[0];
      if(f.size>1000000) throw Error(t("Файл больше 1 МБ","File over 1 MB"));
      const result=await api("import_vcard",{text:await f.text()});
      status.role="status";
      status.textContent=t("Добавлено ","Added ")+result.count+t(", пропущено ",", skipped ")+result.skipped;
      file.value="";
    });
    run.disabled=true;
    file.onchange=()=>run.disabled=!file.files.length;
    return;
  }
  if(id==="spam") {
    const rows=await api("spam").catch(fail);
    if(!rows) return;
    status.textContent=t("Сообщения от этих отправителей скрыты из чатов и не вызывают уведомлений.","Messages from these senders are hidden and silent.");
    const input=add(root,"input");
    input.maxLength=128;
    input.placeholder=t("Точный номер или имя отправителя","Exact number or sender ID");
    button(root,t("Заблокировать","Block"),async()=>{
      const number=input.value.trim();
      if(!number || !confirm(t("Заблокировать ","Block ")+number+"?")) return;
      await api("block",{number,blocked:true});
      again();
    });
    if(!rows.length) add(root,"p",t("Список пуст","List is empty"));
    for(const {number,total} of rows) {
      const item=add(root,"details");
      item.style.padding="12px 0";
      add(item,"summary",number+" · "+total);
      button(item,t("Разблокировать","Unblock"),async()=>{
        await api("block",{number,blocked:false});
        again();
      });
      if(!total) continue;
      button(item,t("Удалить переписку","Delete conversation"),async()=>{
        if(!confirm(t("Удалить все сообщения навсегда?","Permanently delete all messages?"))) return;
        await api("bulk",{numbers:[number],mode:"delete"});
        again();
      });
      item.ontoggle=()=>{
        if(!item.open) return;
        item.ontoggle=null;
        api("messages/"+encodeURIComponent(number)+"?view=spam").then(messages=>{
          for(const row of messages.slice().reverse()) {
            add(item,"small",row.date);
            add(item,"p",row.text);
          }
        }).catch(fail);
      };
    }
    return;
  }
  const state=await api("system").catch(fail);
  if(!state || !root.isConnected) return;
  const options={...state.options};
  const form=add(root,"form");
  const field=(key,title,min,max)=>{
    const label=add(form,"label",title);
    const input=add(label,key==="backup_days"?"select":"input");
    input.name=key;
    if(min===undefined) {
      input.type="checkbox";
      input.checked=options[key];
    } else {
      label.className="stack";
      if(key==="backup_days") {
        for(const [i,name] of [t("Выкл.","Off"),t("Ежедневно","Daily"),t("Раз в неделю","Weekly"),t("Каждые 30 дней","Every 30 days")].entries()) input.add(new Option(name,[0,1,7,30][i]));
      } else {
        input.type="number";
        input.min=min;
        input.max=max;
        input.required=true;
      }
      input.value=options[key];
    }
    input.oninput=()=>{
      options[key]=min===undefined?input.checked:Number(input.value);
      panel.dirty=true;
    };
  };
  if(id==="monitor") {
    status.textContent=[t("Шлюз","Gateway"),t("Модем","Modem"),t("Сеть","Network")].map((label,i)=>{
      const up=state.status[["gateway","modem","network"][i]];
      return label+" "+(up===null?"—":up?"✓":"×");
    }).join(" · ");
    field("alerts",t("Оповещать о сбоях и восстановлении","Notify on outages and recovery"));
    field("delay",t("Задержка уведомления, с","Alert delay, s"),30,3600);
    field("incoming",t("Определять входящие звонки","Detect incoming calls"));
    add(form,"p",t("Нужна поддержка шлюза и модема. Уведомления отправляются на устройства из раздела SMS.","Requires gateway and modem support. Notifications use your SMS targets."));
    add(form,"small",t("Приём вызовов · ","Call detection · ")+state.calls);
    button(form,t("Обновить статус","Refresh status"),async()=>again());
  } else {
    status.textContent=t("Обслуживание SQLite выполняется ежедневно. Удалено при последней очистке — ","Daily SQLite maintenance. Removed on last run — ")+state.removed;
    field("backup_days",t("Резервные копии","Backups"),0,30);
    field("hour",t("Час запуска по времени HA (0–23)","Run hour in HA time (0–23)"),0,23);
    field("copies",t("Количество копий","Copies to keep"),1,30);
    field("retention",t("Срок хранения в днях (0 — бессрочно)","Days to keep messages (0 — forever)"),0,3650);
    field("keep_unread",t("Сохранять непрочитанные","Keep unread"));
    field("keep_pinned",t("Сохранять закреплённые","Keep pinned"));
    field("keep_starred",t("Сохранять избранное","Keep starred"));
    add(form,"p",t("Перед удалением создаётся копия. Все копии без шифрования хранятся на этом сервере и учитываются в общем лимите.","A backup is required before deletion. Unencrypted local backups share the same limit."));
    button(root,t("Создать копию сейчас","Back up now"),async()=>{await api("snapshot",{});again();});
    for(const name of state.backups) {
      const row=add(root,"details");
      add(row,"summary",name.slice(4,12)+" · "+name.slice(13,15)+":"+name.slice(15,17)+" UTC");
      button(row,t("Скачать","Download"),async()=>save("saved_backup?name="+encodeURIComponent(name),name));
      button(row,t("Восстановить","Restore"),async()=>{
        if(!confirm(t("Заменить текущую базу, включая контакты и очередь, этой копией?","Replace the database, including contacts and queue, with this backup?"))) return;
        await api("restore_saved",{name,confirm:"replace"});
        again();
      });
    }
  }
  const footer=add(form,"footer");
  const ok=add(footer,"span");
  const submit=add(footer,"button",t("Сохранить","Save"));
  submit.type="submit";
  form.onsubmit=async e=>{
    e.preventDefault();
    if(options.retention && id==="storage"&&!confirm(t("Разрешить автоматическое удаление старых SMS?","Allow automatic deletion of older messages?"))) return;
    submit.disabled=true;
    await api("system",options).then(()=>{
      if(!root.isConnected) return;
      panel.dirty=false;
      ok.textContent=t("Сохранено","Saved");
    }).catch(fail);
    submit.disabled=false;
  };
}
