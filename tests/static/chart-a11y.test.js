// Gráfico de categorias acessível: paleta Okabe-Ito, textura por fatia e porcentagem no rótulo.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const app = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'app.js'), 'utf8');
test('paleta Okabe-Ito com 8 cores distintas é a usada no donut', () => {
  const m = app.match(/CHART_PALETTE: (\[[^\]]+\])/); assert.ok(m);
  const pal = eval(m[1]);
  assert.equal(new Set(pal).size, 8);
  for (const c of ['#0072B2', '#E69F00', '#009E73', '#D55E00', '#56B4E9', '#CC79A7']) assert.ok(pal.includes(c), c);
  assert.match(app, /const palette = this\.CHART_PALETTE/);
});
test('fatias ganham textura (1 em cada 4 é lisa) e a legenda mostra a porcentagem em fonte maior', () => {
  assert.match(app, /_chartPattern\(color, i\)/); assert.match(app, /const kind = i % 4/);
  assert.match(app, /Math\.round\(\(data\[i\] \/ total\) \* 100\)\}%/);
  assert.match(app, /font: \{ size: 14, weight: '600' \}/);
});
