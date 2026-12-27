// 追蹤商品: list (per-platform comparison, 最需要注意 ordering), detail (three platform cards, trend chart, candidates,
// manual comparisons, price history), add / edit (從 CY Web 帶入) and "check now". 我的售價 and its history are read from CY Web by
// CY Web 品號 and are edited only there. All data comes from /api/tracked (audited on the server).
import {displayTime, money, moneyShort, shortTime} from './core.js';
import {sanitizeAttributes} from './catalog-core.js';
import {PLATFORMS, PLATFORM_COLOR, PLATFORM_LABEL, byAttention, needsAttention, searchHealth} from './compare.js';
import {$, api, esc, pager, showError, tag, toast} from './ui.js';
import {createChart} from './chart.js';
import {candidateTable, bindJudging, clearPendingButton} from './candidates.js';
import {loadPending} from './pending.js';

const STATUS = {ok: '完成', skipped: '不比價，未查', kept: '這次不用重查，沿用上次結果', no_match: '無符合結果', no_price: '無價格', rate_limited: '查詢間隔未到，1 小時後重試', blocked_cooldown: '冷卻中，1 小時後重試', blocked: '被限制，1 小時後重試', provider_refused: '被拒絕，1 小時後重試', network_error: '連線失敗，1 小時後重試', http_error: '網站回應錯誤，1 小時後重試', unexpected_redirect: '被轉到別的頁面，1 小時後重試', format_changed: '頁面讀不出商品（多半是沒有結果）'};
// 沒有任何平台有網路價：排程不查（使用者 2026-12-28「只比有填寫網路價的」）。
const unpriced = p => PLATFORMS.every(k => !(p.myPrices[k] > 0));
const nextText = (p, format) => !p.active ? '只手動查價' : unpriced(p) ? '沒有網路價，不查' : format(p.nextRunAt);
// 這個平台最近一次沒找到：清單先留著上次的，寫明上次找到的日期。
const missText = (p, platform) => {
  const s = p.search?.[platform];
  return s?.miss > 0 ? `這次沒找到${s.foundAt ? `，上次找到 ${shortTime(s.foundAt)}` : ''}` : '';
};
const TABS = [['pending', '待確認'], ['same', '同規格'], ['other', '其他包裝'], ['unrelated', '不相關'], ['excluded', '不是同一商品'], ['waiting', '等看圖']];

let page = 1, listScroll = 0, requestId;
let products = [], filter = 'all', detail = null, candTab = 'pending', chartState = {}, editing = null, manualEditing = null, deleting = null, busy = false;

const attrText = attrs => Object.entries(attrs || {}).map(([k, v]) => `${esc(k)}：${esc(v)}`).join('、') || '—';
const trashIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5"/></svg>';
const editIcon = '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4"/></svg>';
const attrLines = attrs => Object.entries(attrs || {}).map(([k, v]) => `${k}=${v}`).join('\n');
const packText = p => `${p.packageQuantity} ${esc(p.packageUnit)}`;
const when = value => value ? esc(displayTime(value)) : '—';
const stateChip = p => p.active ? '<span class="chip success">啟用</span>' : '<span class="chip">停用</span>';
// 用了換算價的（同規格不到 3 筆），差距和中位數旁都標「含換算」（使用者 2026-12-13）。
const convertedTag = c => c.convertedCount ? ` <span class="chip" title="同規格不到 3 筆，中位數含 ${c.convertedCount} 筆其他包裝的換算價">含換算 ${c.convertedCount} 筆</span>` : '';
const gapHtml = (c, note = true) => c.gap === null ? '<span class="muted">—</span>' : `<span class="gap ${c.warn ? 'warn' : 'ok'}">${c.gap > 0 ? '+' : ''}${(c.gap * 100).toFixed(1)}%</span>${note && c.convertedCount ? '<small class="gap-note">含換算</small>' : ''}`;
const money0 = value => value === null ? '—' : money(value);
// 清單第 23 項：最低價來自手動比價時，價格旁標「手動 MM-DD」，最後成功也寫手動比價的日期。
const manualTag = c => c.manualDay ? ` <span class="chip">手動 ${esc(c.manualDay.slice(5))}</span>` : '';

// ---- list ----
async function loadList() {
  try { products = (await api('GET', '/api/tracked')).products; renderList(); }
  catch (error) { $('tr-list').innerHTML = `<div class="notice error">${esc(error.message)}</div>`; }
}
function stale(p,platform) {
  const upstream=platform==='momo'?'momo':'feebee';
  return p.freshness && !['ok','no_match','no_price'].includes(p.freshness[upstream+'_status']);
}
function platformCell(p, platform) {
  const c = p.platforms[platform];
  // Say why a platform has no price instead of a bare dash (清單第 6 項).
  if (!stale(p,platform) && c.min === null && c.mine === null) return `<span class="muted">${p.cywebItemNo ? '不比價' : p.lastRunAt ? '尚未採用' : '尚未查價'}</span>`;
  // Two lines: 我的售價 with the gap, then the market. A third line only when something needs a look (查價失敗、手動比價).
  const failed = stale(p, platform), miss = c.mine === null ? '' : missText(p, platform), last = c.manualDay ? `手動 ${esc(c.manualDay.slice(5))}` : `上次成功 ${esc(shortTime(p.freshness?.[platform === 'momo' ? 'momoAt' : 'feebeeAt']))}`;
  return `<div class="pcell"><span class="pcell-mine">${c.mine === null ? '<span class="muted">不比價</span>' : `<b>${moneyShort(c.mine)}</b>`} ${c.mine === null || c.gap === null ? '' : gapHtml(c)}</span><span class="pcell-market">${c.min === null ? '市場尚未採用' : `<span>中位 ${moneyShort(c.median)}</span> <span class="pcell-min">最低 ${moneyShort(c.min)}</span>`}</span>${failed ? `<span class="pcell-warn">查價失敗<span class="pcell-last"> · ${last}</span></span>` : miss ? `<span class="pcell-last muted">${esc(miss)}</span>` : c.manualDay ? `<span class="pcell-last muted">${last}</span>` : ''}</div>`;
}
function renderList() {
  const q = $('tr-search').value.trim().toLocaleLowerCase(), sort = $('tr-sort').value;
  // 測試商品只在「測試商品」篩選出現，不算進其他篩選和筆數（清單第 26 項）。
  const keep = {failed: p => PLATFORMS.some(k=>stale(p,k)), all: () => true, attention: p => needsAttention(p.platforms), pending: p => p.pendingCount > 0, inactive: p => !p.active, nophoto: p => p.cywebItemNo && !p.cyweb.photoId, test: () => true}[filter];
  const rows = products.filter(p => (filter === 'test') === p.isTest && (!q || `${p.name} ${p.model} ${p.cywebItemNo} ${packText(p)} ${Object.entries(p.attributes).flat().join(' ')}`.toLocaleLowerCase().includes(q)) && keep(p))
    .sort(sort === 'attention' ? byAttention : sort === 'name' ? (a, b) => a.name.localeCompare(b.name, 'zh-TW') : (a, b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0));
  if (!rows.length) {
    $('tr-list').innerHTML = `<div class="empty"><strong>${products.length ? '沒有符合條件的追蹤商品' : '尚無追蹤商品'}</strong><p>${products.length ? '換個搜尋詞或篩選條件。' : '在「查價」頁加入追蹤，或按右上角「新增追蹤商品」。'}</p></div>`;
    return;
  }
  const health = searchHealth(products);
  const pages=Math.ceil(rows.length/20);
  page=Math.min(page,pages);
  const start=(page-1)*20;
  const pendingLink = p => p.pendingCount ? `<a class="chip warning" href="#tracked/review/${esc(p.id)}">${p.pendingCount} 筆</a>` : '';
  $('tr-list').innerHTML = `${health ? `<div class="notice warning">${esc(health.day)} 查了 ${health.checked} 件，其中 ${health.missed} 件蝦皮、酷澎用完整品名都找不到。可能是飛比網站有狀況，價格先看上次找到的日期。</div>` : ''}<div class="table-wrap"><table class="data-table tracked-table"><thead><tr><th class="tracked-number">項次</th><th>商品</th>${PLATFORMS.map(p => `<th class="platform-cell">${tag(p)}</th>`).join('')}<th class="tracked-pending">待確認</th><th class="tracked-time">上次／下次查價</th><th class="tracked-delete" aria-label="操作"></th></tr></thead><tbody>${rows.slice(start,start+20).map((p, index) => {
    const spec = [p.cywebItemNo && esc(p.cywebItemNo), p.model && `型號 ${esc(p.model)}`, packText(p), Object.keys(p.attributes).length && attrText(p.attributes)].filter(Boolean).join(' · ');
    return `<tr class="clickable" data-id="${esc(p.id)}" tabindex="0">
    <td class="tracked-number">${start + index + 1}</td>
    <td class="tracked-name" title="${esc(p.name)}"><strong>${esc(p.name)}</strong><small>${spec}</small>${p.isTest ? '<span class="chip warning">測試</span>' : ''}${p.pendingCount ? `<span class="tracked-pending-phone">待確認 ${pendingLink(p)}</span>` : ''}</td>
    ${PLATFORMS.map(pl => `<td class="platform-cell">${platformCell(p, pl)}</td>`).join('')}
    <td class="tracked-pending">${pendingLink(p)}</td>
    <td class="tracked-time" title="上次 ${when(p.lastRunAt)}　下次 ${nextText(p, when)}"><span>${esc(shortTime(p.lastRunAt))}</span><span class="muted">${nextText(p, x => esc(shortTime(x)))}</span></td>
    <td class="tracked-delete"><button type="button" class="icon-btn danger" data-delete-tracked aria-label="刪除追蹤商品 ${esc(p.name)}" title="刪除">${trashIcon}</button></td></tr>`; }).join('')}</tbody></table></div>${pager(page, pages, `共 ${rows.length} 件`)}`;
}
$('tr-search').addEventListener('input', ()=>{page=1;renderList();});
$('tr-sort').addEventListener('change', renderList);
for (const b of document.querySelectorAll('[data-tr-filter]')) b.onclick = () => {
  page=1; filter = b.dataset.trFilter;
  document.querySelectorAll('[data-tr-filter]').forEach(x => x.classList.toggle('selected', x === b));
  renderList();
};
let deletingProduct;
const openFromRow = e => {
  const pager=e.target.closest('[data-page]');
  if(pager && e.type==='click'){page+=Number(pager.dataset.page);renderList();return;}
  if(e.target.closest('a')) { listScroll=scrollY; return; }
  const row = e.target.closest('tr[data-id]');
  if (!row) return;
  if (e.target.closest('[data-delete-tracked]')) {
    if (e.type!=='click') return;
    deletingProduct = products.find(p => p.id===row.dataset.id);
    $('tracked-delete-name').textContent = deletingProduct.name + ' · ' + deletingProduct.model;
    $('tracked-delete-error').hidden = true;
    $('tracked-delete-dialog').showModal();
    return;
  }
  listScroll=scrollY; location.hash = `#tracked/${row.dataset.id}`;
};
$('tracked-delete-form').addEventListener('submit',async e => {
  e.preventDefault();
  const submit = e.submitter;
  submit.disabled = true;
  $('tracked-delete-error').hidden = true;
  try {
    await api('DELETE',`/api/tracked/${encodeURIComponent(deletingProduct.id)}?revision=${deletingProduct.revision}`);
    $('tracked-delete-dialog').close();
    await Promise.all([loadList(),loadPending()]);
    toast('已移到垃圾桶，30 天內管理員可以救回');
  } catch (error) {
    showError('tracked-delete-error',error);
    if (error.status===409) await loadList();
  } finally { submit.disabled = false; }
});
$('tr-list').addEventListener('click', openFromRow);
$('tr-list').addEventListener('keydown', e => { if (e.key === 'Enter') openFromRow(e); });

// ---- routing: #tracked is the list, #tracked/<id> a product ----
function route() {
  const match = location.hash.match(/^#tracked\/(.+)$/);
  const review=location.hash.startsWith('#tracked/review/');
  $('tracked').classList.toggle('reviewing',review);
  $('review-pane').hidden=!review;
  if(review){showList();return;}
  if (match) openDetail(decodeURIComponent(match[1]));
  else if (location.hash === '#tracked') showList();
}
function showList() {
  detail = null;
  $('tracked-detail-view').hidden = true;
  $('tracked-list-view').hidden = false;
  loadList().then(()=>{if(location.hash==='#tracked')window.scrollTo(0,listScroll);});
}
window.addEventListener('hashchange', route);
route();

// ---- detail ----
async function openDetail(id) {
  try { detail = await api('GET', `/api/tracked/${id}`); }
  catch (error) { toast(error.message); location.hash = '#tracked'; return; }
  chartState = {};
  candTab = detail.candidates.some(c => c.group === 'pending') ? 'pending' : 'same';
  $('tracked-list-view').hidden = true;
  $('tracked-detail-view').hidden = false;
  renderDetail();
}
async function refreshDetail() { detail = await api('GET', `/api/tracked/${detail.product.id}`); renderDetail(); }

// Where 我的售價 came from (使用者 2026-12-13: 售價只在 CY Web 修改).
export function cywebState(p) {
  if (!p.cywebItemNo) return '';
  const read = p.cyweb.syncedAt ? `（${esc(shortTime(p.cyweb.syncedAt))} 讀取）` : '';
  if (p.cyweb.live === false) return `<small class="cyweb-state warn">暫時讀不到 CY Web，售價為上次讀到的${read}</small>`;
  if (p.cyweb.status === 'not_found') return '<small class="cyweb-state warn">CY Web 找不到這個品號</small>';
  if (p.cyweb.status === 'inactive') return `<small class="cyweb-state warn">CY Web 已停用這個品號${read}</small>`;
  return `<small class="cyweb-state">售價來自 CY Web${read}</small>`;
}

// 完整品名找不到、放寬再找時用的字（V1.14.0）。
function widened(p) {
  const words = [...new Set(PLATFORMS.map(k => p.search?.[k]?.words).filter(Boolean))];
  return words.length ? `<small class="muted run-status">完整品名找不到，改用「${words.map(esc).join('」「')}」再找；這樣找到的都先放待確認</small>` : '';
}

// CY Web 的封面照（看圖判斷的標準）。照片只在 CY Web 換，這裡只看。
function photoBox(p) {
  if (!p.cywebItemNo) return '';
  if (!p.cyweb.photoId) return '<div class="product-photo empty">還沒有<br>商品照</div>';
  return `<div class="product-photo"><img src="/api/tracked/${encodeURIComponent(p.id)}/photo?v=${encodeURIComponent(p.cyweb.photoId)}" alt="${esc(p.name)} 的商品照" width="132" height="132"></div>`;
}

function platformCard(platform) {
  const {product: p, platforms} = detail, c = platforms[platform];
  return `<div class="pcard" style="--c:${PLATFORM_COLOR[platform]}">
    <div class="pcard-head"><strong>${PLATFORM_LABEL[platform]}${platform === 'momo' ? '（MO店+）' : ''}</strong>${p.myUrls[platform] ? `<a href="${esc(p.myUrls[platform])}" target="_blank" rel="noopener noreferrer">我的商品頁</a>` : ''}</div>
    <div class="pcard-mine"><span>我的售價</span><b>${c.mine === null ? '不比價' : money(c.mine)}</b>${p.cywebItemNo ? '<small class="muted">來自 CY Web</small>' : ''}</div>
    <dl class="pcard-stats"><div><dt>同規格最低</dt><dd>${money0(c.min)}${manualTag(c)}</dd></div><div><dt>中位數</dt><dd>${money0(c.median)}${convertedTag(c)}</dd></div><div><dt>比中位數</dt><dd>${gapHtml(c, false)}</dd></div><div><dt>計入筆數</dt><dd>${c.count}</dd></div></dl>
    ${c.mine === null ? `<p class="hint">${p.cywebItemNo ? 'CY Web 網路價留空或填 0，不與此平台比價。' : '沒有 CY Web 品號，不比價。'}</p>` : missText(p, platform) ? `<p class="hint">${esc(missText(p, platform))}。先沿用上次的清單，連續三天沒找到才清掉。</p>` : ''}</div>`;
}

const manualStatus = m => ['shopee', 'momo', 'coupang'].includes(m.platform) ? (m.counted ? '<span class="chip success">計入</span>' : '<span class="chip">已過期，不計入</span>') : '<span class="chip">僅列出</span>';

function renderDetail() {
  const {product: p, candidates, manual, priceChanges, lastRun} = detail;
  const groupOf = g => candidates.filter(c => c.group === g);
  const keywords = [`共用：${esc(p.keyword)}`, p.momoKeyword && `momo：${esc(p.momoKeyword)}`, p.feebeeKeyword && `飛比：${esc(p.feebeeKeyword)}`].filter(Boolean).join('　');
  const shown = groupOf(candTab);
  $('tracked-detail-view').innerHTML = `
  <div class="detail-head"><div class="toolbar-group"><a class="back" href="#tracked">← 追蹤商品</a><h2>${esc(p.name)}</h2>${stateChip(p)}${p.isTest ? '<span class="chip warning">測試商品</span>' : ''}</div>
    <div class="toolbar-group"><button class="btn" id="tr-edit" type="button">編輯</button><button class="btn primary" id="tr-run" type="button">立即查價</button></div></div>
  <section class="panel product-info">${photoBox(p)}<div class="kv">
    <div><span>型號</span>${esc(p.model)}</div><div><span>規格屬性</span>${attrText(p.attributes)}</div><div><span>包裝</span>${packText(p)}</div><div><span>CY Web 品號</span>${esc(p.cywebItemNo) || '—'}${cywebState(p)}</div>
    <div class="wide2"><span>查詢關鍵字</span>${keywords}${widened(p)}</div>
    <div><span>上次查價</span>${when(p.lastRunAt)}${lastRun ? `<small class="muted run-status">momo：${esc(STATUS[lastRun.momoStatus] || lastRun.momoStatus)}；飛比：${esc(STATUS[lastRun.feebeeStatus] || lastRun.feebeeStatus)}</small>` : ''}</div>
    <div><span>下次查價</span>${nextText(p, when)}</div></div></section>
  <nav class="detail-jumps" aria-label="商品明細區段"><button class="btn small" type="button" data-jump="pcards">比價</button><a class="btn small" href="#tracked/review/${esc(p.id)}">待確認 ${groupOf('pending').length} 筆</a><button class="btn small" type="button" data-jump="chart-box">走勢</button><button class="btn small" type="button" data-jump="history-panel">紀錄</button></nav>
  <section class="pcards" id="pcards">${PLATFORMS.map(platformCard).join('')}</section>
  <section class="panel"><div class="panel-head"><h2>價格走勢</h2></div><div id="chart-box"></div></section>
  <section class="panel"><div class="panel-head"><h2>候選商品</h2><div class="segmented" role="group" aria-label="候選分類">${TABS.filter(([k]) => k !== 'waiting' || groupOf(k).length).map(([k, label]) => `<button type="button" data-tab="${k}" class="${candTab === k ? 'selected' : ''}">${label} ${groupOf(k).length}</button>`).join('')}</div></div>
    ${candTab==='pending' && shown.length ? clearPendingButton(p.id,p.name) : ''}
    ${shown.length ? candidateTable(shown, p.id) : '<p class="muted">這個分類目前沒有商品。</p>'}
    ${detail.ownListings?.length ? `<details class="own-listings"><summary>自家賣場 ${detail.ownListings.length} 筆不列入</summary><ul>${detail.ownListings.map(o => `<li>${tag(o.source)} ${esc(o.title)} <button class="btn small" type="button" data-own-restore="${esc(JSON.stringify({source:o.source, listingKey:o.listingKey}))}">不是自家賣場</button></li>`).join('')}</ul></details>` : ''}</section>
  <section class="panel"><div class="panel-head"><h2 title="蝦皮、momo、酷澎的手動比價，30 天內計入該平台比較">手動比價</h2><button class="btn" id="manual-add" type="button">新增手動比價</button></div>
    ${manual.length ? `<div class="table-wrap"><table class="data-table detail-table"><thead><tr><th>平台</th><th>賣家</th><th class="num">價格</th><th class="wide-only">查價日期</th><th class="wide-only">狀態</th><th class="wide-only">備註</th><th class="detail-act" aria-label="操作"></th></tr></thead><tbody>${manual.map(m => `<tr class="${m.counted || !['shopee', 'momo', 'coupang'].includes(m.platform) ? '' : 'muted-row'}">
      <td>${m.platform === 'other' ? '<span class="chip">其他</span>' : tag(m.platform)}</td><td>${m.url ? `<a href="${esc(m.url)}" target="_blank" rel="noopener noreferrer">${esc(m.seller) || '連結'}</a>` : esc(m.seller) || '—'}<div class="narrow-only">${esc(m.checkedAt)} ${manualStatus(m)}${m.note ? ` ${esc(m.note)}` : ''}</div></td>
      <td class="num">${moneyShort(m.price)}</td><td class="wide-only">${esc(m.checkedAt)}</td><td class="wide-only">${manualStatus(m)}</td><td class="wide-only">${esc(m.note) || '—'}</td>
      <td class="detail-act"><button class="icon-btn" type="button" data-manual-edit="${esc(m.id)}" aria-label="修改" title="修改">${editIcon}</button><button class="icon-btn danger" type="button" data-manual-del="${esc(m.id)}" aria-label="刪除" title="刪除">${trashIcon}</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">尚無手動比價。看到其他賣場的價格，可以手動記一筆。</p>'}</section>
  <section class="panel" id="history-panel"><div class="panel-head"><h2 title="來自 CY Web，售價請在 CY Web 商品頁修改">售價調整紀錄</h2></div>
    ${!p.cywebItemNo ? '<p class="muted">沒有 CY Web 品號，沒有售價紀錄。</p>' : priceChanges === null ? '<p class="muted">暫時讀不到 CY Web 的調價紀錄，請稍後再看。</p>'
      : priceChanges.length ? `<div class="table-wrap"><table class="data-table detail-table"><thead><tr><th>時間</th><th>平台</th><th class="wide-only">操作者</th><th class="num">改前</th><th class="num">改後</th></tr></thead><tbody>${priceChanges.map(c => `<tr><td>${when(c.at)}<div class="narrow-only">${esc(c.actorName) || '—'}</div></td><td>${tag(c.platform)}</td><td class="wide-only">${esc(c.actorName) || '—'}</td><td class="num">${c.oldPrice === null ? '不比價' : moneyShort(c.oldPrice)}</td><td class="num">${c.newPrice === null ? '不比價' : moneyShort(c.newPrice)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">CY Web 尚無這個品號的網路價調整紀錄。</p>'}</section>`;
  createChart($('chart-box'), detail.chart, detail.today, chartState);
}

bindJudging($('tracked-detail-view'), async () => { await refreshDetail(); await loadPending(); });
$('tracked-detail-view').addEventListener('click', async e => {
  const button = e.target.closest('button');
  if (!button || busy) return;
  try {
    if (button.dataset.jump) $(button.dataset.jump)?.scrollIntoView({block:'start'});
    else if (button.id === 'tr-edit') openEdit(detail.product);
    else if (button.id === 'tr-run') await runNow(button);
    else if (button.dataset.tab) { candTab = button.dataset.tab; renderDetail(); }
    else if (button.id === 'manual-add') openManual(null);
    else if (button.dataset.ownRestore) {
      const {source, listingKey} = JSON.parse(button.dataset.ownRestore);
      await api('DELETE', `/api/tracked/${encodeURIComponent(detail.product.id)}/judgments?source=${source}&listingKey=${encodeURIComponent(listingKey)}`);
      await refreshDetail();
      toast('已改回，下次查價會再列入');
    }
    else if (button.dataset.manualEdit) openManual(detail.manual.find(m => m.id === button.dataset.manualEdit));
    else if (button.dataset.manualDel) {
      deleting = detail.manual.find(m => m.id === button.dataset.manualDel);
      $('delete-description').textContent = `${PLATFORM_LABEL[deleting.platform]} · ${deleting.seller || '（未填賣家）'} · ${money(deleting.price)}（${deleting.checkedAt}）`;
      $('delete-dialog').showModal();
    }
  } catch (error) { toast(error.message); }
});
async function runNow(button) {
  busy = true; button.disabled = true; button.textContent = '查價中…';
  try {
    const r = await api('POST', `/api/tracked/${detail.product.id}/run`);
    await refreshDetail();
    await loadPending();
    toast(`查價完成。momo：${STATUS[r.momoStatus] || r.momoStatus}；飛比：${STATUS[r.feebeeStatus] || r.feebeeStatus}`);
  } finally { busy = false; if ($('tr-run')) { $('tr-run').disabled = false; $('tr-run').textContent = '立即查價'; } }
}

// ---- add / edit ----
function parseAttributes(text) {
  const attrs = {};
  for (const line of text.split(/\r?\n/).slice(0, 12)) {
    if (!line.trim()) continue;
    const at = line.indexOf('=');
    if (at < 1 || !line.slice(at + 1).trim()) throw new Error('規格屬性請使用「名稱=內容」，每行一項');
    attrs[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return sanitizeAttributes(attrs);
}
function openForm(p, prefill = {}) {
  editing = p; requestId = crypto.randomUUID();
  const f = $('tracked-form').elements;
  $('tracked-form').reset();
  $('tracked-error').hidden = true;
  $('tracked-title').textContent = p ? '編輯追蹤商品' : '新增追蹤商品';
  for (const platform of PLATFORMS) f[`url_${platform}`].value = p?.myUrls[platform] ?? '';
  $('tr-cyweb-state').innerHTML = p ? cywebState(p) : '';
  f.name.value = p?.name ?? prefill.name ?? '';
  f.model.value = p?.model ?? prefill.model ?? '';
  f.cywebItemNo.value = p?.cywebItemNo ?? prefill.cywebItemNo ?? '';
  if (prefill.cywebItem) showCywebItem(prefill.cywebItem);
  f.attributes.value = attrLines(p?.attributes ?? prefill.attributes);
  f.packageQuantity.value = p?.packageQuantity ?? prefill.quantity ?? '';
  f.packageUnit.value = p?.packageUnit ?? prefill.unit ?? '';
  f.keyword.value = p?.keyword ?? prefill.keyword ?? '';
  f.momoKeyword.value = p?.momoKeyword ?? '';
  f.feebeeKeyword.value = p?.feebeeKeyword ?? '';
  f.active.checked = p?.active ?? true;
  f.isTest.checked = p?.isTest ?? false;
  document.querySelector('#tracked-form .advanced').open = Boolean(p?.momoKeyword || p?.feebeeKeyword);
  $('tracked-dialog').showModal();
}
const openEdit = p => openForm(p);
export const openTrackedForm = prefill => openForm(null, prefill);   // used by 查價 → 加入追蹤
$('tr-add').onclick = () => openForm(null);
$('tracked-form').addEventListener('submit', async e => {
  e.preventDefault();
  $('tracked-error').hidden = true;
  const f = e.target.elements, submit=e.target.querySelector('[type=submit]');
  if (submit.disabled) return;
  submit.disabled=true;
  try {
    const body = {requestId, name: f.name.value, model: f.model.value, cywebItemNo: f.cywebItemNo.value, attributes: parseAttributes(f.attributes.value), packageQuantity: Number(f.packageQuantity.value), packageUnit: f.packageUnit.value,
      keyword: f.keyword.value, momoKeyword: f.momoKeyword.value, feebeeKeyword: f.feebeeKeyword.value, active: f.active.checked,
      ...(f.isTest.closest('[data-admin-only]').hidden ? {} : {isTest: f.isTest.checked}),
      myUrls: Object.fromEntries(PLATFORMS.map(p => [p, f[`url_${p}`].value]))};
    let created = null;
    if (editing) {
      await api('PUT', `/api/tracked/${editing.id}`, {...body, revision: editing.revision});
      if (detail?.product.id === editing.id) await refreshDetail(); else await loadList();
    }
    else { created = (await api('POST', '/api/tracked', body)).product; await loadList(); }
    $('tracked-dialog').close();
    // 清單第 15、16 項：沒開定期查價就說清楚不會自動查；新增後可以直接前往商品。
    const message = editing ? '已更新' : body.active ? '已新增追蹤商品，系統會自動安排查價時間' : '已新增追蹤商品，不會自動查價，需要時按立即查價';
    toast(message, created && location.hash !== `#tracked/${created.id}` ? {href: `#tracked/${encodeURIComponent(created.id)}`, label: '前往商品'} : null);
  } catch (error) {
    showError('tracked-error', error);
    if (error.status === 409 && detail) await refreshDetail().catch(() => {});
  } finally { submit.disabled=false; }
});

// ---- 從 CY Web 帶入（使用者 2026-12-13）----
// 型號 comes from CY Web 規格 (only the model; 規格屬性 stay manual), 包裝單位 from 單位; 包裝數量 is left for the person to confirm.
const cywebNotice = (text, warn = true) => { $('tr-cyweb-state').innerHTML = `<small class="cyweb-state${warn ? ' warn' : ''}">${text}</small>`; };
function showCywebItem(item) {
  cywebNotice(`CY Web：${esc(item.name)}${item.spec ? ` · ${esc(item.spec)}` : ''} · ${esc(item.unit)}${item.active ? '' : '（CY Web 已停用）'}<br>售價 ${PLATFORMS.map(p => `${esc(PLATFORM_LABEL[p])} ${item.prices[p] === null ? '不比價' : money(item.prices[p])}`).join('、')}。包裝數量請自行確認。`, !item.active);
}
function applyCywebItem(item) {
  const f = $('tracked-form').elements;
  f.name.value = item.name.slice(0, 200);
  if (item.spec) f.model.value = item.spec.slice(0, 80);
  if (item.unit) f.packageUnit.value = item.unit.slice(0, 20);
  showCywebItem(item);
}
const lookupCyweb = itemNo => api('GET', `/api/tracked/cyweb/${encodeURIComponent(itemNo)}`);
const cywebProblem = status => status === 'not_found' ? 'CY Web 找不到這個品號' : '暫時讀不到 CY Web，請稍後再試';
$('tr-cyweb-import').addEventListener('click', async () => {
  const button = $('tr-cyweb-import'), itemNo = $('tracked-form').elements.cywebItemNo.value.trim();
  if (!itemNo) { cywebNotice('請先填 CY Web 品號'); return; }
  button.disabled = true;
  try {
    const r = await lookupCyweb(itemNo);
    if (r.trackedId && r.trackedId !== editing?.id) cywebNotice(`這個品號已經在追蹤：<a href="#tracked/${encodeURIComponent(r.trackedId)}">${esc(r.trackedName)}</a>`);
    else if (r.status !== 'ok') cywebNotice(cywebProblem(r.status));
    else applyCywebItem(r.item);
  } catch (error) { cywebNotice(esc(error.message)); }
  finally { button.disabled = false; }
});
$('tr-cyweb-state').addEventListener('click', e => { if (e.target.closest('a')) $('tracked-dialog').close(); });

// CY Web 商品頁的「價格觀測室」opens /?cyweb=<品號>: an already tracked product opens its detail, otherwise the add form
// opens with the CY Web data filled in. The query is removed so a reload does not open it again.
async function openFromCyweb() {
  const itemNo = new URLSearchParams(location.search).get('cyweb');
  if (itemNo === null) return;
  try {
    // Read first: if the session ran out, ui.js signs in again with ?cyweb kept, and the sign-in comes back here.
    const r = await lookupCyweb(itemNo);
    history.replaceState(null, '', location.pathname + location.hash);
    if (r.trackedId) { location.hash = `#tracked/${encodeURIComponent(r.trackedId)}`; return; }
    if (location.hash !== '#tracked') location.hash = '#tracked';
    if (r.status === 'ok') openForm(null, {cywebItemNo: r.itemNo, name: r.item.name, model: r.item.spec, unit: r.item.unit, cywebItem: r.item});
    else { openForm(null, {cywebItemNo: r.itemNo}); cywebNotice(cywebProblem(r.status)); }
  } catch (error) { history.replaceState(null, '', location.pathname + location.hash); toast(error.message); }
}
openFromCyweb();

// ---- manual comparisons ----
function openManual(m) {
  manualEditing = m;
  const f = $('manual-form').elements;
  $('manual-form').reset();
  $('manual-error').hidden = true;
  $('manual-title').textContent = m ? '修改手動比價' : '新增手動比價';
  f.checkedAt.max = detail.today;
  f.platform.value = m?.platform ?? 'shopee';
  f.seller.value = m?.seller ?? '';
  f.price.value = m?.price ?? '';
  f.checkedAt.value = m?.checkedAt ?? detail.today;
  f.url.value = m?.url ?? '';
  f.note.value = m?.note ?? '';
  $('manual-dialog').showModal();
}
$('manual-form').addEventListener('submit', async e => {
  e.preventDefault();
  $('manual-error').hidden = true;
  const f = e.target.elements;
  const body = {platform: f.platform.value, seller: f.seller.value, price: f.price.value, checkedAt: f.checkedAt.value, url: f.url.value, note: f.note.value};
  const base = `/api/tracked/${detail.product.id}/manual`;
  try {
    if (manualEditing) await api('PUT', `${base}/${manualEditing.id}`, {...body, revision: manualEditing.revision});
    else await api('POST', base, body);
    await refreshDetail();
    $('manual-dialog').close();
    toast(manualEditing ? '已更新手動比價' : '已新增手動比價');
  } catch (error) { showError('manual-error', error); if (error.status === 409) await refreshDetail().catch(() => {}); }
});
$('confirm-delete').onclick = async () => {
  try {
    await api('DELETE', `/api/tracked/${detail.product.id}/manual/${deleting.id}?revision=${deleting.revision}`);
    $('delete-dialog').close();
    await refreshDetail();
    toast('已刪除手動比價');
  } catch (error) { $('delete-dialog').close(); toast(error.message); await refreshDetail().catch(() => {}); }
};

window.addEventListener('review-changed',()=>{if(location.hash.startsWith('#tracked/review/'))loadList();});

// ---- 自家賣場名單（使用者 2026-12-13）----
async function loadOwnStores() {
  const box = $('own-stores-list');
  try {
    const {stores} = await api('GET', '/api/own-stores');
    box.innerHTML = stores.length ? `<ul class="own-store-list">${stores.map(s => `<li>${tag(s.source)} ${esc(s.name)}${s.match === 'contains' ? '<span class="chip">名稱包含就算</span>' : ''} <button class="btn small" type="button" data-own-store="${esc(JSON.stringify({source: s.source, name: s.name}))}">移出</button></li>`).join('')}</ul>` : '<p class="muted">名單是空的。</p>';
  } catch (error) { box.innerHTML = `<div class="notice error">${esc(error.message)}</div>`; }
}
$('tr-own-stores').addEventListener('click', () => {
  $('own-stores-form').reset();
  $('own-stores-error').hidden = true;
  $('own-stores-dialog').showModal();
  loadOwnStores();
});
$('own-stores-list').addEventListener('click', async e => {
  const button = e.target.closest('[data-own-store]');
  if (!button) return;
  const {source, name} = JSON.parse(button.dataset.ownStore);
  button.disabled = true;
  try { await api('DELETE', `/api/own-stores?source=${source}&name=${encodeURIComponent(name)}`); await loadOwnStores(); toast('已移出名單，下次查價會再列入'); }
  catch (error) { showError('own-stores-error', error); button.disabled = false; }
});
$('own-stores-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target.elements;
  try {
    const r = await api('POST', '/api/own-stores', {source: f.source.value, name: f.name.value, match: f.contains.checked ? 'contains' : 'exact'});
    f.name.value = '';
    f.contains.checked = false;
    await loadOwnStores();
    await loadList();
    toast(r.removedCandidates ? `已加入，移除 ${r.removedCandidates} 筆候選` : '已加入名單');
  } catch (error) { showError('own-stores-error', error); }
});
