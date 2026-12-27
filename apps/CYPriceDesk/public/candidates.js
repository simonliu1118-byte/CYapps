import {money} from './core.js';
import {$, api, esc, showError, tag, toast} from './ui.js';
import {PLATFORM_LABEL, PAGE_CHECK_DAYS, dayOf} from './compare.js';

const verdicts = {same:'同規格', other_package:'其他包裝', not_same:'不是同一商品', own:'自家賣場'};
const judgmentPath = id => `/api/tracked/${encodeURIComponent(id)}/judgments`;
const candidatePath = (product, source, key) => `/api/tracked/${encodeURIComponent(product)}/candidates/${source}/${encodeURIComponent(key)}`;
const priceText = price => price == null ? '—' : money(price);
const variantPath = product => `/api/tracked/${encodeURIComponent(product)}/variant-prices`;
// 清單第 19 項：比同規格中位數低三成以上的價格不算進最低價，人可以確認它是真的。
// 換算（使用者 2026-12-13）：其他包裝寫出原規格與換算後的價格，例如「2 盒×200 片 $180 → 每盒 $90」。
const conversionCell = c => c.conversion ? `<small class="conversion" title="同規格不到 3 筆時，這個換算價會算進中位數">${esc(c.conversion.label)}</small>` : '';
const pageCheckPath = product => `/api/tracked/${encodeURIComponent(product)}/page-checks`;
// 頁面核對價（使用者 2026-12-14）：人在商品頁看到的現價，30 天內取代查價結果（飛比）的價格；頁面上沒有這個選項的不計入。
const shownPrice = c => !c.pageCheck?.counted ? priceText(c.price) : c.pageCheck.available ? money(c.pageCheck.price) : '—';
function pageCheckCell(c) {
  const p = c.pageCheck;
  if (!p) return '';
  if (!p.counted) return `<small class="muted">頁面核對 ${esc(p.checkedOn)} 已超過 ${PAGE_CHECK_DAYS} 天，改用查價結果</small>`;
  const note = p.note ? ` · ${esc(p.note)}` : '';
  return p.available
    ? `<small><span class="chip" title="人在商品頁看到的價格，比查價結果準">頁面價</span> ${esc(p.checkedOn)} 核對 · 查價結果 ${priceText(c.price)}${note}</small>`
    : `<small><span class="chip warning">頁面已沒有這個選項</span> ${esc(p.checkedOn)} 核對，不計入 · 查價結果 ${priceText(c.price)}${note}</small>`;
}
export const priceCell = c => shownPrice(c) + pageCheckCell(c) + conversionCell(c) + (c.variantPrice
  ? `<small><span class="chip warning" title="比同規格中位數低三成以上，多半是多規格商品的最低選項價，不算進最低價">可能是規格價</span></small><button type="button" class="btn small" data-candidate-action="confirm-price">確認價格是真的</button>`
  : c.priceConfirmed ? '<small><span class="chip">已確認價格</span></small>' : '');

// 賣場的圖直接向對方網站讀，不存、不經過本站，也不告訴對方是從哪裡看的；讀不到就寫出來，不留破圖。
const shopImage = (c, size) => /^https:\/\//.test(c.image ?? '')
  ? `<img src="${esc(c.image)}" alt="賣場圖片" width="${size}" height="${size}" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : '<span>沒有圖片</span>';
document.addEventListener('error', e => {
  const box = e.target instanceof HTMLImageElement && e.target.closest('.shop-thumb, .photo-pair figure > div');
  if (box) box.innerHTML = '<span>圖片讀不到</span>';
}, true);
export const photoUrl = (id, photoId) => `/api/tracked/${encodeURIComponent(id)}/photo?v=${encodeURIComponent(photoId)}`;
/** 我們的商品照和賣場的圖並排（V1.19.0）；手機也是左右兩張，各佔一半。 */
export const photoPair = (product, c) => `<div class="photo-pair">
  <figure><div>${product.photoId ? `<img src="${photoUrl(product.id, product.photoId)}" alt="我們的商品照" width="240" height="240" loading="lazy">` : '<span>還沒有商品照</span>'}</div><figcaption>我們的</figcaption></figure>
  <figure><div>${shopImage(c, 240)}</div><figcaption>${esc(PLATFORM_LABEL[c.source] || c.source)}${c.seller ? ` · ${esc(c.seller)}` : ''}</figcaption></figure></div>`;

const button = (action, label) => `<button type="button" class="btn small" data-candidate-action="${action}">${label}</button>`;
export function candidateActions(c) {
  let options;
  if (c.group==='excluded') {
    options = button('restore','恢復');
  } else {
    const manual = Object.entries(verdicts)
      .filter(([v]) => !(v==='same' && c.group==='same') && !(v==='other_package' && c.group==='other'))
      .map(([value,label]) => button(value,label)).join('');
    const edit = c.group==='other' ? button('other_package','修改盒數與片數') : '';
    const page = ['same','other','pending','waiting'].includes(c.group)
      ? button('page-check', c.pageCheck ? '修改頁面價' : '記錄頁面價') + (c.pageCheck ? button('clear-page-check','取消頁面價') : '') : '';
    options = edit+page+manual+(c.priceConfirmed ? button('unconfirm-price','取消價格確認') : '');
  }
  // 不相關的候選也能改判（清單第 13 項）：選單直接寫「改判」，讓人知道可以拉回來。
  const menuLabel = c.group==='unrelated' ? '改判' : '操作';
  return `<div class="candidate-actions"><details class="candidate-menu">
    <summary class="btn small">${menuLabel}</summary><div class="candidate-menu-items">${options+button('delete','刪除')}</div></details></div>`;
}
// pictures：每列前面放賣場小圖；複審窗格上面已經有並排的大圖，不再重複。
export const candidateTable = (rows, productId, pictures = true) => `<div class="table-wrap"><table class="data-table wide candidate-table"><thead><tr>
  <th>候選商品</th><th class="num">價格</th><th>操作</th></tr></thead>
  <tbody>${rows.map(c => `<tr data-candidate="${esc(JSON.stringify(c))}" data-product="${esc(productId)}" class="${c.group==='excluded' ? 'muted-row' : ''}">
    <td class="candidate-title">${pictures ? `<div class="shop-thumb">${shopImage(c, 64)}</div>` : ''}<div class="candidate-merchant">${tag(c.source)}${c.seller ? `<small>${esc(c.seller)}</small>` : ''}</div>
      <a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">${esc(c.title)}</a>
      ${c.parsed.reason ? `<small class="candidate-reason">${esc(c.parsed.reason)}</small>` : ''}</td>
    <td class="num candidate-price">${priceCell(c)}</td>
    <td class="candidate-operation">${candidateActions(c)}</td></tr>`).join('')}</tbody></table></div>`;

export const clearPendingButton = (id, name) => `<div class="candidate-tools" data-product="${esc(id)}" data-product-name="${esc(name)}">
  <button class="btn quiet clear-pending" type="button" data-clear-pending>清除全部待確認</button></div>`;

let pending;
const packForm = $('package-form');
function openJudgment(context) {
  pending = context;
  const parsed = context.c.parsed, f = packForm.elements;
  packForm.reset();
  f.quantity.value = parsed?.quantity ?? '';
  f.unit.value = parsed?.unit ?? '';
  f.boxCount.value = parsed?.boxCount ?? '';
  f.contentQuantity.value = parsed?.contentQuantity ?? '';
  $('package-error').hidden = true;
  $('package-dialog').showModal();
}
packForm.addEventListener('submit', async e => {
  e.preventDefault();
  const {product, c, onDone} = pending, f = packForm.elements;
  const count = input => input.value === '' ? null : Number(input.value);
  try {
    await api('PUT', judgmentPath(product), {source:c.source, listingKey:c.listingKey, runId:c.runId, verdict:'other_package',
      packageQuantity:Number(f.quantity.value), packageUnit:f.unit.value, boxCount:count(f.boxCount), contentQuantity:count(f.contentQuantity)});
    $('package-dialog').close();
    await onDone();
    toast('已記錄判斷');
  } catch (error) { showError('package-error', error); }
});

const pageForm = $('page-check-form');
const syncPageForm = () => {
  const gone = pageForm.elements.gone.checked;
  $('page-check-price').hidden = gone;
  pageForm.elements.price.required = !gone;
};
pageForm.elements.gone.addEventListener('change', syncPageForm);
function openPageCheck(context) {
  pending = context;
  const {c} = context, f = pageForm.elements, p = c.pageCheck, today = dayOf(new Date().toISOString());
  pageForm.reset();
  $('page-check-summary').textContent = [PLATFORM_LABEL[c.source], c.seller, c.title, '查價結果 ' + priceText(c.price)].filter(Boolean).join(' · ');
  f.gone.checked = p ? !p.available : false;
  f.price.value = p?.price ?? '';
  f.checkedOn.max = today;
  f.checkedOn.value = p?.checkedOn ?? today;
  f.note.value = p?.note ?? '';
  syncPageForm();
  $('page-check-error').hidden = true;
  $('page-check-dialog').showModal();
}
pageForm.addEventListener('submit', async e => {
  e.preventDefault();
  const {c, product, onDone} = pending, f = pageForm.elements;
  const body = {source:c.source, listingKey:c.listingKey, runId:c.runId, available:!f.gone.checked,
    price:f.gone.checked ? null : Number(f.price.value), checkedOn:f.checkedOn.value, note:f.note.value};
  try {
    await api('PUT', pageCheckPath(product), body);
    $('page-check-dialog').close();
    await onDone();
    toast(body.available ? '已記錄頁面價，30 天內用這個價格比價' : '已標示頁面上沒有這個選項，30 天內不計入');
  } catch (error) { showError('page-check-error', error); }
});

const actionForm = $('candidate-action-form');
function openCandidateAction(context, action) {
  pending = {...context, action};
  const {c} = context;
  actionForm.reset();
  const clear = action==='clear-pending';
  $('candidate-action-title').textContent = clear ? '清除全部待確認？' : '刪除這筆候選？';
  $('candidate-action-summary').textContent = clear
    ? `${context.name} · 移除目前 ${context.items.length} 筆待確認候選，既有價格紀錄將保留。只清這一輪，下次查價如果再找到會再出現。`
    : [PLATFORM_LABEL[c.source],c.title,priceText(c.price)].join(' · ') + '。只刪除這一輪的結果，下次查價如果再找到會再出現。';   // 清單第 21 項
  const submit = $('candidate-action-submit');
  submit.textContent = clear ? '確認清除' : '刪除';
  submit.className = 'btn danger';
  $('candidate-action-error').hidden = true;
  $('candidate-action-dialog').showModal();
}
actionForm.addEventListener('submit', async e => {
  e.preventDefault();
  const {c, product, onDone, action, items} = pending;
  const submit = e.submitter;
  submit.disabled = true;
  try {
    if (action==='clear-pending') await api('DELETE',`/api/tracked/${encodeURIComponent(product)}/candidates?group=pending`,{items});
    else await api('DELETE', candidatePath(product, c.source, c.listingKey), {runId:c.runId});
    $('candidate-action-dialog').close();
    await onDone();
    toast(action==='clear-pending' ? `已清除 ${items.length} 筆待確認候選` : '已刪除候選');
  } catch (error) { showError('candidate-action-error',error); }
  finally { submit.disabled = false; }
});

export function bindJudging(root, onDone) {
  root.addEventListener('click', async e => {
    const b = e.target.closest('button[data-candidate-action], button[data-clear-pending]');
    if (!b) return;
    b.disabled = true;
    try {
      if (b.hasAttribute('data-clear-pending')) {
        const box = b.closest('[data-product-name]');
        const items = [...box.closest('.panel').querySelectorAll('tr[data-candidate]')].map(row => {
          const {source,listingKey,runId} = JSON.parse(row.dataset.candidate);
          return {source,listingKey,runId};
        });
        return openCandidateAction({product:box.dataset.product,name:box.dataset.productName,items,onDone},'clear-pending');
      }
      const row = b.closest('[data-candidate]'), c = JSON.parse(row.dataset.candidate), product = row.dataset.product;
      const context = {c, product, onDone};
      const action = b.dataset.candidateAction;
      const menu = b.closest('.candidate-menu');
      if (menu) menu.open = false;
      if (action === 'match-right') {   // 看圖算對了：把同一個結果記成人的判斷，之後不再重看
        const {quantity, unit, boxCount, contentQuantity} = c.parsed, at = {source:c.source, listingKey:c.listingKey, runId:c.runId};
        await api('PUT', judgmentPath(product), c.group === 'same' ? {...at, verdict:'same'}
          : {...at, verdict:'other_package', packageQuantity:quantity, packageUnit:unit, boxCount, contentQuantity});
        await onDone();
        return toast('已記錄，這筆照這樣計入');
      }
      if (action === 'delete') return openCandidateAction(context, action);
      if (action === 'other_package') return openJudgment(context);
      if (action === 'page-check') return openPageCheck(context);
      if (action === 'confirm-price') await api('PUT', variantPath(product), {source:c.source, listingKey:c.listingKey, runId:c.runId});
      else if (action === 'unconfirm-price') await api('DELETE', variantPath(product) + `?source=${c.source}&listingKey=${encodeURIComponent(c.listingKey)}`);
      else if (action === 'clear-page-check') await api('DELETE', pageCheckPath(product) + `?source=${c.source}&listingKey=${encodeURIComponent(c.listingKey)}`);
      else if (action === 'restore') await api('DELETE', judgmentPath(product) + `?source=${c.source}&listingKey=${encodeURIComponent(c.listingKey)}&runId=${encodeURIComponent(c.runId)}`);
      else await api('PUT', judgmentPath(product), {source:c.source, listingKey:c.listingKey, runId:c.runId, verdict:action});
      await onDone();
      toast(action === 'own' ? '已標成自家賣場，不列入候選也不比價' : action === 'restore' ? '已恢復' : action === 'confirm-price' ? '已確認價格，這筆會算進最低價' : action === 'unconfirm-price' ? '已取消價格確認' : action === 'clear-page-check' ? '已取消頁面價，改用查價結果' : '已記錄判斷');
    } catch (error) {
      toast(error.message);
    } finally { b.disabled = false; }
  });
}
