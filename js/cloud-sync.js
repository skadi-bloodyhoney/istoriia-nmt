/* Хмарна синхронізація через Supabase (комп'ютер ⇄ телефон).
   Як це працює, простими словами:
   • кожен конспект, дата й карта — окремий рядок у хмарі з часом останньої зміни;
   • при синхронізації для кожного запису перемагає НОВІША версія — з телефона чи з комп'ютера;
   • видалення теж передаються (позначкою «видалено»), а імпорт старої копії нічого в хмарі не видаляє;
   • картинки карт лежать окремо, у сховищі файлів Supabase;
   • якщо інтернету немає — все працює як раніше, синхронізація відбудеться пізніше. */
(function(){
  const STORAGE_KEY = "ukraineHistoryAdminDataV1", CONFIG_KEY = "ukraineHistoryCloudConfigV1", LAST_SYNC_KEY = "ukraineHistoryCloudLastSyncV1", REPLACED_KEY = "ukraineHistoryReplacedNotesV1";
  const RECORD_TYPES = ["events","info","dates","figures","terms","questions","sources","maps","topicNotes","topicDates"];
  const TABLE = "study_records", BUCKET = "map-images";
  const LIB = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js";
  let client = null, user = null, syncing = false, again = false, timer = null, lastSync = null, lastError = null, phase = "off";
  const hooks = new Set(), listeners = new Set();

  /* ── дані на пристрої ── */
  function readLocal(){
    const d = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    const out = {}; [...RECORD_TYPES, "deletedRecords"].forEach(t => out[t] = Array.isArray(d?.[t]) ? d[t] : []); return out;
  }
  function writeLocal(change){
    const fresh = readLocal(); change(fresh);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
    window.FolderSync?.changed();
    hooks.forEach(h => { try { h(); } catch (e) { console.error(e); } });
  }

  /* ── налаштування проєкту ── */
  function getConfig(){ try { const c = JSON.parse(localStorage.getItem(CONFIG_KEY) || "null"); if (c?.url && c?.key) return c; } catch {} return null; }
  function setConfig(url, key){
    url = String(url||"").trim().replace(/\/+$/,""); key = String(key||"").trim();
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url)) throw new Error("Project URL має виглядати як https://xxxxxxxx.supabase.co");
    if (key.length < 20) throw new Error("Ключ закороткий. Скопіюй «Publishable key» (або «anon public»).");
    if (/service_role|sb_secret_/i.test(key)) throw new Error("Це секретний ключ! Його не можна вставляти на сайт. Потрібен «Publishable key».");
    localStorage.setItem(CONFIG_KEY, JSON.stringify({ url, key }));
  }
  function clearConfig(){ localStorage.removeItem(CONFIG_KEY); }

  function loadLib(){
    if (window.supabase?.createClient) return Promise.resolve();
    return new Promise((resolve, reject) => { const s = document.createElement("script"); s.src = LIB; s.onload = resolve; s.onerror = () => reject(new Error("Немає інтернету — хмара тимчасово недоступна.")); document.head.appendChild(s); });
  }

  function state(){ return { configured: !!getConfig(), phase, email: user?.email || null, lastSync, lastError, syncing }; }
  function emit(){ listeners.forEach(fn => { try { fn(state()); } catch {} }); }
  function setPhase(p, err){ phase = p; if (err !== undefined) lastError = err; emit(); }

  /* ── картинки ── */
  const imgPath = id => `${user.id}/${id}.jpg`;
  async function uploadImage(map){
    const dataUrl = await LocalMapImages.resolveImage(map.image);
    if (!dataUrl) return false;
    const blob = await (await fetch(dataUrl)).blob();
    const { error } = await client.storage.from(BUCKET).upload(imgPath(map.id), blob, { upsert: true, contentType: blob.type || "image/jpeg" });
    if (error) throw error;
    return true;
  }
  async function downloadImage(id){
    const { data, error } = await client.storage.from(BUCKET).download(imgPath(id));
    if (error) throw error;
    const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(data); });
    await LocalMapImages.put(id, dataUrl);
  }

  /* ── синхронізація ── */
  function differs(localRec, remoteData){
    const clean = o => { const { image, updatedAt, hasImage, ...rest } = o || {}; if ("imageVersion" in rest) rest.imageVersion = rest.imageVersion || 0; return JSON.stringify(Object.keys(rest).sort().map(k => [k, rest[k]])); };
    return clean(localRec) !== clean(remoteData);
  }
  async function fetchRemote(){
    const rows = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await client.from(TABLE).select("id,kind,data,deleted,changed_at").range(from, from + 999);
      if (error) throw error;
      rows.push(...data); if (data.length < 1000) break;
    }
    return new Map(rows.map(r => [r.id, r]));
  }

  async function sync(){
    if (!client || !user) return;
    if (!navigator.onLine) { setPhase("offline"); return; }
    if (syncing) { again = true; return; }
    syncing = true; emit();
    try {
      const remote = await fetchRemote();
      const local = readLocal();
      const localRec = new Map(); RECORD_TYPES.forEach(t => local[t].forEach(r => r.id && localRec.set(r.id, { type: t, rec: r, at: r.updatedAt || 0 })));
      const tombs = new Map(local.deletedRecords.map(d => [d.id, d]));
      const ids = new Set([...remote.keys(), ...localRec.keys(), ...tombs.keys()]);
      const pushRows = [], pulls = [];
      for (const id of ids) {
        const L = localRec.get(id), T = tombs.get(id), R = remote.get(id);
        const lAt = L ? L.at : (T ? T.at : -1), rAt = R ? Number(R.changed_at) : -1;
        if (lAt > rAt) {
          if (L) {
            const { image, ...data } = L.rec;
            if (L.type === "maps") {
              const remoteVer = R && !R.deleted ? R.data?.imageVersion ?? null : null;
              const needUpload = !R || R.deleted || !R.data?.hasImage || remoteVer !== (L.rec.imageVersion || 0);
              if (needUpload) { const ok = await uploadImage(L.rec).catch(e => { console.warn("upload", id, e); return null; }); if (ok === null) continue; data.hasImage = !!ok; }
              else data.hasImage = true;
              data.imageVersion = L.rec.imageVersion || 0;
            }
            pushRows.push({ user_id: user.id, id, kind: L.type, data, deleted: false, changed_at: lAt });
          } else {
            pushRows.push({ user_id: user.id, id, kind: T.type, data: null, deleted: true, changed_at: lAt });
            if (T.type === "maps") client.storage.from(BUCKET).remove([imgPath(id)]).catch(() => {});
          }
        } else if (rAt > lAt) {
          pulls.push({ id, R, seenAt: lAt });
        } else if (L && R && !R.deleted && differs(L.rec, R.data)) {
          // Однаковий час, але різний зміст (напр., імпортували стару копію) — беремо версію з хмари.
          pulls.push({ id, R, seenAt: lAt });
        }
      }
      // 1) відправити свої новіші зміни
      for (let i = 0; i < pushRows.length; i += 50) {
        const { error } = await client.from(TABLE).upsert(pushRows.slice(i, i + 50), { onConflict: "user_id,id" });
        if (error) throw error;
      }
      // 2) завантажити картинки для нових/змінених карт з хмари (до того, як показати запис)
      const ready = [];
      for (const p of pulls) {
        const R = p.R, L = localRec.get(p.id);
        if (!R.deleted && R.kind === "maps" && R.data?.hasImage) {
          const localVer = L?.rec?.imageVersion || 0, haveImg = L ? !!(await LocalMapImages.resolveImage(L.rec.image).catch(() => "")) : false;
          if (!haveImg || localVer !== (R.data.imageVersion || 0)) {
            try { await downloadImage(p.id); } catch (e) { console.warn("download", p.id, e); continue; } // спробуємо наступного разу
          }
        }
        ready.push(p);
      }
      // 3) застосувати новіші зміни з хмари на цьому пристрої
      if (ready.length) {
        const replaced = [];
        writeLocal(d => {
          for (const { id, R, seenAt } of ready) {
            let curType = null, cur = null;
            for (const t of RECORD_TYPES) { const x = d[t].find(r => r.id === id); if (x) { curType = t; cur = x; break; } }
            const curTomb = d.deletedRecords.find(x => x.id === id);
            const curAt = cur ? (cur.updatedAt || 0) : (curTomb ? curTomb.at : -1);
            if (curAt > seenAt) continue; // поки синхронізувалися, тут щось змінили — лишаємо локальну версію
            if (cur) { if (curType === "topicNotes" && cur.text !== R.data?.text) replaced.push({ ...cur, replacedAt: Date.now() }); d[curType] = d[curType].filter(r => r.id !== id); }
            d.deletedRecords = d.deletedRecords.filter(x => x.id !== id);
            const at = Number(R.changed_at);
            if (R.deleted) { d.deletedRecords.push({ id, type: R.kind, at }); if (curType === "maps") LocalMapImages.del(id).catch(() => {}); continue; }
            if (!RECORD_TYPES.includes(R.kind)) continue;
            const { hasImage, ...rec } = R.data || {};
            rec.id = id; rec.updatedAt = at;
            if (R.kind === "maps") rec.image = hasImage ? "idb:" + id : "";
            d[R.kind].push(rec);
          }
        });
        // Підстраховка: попередні версії конспектів, які замінила новіша версія з іншого пристрою.
        if (replaced.length) { try { const old = JSON.parse(localStorage.getItem(REPLACED_KEY) || "[]"); localStorage.setItem(REPLACED_KEY, JSON.stringify([...replaced, ...old].slice(0, 20))); } catch {} }
      }
      lastSync = new Date(); localStorage.setItem(LAST_SYNC_KEY, lastSync.toISOString());
      setPhase("ready", null);
    } catch (e) {
      console.error(e);
      setPhase(navigator.onLine ? "error" : "offline", e.message || "Помилка синхронізації");
    } finally {
      syncing = false; emit();
      if (again) { again = false; setTimeout(sync, 500); }
    }
  }
  function changed(){ if (!user) return; clearTimeout(timer); timer = setTimeout(sync, 3000); }

  /* ── вхід / вихід ── */
  async function connect(){
    const cfg = getConfig(); if (!cfg) { client = null; user = null; setPhase("off", null); return; }
    setPhase("connecting");
    try {
      await loadLib();
      client = window.supabase.createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true } });
      const { data } = await client.auth.getSession();
      user = data.session?.user || null;
      client.auth.onAuthStateChange((_e, session) => { const was = user?.id; user = session?.user || null; if (user && user.id !== was) sync(); emit(); });
      setPhase(user ? "ready" : "signed-out", null);
      if (user) sync();
    } catch (e) { setPhase("error", e.message); }
  }
  async function signIn(email, password){ const { error } = await client.auth.signInWithPassword({ email, password }); if (error) throw error; }
  async function signUp(email, password){
    const { data, error } = await client.auth.signUp({ email, password, options: { emailRedirectTo: location.href.split("#")[0] } });
    if (error) throw error;
    return { needsConfirm: !data.session };
  }
  async function signOut(){ await client.auth.signOut(); user = null; setPhase("signed-out", null); }

  let started = false;
  function init(){
    if (started) return; started = true;
    const ls = localStorage.getItem(LAST_SYNC_KEY); if (ls) lastSync = new Date(ls);
    connect();
    addEventListener("online", () => { if (user) sync(); });
    addEventListener("offline", () => { if (user) setPhase("offline"); });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && user) sync(); });
    setInterval(() => { if (user && document.visibilityState === "visible") sync(); }, 60000);
  }

  window.CloudSync = {
    init, sync, changed, signIn, signUp, signOut, getConfig, setConfig, clearConfig, reconnect: () => { client = null; user = null; return connect(); },
    state, onChange: fn => { listeners.add(fn); fn(state()); }, onApplied: fn => hooks.add(fn)
  };
})();
