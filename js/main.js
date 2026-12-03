/* Головна: список тем + що вже є в кожній (лише читання даних, нічого не змінює). */
const STORAGE_KEY = "ukraineHistoryAdminDataV1";
function escapeHtml(v) {
  return String(v).replaceAll("&","&amp;").replaceAll("<","&lt;")
    .replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;");
}
function readStudyData() {
  try { const d = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}"); return d && typeof d === "object" ? d : {}; }
  catch { return {}; }
}
function countBy(list, id) { return (Array.isArray(list) ? list : []).filter(x => x.topicId === id).length; }

async function loadTopics() {
  const container = document.querySelector("#topics");
  const search = document.querySelector("#topic-search");
  try {
    const topics = await fetch("data/topics.json").then(r => r.json());
    const data = readStudyData();
    const notes = new Set((data.topicNotes || []).filter(n => n.text?.trim()).map(n => n.topicId));
    const started = topics.filter(t => notes.has(t.id) || countBy(data.maps, t.id)).length;
    document.querySelector("#topics-summary").textContent = `Опрацьовано тем: ${started} з ${topics.length}`;

    container.innerHTML = topics.map(t => {
      const maps = countBy(data.maps, t.id), dates = countBy(data.topicDates, t.id), hasNotes = notes.has(t.id);
      const empty = !hasNotes && !maps && !dates;
      return `
      <a class="topic-card${empty ? " is-empty" : ""}" href="topic.html?id=${encodeURIComponent(t.id)}" data-search="${escapeHtml((t.order + " " + t.title).toLowerCase())}">
        <div class="topic-number">ТЕМА ${String(t.order).padStart(2,"0")}</div>
        <h3>${escapeHtml(t.title)}</h3>
        <div class="topic-meta">
          ${hasNotes ? '<span class="chip on">✓ Конспект</span>' : '<span class="chip">Без конспекту</span>'}
          ${dates ? `<span class="chip on">Дат: ${dates}</span>` : ""}
          ${maps ? `<span class="chip on">Карт: ${maps}</span>` : ""}
        </div>
      </a>`;
    }).join("") + '<p class="empty-state no-results" hidden>Нічого не знайдено.</p>';

    if (search.dataset.bound) { search.dispatchEvent(new Event("input")); return; }
    search.dataset.bound = "1";
    search.addEventListener("input", () => {
      const q = search.value.trim().toLowerCase();
      let shown = 0;
      container.querySelectorAll(".topic-card").forEach(card => { const ok = !q || card.dataset.search.includes(q); card.hidden = !ok; if (ok) shown++; });
      container.querySelector(".no-results").hidden = shown > 0;
    });
  } catch (e) {
    container.innerHTML = "<p>Не вдалося завантажити базу тем.</p>";
  }
}
loadTopics();
// Якщо підключено хмару — тихо підтягнути зміни з інших пристроїв і оновити список.
if (window.CloudSync) { CloudSync.onApplied(loadTopics); CloudSync.init(); }
