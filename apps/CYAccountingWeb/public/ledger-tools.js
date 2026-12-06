/* CYAccountingWeb ledger tools functional module. */

let cyLedgerGroupByAccount = false;
let cyLedgerDateDescending = false;
let cyLedgerSearch = '';
let cyLedgerOpeningData = null;
let cyLedgerRequestId = 0;
let cyLedgerRenderedMonth = '';
const cyLedgerPeriodSearch = { criteria: null, pages: [], page: 0, requestId: 0, busy: false, active: false };
let cyLedgerSavedTarget = null;
window.cyLedgerBalanceBreakdowns = new Map();
window.cyaccRefreshLedgerView = loadLedgerOpeningAndRender;
window.cyaccRenderLedgerMessage = renderLedgerMessage;
window.cySyncLedgerPresentation = syncLedgerPresentation;
window.cyaccRevealSavedTransaction = revealSavedTransaction;
window.cyaccOpenTransactionMarker = openTransactionMarkerPicker;
window.cyCloseTransactionMarkerPicker = closeTransactionMarkerPicker;

let cyLedgerToolsStarted = false;

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startLedgerTools, { once: true });
} else {
  startLedgerTools();
}
window.addEventListener('load', startLedgerTools, { once: true });

function startLedgerTools() {
  if (cyLedgerToolsStarted) return;
  if (!document.querySelector('.ledger-card') || !document.querySelector('#monthFilter')) return;
  cyLedgerToolsStarted = true;
  setupLedgerToolbar();
  setupLedgerPeriodSearch();
  setupPendingConfirmationDialog();
  bindLedgerToolbar();
  window.addEventListener('cyacc:entry-submitted', () => {
    cyLedgerSavedTarget = null;
    if (cyLedgerPeriodSearch.active || cyLedgerPeriodSearch.busy) clearLedgerPeriodSearch();
  });
}

function setupLedgerToolbar() {
  const card = document.querySelector('.ledger-card');
  const title = card?.querySelector('.ledger-title');
  const titleMain = title?.firstElementChild;
  const monthPicker = title?.querySelector('.month-picker');
  const summary = document.querySelector('#monthSummary');
  if (!card || !title || !titleMain || !monthPicker || !summary || document.querySelector('#ledgerToolbar')) return;

  const context = document.createElement('div');
  context.className = 'cy-ledger-context';
  context.innerHTML = `
    <div class="ledger-month-tools">
      <button id="ledgerBalanceButton" class="secondary compact cy-ledger-balance-button" type="button">餘額</button>
      <button id="ledgerPrevMonth" class="secondary compact" type="button" title="上一個月"><span class="ledger-month-arrow-text">‹</span><svg class="ledger-month-arrow-icon" viewBox="0 0 14 14" aria-hidden="true"><path d="M9 3 5 7l4 4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <div id="ledgerMonthSlot"><span id="ledgerMonthDisplay" class="cy-mobile-month-display" aria-hidden="true"></span></div>
      <button id="ledgerNextMonth" class="secondary compact" type="button" title="下一個月"><span class="ledger-month-arrow-text">›</span><svg class="ledger-month-arrow-icon" viewBox="0 0 14 14" aria-hidden="true"><path d="m5 3 4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <button id="ledgerQuickLockButton" class="secondary compact cy-ledger-quick-lock" type="button" aria-label="快速鎖帳" aria-pressed="false" title="快速鎖帳">
        <svg class="cy-ledger-lock-icon cy-ledger-lock-icon-open" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10V7a5 5 0 0 1 9.7-1.7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><rect x="5" y="10" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2"/></svg>
        <svg class="cy-ledger-lock-icon cy-ledger-lock-icon-closed" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10V7a5 5 0 0 1 10 0v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><rect x="5" y="10" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2"/></svg>
      </button>
      <button id="ledgerMoreButton" class="secondary compact cy-ledger-more-button" type="button" aria-haspopup="true" aria-expanded="false">更多</button>
      <span id="ledgerDisplayMonth" class="ledger-display-month"></span>
      <span id="ledgerMonthLoading" class="ledger-month-loading" hidden role="status" aria-live="polite">載入中…</span>
    </div>`;
  titleMain.insertBefore(context, summary);
  context.querySelector('#ledgerMonthSlot')?.prepend(monthPicker);

  const summaryBar = document.createElement('div');
  summaryBar.className = 'cy-ledger-summary-bar';
  summaryBar.append(summary);

  const summaryActions = document.createElement('div');
  summaryActions.className = 'cy-summary-actions';
  summaryActions.innerHTML = `
    <button id="ledgerOpeningBalanceButton" class="secondary compact ledger-tool-button emphasis" type="button">期初餘額</button>
    <button id="ledgerLockSettingsButton" class="secondary compact" type="button" title="開啟月份鎖帳設定">鎖定月份</button>`;
  summaryBar.append(summaryActions);
  context.insertAdjacentElement('afterend', summaryBar);

  const toolbar = document.createElement('div');
  toolbar.id = 'ledgerToolbar';
  toolbar.className = 'ledger-toolbar';
  toolbar.innerHTML = `
    <form id="ledgerSearchForm" class="ledger-search" role="search">
      <span class="ledger-search-icon" aria-hidden="true">⌕</span>
      <input id="ledgerSummarySearch" type="search" maxlength="100" placeholder="搜尋摘要" autocomplete="off" inputmode="search" enterkeyhint="search">
      <button class="secondary compact ledger-search-submit" type="submit">搜尋</button>
      <button id="ledgerPeriodSearchButton" class="secondary compact" type="button">全帳簿搜尋</button>
      <button id="ledgerPendingSearchButton" class="secondary compact" type="button">搜尋待確認</button>
      <button id="ledgerSearchClear" class="secondary compact" type="button" aria-label="清除搜尋"><span class="ledger-search-clear-desktop">清除</span><span class="ledger-search-clear-mobile" aria-hidden="true">×</span></button>
    </form>
    <div class="ledger-view-tools">
      <button id="ledgerExcelExport" class="secondary compact" type="button" title="匯出目前月份完整帳簿（.xlsx）">匯出 Excel</button>
      <span id="ledgerExcelExportStatus" class="ledger-export-status" aria-live="polite"></span>
    </div>`;
  title.insertAdjacentElement('afterend', toolbar);
  // The title and search must stick as one unit so neither can cover the other.
  const ledgerHead = document.createElement('div');
  ledgerHead.className = 'ledger-sticky-head';
  card.insertBefore(ledgerHead, title);
  ledgerHead.append(title, toolbar);
  const periodControls = document.createElement('div');
  periodControls.id = 'ledgerPeriodSearchControls';
  periodControls.className = 'ledger-period-search-controls';
  periodControls.hidden = true;
  periodControls.innerHTML = `<span id="ledgerSearchCount" class="ledger-summary-search" role="status" aria-live="polite" hidden></span><span id="ledgerPeriodSearchPage"></span><span id="ledgerPeriodSearchStatus" role="status" aria-live="polite"></span>
    <button id="ledgerPeriodSearchPrev" type="button" class="secondary compact" disabled>上一頁</button>
    <button id="ledgerPeriodSearchNext" type="button" class="secondary compact" disabled>下一頁</button>`;
  ledgerHead.append(periodControls);

  const tableWrap = card.querySelector('.table-wrap');
  if (tableWrap) {
    // The scroll container holds the rows only. The loading overlay is a
    // sibling pinned to the visible ledger viewport, never the scroll content.
    const viewport = document.createElement('div');
    viewport.className = 'ledger-table-viewport';
    tableWrap.before(viewport);
    viewport.append(tableWrap);
    const overlay = document.createElement('div');
    overlay.id = 'ledgerLoadingOverlay';
    overlay.className = 'ledger-loading-overlay';
    overlay.hidden = true;
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'polite');
    overlay.innerHTML = '<span class="ledger-loading-spinner" aria-hidden="true"></span><span>載入中…</span>';
    viewport.append(overlay);
  }
  setupLedgerUtilityMenu();
  syncLedgerMonthDisplay();
}

function setupLedgerUtilityMenu() {
  if (document.querySelector('#ledgerToolsSheet')) return;

  const backdrop = document.createElement('button');
  backdrop.id = 'ledgerToolsBackdrop';
  backdrop.className = 'cy-mobile-sheet-backdrop';
  backdrop.type = 'button';
  backdrop.setAttribute('aria-label', '關閉記帳工具');
  backdrop.hidden = true;

  const sheet = document.createElement('section');
  sheet.id = 'ledgerToolsSheet';
  sheet.className = 'cy-mobile-tools-sheet';
  sheet.hidden = true;
  sheet.innerHTML = `
    <div class="cy-mobile-sheet-handle" aria-hidden="true"></div>
    <h3>更多</h3>
    <button type="button" data-mobile-ledger-action="accounts">帳戶設定</button>
    <button type="button" data-mobile-ledger-action="categories">科目設定</button>
    <button type="button" data-mobile-ledger-action="lock">月份鎖帳</button>
    <button type="button" data-mobile-ledger-action="backup" hidden>備份資訊</button>
    <button type="button" data-mobile-ledger-action="export">匯出 Excel</button>
    <button type="button" class="secondary" data-mobile-ledger-action="close">取消</button>`;

  document.body.append(backdrop, sheet);
}

function setupLedgerPeriodSearch() {
  const dialog = document.createElement('dialog');
  dialog.id = 'ledgerPeriodSearchDialog';
  dialog.className = 'modal ledger-period-search-dialog';
  dialog.setAttribute('aria-labelledby', 'ledgerPeriodSearchTitle');
  dialog.innerHTML = `
    <div class="modal-header"><h2 id="ledgerPeriodSearchTitle">全帳簿搜尋</h2>
      <button type="button" class="icon-button" data-close-dialog="ledgerPeriodSearchDialog" aria-label="關閉">×</button></div>
    <form id="ledgerPeriodSearchForm" class="ledger-period-search-form">
      <div class="ledger-period-search-months">
        <label><span>起始年月</span><input id="ledgerPeriodSearchStart" type="month" min="0001-01" max="9998-12" required></label>
        <label><span>結束年月（最長 3 年）</span><input id="ledgerPeriodSearchEnd" type="month" min="0001-01" max="9998-12" required></label></div>
      <div class="ledger-period-search-keyword">
        <label><span>搜尋關鍵字</span><input id="ledgerPeriodSearchKeyword" type="search" maxlength="100" placeholder="摘要、科目或帳戶" autocomplete="off" required></label>
        <button type="submit" class="primary">搜尋</button></div></form>
    <div id="ledgerPeriodSearchMessage" class="ledger-period-search-message" role="status" aria-live="polite"></div>
    <div class="modal-actions ledger-period-search-actions">
      <button type="button" class="secondary compact" data-close-dialog="ledgerPeriodSearchDialog">關閉</button></div>`;
  document.body.append(dialog);
  const form = document.querySelector('#ledgerPeriodSearchForm');
  form.addEventListener('submit', event => { event.preventDefault(); void searchLedgerPeriod(true); });
  const clearMessage = () => { document.querySelector('#ledgerPeriodSearchMessage').textContent = ''; };
  form.addEventListener('input', clearMessage);
  form.addEventListener('change', clearMessage);
  document.querySelector('#ledgerPeriodSearchPrev').addEventListener('click', () => {
    if (cyLedgerPeriodSearch.busy || cyLedgerPeriodSearch.page === 0) return;
    cyLedgerPeriodSearch.page -= 1;
    renderDesktopLedger();
    document.querySelector('.ledger-card .table-wrap').scrollTop = 0;
  });
  document.querySelector('#ledgerPeriodSearchNext').addEventListener('click', () => { void searchLedgerPeriod(false); });
  els.transactionRows.addEventListener('click', event => {
    const button = event.target.closest('[data-ledger-search-view]');
    if (!button || !cyLedgerPeriodSearch.active) return;
    const row = cyLedgerPeriodSearch.pages[cyLedgerPeriodSearch.page]?.transactions
      .find(item => Number(item.id) === Number(button.dataset.ledgerSearchView));
    if (!row) return;
    const month = row.tx_date.slice(0, 7);
    clearLedgerPeriodSearch(false);
    renderLedgerMessage('載入中…');
    els.monthFilter.value = month;
    els.monthFilter.dispatchEvent(new Event('change', { bubbles: true }));
    revealSavedTransaction(Number(row.id), month);
  });
  dialog.addEventListener('close', () => {
    if (!cyLedgerPeriodSearch.busy) return;
    cyLedgerPeriodSearch.requestId += 1;
    setLedgerPeriodSearchBusy(false);
    clearMessage();
  });
}

function setLedgerPeriodSearchFields(criteria) {
  for (const [id, value] of [['Start', criteria.start], ['End', criteria.end], ['Keyword', criteria.q]]) {
    const input = document.querySelector('#ledgerPeriodSearch' + id);
    if (input.value === value) continue;
    input.value = value;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

function setupPendingConfirmationDialog() {
  const dialog=document.createElement('dialog');
  dialog.id='pendingConfirmationDialog';
  dialog.className='modal pending-confirmation-dialog';
  dialog.setAttribute('aria-labelledby','pendingConfirmationTitle');
  dialog.innerHTML=`<div class="modal-header"><h2 id="pendingConfirmationTitle">確認待確認項目</h2>
    <button type="button" class="icon-button" data-close-dialog="pendingConfirmationDialog" aria-label="關閉">×</button></div>
    <p class="pending-confirmation-context"></p><form class="pending-confirmation-form">
    <label>科目<select name="categoryName" required></select></label>
    <label>摘要<input name="summary" type="text" maxlength="40" required></label>
    <p class="dialog-message" role="status"></p><div class="modal-actions">
      <button type="button" class="secondary" data-close-dialog="pendingConfirmationDialog">取消</button>
      <button type="submit" class="primary">確認完成</button></div></form>`;
  document.body.append(dialog);
  let selected=null,busy=false;
  const message=dialog.querySelector('[role="status"]');
  const category=dialog.querySelector('[name="categoryName"]');
  const summary=dialog.querySelector('[name="summary"]');
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('close',()=>{if(!busy)selected=null;});
  els.transactionRows.addEventListener('click',event=>{
    const button=event.target.closest('[data-confirm-transaction]');
    if (!button||busy||document.body.dataset.cyaccReadOnly==='true') return;
    const id=Number(button.dataset.confirmTransaction);
    const rows=cyLedgerPeriodSearch.active?cyLedgerPeriodSearch.pages[cyLedgerPeriodSearch.page]?.transactions:state.transactions;
    selected=rows?.find(row=>Number(row.id)===id&&Number(row.pending_confirmation)===1);
    if (!selected) return;
    category.replaceChildren(new Option('選擇科目',''));
    for (const item of state.categories.filter(item=>item.kind===selected.kind)) {
      category.add(new Option((item.group_name?item.group_name+'／':'')+item.name,item.name));
    }
    category.value=selected.category_name;
    summary.value=pendingSummaryBody(selected.summary);
    dialog.querySelector('.pending-confirmation-context').textContent=`${selected.tx_date} · ${selected.account_name} · ${money(selected.amount)}`;
    message.textContent='';
    dialog.showModal();
    summary.focus();
  });
  dialog.querySelector('form').addEventListener('submit',async event=>{
    event.preventDefault();
    if (!selected||busy) return;
    busy=true;
    const values={categoryName:category.value,summary:summary.value};
    dialog.querySelectorAll('button,input,select').forEach(node=>{node.disabled=true;});
    message.textContent='儲存中…';
    try {await persistPendingConfirmation(selected,values);dialog.close();selected=null;}
    catch(error){message.textContent=error.message||'確認失敗，請稍後再試。';}
    finally {busy=false;dialog.querySelectorAll('button,input,select').forEach(node=>{node.disabled=false;});}
  });
  window.addEventListener('cyacc:transaction-confirmed',event=>{
    const transaction=event.detail.transaction;
    if (cyLedgerPeriodSearch.busy) {
      cyLedgerPeriodSearch.requestId++;
      setLedgerPeriodSearchBusy(false);
    }
    for (const page of cyLedgerPeriodSearch.pages) {
      page.transactions=page.transactions.map(row=>Number(row.id)===Number(transaction.id)?transaction:row)
        .filter(row=>cyLedgerPeriodSearch.criteria?.pending?Number(row.pending_confirmation)===1
          : !cyLedgerPeriodSearch.criteria?.q || [row.summary,row.category_name,row.account_name].some(value=>String(value||'').toLowerCase().includes(cyLedgerPeriodSearch.criteria.q.toLowerCase())));
    }
  });
}

function openLedgerPeriodSearch() {
  if (!window.cyIsDesktopInteractionWorkspace?.()) return;
  const dialog = document.querySelector('#ledgerPeriodSearchDialog');
  const start = document.querySelector('#ledgerPeriodSearchStart');
  const end = document.querySelector('#ledgerPeriodSearchEnd');
  const keyword = document.querySelector('#ledgerPeriodSearchKeyword');
  setLedgerPeriodSearchFields((cyLedgerPeriodSearch.criteria?.pending?null:cyLedgerPeriodSearch.criteria) || {
    start: start.value || els.monthFilter.value, end: end.value || els.monthFilter.value,
    q: keyword.value || document.querySelector('#ledgerSummarySearch')?.value || ''
  });
  document.querySelector('#ledgerPeriodSearchMessage').textContent = '';
  dialog.showModal();
  keyword.focus();
}

function setLedgerPeriodSearchBusy(busy) {
  cyLedgerPeriodSearch.busy = busy;
  document.querySelectorAll('#ledgerPeriodSearchForm input, #ledgerPeriodSearchForm button').forEach(control => { control.disabled = busy; });
  document.querySelector('#ledgerPeriodSearchPrev').disabled = busy || cyLedgerPeriodSearch.page === 0;
  document.querySelector('#ledgerPeriodSearchNext').disabled = busy || !cyLedgerPeriodSearch.pages[cyLedgerPeriodSearch.page]?.nextCursor;
}

function clearLedgerPeriodSearch(render = true) {
  cyLedgerPeriodSearch.requestId += 1;
  cyLedgerPeriodSearch.active = false;
  cyLedgerPeriodSearch.pages = [];
  cyLedgerPeriodSearch.page = 0;
  cyLedgerPeriodSearch.criteria = null;
  cyLedgerSearch = '';
  const keyword = document.querySelector('#ledgerPeriodSearchKeyword');
  if (keyword) keyword.value = '';
  const input = document.querySelector('#ledgerSummarySearch');
  if (input) { input.value = ''; input.placeholder = '搜尋摘要'; }
  const controls = document.querySelector('#ledgerPeriodSearchControls');
  if (controls) controls.hidden = true;
  const status = document.querySelector('#ledgerPeriodSearchStatus');
  if (status) status.textContent = '';
  setLedgerPeriodSearchBusy(false);
  if (render) renderDesktopLedger();
}

async function searchLedgerPeriod(reset, criteriaOverride = null) {
  if (cyLedgerPeriodSearch.busy) return;
  const dialog = document.querySelector('#ledgerPeriodSearchDialog');
  const message = document.querySelector(dialog.open ? '#ledgerPeriodSearchMessage' : '#ledgerPeriodSearchStatus');
  let criteria = cyLedgerPeriodSearch.criteria;
  if (reset && criteriaOverride?.pending) {
    const q=String(criteriaOverride.q||'').trim();
    if (q.length>100) {message.textContent='關鍵字最多 100 字。';return;}
    criteria={pending:true,q};
  } else if (reset) {
    const start = criteriaOverride?.start ?? document.querySelector('#ledgerPeriodSearchStart').value;
    const end = criteriaOverride?.end ?? document.querySelector('#ledgerPeriodSearchEnd').value;
    const keyword = String(criteriaOverride?.q ?? document.querySelector('#ledgerPeriodSearchKeyword').value).trim();
    const monthIndex = value => Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7));
    const validMonth = value => /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && value >= '0001-01' && value <= '9998-12';
    if (!validMonth(start) || !validMonth(end) || start > end) { message.textContent = '請選擇有效的起訖年月，起月不可晚於訖月。'; return; }
    if (monthIndex(end) - monthIndex(start) + 1 > 36) { message.textContent = '搜尋期間不可超過 3 年（36 個月）。'; return; }
    if (!keyword || keyword.length > 100) { message.textContent = '請輸入搜尋關鍵字，最多 100 字。'; return; }
    criteria = { start, end, q: keyword };
  }
  const page = reset ? 0 : cyLedgerPeriodSearch.page + 1;
  const previous = reset ? null : cyLedgerPeriodSearch.pages[page - 1];
  if (!reset && (!cyLedgerPeriodSearch.active || !previous?.nextCursor)) return;
  if (!reset && cyLedgerPeriodSearch.pages[page]) {
    cyLedgerPeriodSearch.page = page;
    renderDesktopLedger();
    document.querySelector('.ledger-card .table-wrap').scrollTop = 0;
    return;
  }
  const requestId = ++cyLedgerPeriodSearch.requestId;
  const query = new URLSearchParams(criteria);
  if (previous?.nextCursor) query.set('cursor', previous.nextCursor);
  setLedgerPeriodSearchBusy(true);
  message.textContent = '搜尋中…';
  try {
    const result = await api(`/api/transactions/${criteria.pending?'pending-confirmation':'search'}?${query.toString()}`);
    if (requestId !== cyLedgerPeriodSearch.requestId) return;
    if (reset) cyLedgerPeriodSearch.pages = [];
    cyLedgerPeriodSearch.criteria = criteria;
    cyLedgerPeriodSearch.pages[page] = result;
    cyLedgerPeriodSearch.page = page;
    cyLedgerPeriodSearch.active = true;
    cyLedgerSearch = '';
    const input = document.querySelector('#ledgerSummarySearch');
    input.value = criteria.q;
    input.placeholder = '搜尋摘要、科目或帳戶';
    if (!criteria.pending) setLedgerPeriodSearchFields(criteria);
    message.textContent = '';
    setLedgerPeriodSearchBusy(false);
    if (dialog.open) dialog.close();
    renderDesktopLedger();
    document.querySelector('.ledger-card .table-wrap').scrollTop = 0;
  } catch (error) {
    if (requestId === cyLedgerPeriodSearch.requestId) message.textContent = error.message || '搜尋失敗，請稍後再試。';
  } finally {
    if (requestId === cyLedgerPeriodSearch.requestId) setLedgerPeriodSearchBusy(false);
  }
}

function renderLedgerPeriodSearch() {
  const page = cyLedgerPeriodSearch.pages[cyLedgerPeriodSearch.page];
  const rows = page?.transactions || [];
  const criteria = cyLedgerPeriodSearch.criteria;
  window.cyCloseTransactionMarkerPicker?.();
  window.cyCloseLedgerBalancePopover?.();
  window.cyLedgerBalanceBreakdowns = new Map();
  const label=criteria.pending?'待確認項目（不限日期）':`全帳簿搜尋 ${criteria.start.replace('-', '/')}–${criteria.end.replace('-', '/')}`;
  els.monthSummary.innerHTML = `<span class="ledger-summary-search ledger-period-query-label"><strong>${escapeHtml(label)}</strong>${criteria.q?`　「${escapeHtml(criteria.q)}」`:''}</span>`;
  const display = document.querySelector('#ledgerDisplayMonth');
  if (display) display.textContent = criteria.pending?'目前顯示｜待確認':'目前顯示｜全帳簿搜尋';
  updateLedgerHeader();
  const controls=document.querySelector('#ledgerPeriodSearchControls');
  controls.hidden=false;
  controls.classList.remove('ledger-month-search-only');
  const searchCount=document.querySelector('#ledgerSearchCount');
  if (searchCount) {searchCount.textContent='';searchCount.hidden=true;}
  document.querySelector('#ledgerPeriodSearchStatus').textContent = '';
  document.querySelector('#ledgerPeriodSearchPage').textContent = criteria.pending
    ? `第 ${cyLedgerPeriodSearch.page+1} 頁 · 本頁 ${rows.length} 筆` : rows.length
    ? `第 ${cyLedgerPeriodSearch.page + 1} 頁 · ${cyLedgerPeriodSearch.page * 50 + 1}–${cyLedgerPeriodSearch.page * 50 + rows.length} 筆` : '沒有符合的記錄';
  if (rows.length) writeLedgerRows(rows.map(tx => renderLedgerRow(tx, null, new Map(), false, true)).join(''), {
    reason: 'period-search', visibleCount: rows.length
  });
  else renderLedgerMessage(criteria.pending?'本頁沒有待確認項目。':'這段期間沒有符合的記錄。', 'period-search-empty');
  setLedgerPeriodSearchBusy(cyLedgerPeriodSearch.busy);
}

function bindLedgerToolbar() {
  document.querySelector('#ledgerPeriodSearchButton')?.addEventListener('click', openLedgerPeriodSearch);
  document.querySelector('#ledgerPendingSearchButton')?.addEventListener('click',()=>{
    if (window.cyIsDesktopInteractionWorkspace?.()) void searchLedgerPeriod(true,{pending:true,q:''});
  });
  document.querySelector('#ledgerPrevMonth')?.addEventListener('click', () => moveLedgerMonth(-1));
  document.querySelector('#ledgerNextMonth')?.addEventListener('click', () => moveLedgerMonth(1));
  els.monthFilter?.addEventListener('change', syncLedgerMonthDisplay);
  els.monthFilter?.addEventListener('change', () => {
    if (cyLedgerPeriodSearch.active || cyLedgerPeriodSearch.busy) clearLedgerPeriodSearch(false);
  });
  document.querySelector('#ledgerQuickLockButton')?.addEventListener('click', handleLedgerQuickLock);
  const searchInput = document.querySelector('#ledgerSummarySearch');
  document.querySelector('#ledgerSearchForm')?.addEventListener('submit', event => {
    event.preventDefault();
    if (cyLedgerPeriodSearch.active) {
      void searchLedgerPeriod(true, { ...cyLedgerPeriodSearch.criteria, q: searchInput?.value || '' });
      return;
    }
    cyLedgerSearch = searchInput?.value.trim() || '';
    renderDesktopLedger();
  });
  searchInput?.addEventListener('input', () => {
    if (searchInput.value !== '' || (!cyLedgerSearch && !cyLedgerPeriodSearch.active && !cyLedgerPeriodSearch.busy)) return;
    clearLedgerPeriodSearch();
  });
  document.querySelector('#ledgerSearchClear')?.addEventListener('click', () => clearLedgerPeriodSearch());

  document.querySelector('#ledgerOpeningBalanceButton')?.addEventListener('click', async () => {
    if (window.cyUsesCompactTouchUtility?.() && typeof window.cyOpenMobileLedgerOpening === 'function') {
      await window.cyOpenMobileLedgerOpening();
      return;
    }
    const dialog = document.querySelector('#openingDialog');
    if (!dialog) return;
    if (els.openingMonth && els.monthFilter?.value) els.openingMonth.value = els.monthFilter.value;
    if (els.openingMessage) setDialogMessage(els.openingMessage, '');
    dialog.showModal();
    await loadOpeningBalances();
  });

  document.querySelector('#ledgerLockSettingsButton')?.addEventListener('click', () => {
    if (typeof openSettings === 'function') openSettings();
    if (typeof setSettingsTab === 'function') setSettingsTab('lock');
    setTimeout(() => document.querySelector('#lockedThrough')?.focus(), 0);
  });

  document.querySelector('#ledgerBalanceButton')?.addEventListener('click', () => {
    if (window.cyUsesCompactTouchUtility?.() && typeof window.cyOpenMobileLedgerOpening === 'function') {
      window.cyOpenMobileLedgerOpening();
      return;
    }
    document.querySelector('#ledgerOpeningBalanceButton')?.click();
  });

  const more = document.querySelector('#ledgerMoreButton');
  const backdrop = document.querySelector('#ledgerToolsBackdrop');
  const sheet = document.querySelector('#ledgerToolsSheet');
  if (!more || !backdrop || !sheet) return;

  const close = () => {
    sheet.hidden = true;
    backdrop.hidden = true;
    more.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('cy-mobile-ledger-tools-open');
  };
  const open = () => {
    sheet.hidden = false;
    backdrop.hidden = false;
    more.setAttribute('aria-expanded', 'true');
    document.body.classList.add('cy-mobile-ledger-tools-open');
  };

  more.addEventListener('click', open);
  backdrop.addEventListener('click', close);
  sheet.addEventListener('click', event => {
    const action = event.target.closest('[data-mobile-ledger-action]')?.dataset.mobileLedgerAction;
    if (!action) return;
    if (action === 'close') {
      close();
      return;
    }
    close();
    if (action === 'accounts') {
      if (typeof window.cyOpenMobileSettingsPane === 'function') window.cyOpenMobileSettingsPane('accounts');
      else {
        if (typeof openSettings === 'function') openSettings();
        if (typeof setSettingsTab === 'function') setSettingsTab('accounts');
      }
    }
    if (action === 'categories') {
      if (typeof window.cyOpenMobileSettingsPane === 'function') window.cyOpenMobileSettingsPane('categories');
      else {
        if (typeof openSettings === 'function') openSettings();
        if (typeof setSettingsTab === 'function') setSettingsTab('categories');
      }
    }
    if (action === 'lock') {
      if (typeof window.cyOpenMobileLedgerLock === 'function') window.cyOpenMobileLedgerLock();
      else document.querySelector('#ledgerLockSettingsButton')?.click();
    }
    if (action === 'backup') window.cyOpenMobileBackupInfo?.();
    if (action === 'export') document.querySelector('#ledgerExcelExport')?.click();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || sheet.hidden) return;
    close();
    more.focus();
  });
}

function syncLedgerMonthDisplay() {
  const display = document.querySelector('#ledgerMonthDisplay');
  const value = String(els.monthFilter?.value || '');
  if (display) {
    const match = /^(\d{4})-(\d{2})$/.exec(value);
    display.textContent = match ? `${Number(match[1])}年${Number(match[2])}月` : '選擇月份';
  }
  syncLedgerQuickLock();
}

function shiftLedgerMonth(month, delta) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  if (!match) return '';
  const date = new Date(Number(match[1]), Number(match[2]) - 1 + Number(delta || 0), 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function formatLedgerMonthLabel(month) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  return match ? `${Number(match[1])}年${Number(match[2])}月` : String(month || '');
}

function ledgerQuickLockState(month) {
  const lockedThrough = /^\d{4}-\d{2}$/.test(String(state?.lockedThrough || ''))
    ? String(state.lockedThrough)
    : '';
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) {
    return { lockedThrough, locked: false, boundary: false, canLock: false, canUnlock: false };
  }

  const locked = Boolean(lockedThrough && month <= lockedThrough);
  const boundary = Boolean(lockedThrough && month === lockedThrough);
  const canUnlock = boundary;
  const canLock = Boolean(lockedThrough && !locked && month === shiftLedgerMonth(lockedThrough, 1));
  return { lockedThrough, locked, boundary, canLock, canUnlock };
}

function syncLedgerQuickLock() {
  const button = document.querySelector('#ledgerQuickLockButton');
  const month = String(els.monthFilter?.value || '');
  if (!button) return;

  const quick = ledgerQuickLockState(month);
  const enabled = quick.canLock || quick.canUnlock;
  const loading = document.querySelector('.ledger-card')?.classList.contains('is-loading') === true;
  button.classList.toggle('is-locked', quick.locked);
  button.classList.toggle('is-lock-boundary', quick.boundary);
  button.disabled = loading || (!enabled && !window.cyIsDesktopInteractionWorkspace?.());
  button.setAttribute('aria-pressed', quick.locked ? 'true' : 'false');

  if (quick.canUnlock) {
    const previous = shiftLedgerMonth(month, -1);
    button.setAttribute('aria-label', `解除 ${formatLedgerMonthLabel(month)} 鎖帳`);
    button.title = `解除最新鎖帳月份；鎖帳狀態將退回 ${formatLedgerMonthLabel(previous)}`;
    return;
  }

  if (quick.canLock) {
    button.setAttribute('aria-label', `鎖定 ${formatLedgerMonthLabel(month)}`);
    button.title = quick.lockedThrough
      ? `鎖定下一月份 ${formatLedgerMonthLabel(month)}`
      : `建立鎖帳至 ${formatLedgerMonthLabel(month)}`;
    return;
  }

  if (quick.locked) {
    button.setAttribute('aria-label', `${formatLedgerMonthLabel(month)} 已鎖帳`);
    button.title = window.cyIsDesktopInteractionWorkspace?.()
      ? `此月份已鎖帳；開啟月份鎖帳設定`
      : `此月份已由鎖帳至 ${formatLedgerMonthLabel(quick.lockedThrough)} 涵蓋；只能從最新鎖帳月份逐月解除`;
    return;
  }

  const next = quick.lockedThrough ? shiftLedgerMonth(quick.lockedThrough, 1) : '';
  button.setAttribute('aria-label', `${formatLedgerMonthLabel(month)} 尚不可快速鎖帳`);
  button.title = next
    ? `請先鎖定 ${formatLedgerMonthLabel(next)}，或開啟月份鎖帳設定`
    : '請開啟月份鎖帳設定';
}

async function handleLedgerQuickLock() {
  const button = document.querySelector('#ledgerQuickLockButton');
  const month = String(els.monthFilter?.value || '');
  if (!button || !/^\d{4}-\d{2}$/.test(month)) return;

  const quick = ledgerQuickLockState(month);
  if (!quick.canLock && !quick.canUnlock) {
    if (window.cyIsDesktopInteractionWorkspace?.()) document.querySelector('#ledgerLockSettingsButton')?.click();
    return;
  }

  let target = month;
  let confirmed = false;
  if (quick.canUnlock) {
    target = shiftLedgerMonth(month, -1);
    confirmed = typeof window.cyConfirm === 'function'
      ? await window.cyConfirm({
          title: '解除最新鎖帳月份',
          message: `確定解除 ${formatLedgerMonthLabel(month)} 的鎖帳？`,
          detail: `鎖帳狀態會退回至 ${formatLedgerMonthLabel(target)}；更早月份仍維持鎖定。`,
          confirmText: '解除鎖帳'
        })
      : window.confirm(`確定解除 ${formatLedgerMonthLabel(month)} 的鎖帳？\n鎖帳狀態會退回至 ${formatLedgerMonthLabel(target)}。`);
  } else {
    confirmed = typeof window.cyConfirm === 'function'
      ? await window.cyConfirm({
          title: '快速鎖帳',
          message: `確定鎖定 ${formatLedgerMonthLabel(month)}？`,
          detail: quick.lockedThrough
            ? `鎖帳狀態會從 ${formatLedgerMonthLabel(quick.lockedThrough)} 推進至 ${formatLedgerMonthLabel(month)}。`
            : '這會建立目前的鎖帳截止月份；該月份以及更早月份都會鎖定。',
          confirmText: '鎖帳'
        })
      : window.confirm(`確定鎖定 ${formatLedgerMonthLabel(month)}？`);
  }
  if (!confirmed) return;

  button.disabled = true;
  try {
    if (typeof window.cyaccSaveLock === 'function') await window.cyaccSaveLock(target);
  } finally {
    syncLedgerQuickLock();
  }
}

window.cySyncLedgerMonthDisplay = syncLedgerMonthDisplay;
window.cySyncLedgerQuickLock = syncLedgerQuickLock;

function scheduleLedgerRefresh() {
  void loadLedgerOpeningAndRender();
}

async function loadLedgerOpeningAndRender(expectedMonth = els.monthFilter?.value) {
  const month = String(expectedMonth || '');
  if (!month || month !== els.monthFilter?.value) return;
  if (month !== cyLedgerRenderedMonth) {
    cyLedgerRenderedMonth = month;
    cyLedgerOpeningData = null;
    cyLedgerGroupByAccount = false;
  }
  const requestId = ++cyLedgerRequestId;
  try {
    const data = await api(`/api/opening-balances?month=${encodeURIComponent(month)}`);
    if (requestId !== cyLedgerRequestId || month !== els.monthFilter.value) return;
    cyLedgerOpeningData = data;
  } catch {
    if (requestId !== cyLedgerRequestId) return;
    cyLedgerOpeningData = { month, accounts: [] };
  }
  renderDesktopLedger();
}

function moveLedgerMonth(delta) {
  const current = els.monthFilter?.value;
  if (!/^\d{4}-\d{2}$/.test(current || '')) return;
  const [year, month] = current.split('-').map(Number);
  const date = new Date(year, month - 1 + delta, 1);
  const next = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  els.monthFilter.value = next;
  els.monthFilter.dispatchEvent(new Event('change', { bubbles: true }));
}

function renderDesktopLedger() {
  if (!els.transactionRows || !els.monthFilter) return;
  const month = els.monthFilter.value;
  if (!/^\d{4}-\d{2}$/.test(month)) return;
  if (cyLedgerPeriodSearch.active) {
    if (window.cyIsDesktopInteractionWorkspace?.()) return renderLedgerPeriodSearch();
    clearLedgerPeriodSearch(false);
  }

  const allTransactions = Array.isArray(state.transactions) ? state.transactions : [];
  const openingMap = new Map();
  for (const item of cyLedgerOpeningData?.accounts || []) {
    const value = item.amount === null || item.amount === undefined || item.amount === '' ? 0 : Number(item.amount);
    openingMap.set(String(item.name), Number.isFinite(value) ? value : 0);
  }

  window.cyCloseTransactionMarkerPicker?.();
  window.cyCloseLedgerBalancePopover?.();
  window.cyLedgerBalanceBreakdowns = new Map();
  const calculated = calculateLedgerBalances(allTransactions, openingMap);
  const income = allTransactions.reduce((sum, tx) => sum + (tx.kind === 'income' ? Number(tx.amount) || 0 : 0), 0);
  const expense = allTransactions.reduce((sum, tx) => sum + (tx.kind === 'expense' ? Number(tx.amount) || 0 : 0), 0);
  const openingTotal = [...openingMap.values()].reduce((sum, value) => sum + value, 0);
  const endingTotal = openingTotal + income - expense;
  const net = income - expense;
  const netLabel = net > 0 ? '淨利' : net < 0 ? '淨損' : '損益';
  const netClass = net > 0 ? 'profit' : net < 0 ? 'loss' : 'neutral';

  const query = cyLedgerSearch.toLocaleLowerCase('zh-Hant');
  const visible = (query
    ? allTransactions.filter(tx => String(tx.summary || '').toLocaleLowerCase('zh-Hant').includes(query))
    : [...allTransactions]
  ).sort(compareLedgerDisplayOrder);

  els.monthSummary.innerHTML = `<span class="ledger-summary-item opening"><span>期初</span><strong>${money(openingTotal)}</strong></span><span class="ledger-summary-item income"><span>收入</span><strong>${money(income)}</strong></span><span class="ledger-summary-item expense"><span>支出</span><strong>${money(expense)}</strong></span><span class="ledger-summary-item ending"><span>期末</span><strong>${money(endingTotal)}</strong></span><span class="ledger-summary-item net ${netClass}"><span>${netLabel}</span><strong>${money(Math.abs(net))}</strong></span>`;
  const searchCount=document.querySelector('#ledgerSearchCount');
  if (searchCount) {searchCount.textContent=query?`搜尋 ${visible.length}/${allTransactions.length} 筆`:'';searchCount.hidden=!query;}
  const controls=document.querySelector('#ledgerPeriodSearchControls');
  if (controls) {controls.hidden=!query;controls.classList.toggle('ledger-month-search-only',Boolean(query));}
  const display = document.querySelector('#ledgerDisplayMonth');
  if (display) display.textContent = `目前顯示｜${month.replace('-', '/')}`;
  updateLedgerHeader();

  if (!visible.length) {
    const text = query ? '本月沒有符合摘要搜尋條件的資料。' : '本月尚無記帳資料。';
    renderLedgerMessage(text, query ? 'search-empty' : 'empty');
    return;
  }

  const rowsHtml = cyLedgerGroupByAccount
    ? renderGroupedLedgerRows(visible, allTransactions, openingMap, calculated)
    : visible.map(tx => renderLedgerRow(
        tx,
        calculated.globalById.get(Number(tx.id)) ?? 0,
        calculated.balancesById.get(Number(tx.id)) || new Map(),
        false
      )).join('');
  writeLedgerRows(rowsHtml, {
    reason: 'transactions',
    month,
    visibleCount: visible.length,
    totalCount: allTransactions.length
  });
}

function calculateLedgerBalances(transactions, openingMap) {
  const chronological = [...transactions].sort(compareLedgerChronological);
  const accountBalances = new Map(openingMap);
  let globalBalance = [...openingMap.values()].reduce((sum, value) => sum + value, 0);
  const globalById = new Map();
  const accountById = new Map();
  const balancesById = new Map();

  for (const tx of chronological) {
    const account = String(tx.account_name || '');
    const amount = Number(tx.amount) || 0;
    const direction = tx.kind === 'income' ? 1 : -1;
    const nextAccount = (accountBalances.get(account) || 0) + direction * amount;
    globalBalance += direction * amount;
    accountBalances.set(account, nextAccount);
    globalById.set(Number(tx.id), globalBalance);
    accountById.set(Number(tx.id), nextAccount);
    balancesById.set(Number(tx.id), new Map(accountBalances));
  }
  return { globalById, accountById, balancesById, endingByAccount: accountBalances };
}

function compareLedgerChronological(left, right) {
  const dateCompare = String(left.tx_date).localeCompare(String(right.tx_date));
  if (dateCompare) return dateCompare;
  const kindCompare = (left.kind === 'income' ? 0 : 1) - (right.kind === 'income' ? 0 : 1);
  if (kindCompare) return kindCompare;
  const createdCompare = String(left.created_at || '').localeCompare(String(right.created_at || ''));
  if (createdCompare) return createdCompare;
  return Number(left.id) - Number(right.id);
}

function compareLedgerDisplayOrder(left, right) {
  if (window.cyIsDesktopInteractionWorkspace?.() && cyLedgerDateDescending) {
    const dateCompare = String(right.tx_date).localeCompare(String(left.tx_date));
    if (dateCompare) return dateCompare;
  }
  // Balance calculation and same-day income/expense ordering remain chronological.
  return compareLedgerChronological(left, right);
}

function renderGroupedLedgerRows(visible, allTransactions, openingMap, calculated) {
  const collator = new Intl.Collator('zh-Hant-TW', { numeric: true, sensitivity: 'base' });
  const names = [...new Set(visible.map(tx => String(tx.account_name || '')))].sort((a, b) => collator.compare(a, b));

  return names.map(name => {
    const rows = visible.filter(tx => tx.account_name === name).sort(compareLedgerDisplayOrder);
    const opening = openingMap.get(name) || 0;
    const ending = calculated.endingByAccount.get(name) ?? opening;
    const accountVisual = ledgerAccountVisual(name);
    const heading = `<tr class="account-group-row"><td colspan="${ledgerPresentationColumnSpan()}" data-account-color-slot="${accountVisual.slot || ''}" style="--ledger-account-bg:${accountVisual.background};--ledger-account-fg:${accountVisual.foreground}"><strong class="ledger-account-color">${escapeHtml(name)}</strong><span>期初 ${money(opening)}　期末 ${money(ending)}</span></td></tr>`;
    return heading + rows.map(tx => {
      const accountBalance = calculated.accountById.get(Number(tx.id)) ?? 0;
      return renderLedgerRow(tx, accountBalance, new Map([[name, accountBalance]]), true);
    }).join('');
  }).join('');
}

const LEDGER_ACCOUNT_LIGHT_PALETTE = [
  '#dce9ff', '#ffe4c2', '#ddf1e2', '#f8dce6', '#e9ddfc',
  '#d7f1ee', '#fff0b8', '#ffd8cf', '#dfe3ff', '#e9f0c9',
  '#d7eff8', '#f2daf0', '#eee7c8', '#f7dec8', '#d8efdf',
  '#e7ddf0', '#dceaf1', '#f3d8d7', '#e9ddd4', '#d5ece8'
];

const LEDGER_ACCOUNT_DARK_PALETTE = [
  '#315c99', '#a55d18', '#397447', '#9a4561', '#684a95',
  '#27736a', '#806615', '#9e4a36', '#4b5da2', '#60752c',
  '#34778a', '#88467f', '#746930', '#955732', '#3b7355',
  '#71528a', '#416d82', '#934844', '#75513d', '#376f69'
];

function ledgerAccountVisual(value) {
  const name = String(value || '').trim();
  const account = [
    ...(Array.isArray(state.accounts) ? state.accounts : []),
    ...(Array.isArray(state.archivedAccounts) ? state.archivedAccounts : [])
  ].find(item => String(item?.name || '') === name);
  const slot = Number(account?.color_slot || 0);
  if (!Number.isInteger(slot) || slot <= 0) {
    return { slot: null, background: '#edf1f4', foreground: '#344454' };
  }

  const cycle = (slot - 1) % 40;
  const paletteIndex = cycle % 20;
  const dark = cycle >= 20;
  return {
    slot,
    background: dark ? LEDGER_ACCOUNT_DARK_PALETTE[paletteIndex] : LEDGER_ACCOUNT_LIGHT_PALETTE[paletteIndex],
    foreground: dark ? '#fffaf4' : '#263647'
  };
}

function splitLedgerAccountName(value) {
  const chars = Array.from(String(value || '').trim());
  if (chars.length <= 2) return [chars.join('')];
  const cut = Math.floor(chars.length / 2);
  return [chars.slice(0, cut).join(''), chars.slice(cut).join('')];
}

function renderLedgerRow(tx, balance, accountBalances = new Map(), accountOnly = false, searchResult = false) {
  const locked = isLocked(String(tx.tx_date || '').slice(0, 7));
  const id = Number(tx.id);
  if (balance !== null && Number.isInteger(id) && id > 0) {
    const accounts = [...accountBalances.entries()].map(([name, value]) => ({
      name: String(name || ''),
      value: Number(value) || 0
    }));
    window.cyLedgerBalanceBreakdowns?.set(id, {
      accountOnly,
      activeAccount: String(tx.account_name || ''),
      accounts,
      total: Number(balance) || 0
    });
  }

  const fullDate = String(tx.tx_date || '').replaceAll('-', '/');
  const mobileDate = fullDate.length >= 10 ? fullDate.slice(5) : fullDate;
  const accountName = String(tx.account_name || '');
  const accountLines = splitLedgerAccountName(accountName);
  const accountVisual = ledgerAccountVisual(accountName);
  const mobileAccount = accountLines.map(line => `<span>${escapeHtml(line)}</span>`).join('');
  const kindClass = tx.kind === 'income' ? 'ledger-row-income' : 'ledger-row-expense';
  // Highlight the selected field without allocating a color map or callback
  // for every row. Keep the stored accounting category/summary unchanged.
  const markerColor = tx.marker_color;
  const markerName = markerColor === 'orange' ? '螢光橘'
    : markerColor === 'pink' ? '螢光粉'
    : markerColor === 'yellow' ? '螢光黃'
    : markerColor === 'green' ? '螢光綠' : null;
  const markerTarget = tx.marker_target === 'category' ? 'category' : 'summary';
  const summaryText = escapeHtml(tx.summary || '');
  const categoryText = escapeHtml(tx.category_name || '');
  const markTitle = markerName ? `${markerName}：${markerTarget === 'category' ? '科目' : '摘要'}` : '';
  const highlightedCategory = markerName && markerTarget === 'category'
    ? `<mark class="transaction-text-highlight" data-marker-color="${markerColor}" title="${markTitle}">${categoryText}</mark>`
    : categoryText;
  const pending=Number(tx.pending_confirmation)===1;
  const pendingAction=pending&&id>0&&document.body.dataset.cyaccReadOnly!=='true'
    ? `<button type="button" class="pending-confirm-button" data-confirm-transaction="${id}">確認</button>`:'';
  const pendingSummary = pending ? escapeHtml(pendingSummaryBody(tx.summary)) : '';
  const pendingMark = '<mark class="transaction-text-highlight" data-marker-color="pink">';
  const highlightedSummary = pending
    ? pendingAction
      ? `${pendingMark}(待確認)</mark>${pendingAction}${pendingSummary ? pendingMark + pendingSummary + '</mark>' : ''}`
      : `${pendingMark}(待確認)${pendingSummary}</mark>`
    : markerName && markerTarget === 'summary'
    ? `<mark class="transaction-text-highlight" data-marker-color="${markerColor}" title="${markTitle}">${summaryText}</mark>`
    : summaryText;
  const markerButtonLabel = markerName ? `更改標記（${markTitle}）` : '標記';


  return `<tr class="ledger-row ${kindClass}" data-transaction-id="${id}"${id < 0 ? ' aria-busy="true"' : ''}>
    <td><span class="ledger-date-desktop">${escapeHtml(fullDate)}</span><span class="ledger-date-mobile">${escapeHtml(mobileDate)}</span></td>
    <td class="ledger-account-name" data-account-color-slot="${accountVisual.slot || ''}" style="--ledger-account-bg:${accountVisual.background};--ledger-account-fg:${accountVisual.foreground}"><span class="ledger-account-desktop ledger-account-color">${escapeHtml(accountName)}</span><span class="ledger-account-mobile ledger-account-color" aria-label="${escapeHtml(accountName)}">${mobileAccount}</span></td>
    <td><span class="kind-tag ${tx.kind}">${tx.kind === 'income' ? '收入' : '支出'}</span></td>
    <td class="ledger-category">${highlightedCategory}</td>
    <td class="summary">${highlightedSummary}</td>
    <td class="num ledger-amount">${money(tx.amount)}</td>
    ${balance === null ? '<td class="num ledger-balance" title="按查看回到該月檢視逐筆餘額">—</td>' : `<td class="num ledger-balance" data-balance-popover-id="${id}" tabindex="0" role="button" aria-haspopup="dialog" aria-expanded="false" aria-label="查看此筆後帳戶餘額">${money(balance)}</td>`}
    <td class="action-col">${searchResult ? `<button type="button" class="row-action" data-ledger-search-view="${id}">查看</button>` : id < 0 ? '<span class="hint" role="status">儲存中…</span>' : `<button type="button" class="row-action" data-edit-id="${tx.id}" aria-label="編輯" ${locked ? 'disabled' : ''}><span class="action-label-desktop">編輯</span><span class="action-label-mobile">編輯</span></button><button type="button" class="row-action delete" data-delete-id="${tx.id}" aria-label="刪除" ${locked ? 'disabled' : ''}><span class="action-label-desktop">刪除</span><span class="action-label-mobile">刪除</span></button><button type="button" class="row-action marker" data-marker-id="${id}" aria-haspopup="menu" aria-label="${markerButtonLabel}" title="${markerButtonLabel}" ${document.body.dataset.cyaccReadOnly === 'true' ? 'disabled' : ''}><span aria-hidden="true">●</span></button>`}</td>
  </tr>`;
}

// One fixed-position menu is reused across rows; never put a popup in the
// vertically clipped ledger table or create an alternate transaction writer.
let cyMarkerPicker = null;
let cyMarkerPickerAnchor = null;
function closeTransactionMarkerPicker() {
  if (cyMarkerPicker) cyMarkerPicker.hidden = true;
  cyMarkerPickerAnchor?.setAttribute('aria-expanded', 'false');
  cyMarkerPickerAnchor = null;
}
function openTransactionMarkerPicker(button) {
  const id = Number(button?.dataset.markerId);
  if (!Number.isSafeInteger(id) || id <= 0 || button.disabled) return;
  if (cyMarkerPickerAnchor === button && cyMarkerPicker && !cyMarkerPicker.hidden) {
    closeTransactionMarkerPicker();
    return;
  }
  closeTransactionMarkerPicker();
  if (!cyMarkerPicker) {
    cyMarkerPicker = document.createElement('div');
    cyMarkerPicker.className = 'transaction-marker-picker';
    cyMarkerPicker.setAttribute('role', 'menu');
    cyMarkerPicker.setAttribute('aria-label', '選擇交易標記顏色');
    cyMarkerPicker.hidden = true;
    document.body.append(cyMarkerPicker);
    document.addEventListener('pointerdown', event => {
      if (!cyMarkerPicker?.hidden && !cyMarkerPicker.contains(event.target)
        && !cyMarkerPickerAnchor?.contains(event.target)) closeTransactionMarkerPicker();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !cyMarkerPicker?.hidden) {
        const anchor = cyMarkerPickerAnchor;
        closeTransactionMarkerPicker();
        anchor?.focus();
      }
    });
    document.querySelector('.ledger-card .table-wrap')?.addEventListener('scroll', closeTransactionMarkerPicker, { passive: true });
  }
  cyMarkerPicker.replaceChildren();
  const tx = state.transactions.find(row => Number(row.id) === id);
  let target = tx?.marker_target === 'category' ? 'category' : 'summary';
  const sectionTitle = document.createElement('span');
  sectionTitle.className = 'transaction-marker-picker-label';
  sectionTitle.textContent = '標記位置';
  cyMarkerPicker.append(sectionTitle);
  const targetGroup = document.createElement('div');
  targetGroup.className = 'transaction-marker-targets';
  targetGroup.setAttribute('role', 'group');
  targetGroup.setAttribute('aria-label', '標記位置');
  const choices = [['category', '科目'], ['summary', '摘要']];
  for (const [value, label] of choices) {
    const choice = document.createElement('button');
    choice.type = 'button';
    choice.className = 'transaction-marker-target';
    choice.textContent = label;
    choice.setAttribute('aria-pressed', String(target === value));
    choice.addEventListener('click', () => {
      target = value;
      for (const button of targetGroup.querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button === choice));
      }
    });
    targetGroup.append(choice);
  }
  cyMarkerPicker.append(targetGroup);
  const colorLabel = document.createElement('span');
  colorLabel.className = 'transaction-marker-picker-label';
  colorLabel.textContent = '螢光顏色';
  cyMarkerPicker.append(colorLabel);
  const options = [['orange', '螢光橘'],
    ['yellow', '螢光黃'], ['green', '螢光綠'], [null, '取消標記']];
  for (const [color, label] of options) {
    const option = document.createElement('button');
    option.type = 'button';
    option.setAttribute('role', 'menuitemradio');
    option.setAttribute('aria-checked', String((tx?.marker_color || null) === color && (color === null || (tx?.marker_target || 'summary') === target)));
    option.className = 'transaction-marker-option';
    const swatch = document.createElement('span');
    swatch.className = color ? 'transaction-marker-dot' : 'transaction-marker-clear';
    if (color) swatch.dataset.markerColor = color;
    swatch.setAttribute('aria-hidden', 'true');
    option.append(swatch, document.createTextNode(label));
    option.addEventListener('click', () => {
      closeTransactionMarkerPicker();
      window.cyaccSetTransactionMarker?.(id, color, target);
    });
    cyMarkerPicker.append(option);
  }
  cyMarkerPicker.hidden = false;
  cyMarkerPickerAnchor = button;
  button.setAttribute('aria-expanded', 'true');
  const bounds = button.getBoundingClientRect();
  const width = cyMarkerPicker.offsetWidth || 142;
  const height = cyMarkerPicker.offsetHeight || 180;
  const left = Math.max(8, Math.min(bounds.right - width, window.innerWidth - width - 8));
  const top = bounds.bottom + height + 8 > window.innerHeight
    ? Math.max(8, bounds.top - height - 6) : bounds.bottom + 6;
  cyMarkerPicker.style.left = Math.round(left) + 'px';
  cyMarkerPicker.style.top = Math.round(top) + 'px';
}

function updateLedgerHeader() {
  const row = document.querySelector('.ledger-card thead tr');
  if (!row) return;
  const desktop = Boolean(window.cyIsDesktopInteractionWorkspace?.());
  if (cyLedgerPeriodSearch.active) {
    row.dataset.desktopPresentation = String(desktop);
    row.innerHTML = '<th aria-sort="descending">日期 ↓</th><th>帳戶</th><th>收支</th><th>科目</th><th>摘要</th><th class="num">金額</th><th class="num">餘額</th><th class="action-col">操作</th>';
    return;
  }
  row.dataset.desktopPresentation = String(desktop);
  const accountLabel = cyLedgerGroupByAccount ? (desktop ? '帳戶 [分組]' : '帳戶 ▲') : '帳戶';
  const accountTitle = cyLedgerGroupByAccount ? '點擊取消帳戶排列' : '點擊依帳戶排列';
  const dateHeader = desktop ? `<th id="ledgerDateHeader" class="ledger-date-header" aria-sort="${cyLedgerDateDescending ? 'descending' : 'ascending'}"><button type="button" class="ledger-header-button" title="${cyLedgerDateDescending ? '點擊改為舊到新' : '點擊改為新到舊'}">日期 <span aria-hidden="true">${cyLedgerDateDescending ? '↓' : '↑'}</span></button></th>` : '<th>日期</th>';
  const accountHeader = desktop ? `<button type="button" class="ledger-header-button" aria-pressed="${cyLedgerGroupByAccount ? 'true' : 'false'}">${accountLabel}</button>` : accountLabel;
  row.innerHTML = `${dateHeader}<th id="ledgerAccountHeader" class="ledger-account-header${cyLedgerGroupByAccount ? ' cy-account-group-active' : ''}" title="${accountTitle}"${desktop ? '' : ` aria-pressed="${cyLedgerGroupByAccount ? 'true' : 'false'}"`}>${accountHeader}</th><th>收支</th><th>科目</th><th>摘要</th><th class="num">金額</th><th class="num">餘額</th><th class="action-col">操作</th>`;
  row.querySelector('#ledgerDateHeader')?.addEventListener('click', () => {
    cyLedgerDateDescending = !cyLedgerDateDescending;
    renderDesktopLedger();
  });
  row.querySelector('#ledgerAccountHeader')?.addEventListener('click', () => {
    cyLedgerGroupByAccount = !cyLedgerGroupByAccount;
    renderDesktopLedger();
  });
}

function syncLedgerPresentation() {
  const row = document.querySelector('.ledger-card thead tr');
  const desktop = String(Boolean(window.cyIsDesktopInteractionWorkspace?.()));
  if (row?.dataset.desktopPresentation !== undefined && row.dataset.desktopPresentation !== desktop) {
    renderDesktopLedger();
  }
}

function ledgerPresentationColumnSpan() {
  // Desktop hides the semantic kind cell. Spanning eight visible columns would
  // create a phantom table column in empty and account-group headings.
  return window.cyIsDesktopInteractionWorkspace?.() ? 7 : 8;
}

function renderLedgerMessage(message, reason = 'status') {
  writeLedgerRows(
    `<tr class="ledger-message-row"><td colspan="${ledgerPresentationColumnSpan()}" class="empty"><div class="ledger-empty-state"><strong>${escapeHtml(String(message || ''))}</strong></div></td></tr>`,
    { reason }
  );
}

function revealSavedTransaction(id, month) {
  if (!window.cyIsDesktopInteractionWorkspace?.() || month !== els.monthFilter?.value
    || !Number.isSafeInteger(id) || id <= 0) return;
  cyLedgerSavedTarget = { id, month };
  // A summary filter must not hide the row the user just successfully saved.
  if (cyLedgerSearch) {
    cyLedgerSearch = '';
    const search = document.querySelector('#ledgerSummarySearch');
    if (search) search.value = '';
    renderDesktopLedger();
  } else scrollToSavedTransaction();
}

function scrollToSavedTransaction() {
  if (!cyLedgerSavedTarget) return;
  if (!window.cyIsDesktopInteractionWorkspace?.() || cyLedgerSavedTarget.month !== els.monthFilter?.value) {
    cyLedgerSavedTarget = null;
    return;
  }
  const row = els.transactionRows?.querySelector(`tr[data-transaction-id="${cyLedgerSavedTarget.id}"]`);
  const wrap = document.querySelector('.ledger-card .table-wrap');
  // Month loading may still be waiting for the POST acknowledgement. The next
  // canonical row render completes the same reveal without another request.
  if (!row || !wrap) return;
  const rowRect = row.getBoundingClientRect();
  const wrapRect = wrap.getBoundingClientRect();
  const headerHeight = wrap.querySelector('thead')?.getBoundingClientRect().height || 0;
  const top = wrap.scrollTop + rowRect.top - wrapRect.top - wrap.clientTop
    - headerHeight - Math.max(0, (wrap.clientHeight - headerHeight - rowRect.height) / 2);
  wrap.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
  cyLedgerSavedTarget = null;
}

function writeLedgerRows(html, detail = {}) {
  if (!els.transactionRows) return;
  els.transactionRows.innerHTML = html;
  window.dispatchEvent(new CustomEvent('cyacc:ledger-rendered', {
    detail: {
      month: els.monthFilter?.value || '',
      ...detail
    }
  }));
  scrollToSavedTransaction();
}
