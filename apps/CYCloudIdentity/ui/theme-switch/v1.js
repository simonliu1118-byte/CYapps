/**
 * <cy-theme-switch> v1 - CYID shared appearance switch (系統／淺色／深色).
 *
 * Framework-free Web Component (Shadow DOM, no dependencies). Served by CYID at /ui/theme-switch/v1.js.
 * Default place: inside <cy-account-menu> with slot="appearance". The account menu then shows it left of the account
 * button on desktop and as the 「外觀」 row of its dropdown on phones. An App may place it anywhere else instead.
 *
 * It owns the choice: sets `data-cy-theme="light|dark"` on <html> (absent = follow the system), mirrors it to the `theme`
 * attribute of <cy-side-nav> and <cy-account-menu>, and keeps it in the one preference cookie named by the App.
 * It reads no other cookie, no token or storage, and never calls the network.
 *
 * Attributes: cookie (required to remember the choice; must end in "-ui-theme"),
 *   variant (segmented = three choices | button = one sun/moon button | auto (default) = button at max-width 820px)
 * Property:   value ("system" | "light" | "dark"; setting it does the same as a click, without the event)
 * Event:      cy-theme-change {detail:{value, dark}} (bubbles, composed), after a click
 * Look:       locked to CY Web's values. Docs: docs/SHARED_THEME_SWITCH.md
 */
export const CY_THEME_SWITCH_VERSION = "1.0.0";
const TAG = "cy-theme-switch";
const FOLLOWERS = "cy-side-nav, cy-account-menu";
const COOKIE_NAME = /^[a-z0-9-]+-ui-theme$/;   // a preference cookie only; never a session or identity cookie
const OPTIONS = [["system", "系統"], ["light", "淺色"], ["dark", "深色"]];
const SUN = "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM12 2v2M12 20v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42";
const MOON = "M20.9 13a9 9 0 0 1-9.9-9.9A9 9 0 1 0 20.9 13Z";

const LIGHT = "--surface:#ffffff; --muted:#f8f8fb; --sunken:#f1f1f6; --border:#e3e3ec; --text:#282a3a; --text-muted:#676b7e; --accent:#3d63d2; --shadow:0 1px 2px rgba(40, 42, 58, 0.05);";
const DARK = "--surface:#23232f; --muted:#2a2a37; --sunken:#1d1d27; --border:#383848; --text:#efedf8; --text-muted:#b6b4cb; --accent:#9dbbff; --shadow:0 1px 2px rgba(0, 0, 0, 0.3);";
const STYLE = `
:host { ${LIGHT} display: inline-flex; flex: 0 0 auto; vertical-align: middle;
  font-family: "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif; font-synthesis: none; font-size: 13px; line-height: 1.55; }
:host([data-dark]) { ${DARK} }
:host([hidden]) { display: none !important; }
* { box-sizing: border-box; }
button { margin: 0; border: 0; background: transparent; font: inherit; color: var(--text-muted); cursor: pointer; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.group { display: inline-flex; gap: 2px; padding: 2px; border: 1px solid var(--border); border-radius: 8px; background: var(--sunken); }
.group button { min-height: 24px; padding: 1px 6px; border-radius: 6px; white-space: nowrap; }
.group button:hover { color: var(--text); }
.group button[aria-pressed="true"] { background: var(--surface); color: var(--text); font-weight: 600; box-shadow: var(--shadow); }
@media (pointer: coarse) { .group button { min-height: 36px; } }
.one { width: 44px; height: 44px; padding: 0; display: grid; place-items: center; border-radius: 8px; color: var(--text); }
.one:hover { background: var(--muted); }
svg { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
@media (forced-colors: active) { .group button[aria-pressed="true"] { outline: 1px solid Highlight; } }
`;
let sharedSheet = null;

export class CyThemeSwitch extends HTMLElement {
  static get observedAttributes() { return ["variant", "cookie"]; }

  constructor() {
    super();
    this._value = "system";
    this._system = matchMedia("(prefers-color-scheme: dark)");
    this._phone = matchMedia("(max-width: 820px)");
    this._onMedia = () => this._render();
    this.attachShadow({ mode: "open" });
    // Constructable stylesheets are exempt from CSP style-src; fall back to a <style> element.
    this._style = null;
    try {
      if (!sharedSheet) { sharedSheet = new CSSStyleSheet(); sharedSheet.replaceSync(STYLE); }
      this.shadowRoot.adoptedStyleSheets = [sharedSheet];
    } catch { this._style = document.createElement("style"); this._style.textContent = STYLE; }
  }

  connectedCallback() {
    if (Object.prototype.hasOwnProperty.call(this, "value")) { const early = this.value; delete this.value; this.value = early; }
    else { this._value = this._stored(); this._apply(); }
    this._system.addEventListener("change", this._onMedia);
    this._phone.addEventListener("change", this._onMedia);
    this._render();
  }

  disconnectedCallback() {
    this._system.removeEventListener("change", this._onMedia);
    this._phone.removeEventListener("change", this._onMedia);
  }

  attributeChangedCallback(name) {
    if (!this.isConnected) return;
    if (name === "cookie") { this._value = this._stored(); this._apply(); }
    this._render();
  }

  get value() { return this._value; }
  set value(value) {
    this._value = value === "light" || value === "dark" ? value : "system";
    this._apply();
    this._store();
    this._render();
  }
  /** True when the page is dark now, whether chosen or from the system. */
  get dark() { return this._value === "dark" || (this._value === "system" && this._system.matches); }

  get _cookie() { const name = this.getAttribute("cookie") || ""; return COOKIE_NAME.test(name) ? name : ""; }
  _stored() {
    const name = this._cookie;
    try {
      const value = name && document.cookie.split("; ").find((item) => item.startsWith(`${name}=`))?.slice(name.length + 1);
      if (value === "light" || value === "dark") return value;
    } catch { /* Cookies may be disabled: follow the system. */ }
    return "system";
  }
  _store() {
    const name = this._cookie;
    if (!name) return;
    const end = `; Path=/; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    try { document.cookie = this._value === "system" ? `${name}=; Max-Age=0${end}` : `${name}=${this._value}; Max-Age=31536000${end}`; }
    catch { /* Cookies may be disabled: the choice still applies to this page. */ }
  }
  _apply() {
    const fixed = this._value === "system" ? null : this._value;
    const set = (element, name) => { if (fixed) element.setAttribute(name, fixed); else element.removeAttribute(name); };
    set(document.documentElement, "data-cy-theme");
    for (const element of document.querySelectorAll(FOLLOWERS)) set(element, "theme");
  }
  _choose(value) {
    this.value = value;
    this.dispatchEvent(new CustomEvent("cy-theme-change", { detail: { value, dark: this.dark }, bubbles: true, composed: true }));
  }

  _render() {
    const raw = this.getAttribute("variant");
    const single = raw === "button" || (raw !== "segmented" && this._phone.matches);
    this.toggleAttribute("data-dark", this.dark);
    const kind = single ? "one" : "group";
    let root = this.shadowRoot.querySelector(`.${kind}`);
    if (!root) {   // built once per kind, so a click keeps the focus on the pressed button
      root = single ? this._buildOne() : this._buildGroup();
      this.shadowRoot.replaceChildren(...(this._style ? [this._style] : []), root);
    }
    if (single) {
      const label = `外觀：目前${this.dark ? "深色" : "淺色"}，按一下改為${this.dark ? "淺色" : "深色"}`;
      root.setAttribute("aria-label", label);
      root.title = label;
      root.querySelector("path").setAttribute("d", this.dark ? MOON : SUN);
    } else for (const button of root.children) button.setAttribute("aria-pressed", String(button.dataset.value === this._value));
  }
  _buildOne() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "one";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.append(document.createElementNS("http://www.w3.org/2000/svg", "path"));
    button.append(svg);
    button.addEventListener("click", () => this._choose(this.dark ? "light" : "dark"));
    return button;
  }
  _buildGroup() {
    const group = document.createElement("div");
    group.className = "group";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "外觀");
    for (const [value, label] of OPTIONS) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.value = value;
      button.textContent = label;
      button.addEventListener("click", () => this._choose(value));
      group.append(button);
    }
    return group;
  }
}

if (typeof customElements !== "undefined" && !customElements.get(TAG)) customElements.define(TAG, CyThemeSwitch);
