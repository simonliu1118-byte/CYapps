// Only pinned public dependencies. Run before Wrangler collects static assets.
import {mkdir,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const fonts = 'https://raw.githubusercontent.com/google/fonts/99c71a05dd6b9e1224bd42d3ecef52ad91f72f65/ofl/notosanstc/';
const zip = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/';
await mkdir('public/vendor',{recursive:true});
for (const [name,url] of Object.entries({
  'fabric.min.js':'https://cdn.jsdelivr.net/npm/fabric@5.3.0/dist/fabric.min.js',
  'fabric-LICENSE.txt':'https://cdn.jsdelivr.net/npm/fabric@5.3.0/LICENSE',
  'tc.ttf':fonts+'NotoSansTC%5Bwght%5D.ttf', 'OFL.txt':fonts+'OFL.txt',
  'jszip.min.js':zip+'dist/jszip.min.js', 'JSZip-LICENSE.txt':zip+'LICENSE.markdown'
})) {
  const res = await fetch(url);
  if (!res.ok) throw Error(name+' download failed');
  const bytes = Buffer.from(await res.arrayBuffer());
  if (name==='tc.ttf') {
    if (bytes.length!==11941968) throw Error('Noto Sans TC byte size mismatch');
    if (createHash('sha256').update(bytes).digest('hex') !==
      '864727d210d54f2537bbe23b3a839436c3992af72de9322af5270897246bd44f') throw Error('Noto Sans TC checksum mismatch');
  }
  if (name==='fabric.min.js' && (bytes.length!==313283 || createHash('sha256').update(bytes).digest('hex')!==
    '48f8f0915beb512fc7fe1b48c0eeb075dd0803c790efdfd75cd007f9c3eea2ca')) throw Error('Fabric checksum mismatch');
  if (name==='jszip.min.js' && createHash('sha256').update(bytes).digest('hex') !==
    'acc7e41455a80765b5fd9c7ee1b8078a6d160bbbca455aeae854de65c947d59e') throw Error('JSZip checksum');
  await writeFile('public/vendor/'+name,bytes);
}
