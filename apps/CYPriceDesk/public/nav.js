// Items of the shared left navigation <cy-side-nav> (CYID docs/SHARED_SIDE_NAV.md). Look, phone drawer and keyboard live in the component.
const ITEMS = [
  {key: 'search', label: '查價', pages: ['search'], icon: ['M4 10.5a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0', 'm16 16 5 5']},
  {key: 'tracked', label: '追蹤商品', pages: ['tracked'], icon: ['M4 21h16M7 17V9m5 8V3m5 14v-5']},
  {key: 'pending', label: '待確認', pages: ['pending'], icon: ['M9 11l3 3 8-8M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9']},
  {key: 'trash', label: '垃圾桶', pages: ['trash'], adminOnly: true, icon: ['M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3']},
  // 系統 covers two pages (操作紀錄、資料庫) shown as tabs.
  {key: 'audit', label: '系統', pages: ['audit', 'database'], icon: ['M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0', 'M12 2v3m0 14v3M4.9 4.9l2.1 2.1m10 10 2.1 2.1M2 12h3m14 0h3M4.9 19.1 7 17m10-10 2.1-2.1']},
];
const nav = () => document.getElementById('nav');
let state = {pending: 0, admin: false};

/** Known facts that change the navigation: {pending: count} and/or {admin: boolean}. */
export function updateNav(patch) {
  state = {...state, ...patch};
  nav().groups = [{items: ITEMS.filter(x => !x.adminOnly || state.admin).map(x => ({
    key: x.key, label: x.label, icon: x.icon, href: `#${x.key}`, badge: x.key === 'pending' ? state.pending : 0,
  }))}];
}
/** Marks the item of the shown page and returns its label. */
export function setActivePage(page) {
  const item = ITEMS.find(x => x.pages.includes(page));
  nav().setAttribute('active', item.key);
  return item.label;
}
