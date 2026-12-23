// Fluxo de caixa 30 dias: projeção dia a dia a partir dos lembretes (função pura) + HTML.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Cashflow = require('../../js/cashflow.js');
const behaviorOf = t => (t === 'entrada' ? 'soma' : t === 'saida' ? 'subtrai' : 'neutro');
const base = { behaviorOf, outOfMonth: () => false, isPaidNow: () => false };
const today = new Date(2027, 0, 10);                     // 10/01/2027
const run = (reminders, extra = {}) => Cashflow.project({ ...base, reminders, startBalance: 1000, today, ...extra });
const at = (p, ymd) => p.rows.find(r => r.date === ymd);

test('conta recorrente cai no dia certo e reduz o saldo; entrada aumenta', () => {
  const p = run([{ id: 'a', name: 'Aluguel', day: 15, amount: 600, type: 'saida' }, { id: 'b', name: 'Salário', day: 20, amount: 2000, type: 'entrada' }]);
  assert.equal(at(p, '2027-01-14').balance, 1000);
  assert.equal(at(p, '2027-01-15').balance, 400);
  assert.equal(at(p, '2027-01-20').balance, 2400);
  assert.equal(p.rows.length, 31);
  assert.deepEqual(p.min, at(p, '2027-01-15'));
});
test('a conta de dia 15 repete no mês seguinte dentro da janela de 30 dias (09/02)', () => {
  const p = run([{ id: 'a', name: 'Aluguel', day: 5, amount: 100, type: 'saida' }]);
  assert.equal(at(p, '2027-02-05').delta, -100);
  assert.equal(p.rows.filter(r => r.delta).length, 1);
});
test('lembrete já pago neste mês não conta; no mês seguinte conta de novo', () => {
  const p = run([{ id: 'a', name: 'X', day: 12, amount: 300, type: 'saida' }, { id: 'c', name: 'Y', day: 8, amount: 50, type: 'saida' }], { isPaidNow: r => r.id === 'a' });
  assert.equal(at(p, '2027-01-12').delta, 0);
  assert.equal(at(p, '2027-02-08').delta, -50);        // dia 8 de janeiro já passou; vale o de fevereiro
  assert.equal(at(p, '2027-02-08').events.length, 1);
});
test('dia 31 em mês curto cai no último dia; pontual só na data; fora da duração não entra', () => {
  const p = run([{ id: 'a', name: 'Fim', day: 31, amount: 10, type: 'saida' }, { id: 'b', name: 'Único', notify_date: '2027-01-25', day: 25, amount: 70, type: 'saida' }, { id: 'c', name: 'Acabou', day: 12, amount: 999, type: 'saida' }],
    { outOfMonth: r => r.id === 'c' });
  assert.equal(at(p, '2027-01-31').delta, -10);
  const q = run([{ id: 'a', name: 'Fim', day: 31, amount: 10, type: 'saida' }], { today: new Date(2027, 1, 20) });
  assert.equal(at(q, '2027-02-28').delta, -10);          // fevereiro tem 28 dias
  assert.equal(at(p, '2027-01-25').delta, -70);
  assert.equal(p.rows.reduce((s, r) => s + r.events.filter(e => e.id === 'c').length, 0), 0);
});
test('tipos neutros e valor zero são ignorados; saldo negativo é sinalizado', () => {
  const p = run([{ id: 'a', day: 12, amount: 1500, type: 'saida' }, { id: 'n', day: 13, amount: 99, type: 'neutro' }, { id: 'z', day: 14, amount: 0, type: 'saida' }]);
  assert.equal(p.goesNegative, true); assert.equal(p.min.balance, -500); assert.equal(at(p, '2027-01-13').delta, 0);
  const html = Cashflow.html(p);
  assert.match(html, /ficará negativo|fica negativo/); assert.match(html, /12\/01/);
});
test('sem lembretes: aviso neutro, sem erro; nomes são escapados no HTML', () => {
  assert.match(Cashflow.html(run([])), /Sem contas ou entradas/);
  const x = Cashflow.html(run([{ id: 'a', name: '<img src=x onerror=alert(1)>', day: 12, amount: 5, type: 'saida' }]));
  assert.ok(!x.includes('<img')); assert.ok(x.includes('&lt;img'));
});
test('integrado ao Resumo: cartão, script e chamada em renderSummary', () => {
  const root = path.resolve(__dirname, '..', '..');
  const app = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8'), html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /id="cashflow-card" data-section-id="cashflow"/); assert.match(html, /js\/cashflow\.js/);
  assert.match(app, /this\._renderCashflow\(summary, !!per\)/);
});
