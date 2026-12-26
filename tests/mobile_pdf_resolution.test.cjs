const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {buildSync}=require('../web/node_modules/esbuild');
const [bundle]=buildSync({entryPoints:[path.join(__dirname,'../web/src/lib/mobilePdfResolution.ts')],bundle:true,platform:'node',format:'cjs',write:false}).outputFiles;
const mod={exports:{}};new Function('module','exports',bundle.text)(mod,mod.exports);
const {mobilePdfPixelRatio,mobilePdfRasterUrl}=mod.exports;
const aspect=595/842;

test('phone render uses actual viewport pixel density and bounded zoom canvas',()=>{
  assert.equal(mobilePdfPixelRatio(370,aspect,3),3);
  assert.equal(mobilePdfPixelRatio(740,aspect,2),2);
  assert.equal(mobilePdfPixelRatio(370,aspect,1),2);
  assert.equal(mobilePdfPixelRatio(574,aspect,1),2);
  const ratio=mobilePdfPixelRatio(740,aspect,3);
  assert.ok(740*ratio>2000);
  for(const w of [370,740,1110,2000,5000]){
    const dpr=mobilePdfPixelRatio(w,aspect,3);
    assert.ok(w*w/aspect*dpr*dpr<=6000000+.0001);
    assert.ok(w/aspect*dpr<=4096+.0001);
  }
});
test('tablet zoom increases absolute pixel resolution but caps backing store',()=>{
  const fit=1004*mobilePdfPixelRatio(1004,aspect,3);
  const zoom=1506*mobilePdfPixelRatio(1506,aspect,3,1,true);
  assert.ok(zoom>fit*1.1);
  assert.ok(zoom*zoom/aspect<=8000000+.0001);
});
test('raster fallback changes only owned PNG endpoints and preserves language/version/token',()=>{
  const url='/api/papers/sample/translated-page/2.png?lang=zh-Hans&width=1800&v=2&pr_token=synthetic';
  assert.equal(mobilePdfRasterUrl(url,370,aspect,3),url);
  const higher=mobilePdfRasterUrl(url,740,aspect,3);
  assert.equal(higher,url.replace('1800','2000'));
  const tablet=mobilePdfRasterUrl(url,1506,aspect,3,1,true);
  assert.equal(tablet,url.replace('1800','2200'));
  assert.equal(mobilePdfRasterUrl('blob:synthetic',2000,aspect,3),'blob:synthetic');
  assert.equal(mobilePdfRasterUrl('/static/test.png?width=1600',2000,aspect,3),'/static/test.png?width=1600');
  assert.equal(mobilePdfRasterUrl('/api/papers/sample/page/3.png?width=1600',740,aspect,3),'/api/papers/sample/page/3.png?width=2000');
});
