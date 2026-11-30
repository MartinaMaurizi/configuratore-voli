/*
 * Kit dell'interfaccia (window.UI). Nessun controllo nativo del browser: finestre, menu a tendina e
 * suggerimenti sono componenti della pagina, accessibili da tastiera.
 *
 *   UI.modal({ title, body, tone, size, actions })  → Promise col valore dell'azione scelta (null se chiusa)
 *   UI.errorModal(err, title)                        → dettaglio di un errore dell'API
 *   UI.enhance(root)                                 → ogni <select> diventa un menu a tendina dell'app
 *   UI.toast(testo)                                  → notifica breve
 *   UI.api(url, { method, body })                    → fetch JSON; errore con .status e .data se non 2xx
 *   [data-tip="…"]                                   → suggerimento al passaggio del mouse o del focus
 *   <button data-toggle="id">                        → mostra/nasconde l'elemento #id
 */
(function () {
  "use strict";

  const esc = (s) =>
    String(s ?? "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c]);

  let counter = 0;
  const uid = (prefix) => `${prefix}-${++counter}`;

  // ── chiamate API ──────────────────────────────────────────────
  async function api(url, options = {}) {
    const init = { method: options.method || "GET", credentials: "same-origin", headers: {} };
    if (options.body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }
    const res = await fetch(url, init);
    const isJson = (res.headers.get("content-type") || "").includes("application/json");
    const data = isJson ? await res.json() : null;
    if (!res.ok) {
      const err = new Error((data && data.detail) || `Errore ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // ── finestra modale ───────────────────────────────────────────
  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function modal({ title = "", body = "", tone = "info", size = "", actions = [{ label: "OK", value: true, primary: true }] } = {}) {
    return new Promise((resolve) => {
      const returnFocus = document.activeElement;
      const titleId = uid("dlg-title");
      const backdrop = document.createElement("div");
      backdrop.className = "ui-backdrop";

      const dlg = document.createElement("div");
      dlg.className = `ui-dialog tone-${tone} ${size ? `size-${size}` : ""}`;
      dlg.setAttribute("role", tone === "danger" ? "alertdialog" : "dialog");
      dlg.setAttribute("aria-modal", "true");
      dlg.setAttribute("aria-labelledby", titleId);
      dlg.tabIndex = -1;
      dlg.innerHTML = `<h2 class="ui-dialog-title" id="${titleId}">${esc(title)}</h2><div class="ui-dialog-body"></div><div class="ui-dialog-actions"></div>`;

      const content = dlg.querySelector(".ui-dialog-body");
      if (body instanceof Node) content.append(body);
      else content.innerHTML = body;

      const bar = dlg.querySelector(".ui-dialog-actions");
      for (const action of actions) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = action.label;
        b.className = action.primary ? "btn primary" : action.danger ? "btn danger" : "btn ghost";
        b.addEventListener("click", () => close(action.value));
        bar.append(b);
      }

      const others = [...document.body.children];
      function onKey(e) {
        if (e.key === "Escape") {
          e.preventDefault();
          close(null);
        } else if (e.key === "Tab") {
          const items = [...dlg.querySelectorAll(FOCUSABLE)];
          if (!items.length) return e.preventDefault();
          const first = items[0];
          const last = items[items.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
      function close(value) {
        document.removeEventListener("keydown", onKey, true);
        backdrop.remove();
        others.forEach((el) => (el.inert = false));
        document.body.classList.remove("no-scroll");
        returnFocus?.focus?.();
        resolve(value === undefined ? null : value);
      }

      backdrop.addEventListener("mousedown", (e) => {
        if (e.target === backdrop) close(null);
      });
      document.addEventListener("keydown", onKey, true);
      backdrop.append(dlg);
      document.body.append(backdrop);
      others.forEach((el) => (el.inert = true));
      document.body.classList.add("no-scroll");
      (bar.querySelector(".primary") || bar.querySelector("button") || dlg).focus();
    });
  }

  function errorModal(err, title = "Operazione non riuscita") {
    const issues = (err && err.data && Array.isArray(err.data.errors) && err.data.errors) || [];
    const list = issues.length
      ? `<ul class="issues">${issues.slice(0, 8).map((i) => `<li><code>${esc(i.path)}</code> ${esc(i.message)}</li>`).join("")}</ul>`
      : "";
    return modal({ title, tone: "danger", body: `<p>${esc(err?.message || "Errore")}</p>${list}` });
  }

  // ── menu a tendina al posto di <select> ───────────────────────
  // Il <select> resta nel DOM, nascosto: .value e l'evento "change" funzionano come prima.
  let openList = null;

  function closeList(refocus) {
    if (!openList) return;
    const { list, button, cleanup } = openList;
    openList = null;
    list.remove();
    cleanup();
    button.setAttribute("aria-expanded", "false");
    if (refocus) button.focus();
  }

  function enhanceSelect(select) {
    if (select.dataset.enhanced) return;
    select.dataset.enhanced = "1";

    const button = document.createElement("button");
    button.type = "button";
    button.className = "ui-select";
    button.setAttribute("aria-haspopup", "listbox");
    button.setAttribute("aria-expanded", "false");
    const label = select.closest("label")?.querySelector("span")?.textContent.trim();
    if (label) button.setAttribute("aria-label", label);

    const caption = document.createElement("span");
    button.append(caption);
    select.after(button);
    select.hidden = true;
    select.tabIndex = -1;

    const refresh = () => (caption.textContent = select.selectedOptions[0]?.textContent || "");
    // anche le assegnazioni da codice (select.value = …) aggiornano il pulsante
    const proto = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
    Object.defineProperty(select, "value", {
      configurable: true,
      get: () => proto.get.call(select),
      set: (v) => {
        proto.set.call(select, v);
        refresh();
      },
    });
    refresh();

    function open() {
      closeList(false);
      const list = document.createElement("ul");
      list.className = "ui-popup";
      list.id = uid("list");
      list.setAttribute("role", "listbox");
      list.tabIndex = -1;
      const options = [...select.options];
      let active = Math.max(0, select.selectedIndex);

      const paint = () => {
        list.innerHTML = options
          .map((o, i) => `<li role="option" id="${list.id}-${i}" aria-selected="${i === select.selectedIndex}" class="${i === active ? "active" : ""}">${esc(o.textContent)}</li>`)
          .join("");
        list.setAttribute("aria-activedescendant", `${list.id}-${active}`);
      };
      const choose = (i) => {
        if (i !== select.selectedIndex) {
          select.selectedIndex = i;
          refresh();
          select.dispatchEvent(new Event("change", { bubbles: true }));
        }
        closeList(true);
      };

      list.addEventListener("click", (e) => {
        const li = e.target.closest("li");
        if (li) choose([...list.children].indexOf(li));
      });
      list.addEventListener("keydown", (e) => {
        if (e.key === "ArrowDown") active = Math.min(options.length - 1, active + 1);
        else if (e.key === "ArrowUp") active = Math.max(0, active - 1);
        else if (e.key === "Home") active = 0;
        else if (e.key === "End") active = options.length - 1;
        else if (e.key === "Enter" || e.key === " ") return e.preventDefault(), choose(active);
        else if (e.key === "Escape") return e.preventDefault(), e.stopPropagation(), closeList(true);
        else if (e.key === "Tab") return closeList(false);
        else return;
        e.preventDefault();
        paint();
      });

      paint();
      document.body.append(list);
      placeBelow(list, button);
      const outside = (e) => {
        if (!list.contains(e.target) && !button.contains(e.target)) closeList(false);
      };
      const onScroll = (e) => {
        if (!list.contains(e.target)) closeList(false);
      };
      document.addEventListener("pointerdown", outside, true);
      window.addEventListener("scroll", onScroll, true);
      button.setAttribute("aria-expanded", "true");
      button.setAttribute("aria-controls", list.id);
      openList = {
        list,
        button,
        cleanup: () => {
          document.removeEventListener("pointerdown", outside, true);
          window.removeEventListener("scroll", onScroll, true);
        },
      };
      list.focus();
    }

    button.addEventListener("click", () => (openList?.button === button ? closeList(true) : open()));
    button.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        open();
      }
    });
  }

  function enhance(root = document) {
    root.querySelectorAll("select").forEach(enhanceSelect);
  }

  /** Posiziona un elemento flottante sotto (o sopra, se non c'è spazio) un'ancora. */
  function placeBelow(el, anchor) {
    const r = anchor.getBoundingClientRect();
    el.style.minWidth = `${r.width}px`;
    el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - el.offsetWidth - 8))}px`;
    const below = window.innerHeight - r.bottom;
    el.style.top = below < el.offsetHeight + 12 && r.top > below ? `${r.top - el.offsetHeight - 6}px` : `${r.bottom + 6}px`;
  }

  // ── suggerimenti [data-tip] ───────────────────────────────────
  let tip = null;
  let tipFor = null;
  function showTip(target) {
    if (!tip) {
      tip = document.createElement("div");
      tip.className = "ui-tip";
      tip.id = "ui-tip";
      tip.setAttribute("role", "tooltip");
      document.body.append(tip);
    }
    tip.textContent = target.dataset.tip;
    tip.hidden = false;
    tipFor = target;
    target.setAttribute("aria-describedby", "ui-tip");
    const r = target.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(r.left + r.width / 2 - tip.offsetWidth / 2, window.innerWidth - tip.offsetWidth - 8))}px`;
    tip.style.top = r.top > tip.offsetHeight + 12 ? `${r.top - tip.offsetHeight - 8}px` : `${r.bottom + 8}px`;
  }
  function hideTip() {
    if (tip) tip.hidden = true;
    tipFor?.removeAttribute("aria-describedby");
    tipFor = null;
  }
  const tipTarget = (e) => (e.target instanceof Element ? e.target.closest("[data-tip]") : null);
  document.addEventListener("pointerover", (e) => {
    const t = tipTarget(e);
    if (t && t !== tipFor) showTip(t);
    else if (!t && tipFor) hideTip();
  });
  document.addEventListener("focusin", (e) => {
    const t = tipTarget(e);
    t ? showTip(t) : hideTip();
  });
  window.addEventListener("scroll", hideTip, true);

  // ── sezioni a scomparsa ───────────────────────────────────────
  document.addEventListener("click", (e) => {
    const b = e.target instanceof Element ? e.target.closest("[data-toggle]") : null;
    if (!b) return;
    const panel = document.getElementById(b.dataset.toggle);
    const open = b.getAttribute("aria-expanded") !== "true";
    b.setAttribute("aria-expanded", String(open));
    b.setAttribute("aria-controls", b.dataset.toggle);
    if (panel) panel.hidden = !open;
  });

  // ── notifiche ─────────────────────────────────────────────────
  function toast(text) {
    let t = document.getElementById("ui-toast");
    if (!t) {
      t = document.createElement("div");
      t.id = "ui-toast";
      t.className = "ui-toast";
      t.setAttribute("role", "status");
      document.body.append(t);
    }
    t.textContent = text;
    t.classList.add("show");
    clearTimeout(t.timer);
    t.timer = setTimeout(() => t.classList.remove("show"), 2800);
  }

  const dateTime = (iso) =>
    iso ? new Date(iso).toLocaleString("it-IT", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

  window.UI = { esc, api, modal, errorModal, enhance, placeBelow, toast, dateTime };
})();
