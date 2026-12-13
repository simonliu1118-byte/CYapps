// 走查修正（V1.10.1，Simon 2026-12-13）：新增第一筆手動比價後，「手動比價」開關要預設打開。
import test from 'node:test';
import assert from 'node:assert/strict';

// chart.js 經 ui.js 在載入時掛事件；這裡只測開關邏輯，給最小的 document 就好。
globalThis.document ??= {querySelectorAll: () => [], addEventListener: () => {}, getElementById: () => null};
const {syncEnabledLines} = await import('../public/chart.js');

test('第一次畫圖：預設線打開，中位數不開', () => {
  const state = {};
  syncEnabledLines(state, ['momo:min', 'momo:mine'], ['momo:min', 'momo:median', 'momo:mine']);
  assert.deepEqual([...state.on].sort(), ['momo:min', 'momo:mine']);
});

test('頁面開著時新增第一筆手動比價：手動比價開關預設打開', () => {
  const state = {};
  syncEnabledLines(state, ['shopee:min'], ['shopee:min', 'shopee:median']);
  syncEnabledLines(state, ['shopee:min', 'shopee:manual'], ['shopee:min', 'shopee:median', 'shopee:manual']);
  assert.equal(state.on.has('shopee:manual'), true);
});

test('使用者自己關掉的線，重畫後維持關著', () => {
  const state = {};
  syncEnabledLines(state, ['shopee:min', 'shopee:manual'], ['shopee:min', 'shopee:manual']);
  state.on.delete('shopee:manual');
  state.on.delete('shopee:min');
  syncEnabledLines(state, ['shopee:min', 'shopee:manual'], ['shopee:min', 'shopee:manual']);
  assert.equal(state.on.has('shopee:manual'), false);
  assert.equal(state.on.has('shopee:min'), false);
});

test('中位數線打開過再重畫，不會被關掉', () => {
  const state = {};
  syncEnabledLines(state, ['momo:min'], ['momo:min', 'momo:median']);
  state.on.add('momo:median');
  syncEnabledLines(state, ['momo:min'], ['momo:min', 'momo:median']);
  assert.equal(state.on.has('momo:median'), true);
});
