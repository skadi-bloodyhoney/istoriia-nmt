const STORAGE_KEY = "ukraineHistoryAdminDataV1";          // НЕ змінювати: тут лежать усі збережені дані
const LAST_EXPORT_KEY = "ukraineHistoryLastExportV1";
const RECORD_TYPES = ["events","info","dates","figures","terms","questions","sources","maps","topicNotes","topicDates"];
const DATA_TYPES = [...RECORD_TYPES, "deletedRecords"]; // deletedRecords — позначки «видалено», щоб хмара знала про видалення
let topics = [], db = {}, editingMapId = null, loadFailed = false;
const $ = s => document.querySelector(s);
function uid(prefix){ return prefix + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2,7); }
function esc(v){return String(v??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;");}
function normalizeData(data){const normalized={};DATA_TYPES.forEach(type=>normalized[type]=Array.isArray(data?.[type])?data[type]:[]);return normalized;}
function timeNow(){return new Date().toLocaleTimeString("uk-UA",{hour:"2-digit",minute:"2-digit"});}

/* ───────────── Надійне збереження ─────────────
   Раніше сторінка тримала дані в пам'яті з моменту відкриття і при кожному збереженні
   записувала їх ЦІЛКОМ. Якщо адмінка була відкрита у двох вкладках, одна вкладка
   затирала все, що зберегла інша (саме так зникали конспекти цілих тем).
   Тепер перед кожною зміною ми читаємо найсвіжішу версію зі сховища і змінюємо лише
   потрібний запис. */
function readStored(){
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return normalizeData({});
  return normalizeData(JSON.parse(raw)); // якщо дані пошкоджені — кине помилку, і ми НІЧОГО не перезапишемо
}
function writeStored(data){
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); }
  catch (err) {
    if (err.name === "QuotaExceededError") throw new Error("Сховище браузера переповнене. Зроби «Експорт JSON» і звільни місце.");
    throw err;
  }
  db = data;
}
/* Ставимо кожному зміненому запису час зміни, а видаленим — позначку «видалено».
   Це потрібно, щоб хмара могла об'єднувати зміни з різних пристроїв, нічого не гублячи. */
function stampChanges(before, after){
  const now = Date.now(), strip = r => { const { updatedAt, ...rest } = r; return JSON.stringify(rest); };
  RECORD_TYPES.forEach(type => {
    const old = new Map(before[type].map(r => [r.id, strip(r)]));
    after[type].forEach(r => { if (!r.id) return; if (old.get(r.id) !== strip(r)) r.updatedAt = now; old.delete(r.id); });
    old.forEach((_, id) => { after.deletedRecords = after.deletedRecords.filter(d => d.id !== id); after.deletedRecords.push({ id, type, at: now }); });
  });
}
function notifyChanged(){ window.FolderSync?.changed(); window.CloudSync?.changed(); }
function commit(change){
  if (loadFailed) throw new Error("Редагування вимкнено, бо збережені дані не вдалося прочитати.");
  const before = readStored(), fresh = readStored();
  change(fresh);
  stampChanges(before, fresh);
  writeStored(fresh);
  notifyChanged();
}
/* Замінити всі дані (імпорт / відновлення з теки). Картинки спершу кладемо в сховище;
   якщо це не вдасться — старі дані не зміняться. Позначок «видалено» не створюємо,
   тож імпорт старої копії ніколи не видалить новіші записи з хмари. */
async function replaceAllData(imported){
  const normalized = normalizeData(imported);
  const keepDeleted = readStored().deletedRecords;
  const ready = await LocalMapImages.moveImages(normalized);
  ready.deletedRecords = [...keepDeleted, ...ready.deletedRecords].filter((d,i,a) => a.findIndex(x => x.id === d.id) === i)
    .filter(d => !RECORD_TYPES.some(t => ready[t].some(r => r.id === d.id)));
  writeStored(ready);
  loadNotes(); renderTopicDates(); renderMapRecords(); renderStorageStatus();
  notifyChanged();
  return RECORD_TYPES.reduce((n,k)=>n+ready[k].length,0);
}
/* Доступ для модулів автозбереження в теку й хмари */
window.StudyStore = {
  read: readStored,
  types: RECORD_TYPES,
  replaceAll: replaceAllData
};

async function loadLocal(){
  db = readStored();
  // Старі версії зберігали картинки прямо в localStorage — переносимо їх у сховище зображень.
  if (db.maps.some(m => m.image && !m.image.startsWith("idb:"))) {
    const moved = await LocalMapImages.moveImages(readStored());
    localStorage.setItem(STORAGE_KEY, JSON.stringify(moved));
    db = moved;
  }
}

async function init(){
  topics=await fetch("data/topics.json").then(r=>r.json());
  const opts=topics.map(t=>`<option value="${esc(t.id)}">Тема ${String(t.order).padStart(2,"0")} — ${esc(t.title)}</option>`).join("");
  const requested=new URLSearchParams(location.search).get("topic");
  ["#topicSelect","#mapTopicSelect"].forEach(s=>{$(s).innerHTML=opts;if(requested&&topics.some(t=>t.id===requested))$(s).value=requested;});
  try { await loadLocal(); }
  catch (err) {
    loadFailed = true;
    setEditorsDisabled(true);
    const msg = "⚠ Не вдалося прочитати збережені дані (" + (err.message||"невідома помилка") + "). Щоб нічого не зіпсувати, редагування вимкнено. Нічого не видаляй і напиши про це.";
    $("#notesStatus").textContent = msg; $("#backupStatus").textContent = msg;
    return;
  }
  loadNotes();renderTopicDates();renderMapRecords();renderStorageStatus();
  initFolderUI();
  initCloudUI();
  window.CloudSync?.init();
}

/* ───────────── Конспект: автозбереження ───────────── */
let notesTopicId = null, notesDirty = false, notesTimer = null;
function currentNotes(){return db.topicNotes.find(x=>x.topicId===$("#topicSelect").value);}
function loadNotes(){
  notesTopicId=$("#topicSelect").value; notesDirty=false; clearTimeout(notesTimer);
  const item=currentNotes();
  $("#notesText").value=item?.text||"";
  $("#deleteNotesBtn").hidden=!item;
  $("#notesStatus").textContent=item?"Збережений конспект завантажено. Зміни зберігаються автоматично.":"Для цієї теми ще немає конспекту. Почни писати — він збережеться автоматично.";
}
function saveNotes(){
  clearTimeout(notesTimer);
  if (!notesDirty || !notesTopicId) return true;
  const topicId=notesTopicId, text=$("#notesText").value.trim();
  if(!text){$("#notesStatus").textContent="Порожній конспект автоматично не зберігається. Щоб видалити конспект, натисни «Видалити конспект».";return true;}
  try{
    commit(d=>{const i=d.topicNotes.findIndex(x=>x.topicId===topicId);const item={id:i>=0?d.topicNotes[i].id:uid("notes"),topicId,text};if(i>=0)d.topicNotes[i]=item;else d.topicNotes.push(item);});
    notesDirty=false;
    if (topicId===$("#topicSelect").value){$("#deleteNotesBtn").hidden=false;$("#notesStatus").textContent="✓ Конспект збережено о "+timeNow()+".";}
    return true;
  }catch(err){$("#notesStatus").textContent="⚠ Не вдалося зберегти: "+(err.message||"помилка")+" Не закривай сторінку — скопіюй текст у безпечне місце.";return false;}
}
$("#notesText").addEventListener("input",()=>{notesDirty=true;$("#notesStatus").textContent="Зберігаю…";clearTimeout(notesTimer);notesTimer=setTimeout(saveNotes,800);});
$("#topicSelect").addEventListener("change",()=>{saveNotes();$("#mapTopicSelect").value=$("#topicSelect").value;loadNotes();resetTopicDateForm();renderTopicDates();resetMapForm();renderMapRecords();});
$("#notesForm").addEventListener("submit",e=>{e.preventDefault();notesDirty=true;if(!$("#notesText").value.trim()){$("#notesStatus").textContent="Додай текст конспекту перед збереженням.";return;}saveNotes();});
$("#deleteNotesBtn")?.addEventListener("click",()=>{const topicId=$("#topicSelect").value;if(!confirm("Видалити конспект цієї теми?"))return;try{commit(d=>{d.topicNotes=d.topicNotes.filter(x=>x.topicId!==topicId);});loadNotes();$("#notesStatus").textContent="Конспект видалено на цьому пристрої.";}catch(err){$("#notesStatus").textContent="Не вдалося зберегти видалення. Локальні дані залишилися без змін.";}});
$("#clearNotesBtn").addEventListener("click",()=>{clearTimeout(notesTimer);notesDirty=false;$("#notesText").value="";$("#notesStatus").textContent="Поле очищено (збережений конспект не видалено). Щоб видалити його, натисни «Видалити конспект».";});
// Зберегти незбережене перед закриттям/перезавантаженням сторінки (localStorage пише миттєво).
addEventListener("pagehide",saveNotes);
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="hidden")saveNotes();});
addEventListener("beforeunload",e=>{if(notesDirty&&!saveNotes()){e.preventDefault();e.returnValue="";}});

/* ───────────── Основні дати ───────────── */
let editingTopicDateId=null;
function resetTopicDateForm(){editingTopicDateId=null;$("#topicDateForm").reset();$("#saveTopicDateBtn").textContent="Додати дату";$("#cancelTopicDateBtn").hidden=true;$("#topicDateStatus").textContent="";}
function renderTopicDates(){const topicId=$("#topicSelect").value,items=(db.topicDates||[]).filter(x=>x.topicId===topicId).sort((a,b)=>a.sortOrder-b.sortOrder);$("#topicDatesCount").textContent=items.length;$("#topicDatesList").innerHTML=items.length?items.map(x=>`<article class="topic-date-row"><div><strong>${esc(x.date)}</strong><span>${esc(x.event)}</span></div><div class="record-actions"><button class="btn secondary small" type="button" data-date-edit="${esc(x.id)}">Редагувати</button><button class="btn danger small" type="button" data-date-delete="${esc(x.id)}">Видалити</button></div></article>`).join(""):'<p class="empty-state">Для цієї теми ще немає дат.</p>';}
$("#topicDateForm").addEventListener("submit",e=>{e.preventDefault();const topicId=$("#topicSelect").value,date=$("#topicDateValue").value.trim(),event=$("#topicDateEvent").value.trim();if(!date||!event)return;const editId=editingTopicDateId;try{commit(d=>{const old=editId?d.topicDates.find(x=>x.id===editId):null;const item={id:editId||uid("date"),topicId,date,event,sortOrder:old?.sortOrder??Date.now()};const i=editId?d.topicDates.findIndex(x=>x.id===editId):-1;if(i>=0)d.topicDates[i]=item;else d.topicDates.push(item);});renderTopicDates();resetTopicDateForm();$("#topicDateStatus").textContent="✓ Дату збережено.";}catch(err){$("#topicDateStatus").textContent="⚠ Не вдалося зберегти дату: "+(err.message||"помилка");}});
$("#cancelTopicDateBtn").addEventListener("click",resetTopicDateForm);
$("#topicDatesList").addEventListener("click",e=>{const edit=e.target.closest("[data-date-edit]"),del=e.target.closest("[data-date-delete]");if(edit){const x=db.topicDates.find(a=>a.id===edit.dataset.dateEdit);if(!x)return;editingTopicDateId=x.id;$("#topicDateValue").value=x.date;$("#topicDateEvent").value=x.event;$("#saveTopicDateBtn").textContent="Зберегти дату";$("#cancelTopicDateBtn").hidden=false;$("#topicDateStatus").textContent="Редагування дати.";}if(del&&confirm("Видалити цю дату?")){const id=del.dataset.dateDelete;try{commit(d=>{d.topicDates=d.topicDates.filter(x=>x.id!==id);});renderTopicDates();if(editingTopicDateId===id)resetTopicDateForm();$("#topicDateStatus").textContent="Дату видалено.";}catch(err){$("#topicDateStatus").textContent="Не вдалося зберегти видалення дати.";}}});

/* ───────────── Резервна копія ───────────── */
function downloadJson(data,name){const blob=new Blob([JSON.stringify(data,null,2)],{type:"application/json;charset=utf-8"});const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
async function exportData(){
  try{
    const fresh = readStored();
    const out = await LocalMapImages.exportReady(fresh);
    const missing = out.maps.filter(m=>!m.image).length;
    downloadJson(out,"ukraine-history-backup-"+new Date().toISOString().slice(0,10)+".json");
    localStorage.setItem(LAST_EXPORT_KEY,new Date().toISOString());
    $("#backupStatus").textContent="✓ Резервну копію завантажено."+(missing?` Увага: у ${missing} карт немає зображення — їх треба прикріпити заново.`:"");
    renderStorageStatus();
  }catch(err){$("#backupStatus").textContent="⚠ Не вдалося зробити експорт: "+(err.message||"помилка");}
}
$("#exportBtn").addEventListener("click",exportData);
function setEditorsDisabled(disabled){document.querySelectorAll("#topicSelect,#mapTopicSelect,#clearBtn,#importBtn,#importFile,#notesForm button,#notesForm input,#notesForm textarea,#topicDateForm button,#topicDateForm input,#mapForm button,#mapForm input,#mapForm textarea").forEach(el=>el.disabled=disabled);document.querySelectorAll("[data-date-edit],[data-date-delete],[data-map-edit],[data-map-delete]").forEach(el=>el.disabled=disabled);}
$("#clearBtn").addEventListener("click",()=>{if(!confirm("Очистити всі записи на ЦЬОМУ пристрої? Файл у теці й дані в хмарі не зміняться. Спочатку експортуй резервну копію."))return;writeStored(normalizeData({}));loadNotes();renderTopicDates();renderMapRecords();renderStorageStatus();$("#backupStatus").textContent="Записи на цьому пристрої очищено.";});

/* Стан сховища: чи захищене від автоочищення, скільки карт без зображень, коли була остання копія. */
async function renderStorageStatus(){
  const box=$("#storageStatus"); if(!box) return;
  const info=await LocalMapImages.protectStorage();
  const images=await Promise.all(db.maps.map(m=>LocalMapImages.resolveImage(m.image).catch(()=>"")));
  const missing=images.filter(x=>!x).length;
  const last=localStorage.getItem(LAST_EXPORT_KEY);
  const days=last?Math.floor((Date.now()-new Date(last))/864e5):null;
  const rows=[];
  rows.push(info.persisted?`<li class="ok">Сховище захищене від автоматичного очищення браузером.</li>`:`<li class="warn">Браузер може сам очистити зображення, якщо на диску стане мало місця. Регулярно роби «Експорт JSON».</li>`);
  if(info.freeMB!==null&&info.freeMB<500)rows.push(`<li class="warn">Браузеру доступно лише ~${info.freeMB} МБ. Звільни місце на диску C:.</li>`);
  rows.push(missing?`<li class="warn">Карт без зображення: <b>${missing}</b>. Вони позначені нижче — натисни «Редагувати» і прикріпи файл ще раз.</li>`:`<li class="ok">Усі ${db.maps.length} карт мають зображення.</li>`);
  rows.push(last?`<li class="${days>7?"warn":"ok"}">Остання резервна копія: ${days===0?"сьогодні":days+" дн. тому"}.</li>`:`<li class="warn">Резервну копію ще не робили з цієї версії сайту.</li>`);
  box.innerHTML=`<ul class="storage-list">${rows.join("")}</ul>`;
}

/* ───────────── Автозбереження в теку ───────────── */
async function restoreFromFolder(data){
  const n = window.FolderSync.countRecords(data);
  const when = data?.savedAt ? new Date(data.savedAt).toLocaleString("uk-UA") : "невідомо коли";
  if (!confirm(`У теці знайдено копію (${n} записів, збережена ${when}). Відновити її на цьому пристрої? Поточні дані тут буде замінено.`)) return;
  $("#folderStatus").textContent = "Відновлюю…";
  try { await replaceAllData(data); $("#folderStatus").textContent = `✓ Відновлено ${n} записів із теки.`; }
  catch (err) { $("#folderStatus").textContent = "⚠ Не вдалося відновити: " + (err.message || "помилка"); }
}
async function initFolderUI(){
  const FS = window.FolderSync; if (!FS) return;
  const chip = $("#saveChip"), info = $("#folderInfo");
  FS.onChange(s => {
    $("#folderConnectBtn").textContent = s.connected ? "Змінити теку" : "Вибрати теку";
    $("#folderAllowBtn").hidden = !(s.connected && s.permission !== "granted");
    $("#folderRestoreBtn").hidden = $("#folderSaveBtn").hidden = $("#folderDisconnectBtn").hidden = !(s.connected && s.permission === "granted");
    if (!s.supported) { info.innerHTML = "Цей браузер не вміє зберігати в теку. Відкрий сайт у <b>Chrome</b> або <b>Edge</b> на комп'ютері. Тут користуйся «Експорт JSON»."; $("#folderConnectBtn").hidden = true; chip.textContent = ""; chip.hidden = true; return; }
    chip.hidden = false;
    if (!s.connected) { info.textContent = "Теку ще не вибрано. Вибери, наприклад, «Документи → Історія України - НМТ» — і сайт сам зберігатиме туди все після кожної зміни."; chip.textContent = "💾 Автозбереження в теку вимкнено"; chip.dataset.kind = "warn"; return; }
    if (s.permission !== "granted") { info.innerHTML = `Тека <b>«${esc(s.folderName)}»</b> підключена, але браузер просить підтвердити дозвіл після перезапуску. Натисни «Дозволити запис».`; chip.textContent = "⚠ Тека: натисни, щоб дозволити запис"; chip.dataset.kind = "warn"; return; }
    if (s.lastError) { info.innerHTML = `Тека <b>«${esc(s.folderName)}»</b>. ⚠ ${esc(s.lastError)}`; chip.textContent = "⚠ Тека: помилка збереження"; chip.dataset.kind = "warn"; return; }
    const t = s.lastSavedAt ? s.lastSavedAt.toLocaleTimeString("uk-UA",{hour:"2-digit",minute:"2-digit"}) : null;
    info.innerHTML = `Усе зберігається в теку <b>«${esc(s.folderName)}»</b>: файл <code>ukraine-history-data.json</code> + щоденні копії в підтеці «щоденні-копії».` + (t ? ` Останнє збереження о ${t}.` : "");
    chip.textContent = s.pending ? "💾 Тека: зберігаю…" : (t ? `💾 Збережено в теку о ${t}` : "💾 Тека підключена");
    chip.dataset.kind = "ok";
  });
  chip.addEventListener("click", () => document.querySelector('.tab[data-tab="backup"]')?.click());
  $("#folderConnectBtn").addEventListener("click", async () => {
    try {
      const { existing, existingCount } = await FS.connect();
      const localCount = RECORD_TYPES.reduce((n,k)=>n+db[k].length,0);
      if (existingCount > 0 && localCount === 0) await restoreFromFolder(existing);
      else if (existingCount > 0 && !confirm(`У цій теці вже є файл з ${existingCount} записами. Замінити його поточними даними (${localCount} записів)? Старий файл залишиться в щоденних копіях, якщо він там є. Натисни «Скасувати», щоб нічого не змінювати.`)) { await FS.disconnect(); $("#folderStatus").textContent = "Теку не підключено, нічого не змінено."; return; }
      await FS.saveNow();
      $("#folderStatus").textContent = "✓ Теку підключено. Відтепер усе зберігається туди автоматично.";
    } catch (err) { if (err.name !== "AbortError") $("#folderStatus").textContent = "⚠ " + (err.message || "Не вдалося підключити теку."); }
  });
  $("#folderAllowBtn").addEventListener("click", async () => { if (await FS.checkPermission(true) === "granted") { const r = await FS.init(); if (r?.offerRestore) await restoreFromFolder(r.offerRestore); else FS.saveNow(); } });
  $("#folderSaveBtn").addEventListener("click", async () => { $("#folderStatus").textContent = (await FS.saveNow()) ? "✓ Збережено." : "⚠ Не вдалося зберегти."; });
  $("#folderRestoreBtn").addEventListener("click", async () => { try { const d = await FS.readMainFile(); if (!d) { $("#folderStatus").textContent = "У теці ще немає файлу з даними."; return; } await restoreFromFolder(d); } catch (err) { $("#folderStatus").textContent = "⚠ Не вдалося прочитати файл: " + (err.message||""); } });
  $("#folderDisconnectBtn").addEventListener("click", async () => { if (confirm("Вимкнути автозбереження в теку? Файли в теці залишаться.")) { await FS.disconnect(); $("#folderStatus").textContent = "Автозбереження в теку вимкнено."; } });
  const r = await FS.init();
  if (r?.offerRestore) await restoreFromFolder(r.offerRestore);
}

/* ───────────── Хмара ───────────── */
function initCloudUI(){
  const CS = window.CloudSync; if (!CS) return;
  const box = $("#cloudContent"), chip = $("#cloudChip");
  CS.onApplied(() => { db = readStored(); if (!notesDirty) loadNotes(); renderTopicDates(); renderMapRecords(); renderStorageStatus(); });
  chip.addEventListener("click", () => document.querySelector('.tab[data-tab="backup"]')?.click());
  let shownPhase = null;
  CS.onChange(s => {
    const t = s.lastSync ? s.lastSync.toLocaleTimeString("uk-UA",{hour:"2-digit",minute:"2-digit"}) : null;
    chip.hidden = false;
    chip.dataset.kind = (s.configured && s.email && s.phase === "ready" && !s.lastError) ? "ok" : "warn";
    chip.textContent = !s.configured ? "☁ Хмару не підключено"
      : s.phase === "signed-out" ? "☁ Увійди, щоб синхронізувати"
      : s.phase === "offline" ? "☁ Немає інтернету — синхронізую пізніше"
      : s.phase === "error" ? "☁ Помилка синхронізації"
      : s.syncing ? "☁ Синхронізую…" : (t ? `☁ Синхронізовано о ${t}` : "☁ Хмара підключена");
    // перемальовуємо форму лише коли змінюється стан, щоб не стерти те, що вводиться
    const key = s.configured + "|" + (s.phase === "signed-out" ? "out" : s.email ? "in" : s.phase);
    if (key !== shownPhase) { shownPhase = key; renderCloudBox(s); }
    const st = $("#cloudSyncStatus");
    if (st) st.textContent = s.lastError ? "⚠ " + s.lastError : s.syncing ? "Синхронізую…" : t ? `✓ Остання синхронізація о ${t}.` : "";
  });
  function renderCloudBox(s){
    if (!s.configured) {
      box.innerHTML = `<p>Хмара зберігає ще одну копію всіх матеріалів і передає їх на телефон. Створи безкоштовний проєкт у Supabase (інструкція в файлі <code>ЯК-ПІДКЛЮЧИТИ-ХМАРУ.md</code>) і встав сюди два значення з <b>Project Settings → API</b>.</p>
        <form id="cloudConfigForm"><label>Project URL<input name="url" placeholder="https://xxxxxxxx.supabase.co" required autocomplete="off"></label>
        <label>Publishable key (або anon public)<input name="key" placeholder="sb_publishable_…" required autocomplete="off"></label>
        <div class="actions"><button class="btn" type="submit">Підключити хмару</button></div><p class="status" id="cloudFormStatus"></p></form>`;
      $("#cloudConfigForm").addEventListener("submit", e => { e.preventDefault(); const f = new FormData(e.target); try { CS.setConfig(f.get("url"), f.get("key")); shownPhase = null; CS.reconnect(); } catch (err) { $("#cloudFormStatus").textContent = "⚠ " + err.message; } });
      return;
    }
    if (s.phase === "connecting") { box.innerHTML = `<p class="empty-state">Підключаюся…</p>`; return; }
    if (!s.email && s.phase !== "signed-out") {
      box.innerHTML = `<p>⚠ ${esc(s.lastError || "Не вдалося підключитися до хмари.")}</p><div class="actions"><button class="btn secondary" id="cloudRetry" type="button">Спробувати ще раз</button><button class="btn danger" id="cloudForget" type="button">Змінити проєкт</button></div>`;
      $("#cloudRetry").onclick = () => { shownPhase = null; CS.reconnect(); };
      $("#cloudForget").onclick = () => { if (confirm("Від'єднати цей проєкт Supabase? Дані на пристрої й у хмарі не зміняться.")) { CS.signOut().catch(()=>{}); CS.clearConfig(); shownPhase = null; CS.reconnect(); } };
      return;
    }
    if (s.phase === "signed-out") {
      box.innerHTML = `<p>Увійди у свій обліковий запис — той самий на комп'ютері й телефоні.</p>
        <form id="cloudLoginForm"><label>Пошта<input name="email" type="email" required autocomplete="email"></label>
        <label>Пароль<input name="password" type="password" required minlength="6" autocomplete="current-password"></label>
        <div class="actions"><button class="btn" type="submit" data-act="in">Увійти</button><button class="btn secondary" type="submit" data-act="up">Створити акаунт</button></div>
        <p class="status" id="cloudFormStatus"></p></form>
        <p class="form-hint"><a href="#" id="cloudForget">Змінити проєкт Supabase</a></p>`;
      $("#cloudLoginForm").addEventListener("submit", async e => {
        e.preventDefault(); const f = new FormData(e.target), st = $("#cloudFormStatus"), act = e.submitter?.dataset.act;
        e.target.querySelectorAll("button").forEach(b => b.disabled = true); st.textContent = act === "up" ? "Створюю акаунт…" : "Входжу…";
        try {
          if (act === "up") { const r = await CS.signUp(f.get("email"), f.get("password")); st.textContent = r.needsConfirm ? "✓ Акаунт створено. Відкрий лист від Supabase і підтвердь пошту, потім натисни «Увійти»." : "✓ Акаунт створено."; }
          else await CS.signIn(f.get("email"), f.get("password"));
        } catch (err) { st.textContent = "⚠ " + (/Invalid login/i.test(err.message) ? "Неправильна пошта або пароль." : /not confirmed/i.test(err.message) ? "Пошту ще не підтверджено — знайди лист від Supabase." : err.message); }
        finally { e.target.querySelectorAll("button").forEach(b => b.disabled = false); }
      });
      $("#cloudForget").onclick = e => { e.preventDefault(); if (confirm("Від'єднати цей проєкт Supabase?")) { CS.clearConfig(); shownPhase = null; CS.reconnect(); } };
      return;
    }
    box.innerHTML = `<p>Увійшли як <b>${esc(s.email)}</b>. Зміни синхронізуються самі за кілька секунд після збереження, а також щохвилини й під час відкриття сайту. На кожен запис перемагає новіша версія — з телефона чи з комп'ютера.</p>
      <div class="actions"><button class="btn" id="cloudSyncNow" type="button">Синхронізувати зараз</button><button class="btn secondary" id="cloudLogout" type="button">Вийти</button></div>
      <p class="status" id="cloudSyncStatus"></p>`;
    $("#cloudSyncNow").onclick = () => CS.sync();
    $("#cloudLogout").onclick = async () => { if (confirm("Вийти з акаунта на цьому пристрої? Дані тут залишаться.")) await CS.signOut(); };
  }
}

/* ───────────── Карти ───────────── */
function resetMapForm(){editingMapId=null;$("#mapForm").reset();$("#mapForm").elements.mapFile.required=true;$("#saveMapBtn").textContent="Додати карту";$("#cancelMapBtn").hidden=true;$("#mapStatus").textContent="";$("#mapPreview").hidden=true;$("#mapPreview").innerHTML="";}
async function renderMapRecords(){const topic=$("#mapTopicSelect").value,arr=(db.maps||[]).filter(x=>x.topicId===topic);$("#mapRecordsCount").textContent=arr.length;const images=await Promise.all(arr.map(x=>LocalMapImages.resolveImage(x.image).catch(()=>"")));$("#mapRecords").innerHTML=arr.length?arr.map((x,i)=>`<article class="record-card map-record${images[i]?"":" is-missing"}"><div class="map-record-info">${images[i]?`<img src="${esc(images[i])}" alt="" loading="lazy" onerror="this.hidden=true">`:`<span class="missing-thumb" title="Зображення втрачено">!</span>`}<div><b>${esc(x.title||"Карта без назви")}</b><small>${images[i]?esc(x.date||"Період не вказано"):"Зображення втрачено — натисни «Редагувати» і прикріпи файл ще раз"}</small></div></div><div class="record-actions"><button data-map-edit="${esc(x.id)}" class="btn secondary small" type="button">Редагувати</button><button data-map-delete="${esc(x.id)}" class="btn danger small" type="button">Видалити</button></div></article>`).join(""):`<p class="empty-state">Для цієї теми ще не додано карт.</p>`;}
function readMapFile(file){return new Promise((resolve,reject)=>{if(!file){resolve(null);return;}if(!file.type.startsWith("image/")){reject(new Error("Будь ласка, обери файл зображення."));return;}if(file.size>10*1024*1024){reject(new Error("Файл завеликий (понад 10 МБ). Обери менше зображення."));return;}const reader=new FileReader();reader.onerror=()=>reject(new Error("Не вдалося прочитати файл."));reader.onload=()=>{const img=new Image();img.onerror=()=>reject(new Error("Не вдалося відкрити це зображення."));img.onload=()=>{const maxSide=1800,scale=Math.min(1,maxSide/Math.max(img.width,img.height));const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale));const ctx=canvas.getContext("2d");ctx.fillStyle="#ffffff";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);const data=canvas.toDataURL("image/jpeg",0.82);if(!data.startsWith("data:image/jpeg")){reject(new Error("Не вдалося обробити зображення. Спробуй інший файл."));return;}resolve(data);};img.src=reader.result;};reader.readAsDataURL(file);});}
$("#mapFile").addEventListener("change",e=>{const file=e.target.files[0];if(!file)return;const box=$("#mapPreview");box.hidden=false;box.innerHTML=`<p>Обрано файл: <b>${esc(file.name)}</b></p>`;});
async function submitMap(e){
  e.preventDefault();const form=$("#mapForm");if(!form.reportValidity())return;
  const button=$("#saveMapBtn"),file=form.elements.mapFile.files[0];button.disabled=true;$("#mapStatus").textContent="Обробка зображення…";
  const mapId=editingMapId||uid("map"), isNew=!editingMapId; let imageWritten=false;
  try{
    const previous=editingMapId?readStored().maps.find(x=>x.id===editingMapId):null;
    const rawImage=await readMapFile(file);
    let image=previous?.image||"";
    if(rawImage){$("#mapStatus").textContent="Зберігаю зображення…";await LocalMapImages.put(mapId,rawImage);imageWritten=true;image="idb:"+mapId;}
    if(!image)throw new Error("Спочатку обери файл карти.");
    const fd=new FormData(form),obj={id:mapId,topicId:$("#mapTopicSelect").value,image,imageVersion:rawImage?Date.now():(previous?.imageVersion||0)};
    ["title","date","description","source"].forEach(k=>obj[k]=String(fd.get(k)||"").trim());
    commit(d=>{const i=d.maps.findIndex(x=>x.id===mapId);if(i>=0)d.maps[i]=obj;else d.maps.push(obj);});
    await renderMapRecords();resetMapForm();renderStorageStatus();
    $("#mapStatus").textContent="✓ Карту збережено й перевірено.";
  }catch(err){
    if(isNew&&imageWritten)LocalMapImages.del(mapId).catch(()=>{}); // прибираємо «осиротіле» зображення
    $("#mapStatus").textContent="⚠ Карту НЕ збережено: "+(err.message||"невідома помилка");
  }finally{button.disabled=false;}
}
function editMap(id){const x=db.maps.find(a=>a.id===id);if(!x)return;editingMapId=id;$("#mapTopicSelect").value=x.topicId;const form=$("#mapForm");Object.keys(x).forEach(k=>{if(k!=="image"&&form.elements[k]&&form.elements[k].type!=="file")form.elements[k].value=x[k]??""});form.elements.mapFile.required=false;form.elements.mapFile.value="";$("#saveMapBtn").textContent="Зберегти карту";$("#cancelMapBtn").hidden=false;$("#mapStatus").textContent="Редагування карти. Якщо не потрібно змінювати зображення, залиш поле файлу порожнім.";form.scrollIntoView({behavior:"smooth",block:"start"});renderMapRecords();}
async function deleteMap(id){if(!confirm("Видалити цю карту?"))return;try{const old=readStored().maps.find(x=>x.id===id);commit(d=>{d.maps=d.maps.filter(x=>x.id!==id);});if(old?.image?.startsWith("idb:"))await LocalMapImages.del(old.image.slice(4)).catch(()=>{});renderMapRecords();renderStorageStatus();if(editingMapId===id)resetMapForm();$("#mapStatus").textContent="Карту видалено.";}catch(err){$("#mapStatus").textContent="Не вдалося зберегти видалення карти.";}}
$("#mapForm").addEventListener("submit",submitMap);
$("#mapTopicSelect").addEventListener("change",()=>{resetMapForm();renderMapRecords();});
$("#cancelMapBtn").addEventListener("click",resetMapForm);
$("#mapRecords").addEventListener("click",e=>{const ed=e.target.closest("[data-map-edit]"),del=e.target.closest("[data-map-delete]");if(ed)editMap(ed.dataset.mapEdit);if(del)deleteMap(del.dataset.mapDelete);});

/* Якщо сайт відкритий ще в іншій вкладці і там щось змінили — оновлюємо цю вкладку. */
addEventListener("storage",e=>{
  if(e.key!==STORAGE_KEY||loadFailed)return;
  try{db=readStored();}catch{return;}
  if(!notesDirty)loadNotes();
  renderTopicDates();renderMapRecords();renderStorageStatus();
});

/* ───────────── Імпорт ───────────── */
const importBtn = document.querySelector("#importBtn");
const importFile = document.querySelector("#importFile");
if (importBtn && importFile) {
  importBtn.addEventListener("click", () => importFile.click());
  importFile.addEventListener("change", async () => {
    const file = importFile.files && importFile.files[0]; if (!file) return;
    try {
      let imported = JSON.parse(await file.text());
      if(imported?.format==="ukraine-history-conflict-backup-v1"){
        if(!imported.localData||typeof imported.localData!=="object")throw new Error("У резервній копії немає локальної версії.");
        const restoreCloud=confirm("Це резервна копія конфлікту. Натисни OK, щоб відновити версію з хмари; Cancel — щоб відновити локальну версію.");
        imported=restoreCloud?(imported.cloudData||normalizeData({})):imported.localData;
      }
      if (!imported || typeof imported !== "object" || !DATA_TYPES.some(k => Array.isArray(imported[k]))) throw new Error("Це не схоже на резервну копію каталогу.");
      const normalized = normalizeData(imported);
      const count = RECORD_TYPES.reduce((n,k)=>n+normalized[k].length,0);
      if (!confirm(`Знайдено ${count} записів. Імпортувати їх і замінити поточні дані? Перед імпортом зроби резервну копію.`)) return;
      $("#backupStatus").textContent = "Імпортую…";
      await replaceAllData(normalized); // якщо зображення не збережуться — імпорт зупиниться, старі дані не зміняться
      $("#backupStatus").textContent = `✓ Імпортовано ${count} записів на цьому пристрої.`;
    } catch (err) { $("#backupStatus").textContent = ""; alert("Не вдалося імпортувати JSON: " + (err.message || "невідома помилка")); }
    finally { importFile.value = ""; }
  });
}

init();
