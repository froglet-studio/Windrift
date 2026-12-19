/* index.html = page.html with core.js and pretrained.js inlined (one self-contained file to publish). */
const fs = require('fs');
const d = __dirname, r = (f) => fs.readFileSync(d + '/' + f, 'utf8');
fs.writeFileSync(d + '/index.html', r('page.html').replace('/*CORE*/', () => r('core.js')).replace('/*PRE*/', () => r('pretrained.js')));
console.log('wrote index.html');
