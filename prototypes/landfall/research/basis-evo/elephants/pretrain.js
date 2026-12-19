/* Trains the two shapes from circles and writes pretrained.js, the state the page opens in.
   node pretrain.js [rho]   (default 0.95) */
require('./core.js');
const fs = require('fs');
const rho = +process.argv[2] || 0.95;
const A = [EP.circle(0.6), EP.circle(0.6)];
const step = EP.makeTrainer([EP.resample(EP.ELEPHANT, 300), EP.resample(EP.PERSON, 300)]);
let r;
for (let i = 0; i < 5000; i++) r = step(A, { rho, lam: 20, beta: 1e-6, lr: i < 2500 ? 0.01 : i < 4000 ? 0.003 : 0.001, wc: 1, wch: 1 });
const q = EP.jointRatio(A[0], A[1]);
console.log('shape', r.shapeE.toFixed(5), r.shapeP.toFixed(5), 'joint ratio', q.toFixed(4));
const pack = (a) => ({ re: [...a.re].map((v) => +v.toFixed(6)), im: [...a.im].map((v) => +v.toFixed(6)) });
fs.writeFileSync(__dirname + '/pretrained.js', '/* written by pretrain.js (rho ' + rho + ', joint ratio ' + q.toFixed(4) + ') */\nEP.PRE = ' + JSON.stringify({ rho, E: pack(A[0]), P: pack(A[1]) }) + ';\n');
