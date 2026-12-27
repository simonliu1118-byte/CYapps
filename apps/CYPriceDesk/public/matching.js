// 看圖判斷的設定（資料庫頁最上面，只有管理員看得到這一頁）：連接 GPT、選由誰看圖、關閉／試跑／全部。
import {$, api, esc, toast} from './ui.js';

const PATH = '/api/admin/matching';
const LINK = {none: ['尚未連接', ''], connected: ['已連接', 'success'], expired: ['需要重新連接', 'danger']};
const MODES = [['off', '關閉', '照原本的方式，由人確認'], ['trial', '試跑', '只有下面填的品號'], ['on', '全部', '每一件有商品照的商品']];
let info = null, agents = null, connecting = '';

function render(error = '') {
  const [state, tone] = LINK[info.link.state], connected = info.link.state === 'connected';
  const names = agents ?? [{name: info.agent, label: info.agent}];
  const options = names.some(a => a.name === info.agent) ? names : [{name: info.agent, label: `${info.agent}（清單裡沒有）`}, ...names];
  const missing = info.trial.filter(t => !t.photo);
  $('match-body').innerHTML = `<section class="panel"><div class="panel-head"><h2>GPT 看圖判斷</h2><span class="chip ${tone}">${state}</span></div>
    <p class="muted">拿 CY Web 的商品照和賣場的圖片比對，有把握是同一件的直接計入比價，沒把握的留給你確認。沒有商品照的商品不受影響。</p>
    <div class="db-stats">
      <div><span>有商品照的商品</span><strong>${info.photos} 件</strong></div>
      <div><span>等看圖的賣場</span><strong>${info.waiting} 筆</strong></div>
      <div><span>正在看</span><strong>${info.open} 批</strong><small>${info.lastAnswered === null ? '還沒有送過' : info.lastAnswered ? '上一批有回答' : '上一批沒有回答'}</small></div>
    </div>
    ${info.ready ? '' : '<div class="notice warning">網站還沒有設定加密金鑰，要重新部署一次才能連接。</div>'}
    ${info.link.problem ? `<div class="notice error">上一次沒有送成功：${esc(info.link.problem)}</div>` : ''}
    <div id="match-error" class="form-error" role="alert"${error ? '' : ' hidden'}>${esc(error)}</div>
    ${connecting ? `<div class="notice">按「前往核准」，在 Offhand 的頁面按允許，再回來按「我已經允許」。這個連結 10 分鐘內有效。<br>
        <a class="btn primary" href="${esc(connecting)}" target="_blank" rel="noopener noreferrer">前往核准</a>
        <button type="button" class="btn" data-match="check">我已經允許</button>
        <button type="button" class="btn" data-match="cancel">取消</button></div>`
      : `<p><button type="button" class="btn${connected ? '' : ' primary'}" data-match="connect" ${info.ready ? '' : 'disabled'}>${connected || info.link.state === 'expired' ? '重新連接' : '連接 GPT（Offhand）'}</button>
        ${info.link.state === 'none' ? '' : '<button type="button" class="btn" data-match="disconnect">中斷連接</button>'}</p>`}
    <form id="match-form" class="form-grid">
      <label>由誰看圖<select name="agent" ${connected ? '' : 'disabled'}>${options.map(a => `<option value="${esc(a.name)}"${a.name === info.agent ? ' selected' : ''}>${esc(a.label === a.name ? a.name : `${a.label}（${a.name}）`)}</option>`).join('')}</select>
        <small class="muted">${agents ? '這是 Offhand 上能接工作的 AI' : connected ? '清單讀取中' : '連接後可以選'}</small></label>
      <label>使用範圍<select name="mode">${MODES.map(([value, label, text]) => `<option value="${value}"${value === info.mode ? ' selected' : ''}>${label}：${text}</option>`).join('')}</select>
        <small class="muted">關閉後，正在等看圖的賣場會回到「待確認」</small></label>
      <label class="wide">試跑的 CY Web 品號<textarea name="trial" rows="4" placeholder="一行一個，最多 ${info.trialMax} 個">${esc(info.trial.map(t => t.itemNo).join('\n'))}</textarea>
        <small class="muted">${missing.length ? `還沒有商品照，暫時不會看：${esc(missing.map(t => `${t.itemNo} ${t.name}`).join('、'))}` : '只有「試跑」時會用到'}</small></label>
      <div class="wide"><button class="btn primary" type="submit">儲存</button></div>
    </form></section>`;
}
const fail = error => render(error.message);

async function load() {
  try { info = await api('GET', PATH); } catch (error) { $('match-body').innerHTML = `<div class="notice error">${esc(error.message)}</div>`; return; }
  render();
  await loadAgents();
}
// 重畫會清掉還沒儲存的字，所以清單讀到時只換選單。
async function loadAgents() {
  if (info.link.state !== 'connected') return;
  try { ({agents} = await api('GET', PATH + '/agents')); } catch (error) { fail(error); return; }
  const keep = Object.fromEntries(new FormData($('match-form')));
  render();
  $('match-form').elements.mode.value = keep.mode;
  $('match-form').elements.trial.value = keep.trial;
}

const ACTIONS = {
  async connect() { ({link: connecting} = await api('POST', PATH + '/link')); render(); },
  async check() {
    const {state} = await api('POST', PATH + '/link/check');
    if (state === 'waiting') return render('Offhand 還沒收到你的允許。按了允許之後，等幾秒再按一次。');
    connecting = '';
    if (state !== 'connected') return render(state === 'denied' ? '你在 Offhand 按了不允許，沒有連接。' : '連結已經過期，請再按一次連接。');
    toast('已連接 GPT');
    await load();
  },
  cancel() { connecting = ''; render(); },
  async disconnect() {
    if (!confirm('確定中斷連接？之後不會再把賣場交給 GPT 看，已經看過的結果會留著。')) return;
    info = await api('DELETE', PATH + '/link'); agents = null; render(); toast('已中斷連接');
  }
};
$('match-body').addEventListener('click', async e => {
  const button = e.target.closest('[data-match]');
  if (!button) return;
  button.disabled = true;
  try { await ACTIONS[button.dataset.match](); } catch (error) { fail(error); }
});
$('match-body').addEventListener('submit', async e => {
  e.preventDefault();
  const {agent, mode, trial} = e.target.elements, button = e.target.querySelector('button[type=submit]');
  button.disabled = true;
  try {
    info = await api('PUT', PATH, {agent: agent.value, mode: mode.value, trial: trial.value.split(/[\s,、，]+/).filter(Boolean)});
    render(); toast('已儲存看圖判斷設定');
  } catch (error) { $('match-error').textContent = error.message; $('match-error').hidden = false; button.disabled = false; }
});

const route = () => { if (location.hash === '#database') load(); };
window.addEventListener('hashchange', route);
route();
