import {linkifyMessage} from "./message_links.mjs";

export function download(blob,name) {
  const link=document.createElement("a");
  link.download=name;
  link.href=URL.createObjectURL(blob);
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}

export async function library(p,mode,number,ids) {
  const ru=p._getLangPref().startsWith("ru");
  const t=(r,e)=>ru?r:e;
  const titles={
    lookup:t("Поиск по всем чатам","Search all chats"), calendar:t("Календарь","Calendar"),
    links:t("Ссылки","Links"), forward:p._t("forward"),
  };
  const error=e=>p._showToast(e.message);
  const post=(path,data)=>p._api(path,"POST",data);
  if(mode==="block") {
    if(!confirm(t("Переместить в спам и отключить уведомления? Разблокировка в настройках интеграции.","Move to spam and silence notifications? Unblock in integration settings.")+"\n"+number)) return;
    await post("block",{number,blocked:true});
    p._closeContactModal();
    p._activeNumber=null;
    p._messages=[];
    p.shadowRoot.getElementById("root").classList.remove("chat-open");
    await p._load();
    return;
  }
  if(mode==="csv" || mode==="html") {
    download(await p._api("export/"+mode+"?number="+encodeURIComponent(number)),"chat."+mode);
    return;
  }
  const dialog=p._toolDialog(titles[mode],'<section class="library"></section>');
  const body=dialog.querySelector("section");
  const add=(parent,tag,text="")=>{
    const node=document.createElement(tag);
    node.textContent=text;
    parent.append(node);
    return node;
  };
  const button=(parent,text,fn)=>{
    const node=add(parent,"button",text);
    node.onclick=()=>Promise.resolve(fn()).catch(error);
    return node;
  };
  async function jump(n,id) {
    dialog.close();
    p._closeContactModal();
    if(p._activeTab!=="chats"){p._activeTab="chats";p._switchTab();}
    if(n!==p._activeNumber || !p._messageView) await p._selectContact(n);
    if(id && p._activeNumber===n) p._jumpToMessage(id,true);
  }
  const empty=t("Ничего не найдено","No matches");
  if(mode==="lookup") {
    const query=add(body,"input");
    query.type="search";
    query.placeholder=t("Текст, имя или номер","Text, name or number");
    query.value=p._search||"";
    query.maxLength=300;
    const day=add(body,"input");
    day.type="date";
    day.ariaLabel=t("Дата сообщения","Message date");
    const result=add(body,"section");
    let request=0,timer;
    async function search(offset,seq) {
      const data=await post("lookup",{query:query.value.trim(),day:day.value,offset});
      if(seq!==request || !dialog.open) return;
      if(data.contacts.length) add(result,"strong",t("Контакты","Contacts"));
      for(const row of data.contacts) button(result,[row.name,row.number].filter(Boolean).join(" · "),()=>jump(row.number));
      if(!offset && data.messages.length) add(result,"strong",t("Сообщения","Messages"));
      for(const row of data.messages) {
        const pos=Math.max(0,row.text.toLowerCase().indexOf(query.value.trim().toLowerCase())-40);
        const item=button(result,row.number+" · "+row.date.slice(0,16).replace("T"," "),()=>jump(row.number,row.id));
        add(item,"small",(pos?"…":"")+row.text.slice(pos,pos+190));
      }
      if(!result.childElementCount) add(result,"p",empty);
      if(data.more) {
        const more=button(result,t("Показать ещё","Show more"),()=>{more.remove();return search(offset+50,seq);});
      }
    }
    query.oninput=day.onchange=()=>{
      clearTimeout(timer);
      request++;
      result.replaceChildren();
      if(query.value.trim()||day.value) timer=setTimeout(()=>search(0,request).catch(error),240);
    };
    query.oninput();
    query.focus();
  } else if(mode==="calendar") {
    const days=await post("calendar",{number});
    const months=[...new Set(Object.keys(days).map(date=>date.slice(0,7)))].sort().reverse();
    if(!months.length) return void add(body,"p",empty);
    const month=add(body,"select");
    const format=new Intl.DateTimeFormat(ru?"ru":"en",{year:"numeric",month:"long"});
    for(const key of months) month.add(new Option(format.format(new Date(key+"-01T12:00")),key));
    const grid=add(body,"div");
    grid.className="calendar-grid";
    month.onchange=()=>{
      grid.replaceChildren();
      const [y,m]=month.value.split("-").map(Number);
      for(const label of (ru?"Пн Вт Ср Чт Пт Сб Вс":"Mo Tu We Th Fr Sa Su").split(" ")) add(grid,"small",label);
      for(let i=0;i<(new Date(y,m-1,1).getDay()+6)%7;i++) add(grid,"span");
      for(let i=1;i<=new Date(y,m,0).getDate();i++) {
        const id=days[month.value+"-"+String(i).padStart(2,"0")];
        button(grid,i,()=>jump(number,id)).disabled=!id;
      }
    };
    month.onchange();
  } else if(mode==="links") {
    const template=document.createElement("template");
    let cursor;
    do {
      const rows=await post("links",{number,cursor});
      if(!dialog.open) return;
      for(const row of rows) {
        template.innerHTML=linkifyMessage(row.text,value=>p._esc(value));
        const links=template.content.querySelectorAll("a");
        if(!links.length) continue;
        const item=add(body,"article");
        button(item,row.date.slice(0,16).replace("T"," ")+" ↗",()=>jump(number,row.id));
        for(const link of links) {link.rel="noopener noreferrer"; item.append(link);}
      }
      cursor=rows.length===200?rows.at(-1).id:null;
    } while(cursor);
    if(!body.childElementCount) add(body,"p",empty);
  } else if(mode==="forward") {
    const recipient=add(body,"input");
    recipient.type="tel";
    recipient.placeholder=t("Номер получателя","Recipient number");
    const next=button(body,t("Открыть черновик","Open draft"),async()=>{
      const dest=recipient.value.replace(/[\s()-]/g,"");
      if(!/^\+?\d{2,20}$/.test(dest)) return recipient.focus();
      next.disabled=true;
      const rows=[];
      for(let i=0;i<ids.length;i+=96) rows.push(...await post("history_page",{number,ids:ids.slice(i,i+96)}));
      if(!dialog.open) return;
      if(rows.length!==ids.length){dialog.close();return p._showToast(t("Сообщения изменились","Messages changed"));}
      const text=rows.sort((a,b)=>a.date.localeCompare(b.date)||a.id-b.id).map(r=>r.text).join("\n");
      p._messageTools();
      const resolved=await p._resolveChatNumber(dest);
      if(resolved!==dest && !confirm(t("Открыть чат с ","Open chat with ")+resolved+"?")) return;
      await jump(resolved);
      if(p._activeNumber!==resolved) return;
      const input=p.shadowRoot.getElementById("send-input");
      input.value=[input.value,text].filter(Boolean).join("\n");
      input.dispatchEvent(new Event("input"));
      input.focus();
    });
    add(body,"p",t("Проверьте текст и получателя перед отправкой.","Review the text and recipient before sending."));
    const book=new Map(p._contacts.map(c=>[c.number,c.contact_name]));
    for(const c of p._phonebook) book.set(c.number,c.name);
    for(const [n,name] of book) if(/^\+?\d{2,20}$/.test(n)) {
      button(body,[name,n].filter(Boolean).join(" · "),()=>{recipient.value=n;recipient.focus();});
    }
  }
}
