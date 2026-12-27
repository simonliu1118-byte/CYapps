import {$, api, esc, pager, setBadge, tag} from './ui.js';
import {PLATFORMS} from './compare.js';
import {displayTime} from './core.js';
import {bindJudging, candidateActions, candidateTable, photoPair, priceCell} from './candidates.js';

// 待確認頁（使用者 2026-12-13 核准的設計稿）：一張表，一列一件商品，分蝦皮／momo／酷澎筆數；手機是同一張表，欄位精簡。
// 排序照舊：這輪查價最久的在最前面。
const platformCount=n=>n?String(n):'<span class="muted">0</span>';
function pendingView(data) {
  if (!data.products.length) return '<div class="panel"><p class="muted">沒有待確認的商品</p></div>';
  const rows=data.products.map(p=>{
    const href=`#tracked/review/${esc(p.id)}`;
    return `<tr class="clickable" data-href="${href}">
      <td class="pending-name"><strong>${esc(p.name)}</strong><small>${p.model?`型號 ${esc(p.model)}`:'沒有型號'}</small></td>
      ${PLATFORMS.map(s=>`<td class="num pending-src">${platformCount(p[s])}</td>`).join('')}
      <td class="num pending-total"><span class="chip warning">${p.count} 筆</span></td>
      <td class="pending-time">${p.oldest?esc(displayTime(p.oldest)):'—'}</td>
      <td class="pending-go"><a class="btn small primary" href="${href}" aria-label="確認 ${esc(p.name)}">確認</a></td></tr>`;
  }).join('');
  return `<section><div class="panel-head"><h2>${data.products.length} 件商品，共 ${data.count} 筆要確認</h2></div>
    <div class="table-wrap"><table class="data-table pending-table"><thead><tr><th>商品</th>
      ${PLATFORMS.map(s=>`<th class="num">${tag(s)}</th>`).join('')}<th class="num pending-total">合計</th><th class="pending-time">這輪查價</th><th aria-label="確認"></th></tr></thead>
      <tbody>${rows}</tbody></table></div></section>`;
}
// 看圖算進來的（V1.19.0）：GPT 有把握是同一件、已經計入比價的，兩張圖並排給人核對。沒有這種資料時整個切換列不出現。
let view='pending';
const viewSwitch=(count,matched)=>matched||view==='matched'?`<div class="segmented" role="group" aria-label="待確認分類">
  <button type="button" data-view="pending" class="${view==='pending'?'selected':''}">待確認${count===null?'':` ${count}`}</button>
  <button type="button" data-view="matched" class="${view==='matched'?'selected':''}">看圖算進來的 ${matched}</button></div>`:'';
const packText=(quantity,unit)=>`${quantity} ${esc(unit)}`;
function matchedView(data) {
  if (!data.listings.length) return '<div class="panel"><p class="muted">看圖算進來的都核對過了</p></div>';
  return `<section><div class="panel-head"><h2>${data.count} 筆已經計入比價，等你核對${data.count>data.listings.length?`（先看最近 ${data.listings.length} 筆）`:''}</h2></div>
    <div class="match-cards">${data.listings.map(c=>`<article class="panel match-card" data-candidate="${esc(JSON.stringify(c))}" data-product="${esc(c.product.id)}">
      <h3><a href="#tracked/${esc(c.product.id)}">${esc(c.product.name)}</a> <small class="muted">${packText(c.product.packageQuantity,c.product.packageUnit)}</small></h3>
      ${photoPair(c.product,c)}
      <a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">${esc(c.title)}</a>
      <p>${tag(c.source)} <strong>${priceCell(c)}</strong> <span class="chip ${c.group==='same'?'success':''}">${c.group==='same'?'同規格':`其他包裝：${packText(c.parsed.quantity,c.parsed.unit)}`}</span></p>
      ${c.matchReason?`<small class="muted">GPT：${esc(c.matchReason)}</small>`:''}
      <div class="match-card-actions"><button type="button" class="btn primary" data-candidate-action="match-right">正確</button><button type="button" class="btn" data-candidate-action="not_same">不是同一件</button>${candidateActions(c)}</div></article>`).join('')}</div></section>`;
}
const list=$('pending-list'), pane=$('review-pane');
let currentProduct='', position=0, request=0;
export async function loadPending() {
  const show=location.hash==='#pending';
  try {
    if (show && view==='matched') {
      const data=await api('GET','/api/pending?view=matched');
      if (location.hash==='#pending' && view==='matched') list.innerHTML=viewSwitch(null,data.count)+matchedView(data);
      return;
    }
    const data=await api('GET','/api/pending?view='+(show?'groups':'count'));
    setBadge(data.count);
    if (show && location.hash==='#pending' && view==='pending') list.innerHTML=viewSwitch(data.count,data.matched)+pendingView(data);
  } catch(error) {
    if(show) list.innerHTML=`<p role="alert">${esc(error.message)} <button data-retry>重試</button></p>`;
  }
}
list.onclick=e=>{
  if(e.target.closest('[data-retry]'))return loadPending();
  const choice=e.target.closest('[data-view]');
  if(choice){view=choice.dataset.view;return loadPending();}
  const row=e.target.closest('tr[data-href]');
  if(row&&!e.target.closest('a,button'))location.hash=row.dataset.href;
};
bindJudging(list,loadPending);
async function loadReview() {
  const hash=location.hash, token=++request;
  if (!hash.startsWith('#tracked/review/')) return;
  const id=hash.slice('#tracked/review/'.length);
  if(currentProduct!==id){currentProduct=id;position=0;pane.textContent='載入中…';}
  try {
    const data=await api('GET','/api/tracked/'+encodeURIComponent(id));
    if(token!==request || location.hash!==hash)return;
    const rows=data.candidates.filter(c=>c.group==='pending');
    position=Math.min(position,Math.max(0,rows.length-1));
    pane.innerHTML=`<a href="#tracked">‹ 追蹤商品</a><h2>${esc(data.product.name)}</h2><p>${esc(data.product.model)} · ${data.product.packageQuantity} ${esc(data.product.packageUnit)}</p>
      ${rows.length?`${pager(position+1,rows.length,`共 ${rows.length} 筆`,'data-step')}${photoPair({id,photoId:data.product.cyweb.photoId},rows[position])}${candidateTable([rows[position]],id,false)}`:'<p>本商品已完成複審。</p>'}
      <a href="#tracked/${esc(id)}">查看商品詳情與全部候選 ›</a>`;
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
