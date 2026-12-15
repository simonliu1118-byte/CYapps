// Page wiring for the workbench: loads the signed-in user and the shared template list, keeps the preview in sync
// with the form and exports the PNG. Drawing itself lives in compose.js.
import {drawTemplate} from './compose.js';

const $ = id => document.getElementById(id);
const state = {manifest: null, background: null};

async function getJson(path) {
  const response = await fetch(path, {credentials: 'same-origin', cache: 'no-store'});
  if (response.status === 401) { location.href = '/auth/sso/start?next=/'; throw new Error('AUTH_REQUIRED'); }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('IMAGE_LOAD_FAILED'));
    image.src = src;
  });
}

const currentTemplate = () => state.manifest.templates.find(t => t.id === $('template').value);
const currentPlatform = () => state.manifest.platforms.find(p => p.id === $('platform').value);
const values = () => ({title: $('title').value, subtitle: $('subtitle').value});

function render() {
  const template = currentTemplate();
  const platform = currentPlatform();
  if (!template || !platform) return;
  const canvas = $('canvas');
  canvas.width = platform.width;
  canvas.height = platform.height;
  drawTemplate(canvas.getContext('2d'), template, values(), state.background);
}

async function selectTemplate() {
  const template = currentTemplate();
  state.background = null;
  if (template?.background) {
    try { state.background = await loadImage(template.background); }
    catch { $('status').textContent = '底圖載入失敗，請重新整理頁面。'; }
  }
  render();
}

function download() {
  const platform = currentPlatform();
  $('canvas').toBlob(blob => {
    if (!blob) { $('status').textContent = '無法產生圖片。'; return; }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${($('title').value.trim() || '商品圖')}_${platform.name}_${platform.width}x${platform.height}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }, 'image/png');
}

function fillSelect(select, items) {
  select.replaceChildren(...items.map(item => {
    const option = document.createElement('option');
    option.value = item.id;
    option.textContent = item.width ? `${item.name}（${item.width}×${item.height}）` : item.name;
    return option;
  }));
}

async function start() {
  try {
    const [me, manifest] = await Promise.all([getJson('/api/me'), getJson('/templates/manifest.json')]);
    $('who').textContent = `${me.displayName}（${me.employeeNo}）`;
    state.manifest = manifest;
    fillSelect($('template'), manifest.templates);
    fillSelect($('platform'), manifest.platforms);
    $('template').addEventListener('change', selectTemplate);
    $('platform').addEventListener('change', render);
    $('title').addEventListener('input', render);
    $('subtitle').addEventListener('input', render);
    $('download').addEventListener('click', download);
    await selectTemplate();
  } catch (error) {
    if (error.message !== 'AUTH_REQUIRED') $('status').textContent = '載入失敗，請重新整理頁面。';
  }
}

start();
