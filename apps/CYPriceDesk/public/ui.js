// Small helpers shared by the page modules: element lookup, escaping, API calls, toast, dialogs, platform tag, nav badge.
import {updateNav} from './nav.js';
import {PLATFORM_COLOR, PLATFORM_LABEL} from './compare.js';

export const $ = id => document.getElementById(id);
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

export async function api(method, path, body) {
  const res = await fetch(path, {method, headers: body === undefined ? {} : {'content-type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { location.href = '/' + location.search; throw new Error(data.error || '尚未登入'); }
  if (!res.ok) { const error = new Error(data.error || '操作失敗，請稍後再試。'); error.status = res.status; error.data = data; throw error; }
  return data;
}

let toastTimer;
// link (optional): {href, label} shown after the message, e.g. 前往商品 after 加入追蹤 (清單第 16 項).
export function toast(message, link) {
  clearTimeout(toastTimer);
  const box = $('toast');
  box.textContent = message;
  if (link) {
    const a = document.createElement('a');
    a.href = link.href; a.textContent = link.label;
    a.addEventListener('click', () => box.classList.remove('visible'));
    box.append(' ', a);
  }
  box.classList.toggle('has-link', Boolean(link));
  box.classList.add('visible');
  toastTimer = setTimeout(() => box.classList.remove('visible'), link ? 8000 : 4200);
}

export const tag = platform => `<span class="src-tag" style="--c:${PLATFORM_COLOR[platform] || '#8a8ea2'}">${esc(PLATFORM_LABEL[platform] || platform)}</span>`;

export const setBadge = count => updateNav({pending: count});

/** 上一頁／下一頁膠囊（與 CY Web 的 Stepper 相同樣式）；只有一頁時只顯示筆數。attr is the data attribute carrying -1 / 1. */
export const pager = (page, pages, count = '', attr = 'data-page') => `<div class="pager">${pages > 1 ? `<div class="stepper"><button type="button" ${attr}="-1" aria-label="上一頁" ${page === 1 ? 'disabled' : ''}>‹</button><span>${page}／${pages}</span><button type="button" ${attr}="1" aria-label="下一頁" ${page === pages ? 'disabled' : ''}>›</button></div>` : ''}<span class="muted">${count}</span></div>`;

export function showError(id, error) { $(id).hidden = false; $(id).textContent = error.message; }

// Dialog chrome shared by every dialog: × / cancel buttons (data-close).
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => $(button.dataset.close).close());

// Pop-up menus (其他操作、更多操作) close with Esc or a click outside them (清單第 25 項).
const MENUS = 'details.candidate-menu[open], details.batch-tools[open]';
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const open = [...document.querySelectorAll(MENUS)];
  if (!open.length) return;
  open.forEach(menu => { menu.open = false; });
  const inside = open.find(menu => menu.contains(document.activeElement));
  inside?.querySelector('summary')?.focus();
});
document.addEventListener('click', e => {
  document.querySelectorAll(MENUS).forEach(menu => { if (!menu.contains(e.target)) menu.open = false; });
});
