// Alerta de orçamento ao lançar: função pura + integração com o modal.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Budget = require('../../js/budget.js');
const isExpense = t => t.kind === 'out';
const today = new Date(2026, 11, 20);                         // 20/12/2026
const T = (category, value, extra = {}) => ({ category, value, kind: 'out', ...extra });
const run = (over = {}) => Budget.check({ goals: { Mercado: 1000 }, category: 'Mercado', value: 180, date: '2026-12-20', today, isExpense,
  monthTxns: [T('Mercado', 740)], ...over });

test('740 gastos + 180 = 92% de 1.000: aviso amarelo, sobram 80, com média por dia', () => {
  const r = run();
  assert.equal(r.level, 'warning'); assert.equal(Math.round(r.pct), 92); assert.equal(r.remaining, 80); assert.equal(r.daysLeft, 12);
  assert.equal(Math.round(r.perDay), 7);
  assert.match(Budget.message(r), /92%/); assert.match(Budget.message(r), /Sobram R\$ 80/);
});
test('passou de 100%: vermelho com o quanto estoura; exatamente 100% e abaixo de 80% não é erro/alerta indevido', () => {
  const r = run({ monthTxns: [T('Mercado', 900)] });
  assert.equal(r.level, 'danger'); assert.match(Budget.message(r), /Estoura em R\$ 80/);
  assert.equal(run({ monthTxns: [T('Mercado', 200)] }), null);                 // 380/1000 = 38%
  assert.equal(run({ monthTxns: [T('Mercado', 820)] }).level, 'warning');      // exatos 100%
});
test('sem meta, outra categoria, receita e o próprio lançamento em edição não contam', () => {
  assert.equal(run({ goals: {} }), null);
  assert.equal(run({ category: 'Lazer' }), null);
  assert.equal(run({ monthTxns: [T('Mercado', 740, { kind: 'in' })] }), null);
  assert.equal(run({ monthTxns: [T('Mercado', 740, { id: 'x' })], ignoreId: 'x' }), null);
});
test('mês que não é o atual não calcula média por dia; categoria é escapada na mensagem', () => {
  assert.equal(run({ date: '2026-11-10' }).perDay, null);
  assert.ok(!Budget.message({ ...run(), category: '<img onerror=1>' }).includes('<img'));
});
test('integrado ao salvar do modal (segundo toque lança mesmo assim) e ao HTML', () => {
  const root = path.resolve(__dirname, '..', '..'), rd = f => fs.readFileSync(path.join(root, f), 'utf8');
  assert.match(rd('js/app.js'), /if \(!\(await this\._budgetConfirmOk\(value\)\)\) return;/);
  assert.match(rd('js/app.js'), /if \(this\._budgetSeen === sig\) return true;/);
  assert.match(rd('index.html'), /id="modal-budget-alert"/); assert.match(rd('index.html'), /js\/budget\.js/);
});
