// App shell: hash-based page switching (a hash like #tracked/<id> belongs to the #tracked page), page title,
// phone navigation drawer and the account menu.
const $ = id => document.getElementById(id);
const PAGES = ['search', 'tracked', 'pending', 'audit', 'trash', 'database'];

function showPage() {
  const current = PAGES.find(id => location.hash.split('/')[0] === `#${id}`) || 'search';
  for (const id of PAGES) $(id).hidden = id !== current;
  for (const a of document.querySelectorAll('.nav-page')) {
    // 系統 covers two pages (操作紀錄、資料庫) shown as tabs; data-pages lists them.
    const on = (a.dataset.pages || a.getAttribute('href').slice(1)).split(' ').includes(current);
    a.classList.toggle('active', on);
    if (on) $('page-title').textContent = a.dataset.title;
  }
  closeNav();
  window.scrollTo(0, 0);
}
function closeNav() { $('nav').classList.remove('open'); $('nav-backdrop').classList.remove('open'); }
$('nav').addEventListener('click', e => { if (e.target.closest('a')) closeNav(); });
document.addEventListener('keydown', e => { if (e.key==='Escape' && $('nav').classList.contains('open')) {closeNav(); $('menu-toggle').focus();} });
window.addEventListener('hashchange', showPage);
// Page tabs (系統：操作紀錄、資料庫) follow CY Web's tabs: buttons with role=tab; each one opens its page's address.
for (const b of document.querySelectorAll('[data-tab-href]')) b.onclick = () => { location.hash = b.dataset.tabHref; };
$('menu-toggle').onclick = () => { $('nav').classList.add('open'); $('nav-backdrop').classList.add('open'); };
$('nav-backdrop').onclick = closeNav;

const setMenu = open => { $('account-popover').hidden = !open; $('account-trigger').setAttribute('aria-expanded', String(open)); };
$('account-trigger').onclick = () => setMenu($('account-popover').hidden);
document.addEventListener('click', e => { if (!$('account').contains(e.target)) setMenu(false); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') setMenu(false); });
showPage();
