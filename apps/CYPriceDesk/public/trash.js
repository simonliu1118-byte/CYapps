// 垃圾桶 page (管理員 only): products deleted in the last 30 days, with 救回 and 立即永久刪除;
// 測試商品 are marked and can all be deleted permanently at once (清單第 26 項).
import {updateNav} from './nav.js';
import {displayTime} from './core.js';
import {$, api, esc, showError, toast} from './ui.js';

let products = [], acting = null, admin = false;

async function loadTrash() {
  if (!admin) { $('trash-list').innerHTML = '<div class="notice error">只有管理員可以使用垃圾桶。</div>'; return; }
  $('trash-list').innerHTML = '<p class="muted loading">載入中…</p>';
  try {
    products = (await api('GET', '/api/trash')).products;
    render();
  } catch (error) { $('trash-list').innerHTML = `<div class="notice error">${esc(error.message)}</div>`; }
}

function render() {
  if (!products.length) { $('trash-list').innerHTML = '<div class="empty"><strong>垃圾桶是空的</strong></div>'; return; }
  const tests = products.filter(p => p.isTest).length;
  $('trash-list').innerHTML = (tests ? `<div class="notice trash-tests"><span>垃圾桶裡有 ${tests} 個測試商品</span><button type="button" class="btn small danger" id="trash-purge-tests">永久刪除全部測試商品</button></div>` : '')
    + `<div class="table-wrap"><table class="data-table wide trash-table"><thead><tr><th>商品</th><th>刪除者</th><th>刪除時間</th><th>剩下</th><th aria-label="操作"></th></tr></thead><tbody>${products.map(p => `<tr data-id="${esc(p.id)}">
    <td data-mobile-label="商品"><strong>${esc(p.name)}</strong>${p.isTest ? ' <span class="chip">測試</span>' : ''}<small class="muted">型號 ${esc(p.model) || '未設定'} · ${p.packageQuantity} ${esc(p.packageUnit)}</small></td>
    <td data-mobile-label="刪除者">${esc(p.deletedBy) || '—'}</td>
    <td data-mobile-label="刪除時間">${esc(displayTime(p.deletedAt))}</td>
    <td class="trash-left" data-mobile-label="剩下">${p.daysLeft} 天</td>
    <td class="row-actions"><button type="button" class="btn small" data-trash-act="restore">救回</button><button type="button" class="btn small danger" data-trash-act="purge">立即永久刪除</button></td></tr>`).join('')}</tbody></table></div>`;
}

function openAction(product, action, duplicate = null) {
  acting = {product, action, duplicate};
  const purge = action === 'purge' || action === 'purge-tests';
  if (action === 'purge-tests') {
    const tests = products.filter(p => p.isTest);
    $('trash-title').textContent = `永久刪除全部 ${tests.length} 個測試商品？`;
    $('trash-name').textContent = tests.map(p => p.name).join('、');
    $('trash-message').textContent = '只刪除垃圾桶裡標記為測試商品的商品，連同它們的查價紀錄、判讀、手動比價和售價紀錄，不能復原。操作紀錄會保留。';
    $('trash-submit').textContent = '永久刪除';
    $('trash-submit').className = 'btn danger';
    $('trash-error').hidden = true;
    if (!$('trash-dialog').open) $('trash-dialog').showModal();
    return;
  }
  $('trash-title').textContent = purge ? '永久刪除這個商品？' : duplicate ? '已有相同的商品，仍要救回？' : '救回這個商品？';
  $('trash-name').textContent = `${product.name} · ${product.model || '未設定型號'}`;
  $('trash-message').textContent = purge
    ? '商品和它的查價紀錄、判讀、手動比價、售價紀錄會一起永久刪除，不能復原。操作紀錄會保留。'
    : duplicate ? `追蹤清單已經有「${duplicate.name}」。救回後會有兩件一樣的商品。`
    : '商品會回到追蹤清單，走勢和歷史價格都在。救回後是停用狀態，要再打開定期查價才會開始查。';
  const submit = $('trash-submit');
  submit.textContent = purge ? '永久刪除' : duplicate ? '仍要救回' : '救回';
  submit.className = 'btn ' + (purge ? 'danger' : 'primary');
  $('trash-error').hidden = true;
  if (!$('trash-dialog').open) $('trash-dialog').showModal();
}

$('trash-list').addEventListener('click', e => {
  if (e.target.closest('#trash-purge-tests')) { openAction(null, 'purge-tests'); return; }
  const button = e.target.closest('[data-trash-act]');
  if (!button) return;
  const product = products.find(p => p.id === button.closest('tr').dataset.id);
  if (product) openAction(product, button.dataset.trashAct);
});

$('trash-form').addEventListener('submit', async e => {
  e.preventDefault();
  const submit = $('trash-submit');
  submit.disabled = true;
  const {product, action, duplicate} = acting;
  try {
    if (action === 'purge-tests') {
      const {purged} = await api('DELETE', '/api/trash?test=1');
      $('trash-dialog').close();
      toast(`已永久刪除 ${purged} 個測試商品`);
      await loadTrash();
      return;
    }
    const path = '/api/trash/' + encodeURIComponent(product.id);
    if (action === 'purge') await api('DELETE', path);
    else await api('POST', path + '/restore', {confirmDuplicate: Boolean(duplicate)});
    $('trash-dialog').close();
    toast(action === 'purge' ? '已永久刪除' : '已救回，商品目前停用', action === 'purge' ? null : {href: '#tracked/' + encodeURIComponent(product.id), label: '前往商品'});
    await loadTrash();
  } catch (error) {
    if (error.status === 409 && error.data?.code === 'DUPLICATE') openAction(product, 'restore', error.data.duplicate);
    else { showError('trash-error', error); if (error.status === 404) await loadTrash(); }
  } finally { submit.disabled = false; }
});

const route = () => { if (location.hash === '#trash') loadTrash(); };
window.addEventListener('hashchange', route);
(async () => {
  try { admin = Boolean((await api('GET', '/api/me')).isAdmin); } catch { admin = false; }
  updateNav({admin});
  document.querySelectorAll('[data-admin-only]').forEach(x => { x.hidden = !admin; });
  route();
})();
