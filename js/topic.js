/* Сторінка теми: лише показує збережені конспект, дати й карти (нічого не змінює). */
const STORAGE_KEY = "ukraineHistoryAdminDataV1";
const DATA_TYPES = ["events","info","dates","figures","terms","questions","sources","maps","topicNotes","topicDates"];
const esc = value => String(value ?? "").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;");
function normalizeStudyData(data) {
  const normalized = {};
  DATA_TYPES.forEach(type => normalized[type] = Array.isArray(data?.[type]) ? data[type] : []);
  return normalized;
}

/* Перегляд карти на весь екран */
const lightbox = document.querySelector("#lightbox");
let gallery = [], current = 0;
function showMap(i) {
  if (!gallery.length) return;
  current = (i + gallery.length) % gallery.length;
  const g = gallery[current];
  lightbox.querySelector("img").src = g.src;
  lightbox.querySelector("img").alt = g.title;
  lightbox.querySelector(".lightbox-caption").innerHTML = `<b>${esc(g.title)}</b>${g.date ? " · " + esc(g.date) : ""} <span style="opacity:.6">(${current + 1}/${gallery.length})</span>`;
  lightbox.querySelectorAll(".lightbox-nav").forEach(b => b.hidden = gallery.length < 2);
  lightbox.hidden = false; document.body.style.overflow = "hidden";
}
function closeMap() { lightbox.hidden = true; document.body.style.overflow = ""; }
lightbox.querySelector(".lightbox-close").addEventListener("click", closeMap);
lightbox.querySelector(".prev").addEventListener("click", () => showMap(current - 1));
lightbox.querySelector(".next").addEventListener("click", () => showMap(current + 1));
lightbox.addEventListener("click", e => { if (e.target === lightbox) closeMap(); });
document.addEventListener("keydown", e => {
  if (lightbox.hidden) return;
  if (e.key === "Escape") closeMap(); if (e.key === "ArrowLeft") showMap(current - 1); if (e.key === "ArrowRight") showMap(current + 1);
});
let touchX = null;
lightbox.addEventListener("touchstart", e => { touchX = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
lightbox.addEventListener("touchend", e => { if (touchX === null) return; const dx = e.changedTouches[0].clientX - touchX; if (Math.abs(dx) > 60) showMap(current + (dx < 0 ? 1 : -1)); touchX = null; });

async function loadTopic() {
  const id = new URLSearchParams(location.search).get("id");
  const title = document.querySelector("#topic-title");
  if (!id) { title.textContent = "Тему не знайдено"; return; }
  try {
    const topics = await fetch("data/topics.json").then(response => response.json());
    const index = topics.findIndex(item => item.id === id);
    const topic = topics[index];
    if (!topic) throw new Error("Тему не знайдено.");
    title.textContent = topic.title;
    document.querySelector("#topic-eyebrow").textContent = "ТЕМА " + String(topic.order).padStart(2, "0");
    document.title = topic.title + " — Історія України";

    let local = {};
    try { local = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}"); }
    catch { throw new Error("Не вдалося прочитати локальні дані. Вони не змінювалися."); }
    local = normalizeStudyData(local);

    const note = local.topicNotes.find(item => item.topicId === id);
    document.querySelector("#topic-notes").innerHTML = note?.text?.trim()
      ? `<div class="notes-content">${esc(note.text)}</div>`
      : '<p class="empty-state">Конспект ще не додано.</p>';

    const dates = local.topicDates.filter(item => item.topicId === id).sort((a,b) => a.sortOrder - b.sortOrder);
    document.querySelector("#topic-dates-count").textContent = dates.length;
    document.querySelector("#topic-dates-list").innerHTML = dates.length
      ? dates.map(item => `<article class="topic-date-row"><strong>${esc(item.date)}</strong><span>${esc(item.event)}</span></article>`).join("")
      : '<p class="empty-state">Дати ще не додані.</p>';

    const maps = local.maps.filter(item => item.topicId === id);
    const images = await Promise.all(maps.map(item => LocalMapImages.resolveImage(item.image).catch(() => "")));
    gallery = [];
    document.querySelector("#maps-count").textContent = maps.length;
    document.querySelector("#maps-list").innerHTML = maps.length
      ? maps.map((item, i) => {
          let pic = `<div class="map-missing">Зображення карти втрачено. Прикріпи файл ще раз в адмінці.</div>`;
          if (images[i]) { gallery.push({ src: images[i], title: item.title || "Карта", date: item.date }); pic = `<img src="${esc(images[i])}" alt="${esc(item.title || "Історична карта")}" loading="lazy" data-gallery="${gallery.length - 1}" onerror="this.hidden=true">`; }
          return `<article class="map-card">${pic}<div class="map-card-content"><h3>${esc(item.title || "Карта без назви")}</h3>${item.date ? `<p class="material-meta">${esc(item.date)}</p>` : ""}${item.description ? `<p>${esc(item.description)}</p>` : ""}${item.source ? `<p class="material-meta">Джерело: ${esc(item.source)}</p>` : ""}</div></article>`;
        }).join("")
      : '<p class="empty-state">Карти ще не додані.</p>';
    document.querySelector("#maps-list").addEventListener("click", e => { const img = e.target.closest("[data-gallery]"); if (img) showMap(Number(img.dataset.gallery)); });

    const prev = topics[index - 1], next = topics[index + 1];
    document.querySelector("#topic-nav").innerHTML =
      (prev ? `<a class="prev" href="topic.html?id=${encodeURIComponent(prev.id)}"><small>← ТЕМА ${String(prev.order).padStart(2,"0")}</small>${esc(prev.title)}</a>` : "") +
      (next ? `<a class="next" href="topic.html?id=${encodeURIComponent(next.id)}"><small>ТЕМА ${String(next.order).padStart(2,"0")} →</small>${esc(next.title)}</a>` : "");

    const admin = document.querySelector("#admin-link");
    if (admin) admin.href = `admin.html?topic=${encodeURIComponent(id)}`;
  } catch (error) {
    title.textContent = "Помилка";
    document.querySelector("#topic-notes").textContent = error.message;
  }
}
loadTopic();
if (window.CloudSync) { CloudSync.onApplied(loadTopic); CloudSync.init(); }
