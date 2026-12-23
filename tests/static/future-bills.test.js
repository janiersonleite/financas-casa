// Faturas futuras: soma das parcelas por mês, queda da fatura e lista de parcelados.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../../js/future-bills.js');
const today = new Date(2027, 0, 10);
const isExp = () => true;
const P = (g, date, value, cur, tot, desc, extra = {}) => ({ installment_group_id: g, date, value, installment_current: cur, installment_total: tot, description: desc, ...extra });
const data = [
  P('n', '2027-01-20', 450, 6, 10, 'Notebook (6/10)'), P('n', '2027-02-20', 450, 7, 10, 'Notebook (7/10)'), P('n', '2027-03-20', 450, 8, 10, 'Notebook (8/10)'), P('n', '2027-04-20', 450, 9, 10, 'Notebook (9/10)'),
  P('s', '2027-01-25', 440, 2, 3, 'Sofá (2/3)'), P('s', '2027-02-25', 440, 3, 3, 'Sofá (3/3)'),
  P('p', '2027-01-05', 999, 1, 2, 'Passada', {}),                                  // antes de hoje: ignorada
  P('r', '2027-02-10', 70, 1, 0, 'Recorrente'),                                      // total 0 = recorrência: fora
  { description: 'Avulso', date: '2027-02-12', value: 10 },                           // sem grupo: fora
];
test('soma por mês (4 meses a partir do atual) e ignora passadas, recorrências e avulsos', () => {
  const r = F.compute(data, today, isExp);
  assert.deepEqual(r.months.map(m => [m.ym, m.total]), [['2027-01', 890], ['2027-02', 890], ['2027-03', 450], ['2027-04', 450]]);
});
test('queda: primeiro mês em que a fatura diminui e quanto sobra por mês', () => {
  const r = F.compute(data, today, isExp);
  assert.deepEqual(r.drop, { ym: '2027-03', total: 450, saves: 440 });
});
test('lista de parcelados com a próxima parcela e ordenada pelo valor; receitas não entram', () => {
  const r = F.compute(data, today, isExp);
  assert.deepEqual(r.items.map(i => [i.name, i.current, i.total]), [['Notebook', 6, 10], ['Sofá', 2, 3]]);
  assert.equal(F.compute(data, today, () => false).any, false);
});
test('HTML: vazio sem parcelas; mês em português; nomes escapados', () => {
  assert.equal(F.html(F.compute([], today, isExp)), '');
  const h = F.html(F.compute([P('x', '2027-02-01', 10, 1, 2, '<img src=x>')], today, isExp));
  assert.ok(!h.includes('<img')); assert.match(h, /Fev/);
  assert.match(F.html(F.compute(data, today, isExp)), /Em Mar as parcelas caem para R\$ 450: sobram R\$ 440 por mês/);
});
test('integrado ao Resumo', () => {
  const root = path.resolve(__dirname, '..', '..'), rd = f => fs.readFileSync(path.join(root, f), 'utf8');
  assert.match(rd('index.html'), /id="future-bills-card"/); assert.match(rd('js/app.js'), /this\._renderFutureBills\(!!per\)/);
});
