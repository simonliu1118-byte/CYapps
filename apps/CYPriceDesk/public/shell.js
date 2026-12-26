// App shell: hash-based page switching (a hash like #tracked/<id> belongs to the #tracked page), page title,
// current item of the shared left navigation and sign-out wiring for the shared account menu.
import {setActivePage, updateNav} from './nav.js';

const $ = id => document.getElementById(id);
const PAGES = ['search', 'tracked', 'pending', 'audit', 'trash', 'database'];

function showPage() {
  const current = PAGES.find(id => location.hash.split('/')[0] === `#${id}`) || 'search';
  for (const id of PAGES) $(id).hidden = id !== current;
  $('page-title').textContent = setActivePage(current);
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', showPage);
// Page tabs (系統：操作紀錄、資料庫) follow CY Web's tabs: buttons with role=tab; each one opens its page's address.
for (const b of document.querySelectorAll('[data-tab-href]')) b.onclick = () => { location.hash = b.dataset.tabHref; };

// The account menu itself is the shared CYID <cy-account-menu> (loaded from /_cyid/ui/account-menu/v1.js); only sign-out is ours:
// the same POST /api/auth/logout form for the component's 登出 and for the plain fallback button shown if the module cannot load.
const account = $('account');
const logout = () => { account.setAttribute('signing-out', ''); $('logout-form').submit(); };
account.addEventListener('cy-account-logout', logout);
$('account-fallback-logout').onclick = logout;
updateNav({});
showPage();
