// Reserva de emergência: meta de 6 meses de despesas fixas, cofrinho "reserva", cobertura e sugestão mensal.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Reserve = require('../../js/reserve.js');
test('meta = 6 × despesas fixas; cobertura e faltante', () => {
  const r = Reserve.compute({ monthlyCost: 2100, saved: 7800 });
  assert.equal(r.target, 12600); assert.equal(r.remaining, 4800); assert.equal(r.coverage.toFixed(1), '3.7');
  assert.equal(r.monthlyFor12, 400); assert.equal(Math.round(r.pct), 62); assert.equal(r.done, false);
});
test('reserva completa; sem despesas não há meta (cartão vazio)', () => {
  const r = Reserve.compute({ monthlyCost: 1000, saved: 7000 });
  assert.equal(r.done, true); assert.equal(r.pct, 100); assert.equal(r.remaining, 0); assert.match(Reserve.html(r, true), /Reserva completa/);
  assert.equal(Reserve.html(Reserve.compute({ monthlyCost: 0, saved: 50 }), false), '');
});
test('acha o cofrinho "Reserva…" (qualquer caixa) e usa o guardado; sem ele oferece criar', () => {
  const list = [{ id: 'a', name: 'Viagem' }, { id: 'b', name: 'Minha RESERVA de emergência' }];
  const f = Reserve.findSaved(list, c => ({ saved: c.id === 'b' ? 3000 : 1 }));
  assert.deepEqual(f, { found: true, saved: 3000 });
  assert.deepEqual(Reserve.findSaved([{ id: 'a', name: 'Viagem' }], () => ({ saved: 9 })), { found: false, saved: 0 });
  assert.match(Reserve.html(Reserve.compute({ monthlyCost: 2100, saved: 0 }), false), /id="reserve-create"/);
  assert.ok(!Reserve.html(Reserve.compute({ monthlyCost: 2100, saved: 100 }), true).includes('reserve-create'));
});
test('integrado ao Resumo e ao formulário de cofrinho (nome pré-preenchido)', () => {
  const root = path.resolve(__dirname, '..', '..'), rd = f => fs.readFileSync(path.join(root, f), 'utf8');
  assert.match(rd('index.html'), /id="reserve-card" data-section-id="reserve"/); assert.match(rd('index.html'), /js\/reserve\.js/);
  assert.match(rd('js/app.js'), /this\._renderReserve\(cur\)/); assert.match(rd('js/cofrinhos.js'), /openFormWithTarget\(target, months = null, name = ''\)/);
});
