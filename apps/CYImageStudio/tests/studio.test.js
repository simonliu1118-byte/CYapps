import test from 'node:test';
import assert from 'node:assert/strict';
import {modes,scene,history,layout,limit,toggleZone,applyPreset} from '../public/model.js';
import {parseRows,products,templateColumns} from '../public/batch.js';
import {readFileSync} from 'node:fs';

test('首圖 5 套預設、規格 1、藝廊 4、自由創作，所有欄位可供批次輸入',()=>{
  assert.deepEqual(modes.map(a=>a.length),[5,1,4,1]);
  for(const id of modes.flat()) {
    const d=scene(id);
    assert.equal(new Set(d.layers.map(l=>l.id)).size,d.layers.length);
    for(const l of d.layers) {
      assert.equal(l.fields.length,l.values.length);
      assert.ok(l.fields.every(k=>templateColumns.includes(k)));
      assert.ok(Number.isFinite(l.left)&&Number.isFinite(l.top));
    }
  }
  assert.equal(scene('gallery_layout_1').layers.filter(l=>l.kind==='content').length,3);
  assert.ok(scene('layout_1_select').layers.some(l=>l.id==='select'));
  assert.ok(!scene('layout_1_select').layers.some(l=>l.id==='exclusive'));
});
test('轉入圖像的實際尺寸只套用一次，文字保留左上或中心錨點',()=>{
  const d=applyPreset(scene('layout_1'),{flags:{showTaiwanLogo:false},layers:[
    {id:'logo',width:151,height:289,x:880,y:35,rotation:0,scaleX:.17,scaleY:.17},
    {id:'title1',x:84,y:94,scaleX:.8,scaleY:.8,rotation:5}]});
  const logo=d.layers.find(l=>l.id==='logo');
  assert.deepEqual([logo.width,logo.height,logo.hidden],[151,289,true]);
  assert.equal(d.layers.find(l=>l.id==="title1").size*d.layers.find(l=>l.id==="title1").scaleY,184);
  assert.equal(d.layers.find(l=>l.id==="title1").angle,5);
});
test('避開區域與排版儲存，復原與重做',()=>{
  const h=history(scene('layout_1')),d=h.value;
  const before=layout(d);
  h.checkpoint();
  for(const key of ['ad','discount'])toggleZone(d,key,true);
  d.layers.find(l=>l.id==="title1").values=['私有文字'];
  const saved=layout(d);
  assert.ok(!JSON.stringify(saved).includes('私有文字'));
  const restored=applyPreset(scene(d.mode),saved);
  assert.equal(restored.layers.find(l=>l.id==='features').top,899);
  assert.equal(Math.round(restored.layers.find(l=>l.id==='logo').width),75);
  for(const key of ['ad','discount'])toggleZone(restored,key,false);
  assert.deepEqual(layout(restored),before);
  assert.equal(h.undo().ad,false);assert.equal(h.redo().discount,true);
  assert.equal(limit('商品123',6),'商品12');
});
test('CSV 引號、換行及 Excel 多列貼上，空白版型沿用目前排版，列與列互不干擾',()=>{
  const rows=parseRows('\ufeff商品名稱,圖片檔名,版型\r\n"甲,乙",a.png,spec_layout_1\r\n"丙\n丁",b.jpg,');
  const current=scene('layout_1'),[a,b]=products(rows,current,[]);
  assert.equal(a.doc.layers[0].values[0],'甲,乙');assert.equal(a.filename,'a.png');
  assert.equal(b.doc.layers[0].values[0],'丙\n丁');assert.equal(b.doc.mode,'layout_1');
  assert.notEqual(current.layers[0].values[0],'丙\n丁');
  assert.equal(products(parseRows('甲\ta.png\n乙\tb.png','\t'),current,[]).length,2);
  assert.throws(()=>products([['商品','x','bad']],current,[]),/版型/);
});
test('只有已設定的平台可輸出',()=>{
  const platforms=JSON.parse(readFileSync(new URL('../public/platforms.json',import.meta.url)));
  assert.equal(platforms.length,6);
  assert.deepEqual(platforms.filter(p=>p.width&&p.height).map(p=>p.width),[1080,1000]);
});

