import {$, api, esc, setBadge} from './ui.js';
import {displayTime} from './core.js';
import {candidateTable, bindJudging, candidateTasks, refreshCandidateTasks} from './candidates.js';

const list=$('pending-list'), pane=$('review-pane');
let currentProduct='', position=0, request=0;
export async function loadPending() {
  const show=location.hash==='#pending';
  try {
    const data=await api('GET','/api/pending?view='+(show?'groups':'count'));
    setBadge(data.count);
    if (show && location.hash==='#pending') list.innerHTML=data.products.map(p=>
      `<a class="panel pending-link" href="#tracked/review/${esc(p.id)}"><strong>${esc(p.name)}</strong> ${esc(p.model)}
      <span>待確認 ${p.count} 筆 ›</span><small>最早查價 ${p.oldest?esc(displayTime(p.oldest)):'—'}</small></a>`).join('') || '<p>沒有待確認的商品</p>';
  } catch(error) {
    if(show) list.innerHTML=`<p role="alert">${esc(error.message)} <button data-retry>重試</button></p>`;
  }
}
list.onclick=e=>{if(e.target.closest('[data-retry]'))loadPending();};
async function loadReview() {
  const hash=location.hash, token=++request;
  if (!hash.startsWith('#tracked/review/')) return;
  const id=hash.slice('#tracked/review/'.length);
  if(currentProduct!==id){currentProduct=id;position=0;pane.textContent='載入中…';}
  try {
    const data=await api('GET','/api/tracked/'+encodeURIComponent(id));
    if(token!==request || location.hash!==hash)return;
    const rows=data.candidates.filter(c=>c.group==='pending'||c.grok?.status==='answered');
    const available=data.candidates.filter(c=>['momo','coupang'].includes(c.source)&&['pending','other'].includes(c.group));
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
