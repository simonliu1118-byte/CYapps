/**
 * <cy-side-nav> and <cy-nav-toggle> v1 - CYID shared left navigation.
 *
 * Framework-free Web Components (Shadow DOM, no dependencies). Served by CYID at /ui/side-nav/v1.js.
 * Desktop: a fixed-width column with the brand on top. Phone (max-width 820px): a drawer that slides in from the
 * left, opened by <cy-nav-toggle for="id">. Look, brand layout, focus and keyboard live here; the host application
 * owns the items, the routing and who may see what. Never reads cookies, tokens or storage, never calls the network.
 *
 * <cy-side-nav> attributes: app-name, brand (suite = CY Web only: app-name above, subtitle below; otherwise
 *   「志遠 ChihYuan」 above, app-name below), subtitle (suite only), icon (same-origin image, default /icon.svg),
 *   home-href, active (item key), accent (blue|rose|petrol), theme (light|dark|system), open (reflects the drawer).
 * Property: groups = [{ key?, label?, sortable?, items: [{ key, label, href?, icon?: [svg path d], iconSrc?, badge?, external?, disabled?, title? }] }]
 * Methods:  show(), close()
 * Events (bubble, composed): cy-nav-select {detail:{key}} and cy-nav-home, both cancelable (preventDefault stops the
 *   link; only plain clicks are reported, so 「在新分頁開啟」 keeps working); cy-nav-toggle {detail:{open}};
 *   cy-nav-reorder {detail:{group, keys}} when the person confirms a new order of a `sortable` group.
 * Sorting: a sortable group (needs key and label) has a small button beside its label. While sorting, its rows wiggle and
 *   can be dragged from anywhere (or moved with ↑／↓), nothing navigates, ✓ reports the order and ✕／Esc puts it back.
 * Theming: colours, sizes and spacing are locked to CY Web's values; only accent and theme can be chosen.
 *   Docs: docs/SHARED_SIDE_NAV.md
 */
export const CY_SIDE_NAV_VERSION = "1.1.0";
const NAV_TAG = "cy-side-nav";
const TOGGLE_TAG = "cy-nav-toggle";
const COMPACT_QUERY = "(max-width: 820px)";
const ORG_NAME = "志遠 ChihYuan";

const LIGHT = `
  --surface:#ffffff; --surface-muted:#f8f8fb; --border:#e3e3ec; --text:#282a3a; --text-muted:#676b7e; --text-subtle:#8a8ea2;
  --danger:#b42318; --on-danger:#ffffff; --accent:#3d63d2; --accent-soft:#eaf0fc;`;
const DARK = `
  --surface:#23232f; --surface-muted:#2a2a37; --border:#383848; --text:#efedf8; --text-muted:#b6b4cb; --text-subtle:#8f8da6;
  --danger:#ff8a80; --on-danger:#23232f; --accent:#9dbbff; --accent-soft:#2a3550;`;
const ACCENT_LIGHT = `
:host([accent="rose"]) { --accent:#c7247a; --accent-soft:#fcebf4; }
:host([accent="petrol"]) { --accent:#0f5e73; --accent-soft:#e6f0f2; }`;
const ROSE_DARK = "--accent:#ff9fcb; --accent-soft:#48263a;";
const PETROL_DARK = "--accent:#8fd0e0; --accent-soft:#1f3a42;";

const BASE = `
*, *::before, *::after { box-sizing: border-box; }
button { font: inherit; color: inherit; margin: 0; padding: 0; border: 0; background: transparent; cursor: pointer; -webkit-tap-highlight-color: transparent; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.line { fill: none; stroke: currentColor; stroke-linecap: round; stroke-linejoin: round; }
.icon-button { display: grid; place-items: center; border-radius: 8px; color: var(--text-muted); }
.icon-button:hover, .icon-button:active, .icon-button:focus-visible, .icon-button[aria-expanded="true"] { background: var(--surface-muted); color: var(--text); }
`;
const THEME = `
:host { ${LIGHT}
  font-family: "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif; font-synthesis: none;
  font-size: 14px; font-weight: 400; line-height: 1.55; text-align: left; color: var(--text);
}
${ACCENT_LIGHT}
:host([theme="dark"]) { ${DARK} }
:host([theme="dark"][accent="rose"]) { ${ROSE_DARK} }
:host([theme="dark"][accent="petrol"]) { ${PETROL_DARK} }
@media (prefers-color-scheme: dark) {
  :host(:not([theme="light"]):not([theme="dark"])) { ${DARK} }
  :host([accent="rose"]:not([theme="light"]):not([theme="dark"])) { ${ROSE_DARK} }
  :host([accent="petrol"]:not([theme="light"]):not([theme="dark"])) { ${PETROL_DARK} }
}
:host([hidden]) { display: none !important; }
`;

const NAV_STYLE = `${THEME}${BASE}
:host { display: block; position: sticky; top: 0; flex: 0 0 216px; width: 216px; height: 100vh; height: 100dvh; }
.panel { height: 100%; display: flex; flex-direction: column; gap: 12px; padding: 12px 10px; border-right: 1px solid var(--border); background: var(--surface); }
.backdrop, .close { display: none; }
.head { display: flex; align-items: center; gap: 10px; padding: 6px 8px 12px; border-bottom: 1px solid var(--border); }
.brand { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 10px; color: var(--text); text-decoration: none; border-radius: 6px; }
.brand:hover { background: var(--surface-muted); }
.brand > span { min-width: 0; }
/* The App icon files have a 7% margin on each side: 40px shows their frame as large as CY Web's full-bleed 34px icon. */
.mark { width: 40px; height: 40px; margin: -3px; flex: 0 0 auto; display: block; }
.org { display: block; margin-bottom: 1px; font-size: 11px; line-height: 16.2px; color: var(--text-muted); }
.name { display: block; font-size: 16px; font-weight: 700; line-height: 1.42; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.subtitle { display: block; margin-top: 1px; font-size: 12px; line-height: 16.2px; color: var(--text-muted); }
:host([brand="suite"]) .mark { width: 34px; height: 34px; margin: 0; border-radius: 8px; }
.groups { position: relative; flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 14px; }
.group { display: grid; gap: 2px; }
.label { padding: 4px 10px 2px; font-size: 12px; font-weight: 600; color: var(--text-subtle); }
.label-row { display: flex; align-items: center; gap: 2px; padding-right: 4px; }
.label-row > .label { flex: 1 1 auto; }
.label-row > .icon-button { flex: 0 0 24px; width: 24px; height: 22px; border-radius: 6px; }
.label-row > .icon-button.save { color: var(--accent); }
.item {
  display: flex; align-items: center; gap: 10px; width: 100%; min-height: 34px; padding: 6px 10px; border-radius: 8px;
  color: var(--text-muted); font-size: 14px; font-weight: 500; text-align: left; text-decoration: none;
}
.item > .icon { flex: 0 0 18px; width: 18px; height: 18px; }
.item > img.icon { border-radius: 4px; object-fit: contain; }
.item > .text { min-width: 0; }
.item:hover { background: var(--surface-muted); color: var(--text); }
.item[aria-current="page"], .item[aria-current="page"]:hover { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.item[aria-disabled="true"] { cursor: default; opacity: .42; pointer-events: none; }
/* 排序中：整列都能拖，微微晃動；其他目錄暫時不能點（使用者 2026-12-30）。 */
.groups.sorting .group:not(.sorting) { opacity: .42; }
.group.sorting .item, .group.sorting .item:hover {
  background: var(--surface-muted); color: var(--text); cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
  animation: cy-nav-wiggle .26s ease-in-out infinite alternate;
}
.group.sorting .item:nth-child(odd) { animation-delay: -.13s; }
.group.sorting .item.dragging { position: relative; z-index: 1; animation: none; cursor: grabbing; background: var(--surface); box-shadow: 0 4px 14px rgba(15, 18, 30, .22); }
@keyframes cy-nav-wiggle { from { transform: rotate(-.5deg); } to { transform: rotate(.5deg); } }
.groups :focus-visible { outline-offset: -2px; }
.badge { margin-left: auto; min-width: 20px; padding: 0 6px; border-radius: 999px; background: var(--danger); color: var(--on-danger); font-size: 12px; font-weight: 700; line-height: 20px; text-align: center; }
.external { flex: 0 0 13px; }
@media (max-width: 1180px) { :host { flex-basis: 200px; width: 200px; } }
@media ${COMPACT_QUERY} {
  :host { position: static; width: 0; height: 0; }
  .backdrop { display: block; position: fixed; inset: 0; z-index: 900; background: rgba(15, 18, 30, .38); opacity: 0; pointer-events: none; transition: opacity .2s ease; }
  .panel {
    position: fixed; top: 0; bottom: 0; left: 0; z-index: 901; width: min(296px, 84vw); height: auto; gap: 10px;
    padding: 10px 10px calc(12px + env(safe-area-inset-bottom, 0px)); box-shadow: 6px 0 24px rgba(0, 0, 0, .18);
    transform: translateX(-102%); visibility: hidden; transition: transform .2s ease-in, visibility 0s linear .2s;
  }
  :host([open]) .backdrop { opacity: 1; pointer-events: auto; }
  :host([open]) .panel { transform: none; visibility: visible; transition: transform .22s cubic-bezier(.2, .8, .2, 1); }
  .head { padding: 2px 2px 10px 8px; }
  .close { display: grid; width: 40px; height: 40px; flex: 0 0 40px; }
  .item { min-height: 44px; }
  .label-row > .icon-button { flex-basis: 40px; width: 40px; height: 36px; margin: -4px 0; }
}
@media (prefers-reduced-motion: reduce) { .backdrop, .panel, :host([open]) .panel { transition: none; } .group.sorting .item { animation: none; } }
@media (forced-colors: active) { .panel { border-color: CanvasText; } .item[aria-current="page"] { outline: 1px solid Highlight; outline-offset: -1px; } }
`;

const TOGGLE_STYLE = `${THEME}${BASE}
:host { display: none; flex: 0 0 40px; margin-right: 2px; }
.toggle { width: 40px; height: 40px; }
@media ${COMPACT_QUERY} { :host { display: block; } }
`;

const SVG_NS = "http://www.w3.org/2000/svg";
function line(paths, { size, width, name = "line" }) {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({ class: name, viewBox: "0 0 24 24", width: size, height: size, "stroke-width": width, "aria-hidden": "true" })) svg.setAttribute(k, String(v));
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

const sheets = new Map();
/** Constructable stylesheets are exempt from CSP style-src; fall back to a <style> element. */
function applyStyle(root, css) {
  try {
    let sheet = sheets.get(css);
    if (!sheet) { sheet = new CSSStyleSheet(); sheet.replaceSync(css); sheets.set(css, sheet); }
    root.adoptedStyleSheets = [sheet];
  } catch { root.append(el("style", { text: css })); }
}

const plainClick = (event) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
const text = (value) => (typeof value === "string" && value ? value : undefined);
/** Links only: a host mistake (or data from elsewhere) must not become a script URL. */
const safeUrl = (value) => (text(value) && !/^[\s\u0000-\u001f]*(javascript|data|vbscript)\s*:/i.test(value) ? value : undefined);

function normalizeGroups(value) {
  if (!Array.isArray(value)) return [];
  return value.map((group) => ({
    key: text(group?.key), label: text(group?.label), sortable: group?.sortable === true && Boolean(text(group.key) && text(group.label)),
    items: (Array.isArray(group?.items) ? group.items : [])
      .filter((item) => item && text(item.key) && text(item.label))
      .map((item) => ({
        key: item.key, label: item.label, href: safeUrl(item.href), title: text(item.title),
        icon: Array.isArray(item.icon) ? item.icon.filter((d) => typeof d === "string") : [],
        iconSrc: /^data:image\//i.test(item.iconSrc ?? "") ? item.iconSrc : safeUrl(item.iconSrc),
        badge: Number(item.badge) > 0 ? Math.floor(Number(item.badge)) : 0,
        external: item.external === true, disabled: item.disabled === true,
      })),
  })).filter((group) => group.items.length > 0);
}

export class CySideNav extends HTMLElement {
  static get observedAttributes() { return ["app-name", "brand", "subtitle", "icon", "home-href", "active", "open"]; }

  constructor() {
    super();
    this._groups = [];
    this._signature = "[]";
    this._returnFocus = null;
    this._overflow = null;
    this._sorting = null;   // { group, keys, drag }
    this._media = null;
    this._onMedia = () => { if (!this._media.matches) this.close(); this._syncMode(); };
    this._onKey = (event) => {
      if (event.key === "Escape" && this._sorting && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); this._endSort(false); return; }
      if (event.key === "Escape" && this.open && !event.defaultPrevented) { event.stopPropagation(); this.close(); }
    };
    this.attachShadow({ mode: "open" });
    this._built = false;
  }

  get groups() { return this._groups; }
  set groups(value) {
    const next = normalizeGroups(value);
    const signature = JSON.stringify(next);
    if (signature === this._signature) return;
    this._groups = next;
    this._signature = signature;
    this._sorting = null;   // what may be sorted has changed
    if (this._built) this._renderGroups();
  }

  get open() { return this.hasAttribute("open"); }
  /** Opens the phone drawer (nothing happens on a desktop width). */
  show() { if (this._media?.matches && !this.open) this.setAttribute("open", ""); }
  close() { this.removeAttribute("open"); }

  connectedCallback() {
    // A host may set `groups` before this module is loaded: take that plain own property over once.
    if (Object.prototype.hasOwnProperty.call(this, "groups")) { const early = this.groups; delete this.groups; this.groups = early; }
    this._media ??= matchMedia(COMPACT_QUERY);
    if (!this._built) this._build();
    this._media.addEventListener("change", this._onMedia);
    document.addEventListener("keydown", this._onKey);
    if (!this._media.matches) this.removeAttribute("open");
    this._syncMode();
  }

  disconnectedCallback() {
    this._returnFocus = null;
    this.removeAttribute("open");
    this._media?.removeEventListener("change", this._onMedia);
    document.removeEventListener("keydown", this._onKey);
  }

  attributeChangedCallback(name, before, after) {
    if (!this._built || before === after) return;
    if (name === "open") { if ((before === null) !== (after === null)) this._onOpenChange(); }
    else if (name === "active") this._markActive();
    else this._renderBrand();
  }

  _build() {
    this._built = true;
    applyStyle(this.shadowRoot, NAV_STYLE);
    this._brand = el("a", { class: "brand", title: "返回首頁" });
    this._brand.addEventListener("click", (event) => {
      if (!plainClick(event)) return;
      this.close();
      if (!this._emit("cy-nav-home", undefined, true)) event.preventDefault();
    });
    const close = el("button", { type: "button", class: "close icon-button", "aria-label": "收起選單", title: "收起選單" },
      [line(["M6 6l12 12M18 6 6 18"], { size: 18, width: 1.8 })]);
    close.addEventListener("click", () => this.close());
    this._list = el("nav", { class: "groups", "aria-label": "主要導覽" });
    this._panel = el("div", { class: "panel" }, [el("div", { class: "head" }, [this._brand, close]), this._list]);
    this._panel.addEventListener("keydown", (event) => this._trapTab(event));
    const backdrop = el("div", { class: "backdrop", "aria-hidden": "true" });
    backdrop.addEventListener("click", () => this.close());
    this.shadowRoot.append(backdrop, this._panel);
    this._renderBrand();
    this._renderGroups();
  }

  _renderBrand() {
    const name = this.getAttribute("app-name") || "";
    const suite = this.getAttribute("brand") === "suite";
    const subtitle = this.getAttribute("subtitle");
    this._brand.setAttribute("href", safeUrl(this.getAttribute("home-href")) ?? "#");
    this._brand.replaceChildren(
      el("img", { class: "mark", src: safeUrl(this.getAttribute("icon")) ?? "/icon.svg", alt: "" }),
      el("span", {}, suite
        ? [el("span", { class: "name", text: name }), subtitle && el("span", { class: "subtitle", text: subtitle })]
        : [el("span", { class: "org", text: ORG_NAME }), el("span", { class: "name", text: name })]),
    );
  }

  _renderGroups() {
    const focused = this.shadowRoot.activeElement?.dataset?.key;
    this._list.classList.toggle("sorting", this._sorting !== null);
    this._list.replaceChildren(...this._groups.map((group) => {
      const sorting = this._sorting !== null && this._sorting.group === group.key;
      const items = sorting ? this._sorting.keys.map((key) => group.items.find((item) => item.key === key)) : group.items;
      const node = el("div", { class: sorting ? "group sorting" : "group", role: group.label ? "group" : null, "aria-label": group.label }, [
        this._label(group, sorting),
        ...items.map((item) => (sorting ? this._sortItem(item) : this._item(item))),
      ]);
      if (this._sorting && !sorting) node.inert = true;
      return node;
    }));
    this._markActive();
    if (focused) this._itemNode(focused)?.focus({ preventScroll: true });
  }

  _label(group, sorting) {
    if (!group.label) return null;
    const label = el("div", { class: "label", "aria-hidden": "true", text: group.label });
    if (!group.sortable || group.items.length < 2) return label;
    const button = (name, title, path, act) => {
      const node = el("button", { type: "button", class: `icon-button ${name}`, "aria-label": title, title }, [line(path, { size: 15, width: 1.9 })]);
      node.addEventListener("click", act);
      return node;
    };
    return el("div", { class: "label-row" }, [label, ...(sorting
      ? [button("save", "儲存順序", ["m5 12.5 4.5 4.5L19 7.5"], () => this._endSort(true)), button("cancel", "取消排序", ["M6 6l12 12M18 6 6 18"], () => this._endSort(false))]
      : [button("sort", `調整${group.label}順序`, ["M8 5v14M8 5 5 8M8 5l3 3", "M16 19V5M16 19l-3-3M16 19l3-3"], () => this._startSort(group))])]);
  }

  _startSort(group) {
    this._sorting = { group: group.key, keys: group.items.map((item) => item.key), drag: null };
    this._renderGroups();
    this._list.querySelector(".group.sorting .save")?.focus({ preventScroll: true });
  }

  /** ✓ keeps the new order at once and reports it; the host stores it (and sets `groups` back if that fails). */
  _endSort(save) {
    const { group: key, keys } = this._sorting;
    const group = this._groups.find((candidate) => candidate.key === key);
    const changed = save && keys.some((item, index) => group.items[index].key !== item);
    this._sorting = null;
    if (changed) {
      group.items = keys.map((item) => group.items.find((candidate) => candidate.key === item));
      this._signature = JSON.stringify(this._groups);
    }
    this._renderGroups();
    Array.from(this._list.querySelectorAll(".group")).find((node) => node.getAttribute("aria-label") === group.label)?.querySelector(".sort")?.focus({ preventScroll: true });
    if (changed) this._emit("cy-nav-reorder", { group: key, keys });
  }

  /** A row while sorting: not a link, dragged from anywhere, or moved with ↑／↓. */
  _sortItem(item) {
    const node = el("div", { class: "item", "data-key": item.key, tabindex: "0", role: "button", "aria-label": `${item.label}，按上下鍵移動` }, [this._icon(item), el("span", { class: "text", text: item.label })]);
    node.addEventListener("keydown", (event) => {
      const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
      if (!step) return;
      event.preventDefault();
      const rows = this._sortRows(), at = rows.indexOf(node), other = rows[at + step];
      if (!other) return;
      if (step < 0) other.before(node); else other.after(node);
      this._readOrder();
      node.focus({ preventScroll: true });
      node.scrollIntoView({ block: "nearest" });
    });
    node.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !event.isPrimary || !this._sorting || this._sorting.drag) return;
      event.preventDefault();
      node.focus({ preventScroll: true });
      node.setPointerCapture(event.pointerId);
      node.classList.add("dragging");
      this._sorting.drag = { node, pointer: event.pointerId, y: event.clientY, grab: event.clientY - node.getBoundingClientRect().top, frame: 0 };
    });
    node.addEventListener("pointermove", (event) => {
      const drag = this._sorting?.drag;
      if (drag?.node !== node || event.pointerId !== drag.pointer) return;
      drag.y = event.clientY;
      this._dragTo(drag);
      if (!drag.frame) this._edgeScroll(drag);
    });
    const drop = (event) => {
      const drag = this._sorting?.drag;
      if (drag?.node !== node || event.pointerId !== drag.pointer) return;
      cancelAnimationFrame(drag.frame);
      this._sorting.drag = null;
      node.classList.remove("dragging");
      node.style.transform = "";
      this._readOrder();
    };
    node.addEventListener("pointerup", drop);
    node.addEventListener("pointercancel", drop);
    return node;
  }

  _sortRows() { return Array.from(this._list.querySelectorAll(".group.sorting .item")); }
  _readOrder() { if (this._sorting) this._sorting.keys = this._sortRows().map((node) => node.dataset.key); }

  /** The row follows the finger; a neighbour changes sides once it is more than half covered. The dragged row itself never
   *  leaves its place in the DOM, because that would drop the pointer capture. */
  _dragTo(drag) {
    const { node } = drag, step = node.offsetHeight + 2;
    const offset = () => drag.y - drag.grab - (node.offsetParent.getBoundingClientRect().top + node.offsetTop - node.offsetParent.scrollTop);
    const swap = (other, place) => {
      const before = other.offsetTop;
      place();
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) other.animate([{ transform: `translateY(${before - other.offsetTop}px)` }, { transform: "none" }], { duration: 140, easing: "ease-out" });
    };
    node.style.transform = "";
    for (let left = this._sortRows().length; left > 0; left -= 1) {
      const rows = this._sortRows(), at = rows.indexOf(node), by = offset();
      if (by > step / 2 && rows[at + 1]) swap(rows[at + 1], () => node.before(rows[at + 1]));
      else if (by < -step / 2 && rows[at - 1]) swap(rows[at - 1], () => node.after(rows[at - 1]));
      else break;
    }
    const rows = this._sortRows(), at = rows.indexOf(node);
    node.style.transform = `translateY(${Math.min((rows.length - 1 - at) * step, Math.max(-at * step, offset()))}px)`;
  }

  /** A long list scrolls while the row is held near its top or bottom edge. */
  _edgeScroll(drag) {
    const box = this._list.getBoundingClientRect(), edge = 36;
    const by = drag.y < box.top + edge ? -6 : drag.y > box.bottom - edge ? 6 : 0;
    const before = this._list.scrollTop;
    if (by) this._list.scrollTop += by;
    if (this._list.scrollTop === before) { drag.frame = 0; return; }
    this._dragTo(drag);
    drag.frame = requestAnimationFrame(() => this._edgeScroll(drag));
  }

  _icon(item) {
    return item.iconSrc ? el("img", { class: "icon", src: item.iconSrc, width: 18, height: 18, alt: "", draggable: "false" })
      : line(item.icon, { size: 18, width: 1.7, name: "icon line" });
  }

  _item(item) {
    const link = item.href !== undefined;
    const node = el(link ? "a" : "button", {
      class: "item", "data-key": item.key, title: item.title, "aria-disabled": item.disabled ? "true" : null,
      ...(link ? { href: item.href, target: item.external ? "_blank" : null, rel: item.external ? "noopener noreferrer" : null, tabindex: item.disabled ? "-1" : null }
        : { type: "button", disabled: item.disabled }),
      "aria-label": item.external ? `${item.label}（另開新分頁）` : item.badge ? `${item.label}，${item.badge} 筆` : null,
    }, [
      this._icon(item),
      el("span", { class: "text", text: item.label }),
      item.badge ? el("span", { class: "badge", text: item.badge > 99 ? "99+" : String(item.badge) }) : null,
      item.external ? line(["M14 3h7v7M10 14 21 3M21 13v7H3V3h8"], { size: 13, width: 1.8, name: "external line" }) : null,
    ]);
    node.addEventListener("click", (event) => {
      if (item.disabled) { event.preventDefault(); return; }
      if (link && !plainClick(event)) return;
      this.close();   // first, so a dialog opened by the host later returns focus to ≡, not into the closed drawer
      if (!this._emit("cy-nav-select", { key: item.key }, true)) event.preventDefault();
    });
    return node;
  }

  _itemNode(key) { return Array.from(this._list.querySelectorAll(".item")).find((node) => node.dataset.key === key); }

  _markActive() {
    const active = this.getAttribute("active");
    for (const node of this._list.querySelectorAll(".item")) {
      if (node.dataset.key === active) node.setAttribute("aria-current", "page"); else node.removeAttribute("aria-current");
    }
  }

  /** Phone: the panel is a modal dialog and is inert while closed. Desktop: a plain column. */
  _syncMode() {
    const phone = this._media?.matches === true;
    this._panel.inert = phone && !this.open;
    for (const [name, value] of [["role", "dialog"], ["aria-modal", "true"], ["aria-label", "選單"]]) {
      if (phone) this._panel.setAttribute(name, value); else this._panel.removeAttribute(name);
    }
  }

  _onOpenChange() {
    const open = this.open;
    if (!open && this._sorting) this._endSort(false);   // a closed drawer never keeps an unsaved order
    this._syncMode();
    if (open) {
      this._returnFocus = deepActive();
      this._overflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      (this._list.querySelector('[aria-current="page"]') ?? this._focusable()[0])?.focus({ preventScroll: true });
    } else {
      if (this._overflow !== null) document.body.style.overflow = this._overflow;
      this._overflow = null;
      const back = this._returnFocus;
      this._returnFocus = null;
      if (back?.isConnected) back.focus({ preventScroll: true });
    }
    this._emit("cy-nav-toggle", { open });
  }

  _focusable() { return Array.from(this._panel.querySelectorAll('a[href], button, [tabindex="0"]')).filter((n) => !n.disabled && !n.closest("[inert]") && n.getAttribute("aria-disabled") !== "true"); }

  _trapTab(event) {
    if (event.key !== "Tab" || !this.open) return;
    const nodes = this._focusable();
    const current = this.shadowRoot.activeElement;
    if (event.shiftKey && current === nodes[0]) { event.preventDefault(); nodes.at(-1)?.focus(); }
    else if (!event.shiftKey && current === nodes.at(-1)) { event.preventDefault(); nodes[0]?.focus(); }
  }

  /** Returns false when the host called preventDefault(). */
  _emit(type, detail, cancelable = false) {
    return this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true, cancelable }));
  }
}

function deepActive() {
  let node = document.activeElement;
  while (node?.shadowRoot?.activeElement) node = node.shadowRoot.activeElement;
  return node === document.body ? null : node;
}

/** The ≡ button of the phone top bar: <cy-nav-toggle for="<id of cy-side-nav>">. Hidden on a desktop width. */
export class CyNavToggle extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    applyStyle(root, TOGGLE_STYLE);
    this._button = el("button", { type: "button", class: "toggle icon-button", "aria-label": "開啟選單", title: "選單", "aria-haspopup": "dialog", "aria-expanded": "false" },
      [line(["M4 7h16M4 12h16M4 17h16"], { size: 22, width: 2 })]);
    this._button.addEventListener("click", () => this._nav()?.show?.());
    this._onToggle = (event) => { if (event.target === this._nav()) this._button.setAttribute("aria-expanded", String(event.detail.open)); };
    root.append(this._button);
  }
  _nav() { return document.getElementById(this.getAttribute("for") || ""); }
  connectedCallback() { document.addEventListener("cy-nav-toggle", this._onToggle); }
  disconnectedCallback() { document.removeEventListener("cy-nav-toggle", this._onToggle); }
}

if (typeof customElements !== "undefined") {
  if (!customElements.get(NAV_TAG)) customElements.define(NAV_TAG, CySideNav);
  if (!customElements.get(TOGGLE_TAG)) customElements.define(TOGGLE_TAG, CyNavToggle);
}
