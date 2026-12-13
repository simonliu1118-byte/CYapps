import {$, api, esc, setBadge, tag} from './ui.js';
import {PLATFORMS} from './compare.js';
import {displayTime} from './core.js';
import {candidateTable, bindJudging, candidateTasks, refreshCandidateTasks, sendable} from './candidates.js';

// 待確認頁（使用者 2026-12-13 核准的設計稿）：一張表，一列一件商品，分蝦皮／momo／酷澎筆數；手機是一件一張卡片。
// 排序照舊：這輪查價最久的在最前面。
const platformCount=n=>n?String(n):'<span class="muted">0</span>';
function pendingView(data) {
  if (!data.products.length) return '<div class="panel"><p class="muted">沒有待確認的商品</p></div>';
  const rows=data.products.map(p=>{
    const href=`#tracked/review/${esc(p.id)}`;
    return `<tr class="clickable" data-href="${href}">
      <td class="pending-name"><strong>${esc(p.name)}</strong><small>${p.model?`型號 ${esc(p.model)}`:'沒有型號'}</small></td>
      ${PLATFORMS.map(s=>`<td class="num pending-src"><span class="pending-src-label">${tag(s)}</span>${platformCount(p[s])}</td>`).join('')}
      <td class="num pending-total"><span class="chip warning">${p.count} 筆</span></td>
      <td class="pending-time" data-mobile-label="這輪查價">${p.oldest?esc(displayTime(p.oldest)):'—'}</td>
      <td class="pending-go"><a class="btn small primary" href="${href}">開始確認 ›</a></td></tr>`;
  }).join('');
  return `<section class="panel"><div class="panel-head"><h2>${data.products.length} 件商品，共 ${data.count} 筆要確認</h2></div>
    <div class="table-wrap"><table class="data-table pending-table"><thead><tr><th>商品</th>
      ${PLATFORMS.map(s=>`<th class="num">${tag(s)}</th>`).join('')}<th class="num">合計</th><th>這輪查價</th><th aria-label="確認"></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    <p class="footnote">查價最久的排在最前面。</p></section>`;
}
const list=$('pending-list'), pane=$('review-pane');
let currentProduct='', position=0, request=0;
export async function loadPending() {
  const show=location.hash==='#pending';
  try {
    const data=await api('GET','/api/pending?view='+(show?'groups':'count'));
    setBadge(data.count);
    if (show && location.hash==='#pending') list.innerHTML=pendingView(data);
  } catch(error) {
    if(show) list.innerHTML=`<p role="alert">${esc(error.message)} <button data-retry>重試</button></p>`;
  }
}
list.onclick=e=>{
  if(e.target.closest('[data-retry]'))return loadPending();
  const row=e.target.closest('tr[data-href]');
  if(row&&!e.target.closest('a,button'))location.hash=row.dataset.href;
};
async function loadReview() {
  const hash=location.hash, token=++request;
  if (!hash.startsWith('#tracked/review/')) return;
  const id=hash.slice('#tracked/review/'.length);
  if(currentProduct!==id){currentProduct=id;position=0;pane.textContent='載入中…';}
  try {
    const data=await api('GET','/api/tracked/'+encodeURIComponent(id));
    if(token!==request || location.hash!==hash)return;
    const rows=data.candidates.filter(c=>c.group==='pending'||c.grok?.status==='answered');
    const available=data.candidates.filter(sendable);
    position=Math.min(position,Math.max(0,rows.length-1));
    pane.innerHTML=`<a href="#tracked">‹ 追蹤商品</a><h2>${esc(data.product.name)}</h2><p>${esc(data.product.model)} · ${data.product.packageQuantity} ${esc(data.product.packageUnit)}</p>
      ${candidateTasks(id,data.product.name,available.length,false)}
      ${rows.length?`<div class="pager"><button data-step="-1" ${position===0?'disabled':''}>上一筆</button>第 ${position+1}／${rows.length} 筆<button data-step="1" ${position+1===rows.length?'disabled':''}>下一筆</button></div>${candidateTable([rows[position]],id)}`:'<p>本商品已完成複審。</p>'}
      <a href="#tracked/${esc(id)}">查看商品詳情與全部候選 ›</a>`;
    const approve=pane.querySelector('[data-candidate-action="approve"]');
    if(approve)approve.textContent='採用並看下一筆';
    refreshCandidateTasks(pane);
  } catch(error) {
    if(token===request)pane.innerHTML=`<a href="#tracked">‹ 追蹤商品</a><p role="alert">${esc(error.message)} <button data-retry>重試</button></p>`;
  }
}
pane.addEventListener('click',e=>{
  const step=e.target.closest('[data-step]');
  if(step){position+=Number(step.dataset.step);loadReview();}
  if(e.target.closest('[data-retry]'))loadReview();
});
bindJudging(pane,async()=>{await loadReview();await loadPending();window.dispatchEvent(new Event('review-changed'));});
function route(){if(location.hash==='#pending')loadPending();loadReview();}
window.addEventListener('hashchange',route);
route();
