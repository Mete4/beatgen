// Inlines style.css, logic.js, dx7core.js, audio.js and app.js into dist/index.html, one standalone page for static hosting.
'use strict';
const fs = require('fs');
const path = require('path');

const src = p => fs.readFileSync(path.join(__dirname, 'src', p), 'utf8');
const parts = { CSS: src('style.css'), LOGIC: src('logic.js'), DX7: src('dx7core.js'), AUDIO: src('audio.js'), APP: src('app.js') };
for (const [k, v] of Object.entries(parts)) {
  if (k !== 'CSS' && /<\/script/i.test(v)) throw new Error(k + ' contains a closing script tag');
}
let html = src('index.html');
for (const [k, v] of Object.entries(parts)) {
  const marker = '/*@@' + k + '@@*/';
  if (!html.includes(marker)) throw new Error('missing marker ' + marker);
  html = html.split(marker).join(v);
}
const dist = path.join(__dirname, 'dist');
fs.mkdirSync(dist, { recursive: true });
const out = path.join(dist, 'index.html');
fs.writeFileSync(out, html);
console.log('wrote', out, (html.length / 1024).toFixed(1) + ' KB');
