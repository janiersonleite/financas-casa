// Contas do dia: seleção dos lembretes a lançar em lote.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../../js/due-today.js');
const R = [{ id: 'a', name: 'Internet', day: 23, amount: 110 }, { id: 'b', name: 'Água', day: 20, amount: 78 }, { id: 'c', name: 'Cartão', day: 23, amount: 900 },
  { id: 'd', name: 'Futura', day: 28, amount: 50 }, { id: 'e', name: 'Sem valor', day: 21, amount: 0 }];
test('pega as vencidas e as de hoje com valor, em ordem de dia; ignora futuras e sem valor', () => {
  assert.deepEqual(D.pick(R, 23).map(r => r.id), ['b', 'a', 'c']);
  assert.deepEqual(D.pick(R, 19), []);
});
test('soma só as marcadas, sem erro de ponto flutuante', () => {
  assert.equal(D.sum(R, ['a', 'b']), 188);
  assert.equal(D.sum([{ id: 'x', amount: 0.1 }, { id: 'y', amount: 0.2 }], ['x', 'y']), 0.3);
});
test('cartão só aparece com 2+ contas; mostra "hoje"/"venceu dia" e escapa nomes', () => {
  assert.equal(D.html(D.pick(R, 23).slice(0, 1), 23), '');
  const h = D.html(D.pick([{ id: '1', name: '<b>x</b>', day: 23, amount: 5 }, { id: '2', name: 'Água', day: 20, amount: 78 }], 23), 23);
  assert.match(h, /2 contas para lançar/); assert.match(h, /venceu dia 20/); assert.match(h, />hoje</); assert.ok(!h.includes('<b>x</b>')); assert.match(h, /due-today-go/);
});
test('integrado à home (cartão, script e lançamento vinculado ao lembrete)', () => {
  const root = path.resolve(__dirname, '..', '..'), rd = f => fs.readFileSync(path.join(root, f), 'utf8');
  assert.match(rd('index.html'), /id="due-today-card"/); assert.match(rd('index.html'), /js\/due-today\.js/);
  assert.match(rd('js/app.js'), /DueToday\.pick\(unpaid, refDay\)/); assert.match(rd('js/app.js'), /reminder_id: r\.id/);
});
