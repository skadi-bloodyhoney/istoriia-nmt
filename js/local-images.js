/* Локальне сховище зображень карт: IndexedDB замість localStorage.
   Важливо: запис вважається успішним лише тоді, коли браузер ПІДТВЕРДИВ збереження
   (подія complete транзакції). Якщо браузер скасував запис (наприклад, через нестачу
   місця на диску), ми отримуємо помилку, а не мовчазну втрату зображення. */
(function(){
  const DB_NAME = 'ukraineHistoryImagesV1', STORE = 'images';

  function openDB(){
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE); };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error('Не вдалося відкрити сховище зображень.'));
      r.onblocked = () => reject(new Error('Сховище зображень зайняте іншою вкладкою. Закрий зайві вкладки сайту й спробуй ще раз.'));
    });
  }

  function friendlyError(err){
    if (err && (err.name === 'QuotaExceededError' || /quota/i.test(err.message || ''))) {
      const e = new Error('Браузеру не вистачає місця, щоб зберегти зображення. Звільни місце на диску C: і спробуй ще раз.');
      e.name = 'QuotaExceededError';
      return e;
    }
    return err || new Error('Браузер скасував збереження зображення. Спробуй ще раз.');
  }

  async function request(mode, fn){
    const db = await openDB();
    return new Promise((resolve, reject) => {
      let tx, req, result, done = false;
      const finish = (ok, value) => { if (done) return; done = true; db.close(); ok ? resolve(value) : reject(friendlyError(value)); };
      try { tx = db.transaction(STORE, mode); req = fn(tx.objectStore(STORE)); }
      catch (e) { finish(false, e); return; }
      if (req) req.onsuccess = () => { result = req.result; };
      tx.oncomplete = () => finish(true, result);              // запис реально збережено
      tx.onabort = () => finish(false, tx.error || req?.error); // браузер скасував запис
      tx.onerror = () => {};                                    // деталі прийдуть в onabort
    });
  }

  async function put(id, data){
    await request('readwrite', s => s.put(data, id));
    // Контрольна перевірка: читаємо назад і порівнюємо.
    const check = await get(id);
    if (check !== data) throw new Error('Зображення не вдалося перевірити після збереження. Спробуй ще раз.');
  }
  async function get(id){ return await request('readonly', s => s.get(id)); }
  async function del(id){ await request('readwrite', s => s.delete(id)); }
  async function resolveImage(value){
    if (!value) return '';
    if (value.startsWith('idb:')) return (await get(value.slice(4))) || '';
    return value;
  }
  async function moveImages(data){
    for (const map of (data.maps || [])) {
      if (map.image && !map.image.startsWith('idb:')) {
        const key = map.id || ('map-' + Math.random().toString(36).slice(2));
        await put(key, map.image);
        map.image = 'idb:' + key;
      }
    }
    return data;
  }
  async function exportReady(data){
    const out = JSON.parse(JSON.stringify(data));
    for (const map of (out.maps || [])) {
      if (map.image && map.image.startsWith('idb:')) map.image = await resolveImage(map.image);
    }
    return out;
  }

  /* Просимо браузер не стирати дані сайту автоматично, коли на диску мало місця. */
  async function protectStorage(){
    const info = { persisted: null, freeMB: null, usedMB: null };
    try {
      if (navigator.storage?.persist) {
        info.persisted = await navigator.storage.persisted();
        if (!info.persisted) info.persisted = await navigator.storage.persist();
      }
      if (navigator.storage?.estimate) {
        const { usage = 0, quota = 0 } = await navigator.storage.estimate();
        info.freeMB = Math.round((quota - usage) / 1024 / 1024);
        info.usedMB = Math.round(usage / 1024 / 1024 * 10) / 10;
      }
    } catch (e) { /* старі браузери: просто пропускаємо */ }
    return info;
  }

  window.LocalMapImages = { put, get, del, resolveImage, moveImages, exportReady, protectStorage };
})();
