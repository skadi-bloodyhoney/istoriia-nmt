/* Оформлення: світла/темна тема й колір акценту. Налаштування зберігаються окремо від конспектів і карт.
   Скрипт підключається в <head>, щоб тема застосувалася ще до показу сторінки (без «блимання»). */
(function(){
  const KEY = "ukraineHistoryThemeV1";
  const ACCENTS = [
    { id:"green",    name:"Зелений"   },
    { id:"blue",     name:"Синій"     },
    { id:"burgundy", name:"Бордовий"  },
    { id:"amber",    name:"Охра"      },
    { id:"violet",   name:"Фіолетовий"},
    { id:"teal",     name:"Бірюзовий" }
  ];
  const MODES = [ { id:"light", name:"Світла" }, { id:"dark", name:"Темна" }, { id:"auto", name:"Як у системі" } ];
  const media = window.matchMedia ? matchMedia("(prefers-color-scheme: dark)") : null;

  function read(){ try { return Object.assign({ mode:"auto", accent:"green" }, JSON.parse(localStorage.getItem(KEY) || "{}")); } catch { return { mode:"auto", accent:"green" }; } }
  function write(s){ try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} }
  function apply(s){
    const dark = s.mode === "dark" || (s.mode === "auto" && media?.matches);
    const root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    root.dataset.accent = ACCENTS.some(a => a.id === s.accent) ? s.accent : "green";
    // Колір верхньої панелі телефона
    requestAnimationFrame(() => {
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = getComputedStyle(root).getPropertyValue("--header-bg").trim() || "#1f302b";
    });
  }
  let state = read();
  apply(state);
  media?.addEventListener?.("change", () => { if (state.mode === "auto") apply(state); });
  addEventListener("storage", e => { if (e.key === KEY) { state = read(); apply(state); syncPanel(); } });

  /* Кнопка «Оформлення» з панеллю вибору */
  let panel;
  function syncPanel(){
    if (!panel) return;
    panel.querySelectorAll("[data-mode]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.mode === state.mode)));
    panel.querySelectorAll("[data-accent-pick]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.accentPick === state.accent)));
  }
  function build(){
    const host = document.querySelector(".site-header .container");
    if (!host) return;
    const wrap = document.createElement("div");
    wrap.className = "theme-picker";
    wrap.innerHTML = `
      <button type="button" class="theme-toggle" aria-expanded="false" aria-controls="themePanel" title="Оформлення">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 3a9 9 0 0 0 0 18c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.8-.4-1.1-.3-.3-.4-.6-.4-1 0-.9.7-1.6 1.6-1.6H16a5 5 0 0 0 5-5C21 6.4 17 3 12 3Zm-5.5 9a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm3-4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm3 4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z"/></svg>
        <span>Оформлення</span>
      </button>
      <div class="theme-panel" id="themePanel" role="dialog" aria-label="Оформлення" hidden>
        <p class="theme-panel-title">Тема</p>
        <div class="segmented">${MODES.map(m => `<button type="button" data-mode="${m.id}">${m.name}</button>`).join("")}</div>
        <p class="theme-panel-title">Колір</p>
        <div class="swatches">${ACCENTS.map(a => `<button type="button" class="swatch" data-accent-pick="${a.id}" title="${a.name}" aria-label="${a.name}"><span data-accent="${a.id}"></span></button>`).join("")}</div>
      </div>`;
    host.appendChild(wrap);
    panel = wrap.querySelector(".theme-panel");
    const toggle = wrap.querySelector(".theme-toggle");
    const setOpen = open => { panel.hidden = !open; toggle.setAttribute("aria-expanded", String(open)); };
    toggle.addEventListener("click", e => { e.stopPropagation(); setOpen(panel.hidden); });
    document.addEventListener("click", e => { if (!wrap.contains(e.target)) setOpen(false); });
    document.addEventListener("keydown", e => { if (e.key === "Escape") setOpen(false); });
    panel.addEventListener("click", e => {
      const m = e.target.closest("[data-mode]"), a = e.target.closest("[data-accent-pick]");
      if (m) state.mode = m.dataset.mode;
      if (a) state.accent = a.dataset.accentPick;
      if (m || a) { write(state); apply(state); syncPanel(); }
    });
    syncPanel();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build); else build();
})();
