// Simulador de aporte: matemática (juros compostos) + tela (jsdom, sliders atualizam o resultado).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const Simulator = require('../../js/simulator.js');
const ROOT = path.resolve(__dirname, '..', '..');
const near = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) <= e, `${a} ≉ ${b}`);

test('R$ 500 por 24 meses a 0,8% a.m. ≈ R$ 13.172 (aportado 12.000, rendimento ≈ 1.172)', () => {
  const p = Simulator.project({ monthly: 500, months: 24, ratePct: 0.8 });
  near(p.total, 13171.58); assert.equal(p.invested, 12000); near(p.yield, 1171.58);
});
test('taxa zero: total = aportado; aporte zero: tudo zero', () => {
  assert.deepEqual(Simulator.project({ monthly: 500, months: 12, ratePct: 0 }), { total: 6000, invested: 6000, yield: 0 });
  assert.equal(Simulator.project({ monthly: 0, months: 24, ratePct: 0.8 }).total, 0);
});
test('meses até a meta: 20.000 com 500 a 0,8% = 35; sem rendimento = 40; sem aporte/meta = null', () => {
  assert.equal(Simulator.monthsToTarget({ monthly: 500, ratePct: 0.8, target: 20000 }), 35);
  assert.equal(Simulator.monthsToTarget({ monthly: 500, ratePct: 0, target: 20000 }), 40);
  assert.equal(Simulator.monthsToTarget({ monthly: 0, ratePct: 0.8, target: 20000 }), null);
  assert.equal(Simulator.monthsToTarget({ monthly: 500, ratePct: 0.8, target: 0 }), null);
});
test('coerência: acumulado no prazo calculado já atinge a meta, e um mês antes não', () => {
  const n = Simulator.monthsToTarget({ monthly: 700, ratePct: 1, target: 30000 });
  assert.ok(Simulator.project({ monthly: 700, months: n, ratePct: 1 }).total >= 30000);
  assert.ok(Simulator.project({ monthly: 700, months: n - 1, ratePct: 1 }).total < 30000);
});
test('tela: abre com 500 / 24 meses / 0,8%, recalcula ao mexer nos controles e usa a meta de aporte como ponto de partida', () => {
  const dom = new JSDOM('<body></body>', { runScripts: 'outside-only' });
  const d = dom.window.document;
  d.body.innerHTML = Simulator.html(0);
  Simulator.bind(d);
  assert.equal(d.getElementById('sim-total').textContent.replace(/\s/g, ' '), 'R$ 13.172');
  assert.match(d.getElementById('sim-target-months').textContent, /35 meses/);
  d.getElementById('sim-monthly').value = '1000';
  d.getElementById('sim-card').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(d.getElementById('sim-in').textContent.replace(/\s/g, ' '), 'R$ 24.000');
  assert.match(d.getElementById('sim-target-months').textContent, /≈ 1[5-9] meses/);
  d.body.innerHTML = Simulator.html(1200);
  assert.equal(d.getElementById('sim-monthly').value, '1200');
});
test('a aba Investir inclui o simulador e o botão de cofrinho leva a meta ao formulário', () => {
  const app = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
  assert.match(app, /\$\{Simulator\.html\(goal\)\}/); assert.match(app, /Cofrinhos\.openFormWithTarget\(r\.target, r\.need\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), /js\/simulator\.js/);
});
