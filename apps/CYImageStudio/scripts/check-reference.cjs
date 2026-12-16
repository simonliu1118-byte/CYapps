const {chromium}=require('playwright');
const ref=require('../tests/fixtures/gas-reference.json');
(async()=>{
  const browser=await chromium.launch({channel:'chrome'});
  try{
    const page=await browser.newPage();
    await page.route('**/*',r=>{
      const path=new URL(r.request().url()).pathname;
      return path==='/'?r.fulfill({contentType:'text/html',body:'<link rel="stylesheet" href="/styles.css"><script src="/vendor/fabric.min.js"></script>'}):r.fulfill({path:'public'+path});
    });
    await page.goto('https://studio.test/');
    const errors=await page.evaluate(async ref=>{
      const {scene,toggleZone}=await import('/model.js');
      const {ready,object,image,constrain}=await import('/compose.js');
      await ready();
      const assets=new Map([['warning',await image('/spec-warning.png')]]);
      const c=new fabric.StaticCanvas(null,{width:1080,height:1080,renderOnAddRemove:false,enableRetinaScaling:false});
      const errors=[];
      function check(id,actual,expected){
        for(const [k,v] of Object.entries(expected)) if(typeof v==='number'){
          const delta=actual[k]-v;
          if(!(Math.abs(delta)<=1)) errors.push(id+'.'+k+' delta='+delta.toFixed(2));
        }
      }
      for(const [mode,items] of Object.entries(ref.elements)){
        const [base,ad]=mode.split('+');
        const doc=scene(base==='gallery'?'gallery_layout_1':base);
        if(ad)toggleZone(doc,'ad',true);
        for(const [id,expected] of Object.entries(items)){
          const l=doc.layers.find(l=>l.id===id);
          l.values=l.hints;
          const o=object(l,assets,false,true);
          constrain(o,doc);
          c.clear();c.add(o);c.renderAll();
          check(mode+'/'+id+'/object',o.getBoundingRect(true,true),expected.object);
          const data=c.getContext().getImageData(0,0,1080,1080).data;
          let left=1080,top=1080,right=-1,bottom=-1;
          for(let i=0;i<1080*1080;i++) if(data[4*i+3]>127){
            const x=i%1080,y=Math.floor(i/1080);
            left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
          }
          check(mode+'/'+id+'/ink',{left,top,right,bottom},expected.ink);
        }
      }
      for(const [id,expected] of Object.entries(ref.images)){
        if(id.startsWith('_'))continue;
        const doc=scene(({galleryBadge:'gallery_layout_1',select:'layout_1_select',exclusive:'layout_1_exclusive'})[id]||'layout_1');
        if(id.includes('+'))toggleZone(doc,'discount',true);
        const matches=doc.layers.filter(l=>l.id.startsWith(id.split('+')[0]));
        if(!matches.length)errors.push(id+' missing');
        for(const l of matches){
          l.hidden=false;
          assets.set(l.asset,document.createElement('canvas'));
          const o=object(l,assets,false,true);
          check(id+'/'+l.id,{left:o.left,top:o.top,width:o.getScaledWidth(),height:o.getScaledHeight()},expected);
        }
      }
      return errors;
    },ref);
    if(errors.length)throw Error(errors.join('\n'));
    console.log('GAS reference: 12 groups and image positions within 1px');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
