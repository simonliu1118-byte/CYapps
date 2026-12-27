// 資料庫 page (管理員 only, 待改清單第 11 項; V1.10.5 redesign, 使用者 2026-12-13): how big the database is and which tables hold what, the two retention
// periods, and the one-off tidy-up of 飛比 redirect links into product ids (the count is shown before it runs, §11.3).
import {$, api, esc, showError, toast} from './ui.js';

// 資料表分四組，用一般人看得懂的名稱（使用者 2026-12-13 核准的設計稿）。keep 是保留多久；s 是目前的保留期限設定。
// 之後新增、這裡沒列到的資料表會放進「其他」，顯示原本的名稱。
const GROUPS = [
  {title: '商品與查價', tables: [
    ['tracked_products', '追蹤商品', () => '刪除後在垃圾桶留 30 天'],
    ['tracked_runs', '查價次數', () => '跟著商品'],
    ['latest_candidates', '最近一輪搜到的商品', () => '只留最新一輪'],
    ['price_observations', '歷史價格', s => `逐筆留 ${s.priceDetailDays} 天，更舊的每天一筆`, true],
    ['group_summaries', '每輪的價格統計（V1.14.0 起不再新增）', () => '跟著商品'],
    ['search_cache', '查價暫存', () => '約 1 天']]},
  {title: '判斷與比價', tables: [
    ['listing_judgments', '人工判斷結果', () => '跟著商品'],
    ['listing_matches', 'GPT 看圖結果', () => '跟著商品'],
    ['match_jobs', '交給 GPT 的批次', () => '30 天'],
    ['match_job_items', '批次裡的賣場', () => '30 天'],
    ['own_stores', '自家賣場名單', () => '永久'],
    ['price_confirmations', '已確認的規格價', () => '跟著商品'],
    ['page_price_checks', '頁面核對價', () => '跟著商品'],
    ['manual_comparisons', '手動比價', () => '跟著商品'],
    ['listing_classifications', '商品分類', () => '永久（所有商品共用）']]},
  {title: '停用的 Grok 助手（V1.15.0 起不再新增，下一版刪除）', tables: [
    ['grok_tasks', '派給 Grok 的舊任務', () => '跟著商品'],
    ['grok_task_items', '舊任務裡的商品', () => '跟著商品'],
    ['grok_questions', 'Grok 回問的舊問題', () => '跟著商品']]},
  {title: '紀錄與設定', tables: [
    ['audit_log', '操作紀錄', s => `商品永久刪除後 ${s.auditYearsAfterPurge} 年`, true],
    ['upstream_state', '平台連線狀態', () => '永久'],
    ['app_settings', '系統設定', () => '永久'],
    ['service_credentials', 'GPT 連接授權（加密）', () => '到中斷連接為止']]}
];
let info = null;

const size = bytes => bytes == null ? '無法取得' : bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${(bytes / 1e6).toFixed(1)} MB`;
const count = n => n.toLocaleString();

async function loadDatabase() {
  $('db-body').innerHTML = '<p class="muted loading">載入中…</p>';
  try { info = await api('GET', '/api/admin/database'); render(); }
  catch (error) { $('db-body').innerHTML = `<div class="notice error">${esc(error.message)}</div>`; }
}

// The four groups plus 其他, each with its tables' rows (a table the database doesn't have is left out).
function groupedTables() {
  const rows = new Map(info.tables.map(t => [t.name, t.rows]));
  const known = new Set();
  const groups = GROUPS.map(g => ({title: g.title, tables: g.tables.filter(([name]) => rows.has(name)).map(([name, label, keep, setting]) => {
    known.add(name);
    return {label, keep: keep(info.settings), setting, rows: rows.get(name)};
  })}));
  const other = info.tables.filter(t => !known.has(t.name)).map(t => ({label: t.name, keep: '—', rows: t.rows}));
  if (other.length) groups.push({title: '其他', tables: other});
  return groups.filter(g => g.tables.length);
}

function usagePanel(total) {
  const known = info.sizeBytes != null;
  const ratio = known ? info.sizeBytes / info.warnBytes : 0;
  const state = !known ? '' : ratio > 1 ? '<span class="chip danger">已超過</span>' : ratio >= 0.8 ? '<span class="chip warning">接近上限</span>' : '<span class="chip success">正常</span>';
  const products = info.tables.find(t => t.name === 'tracked_products')?.rows ?? 0;
  return `<section class="panel"><div class="panel-head"><h2>用量</h2>${state}</div>
    <div class="db-stats">
      <div><span>目前大小</span><strong>${size(info.sizeBytes)}</strong></div>
      <div><span>資料總筆數</span><strong>${count(total)}</strong></div>
      <div><span>追蹤商品</span><strong>${count(products)} 件</strong><small>含垃圾桶裡的</small></div>
    </div>
    ${known ? `<div class="db-meter" role="meter" aria-label="資料庫大小" aria-valuemin="0" aria-valuemax="${info.warnBytes}" aria-valuenow="${info.sizeBytes}">
      <div class="db-meter-bar${ratio > 1 ? ' over' : ratio >= 0.8 ? ' near' : ''}" style="width:${Math.max(1, Math.min(100, ratio * 100)).toFixed(1)}%"></div></div>
      <div class="db-meter-scale"><span>0</span><span>1 GB 提醒線</span></div>` : ''}
    ${ratio > 1 ? '<div class="notice warning">資料庫已超過 1 GB，可以考慮縮短下面的保留期限。</div>' : ''}
    <p class="footnote">超過 1 GB 會在這裡提醒。每天凌晨 3 點到 5 點自動整理一次。</p></section>`;
}

const groupPanel = g => `<section class="panel db-group"><div class="panel-head"><h2>${esc(g.title)}</h2><span class="muted">${count(g.tables.reduce((n, t) => n + t.rows, 0))} 筆</span></div>
  <div class="table-wrap"><table class="data-table db-table"><thead><tr><th>資料</th><th class="num">筆數</th><th>保留</th></tr></thead><tbody>
    ${g.tables.map(t => `<tr${t.rows ? '' : ' class="muted-row"'}><td>${esc(t.label)}</td><td class="num">${count(t.rows)}</td><td>${t.setting ? `<span class="chip accent">${esc(t.keep)}</span>` : `<span class="muted">${esc(t.keep)}</span>`}</td></tr>`).join('')}
  </tbody></table></div></section>`;

function render() {
  const rules = info.settingRules;
  const groups = groupedTables();
  const total = info.tables.reduce((n, t) => n + t.rows, 0);
  $('db-body').innerHTML = `
    ${usagePanel(total)}
    <div class="db-groups">${groups.map(groupPanel).join('')}</div>
    <section class="panel"><div class="panel-head"><h2>保留期限</h2></div>
      <form id="db-settings" class="form-grid">
        ${Object.entries(rules).map(([key, r]) => `<label>${esc(r.label)}<input name="${key}" type="number" inputmode="numeric" min="${r.min}" max="${r.max}" step="1" value="${info.settings[key]}" required><small class="muted">${r.min} 到 ${r.max}，預設 ${r.default}</small></label>`).join('')}
        <p class="wide muted">商品還在（包括在垃圾桶裡）的操作紀錄、和商品無關的操作紀錄（登入、設定）都永久保留。</p>
        <div id="db-settings-error" class="form-error wide" role="alert" hidden></div>
        <div class="wide"><button class="btn primary" type="submit">儲存</button></div>
      </form></section>
    <section class="panel"><div class="panel-head"><h2>整理蝦皮、酷澎連結</h2>${info.rekey.links ? '' : '<span class="chip success">沒有需要整理的連結</span>'}</div>
      ${info.rekey.links
        ? `<p>舊的查價紀錄用很長的飛比轉址網址當商品代號。整理後改用蝦皮、酷澎的商品編號，資料庫會變小，判讀也不會因為轉址網址改變而失效。</p>
           <p>要整理 <strong>${count(info.rekey.links)}</strong> 個連結，共 <strong>${count(info.rekey.rows)}</strong> 筆紀錄。</p>
           <div id="db-rekey-error" class="form-error" role="alert" hidden></div>
           <button class="btn" id="db-rekey" type="button">整理這 ${count(info.rekey.links)} 個連結</button>`
        : '<p class="muted">舊的飛比轉址連結都已經改成蝦皮、酷澎的商品編號。</p>'}
    </section>`;
}

$('db-body').addEventListener('submit', async e => {
  if (e.target.id !== 'db-settings') return;
  e.preventDefault();
  const form = e.target, button = form.querySelector('button[type=submit]');
  button.disabled = true;
  try {
    const body = Object.fromEntries(Object.keys(info.settingRules).map(k => [k, Number(form.elements[k].value)]));
    await api('PUT', '/api/admin/settings', body);
    toast('已儲存保留期限');
    await loadDatabase();
  } catch (error) { showError('db-settings-error', error); }
  finally { button.disabled = false; }
});

$('db-body').addEventListener('click', async e => {
  const button = e.target.closest('#db-rekey');
  if (!button) return;
  if (!confirm(`確定整理 ${info.rekey.links} 個連結（${info.rekey.rows} 筆紀錄）？整理後不能改回原來的轉址網址。`)) return;
  button.disabled = true;
  try {
    const {rows} = await api('POST', '/api/admin/rekey', {expectedLinks: info.rekey.links});
    toast(`已整理 ${rows} 筆紀錄`);
    await loadDatabase();
  } catch (error) { showError('db-rekey-error', error); button.disabled = false; }
});

const route = () => { if (location.hash === '#database') loadDatabase(); };
window.addEventListener('hashchange', route);
route();
