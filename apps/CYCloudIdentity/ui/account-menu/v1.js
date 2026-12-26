/**
 * <cy-account-menu> v1 - CYID shared top-right account menu.
 *
 * Framework-free Web Component (Shadow DOM, no dependencies). Served by CYID at
 * /ui/account-menu/v1.js. It renders the account button (avatar, name, role, caret)
 * and its dropdown only. It never reads cookies, tokens or storage and never calls
 * the network; the host application owns menu items and sign-out.
 *
 * Attributes: display-name, role (SUPER_ADMIN|ADMIN|USER), role-label, compact
 *   (boolean | "auto" = max-width 820px), signing-out, no-logout, theme (light|dark|system).
 * Property:   items = [{ id, label, danger?, disabled? }]
 * Slot:       appearance (optional row 「外觀」 inside the dropdown). A <cy-theme-switch> placed here is shown left of the
 *             account button on desktop and in that row when compact (phones).
 * Events (bubbles, composed): cy-account-select {detail:{id}}, cy-account-logout
 * Theming:    colours, font sizes and radii are locked to CY Web's values (no host overrides, same on
 *             every site); only theme="light|dark" (or the system scheme) switches. Docs: docs/SHARED_ACCOUNT_MENU.md
 */
export const CY_ACCOUNT_MENU_VERSION = "1.1.0";
const TAG = "cy-account-menu";
const COMPACT_QUERY = "(max-width: 820px)";
const ROLE_LABELS = { SUPER_ADMIN: "超級管理員", ADMIN: "管理員", USER: "一般使用者" };

const LIGHT = `
  --f-surface:#ffffff; --f-surface-muted:#f8f8fb; --f-surface-sunken:#f1f1f6;
  --f-border:#e3e3ec; --f-border-strong:#c9cad8; --f-text:#282a3a; --f-text-muted:#676b7e;
  --f-accent:#3d63d2; --f-danger:#b42318;
  --f-gold:#7a5600; --f-gold-soft:#fff6dc; --f-gold-line:#ebd49a;
  --f-copper:#8f4523; --f-copper-soft:#fbede4; --f-copper-line:#e5c3ad;
  --f-shadow-lg:0 16px 40px rgba(40, 42, 58, 0.16);`;
const DARK = `
  --f-surface:#23232f; --f-surface-muted:#2a2a37; --f-surface-sunken:#1d1d27;
  --f-border:#383848; --f-border-strong:#4a4a5e; --f-text:#efedf8; --f-text-muted:#b6b4cb;
  --f-accent:#9dbbff; --f-danger:#ff8a80;
  --f-gold:#e8c56b; --f-gold-soft:#3a3020; --f-gold-line:#5e4e2a;
  --f-copper:#e8a47f; --f-copper-soft:#3d261c; --f-copper-line:#5f3d2d;
  --f-shadow-lg:0 16px 40px rgba(0, 0, 0, 0.45);`;

const STYLE = `
:host { ${LIGHT}
  position: relative; display: inline-block; flex: 0 0 auto; vertical-align: middle;
  /* 顏色、字級、圓角全部鎖定（使用者 2026-12-21：不允許各網站變更，各網站一律相同）。只有 theme（淺色／深色）會切換。 */
  font-family: "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif;
  font-size: 14px; line-height: 1.55; text-align: left;
  --surface: var(--f-surface); --surface-muted: var(--f-surface-muted); --surface-sunken: var(--f-surface-sunken);
  --border: var(--f-border); --border-strong: var(--f-border-strong);
  --text: var(--f-text); --text-muted: var(--f-text-muted);
  --accent: var(--f-accent); --danger: var(--f-danger);
  --gold: var(--f-gold); --gold-soft: var(--f-gold-soft); --gold-line: var(--f-gold-line);
  --copper: var(--f-copper); --copper-soft: var(--f-copper-soft); --copper-line: var(--f-copper-line);
  --shadow-lg: var(--f-shadow-lg);
  --radius-sm: 6px; --radius-lg: 10px;
  --fs-xs: 12px; --fs-sm: 13px; --fs-md: 14px;
}
:host([theme="dark"]) { ${DARK} }
@media (prefers-color-scheme: dark) { :host(:not([theme="light"]):not([theme="dark"])) { ${DARK} } }
:host([hidden]) { display: none; }
.host { display: flex; align-items: center; gap: 12px; }
*, *::before, *::after { box-sizing: border-box; }
button { font: inherit; color: inherit; cursor: pointer; margin: 0; }
button:disabled { cursor: not-allowed; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.menu { position: relative; }
.trigger {
  display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 3px 10px 3px 4px;
  border: 1px solid var(--border-strong); border-radius: 999px; background: var(--surface); color: var(--text); text-align: left;
}
.trigger:hover { border-color: var(--accent); }
.avatar {
  width: 32px; height: 32px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 50%;
  background: var(--surface-sunken); color: var(--text-muted); border: 1px solid var(--border);
  font-weight: 700; font-size: var(--fs-sm);
}
.menu[data-role="SUPER_ADMIN"] .avatar { background: var(--gold-soft); color: var(--gold); border-color: var(--gold-line); }
.menu[data-role="ADMIN"] .avatar { background: var(--copper-soft); color: var(--copper); border-color: var(--copper-line); }
/* 姓名與角色固定五個字寬（使用者 2026-12-21）：管理員、一般使用者、三字或五字姓名，按鈕都一樣寬；更長的姓名以 … 截斷。 */
.name { width: calc(var(--fs-md) * 5); min-width: 0; display: grid; line-height: 1.3; }
.name strong { font-size: var(--fs-md); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.role { font-size: var(--fs-xs); color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.menu[data-role="SUPER_ADMIN"] .role { color: var(--gold); font-weight: 600; }
.menu[data-role="ADMIN"] .role { color: var(--copper); font-weight: 600; }
.caret { color: var(--text-muted); flex: 0 0 auto; }
.popover {
  position: absolute; top: calc(100% + 6px); right: 0; z-index: 30; width: max-content; min-width: 100%; max-width: 260px; display: grid; padding: 6px;
  border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); box-shadow: var(--shadow-lg);
}
.popover > button {
  min-height: 40px; padding: 0 10px; border: 0; border-radius: var(--radius-sm); background: transparent;
  color: var(--text); font-size: var(--fs-md); text-align: left; white-space: nowrap;
}
.popover > button:hover:not(:disabled) { background: var(--surface-muted); }
.popover > button.danger { color: var(--danger); }
.popover > button:disabled { opacity: .55; }
.appearance {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 44px;
  padding: 4px 6px 0 10px; border-top: 1px solid var(--border); margin-top: 4px; color: var(--text);
}
.appearance:first-child { border-top: 0; margin-top: 0; }
.appearance > span { font-size: var(--fs-md); }
.menu.compact .trigger { padding: 3px; border-color: transparent; }
.menu.compact .popover { width: max-content; min-width: 200px; max-width: 220px; }
.menu.compact .popover > button { min-height: 44px; white-space: nowrap; }
@media (forced-colors: active) { .trigger, .popover { border-color: CanvasText; } }
`;

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children) node.append(child);
  return node;
}

function caret() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [k, v] of Object.entries({ class: "caret", viewBox: "0 0 24 24", width: 14, height: 14, fill: "none", stroke: "currentColor", "stroke-width": 2, "aria-hidden": "true" })) svg.setAttribute(k, String(v));
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "m6 9 6 6 6-6");
  svg.append(path);
  return svg;
}

let instanceCounter = 0;
let sharedSheet = null;

export class CyAccountMenu extends HTMLElement {
  static get observedAttributes() {
    return ["display-name", "role", "role-label", "compact", "signing-out", "no-logout"];
  }

  constructor() {
    super();
    this._items = [];
    this._open = false;
    this._media = null;
    this._onMedia = () => this._renderAll();
    this._onDocPointer = (event) => { if (this._open && !event.composedPath().includes(this)) this._setOpen(false); };
    this._onDocKey = (event) => { if (this._open && event.key === "Escape") { const inside = this._hasFocus(); this._setOpen(false); if (inside) this._trigger?.focus(); } };
    this._uid = `cy-account-popover-${++instanceCounter}`;
    this.attachShadow({ mode: "open" });
    this._built = false;
  }

  /** Items shown before the fixed 登出 item: [{ id, label, danger?, disabled? }]. */
  get items() { return this._items; }
  set items(value) {
    this._items = Array.isArray(value)
      ? value.filter((i) => i && typeof i.id === "string" && typeof i.label === "string").map((i) => ({ id: i.id, label: i.label, danger: i.danger === true, disabled: i.disabled === true }))
      : [];
    if (this._built) this._renderPopover();
  }

  get open() { return this._open; }
  close() { this._setOpen(false); }

  connectedCallback() {
    // A host may set `items` before this module is loaded (runtime import): that value is a plain own property that
    // would hide the accessor. Take it over once (standard custom-element "upgrade property" pattern).
    if (Object.prototype.hasOwnProperty.call(this, "items")) { const early = this.items; delete this.items; this.items = early; }
    if (!this._built) this._build();
    this._bindMedia();
    document.addEventListener("pointerdown", this._onDocPointer);
    document.addEventListener("keydown", this._onDocKey);
    this._renderAll();
  }

  disconnectedCallback() {
    document.removeEventListener("pointerdown", this._onDocPointer);
    document.removeEventListener("keydown", this._onDocKey);
    this._media?.removeEventListener("change", this._onMedia);
    this._media = null;
    this._open = false;
  }

  attributeChangedCallback(name) {
    if (!this._built) return;
    if (name === "compact") this._bindMedia();
    this._renderAll();
  }

  // ---- state helpers ----
  get _isCompact() {
    const raw = this.getAttribute("compact");
    if (raw === null || raw === "false") return false;
    if (raw === "auto") return typeof matchMedia === "function" && matchMedia(COMPACT_QUERY).matches;
    return true;
  }
  get _role() {
    const role = (this.getAttribute("role") || "").toUpperCase();
    return role === "SUPER_ADMIN" || role === "ADMIN" ? role : "USER";
  }
  get _name() { return this.getAttribute("display-name") || ""; }
  _hasFocus() { return !!this.shadowRoot.activeElement; }

  _bindMedia() {
    this._media?.removeEventListener("change", this._onMedia);
    this._media = null;
    if (this.getAttribute("compact") === "auto" && typeof matchMedia === "function") {
      this._media = matchMedia(COMPACT_QUERY);
      this._media.addEventListener("change", this._onMedia);
    }
  }

  // ---- rendering ----
  _build() {
    this._built = true;
    // Constructable stylesheets are exempt from CSP style-src; fall back to a <style> element.
    let style = null;
    try {
      sharedSheet ??= new CSSStyleSheet();
      if (!sharedSheet.cssRules.length) sharedSheet.replaceSync(STYLE);
      this.shadowRoot.adoptedStyleSheets = [sharedSheet];
    } catch { style = el("style", { text: STYLE }); }
    this._trigger = el("button", { type: "button", class: "trigger", "aria-haspopup": "menu", "aria-controls": this._uid });
    this._trigger.addEventListener("click", (event) => this._setOpen(!this._open, event.detail === 0));
    this._trigger.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        this._setOpen(true, event.key === "ArrowUp" ? "last" : "first");
      }
    });
    this._root = el("div", { class: "menu" }, [this._trigger]);
    if (style) this.shadowRoot.append(style);
    this._host = el("div", { class: "host" }, [this._root]);
    this.shadowRoot.append(this._host);
    this.shadowRoot.addEventListener("keydown", (event) => this._onMenuKey(event));
  }

  _renderAll() {
    if (!this._built) return;
    const compact = this._isCompact;
    const name = this._name;
    const role = this._role;
    this._root.dataset.role = role;
    this._root.classList.toggle("compact", compact);
    const label = this.getAttribute("role-label") || ROLE_LABELS[role];
    const initial = Array.from(name)[0] || "人";
    const parts = [el("span", { class: "avatar", "aria-hidden": "true", text: initial })];
    if (!compact) {
      parts.push(el("span", { class: "name" }, [el("strong", { text: name }), el("span", { class: "role", text: label })]));
      parts.push(caret());
    }
    this._trigger.replaceChildren(...parts);
    if (compact) this._trigger.setAttribute("aria-label", `個人選單：${name}`);
    else this._trigger.removeAttribute("aria-label");
    this._trigger.setAttribute("aria-expanded", String(this._open));
    // Shared appearance switch: beside the button on desktop, inside the dropdown on phones. One slot, so one element.
    this._host.querySelector(":scope > slot")?.remove();
    if (this._switchBeside) this._host.prepend(el("slot", { name: "appearance" }));
    this._renderPopover();
  }

  get _switchBeside() { return !this._isCompact && !!this.querySelector(':scope > cy-theme-switch[slot="appearance"]'); }

  _renderPopover() {
    this._root.querySelector(".popover")?.remove();
    this._trigger.setAttribute("aria-expanded", String(this._open));
    if (!this._open) return;
    const pop = el("div", { class: "popover", id: this._uid, role: "menu", "aria-label": "個人選單" });
    for (const item of this._items) {
      const button = el("button", { type: "button", role: "menuitem", class: item.danger ? "danger" : null, disabled: item.disabled, text: item.label });
      button.addEventListener("click", () => this._pick(() => this._emit("cy-account-select", { id: item.id })));
      pop.append(button);
    }
    if (!this._switchBeside && this.querySelector(':scope > [slot="appearance"]')) {
      pop.append(el("div", { class: "appearance" }, [el("span", { text: "外觀" }), el("slot", { name: "appearance" })]));
    }
    if (!this.hasAttribute("no-logout")) {
      const busy = this.hasAttribute("signing-out");
      const logout = el("button", { type: "button", role: "menuitem", class: "danger", disabled: busy, "aria-busy": busy ? "true" : null, text: "登出" });
      logout.addEventListener("click", () => this._pick(() => this._emit("cy-account-logout")));
      pop.append(logout);
    }
    this._root.append(pop);
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  _pick(action) {
    this._setOpen(false);
    this._trigger.focus();
    action();
  }

  _enabledItems() {
    return Array.from(this._root.querySelectorAll('.popover > [role="menuitem"]')).filter((b) => !b.disabled);
  }

  /** @param {boolean} open @param {boolean|"first"|"last"} [focus] focus a menu item after opening */
  _setOpen(open, focus) {
    if (open === this._open) return;
    this._open = open;
    this._renderPopover();
    if (open && focus) {
      const items = this._enabledItems();
      (focus === "last" ? items[items.length - 1] : items[0])?.focus();
    }
  }

  _onMenuKey(event) {
    if (!this._open) return;
    const items = this._enabledItems();
    const index = items.indexOf(this.shadowRoot.activeElement);
    const inMenu = index >= 0;
    switch (event.key) {
      case "ArrowDown": event.preventDefault(); items[inMenu ? (index + 1) % items.length : 0]?.focus(); break;
      case "ArrowUp": event.preventDefault(); items[inMenu ? (index - 1 + items.length) % items.length : items.length - 1]?.focus(); break;
      case "Home": if (inMenu) { event.preventDefault(); items[0]?.focus(); } break;
      case "End": if (inMenu) { event.preventDefault(); items[items.length - 1]?.focus(); } break;
      case "Tab": this._setOpen(false); this._trigger.focus(); break;
      default: break;
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get(TAG)) customElements.define(TAG, CyAccountMenu);
