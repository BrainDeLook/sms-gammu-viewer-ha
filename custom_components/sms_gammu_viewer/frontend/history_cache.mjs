// Opt-in, local to this origin and HA account. Never store authorization data.
export class HistoryCache {
  constructor(user) {
    this.user = user;
    this.key = "sms-cache:" + user;
  }
  get enabled() {
    try { return !!this.user && localStorage.getItem(this.key) === "on"; }
    catch { return false; } // storage disabled by browser policy
  }
  async access(action) {
    if (!this.user) return;
    if (!this.db) {
      this.db = new Promise((resolve,reject)=>{
        const req = indexedDB.open(this.key,1);
        req.onupgradeneeded = () => req.result.createObjectStore("history");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    const db = await this.db;
    return new Promise((resolve,reject)=>{
      const tx = db.transaction("history","readwrite");
      const req = action(tx.objectStore("history"));
      tx.oncomplete = () => resolve(req?.result);
      tx.onabort = () => reject(tx.error);
    });
  }
  async read(key) {
    if (!this.enabled) return;
    const value = await this.access(store=>store.get(key));
    if (this.enabled) return value;
  }
  async write(key, records) {
    if (!this.enabled) return;
    const rows = key === "contacts"
      ? records.map(({number,contact_name,last_text,last_date,last_activity,total,unread,is_pinned,is_archived,is_muted})=>
        ({number,contact_name,last_text,last_date,last_activity,total,unread,is_pinned,is_archived,is_muted}))
      : records.filter(row=>row.text != null).slice(-100);
    return this.access(store=>this.enabled && store.put(rows,key));
  }
  clear() { return this.access(store=>store.clear()); }
  async toggle(enable) {
    if (enable) {
      await this.access(store=>store.count());
      localStorage.setItem(this.key,"on");
    } else {
      localStorage.removeItem(this.key);
      await this.clear();
    }
  }
}
