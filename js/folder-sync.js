/* Автозбереження в теку на комп'ютері (Chrome / Edge).
   Після кожної зміни сайт записує повну копію (тексти + картинки) у файл
   «ukraine-history-data.json» у вибраній теці, а раз на день — ще й окрему датовану
   копію в підтеку «щоденні-копії» (зберігаються останні 30).
   Файл можна будь-коли відкрити через «Імпорт JSON» — на цьому чи іншому пристрої. */
(function(){
  const DB = "ukraineHistoryFolderV1", STORE = "handles", MAIN_FILE = "ukraine-history-data.json", DAILY_DIR = "щоденні-копії", KEEP_DAILY = 30;
  const supported = "showDirectoryPicker" in window;
  let dir = null, permission = "none", timer = null, writing = Promise.resolve(), lastSavedAt = null, lastError = null, pending = false;
  const listeners = new Set();
  const imageCache = new Map(); // mapId -> dataURL, щоб не читати всі картинки щоразу

  /* ── збереження «посилання на теку» між відкриттями сторінки ── */
  function idb(mode, fn){
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onerror = () => reject(r.error);
      r.onsuccess = () => {
        const db = r.result, tx = db.transaction(STORE, mode), req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => { db.close(); resolve(req?.result); };
        tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); };
      };
    });
  }
  const saveHandle = h => idb("readwrite", s => s.put(h, "dir"));
  const loadHandle = () => idb("readonly", s => s.get("dir")).catch(() => null);
  const forgetHandle = () => idb("readwrite", s => s.delete("dir"));

  function emit(){ listeners.forEach(fn => { try { fn(state()); } catch {} }); }
  function state(){ return { supported, connected: !!dir, folderName: dir?.name || null, permission, lastSavedAt, lastError, pending }; }

  async function checkPermission(request){
    if (!dir) { permission = "none"; return permission; }
    try {
      permission = await dir.queryPermission({ mode: "readwrite" });
      if (permission !== "granted" && request) permission = await dir.requestPermission({ mode: "readwrite" });
    } catch (e) { permission = "denied"; lastError = e.message; }
    emit();
    return permission;
  }

  /* ── повна копія даних, готова до імпорту ── */
  async function buildSnapshot(){
    const data = window.StudyStore.read();
    const out = JSON.parse(JSON.stringify(data));
    for (const m of out.maps) {
      if (!m.image?.startsWith("idb:")) continue;
      const key = m.image.slice(4) + "@" + (m.imageVersion || 0);
      if (!imageCache.has(key)) imageCache.set(key, await LocalMapImages.get(m.image.slice(4)).catch(() => "") || "");
      m.image = imageCache.get(key);
    }
    out.savedAt = new Date().toISOString();
    out.format = "ukraine-history-backup-v2";
    return out;
  }
  function countRecords(d){ return ["maps","topicNotes","topicDates","events","info","dates","figures","terms","questions","sources"].reduce((n,k)=>n+(Array.isArray(d?.[k])?d[k].length:0),0); }

  async function writeFile(handle, text){
    const w = await handle.createWritable();      // пише у тимчасовий файл і підміняє лише після close()
    await w.write(text);
    await w.close();
  }

  async function readMainFile(){
    if (!dir) return null;
    try { const fh = await dir.getFileHandle(MAIN_FILE); return JSON.parse(await (await fh.getFile()).text()); }
    catch (e) { if (e.name === "NotFoundError") return null; throw e; }
  }

  async function saveNow(){
    clearTimeout(timer);
    if (!dir) return false;
    if (await checkPermission(false) !== "granted") { pending = true; emit(); return false; }
    writing = writing.catch(() => {}).then(async () => {
      const snap = await buildSnapshot();
      // Захист: ніколи не затирати непорожній файл у теці порожніми даними.
      if (countRecords(snap) === 0) {
        const existing = await readMainFile().catch(() => null);
        if (countRecords(existing) > 0) { lastError = "На цьому пристрої даних немає, а в теці — є. Файл у теці не перезаписано. Натисни «Відновити з теки»."; pending = false; emit(); return; }
      }
      const text = JSON.stringify(snap);
      await writeFile(await dir.getFileHandle(MAIN_FILE, { create: true }), text);
      // щоденна копія
      const today = new Date().toISOString().slice(0, 10);
      const daily = await dir.getDirectoryHandle(DAILY_DIR, { create: true });
      await writeFile(await daily.getFileHandle(`ukraine-history-${today}.json`, { create: true }), text);
      const names = [];
      for await (const [name] of daily.entries()) if (/^ukraine-history-\d{4}-\d{2}-\d{2}\.json$/.test(name)) names.push(name);
      names.sort().slice(0, Math.max(0, names.length - KEEP_DAILY)).forEach(n => daily.removeEntry(n).catch(() => {}));
      lastSavedAt = new Date(); lastError = null; pending = false; emit();
    }).catch(e => { lastError = (e.name === "QuotaExceededError" ? "Не вистачає місця на диску. " : "") + (e.message || "Не вдалося записати файл."); pending = true; emit(); });
    await writing;
    return !lastError;
  }

  function changed(){ if (!dir) return; pending = true; emit(); clearTimeout(timer); timer = setTimeout(saveNow, 1500); }

  async function connect(){
    if (!supported) throw new Error("Цей браузер не вміє зберігати в теку. Відкрий сайт у Chrome або Edge на комп'ютері.");
    const h = await window.showDirectoryPicker({ id: "ukraine-history", mode: "readwrite", startIn: "documents" });
    dir = h; await saveHandle(h); permission = "granted"; lastError = null; emit();
    const existing = await readMainFile().catch(() => null);
    return { existing, existingCount: countRecords(existing) };
  }
  async function disconnect(){ dir = null; permission = "none"; lastSavedAt = null; await forgetHandle(); emit(); }

  async function init(){
    if (!supported) { emit(); return; }
    dir = await loadHandle();
    if (dir) await checkPermission(false);
    emit();
    if (dir && permission === "granted") {
      const local = window.StudyStore.read();
      const existing = await readMainFile().catch(() => null);
      if (countRecords(local) === 0 && countRecords(existing) > 0) { lastError = null; emit(); return { offerRestore: existing }; }
      changed(); // переконатися, що файл актуальний
    }
    return {};
  }

  // Перед закриттям вкладки — дописати, якщо є незбережене.
  addEventListener("pagehide", () => { if (pending && dir && permission === "granted") saveNow(); });

  window.FolderSync = { supported, init, connect, disconnect, changed, saveNow, readMainFile, checkPermission, countRecords, state, onChange: fn => { listeners.add(fn); fn(state()); } };
})();
