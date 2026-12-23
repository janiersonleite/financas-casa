// Demonstrativo mensal e taxa de poupança (função pura + HTML + integração).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Statement = require('../../js/statement.js');
const deps = {
  behaviorOf: t => ({ entrada: 'soma', saida: 'subtrai', aporte: 'subtrai', resgate: 'soma' }[t] || 'neutro'),
  roleOf: t => ({ aporte: 'aporte', resgate: 'resgate' }[t] || null),
};
const T = (type, value, extra = {}) => ({ type, value, ...extra });

test('soma entradas, fixas (de lembrete), variáveis e investimentos; sobra e taxa de poupança', () => {
  const c = Statement.compute([T('entrada', 5000), T('saida', 1200, { reminder_id: 'r1' }), T('saida', 800), T('saida', 400), T('aporte', 500)], deps);
  assert.deepEqual([c.income, c.fixed, c.variable, c.invest, c.left], [5000, 1200, 1200, 500, 2100]);
  assert.equal(c.rate, 52);                              // (500 + 2100) / 5000
});
test('resgate de investimento não vira entrada; sem entradas a taxa é nula; centavos não acumulam erro', () => {
  assert.equal(Statement.compute([T('resgate', 900), T('saida', 10)], deps).income, 0);
  assert.equal(Statement.compute([T('saida', 10)], deps).rate, null);
  assert.equal(Statement.compute([T('entrada', 0.1), T('entrada', 0.2)], deps).income, 0.3);
});
test('sobra negativa aparece como prejuízo e a taxa pode ser negativa', () => {
  const c = Statement.compute([T('entrada', 1000), T('saida', 1500)], deps);
  assert.equal(c.left, -500); assert.equal(c.rate, -50);
  assert.match(Statement.html(c, [], 'jan'), /−R\$ 500/);
});
test('dica: só aparece quando as variáveis subiram, com a diferença', () => {
  const a = { variable: 1500 }, b = { variable: 1000 };
  assert.equal(Statement.tip(a, b), 500); assert.equal(Statement.tip(b, a), null); assert.equal(Statement.tip(a, null), null);
});
test('HTML: mostra taxa, comparação com meses anteriores e dica; escapa nada de usuário', () => {
  const cur = Statement.compute([T('entrada', 5000), T('saida', 2000), T('aporte', 500)], deps);
  const prev = Statement.compute([T('entrada', 5000), T('saida', 1500), T('aporte', 500)], deps);
  const h = Statement.html(cur, [{ label: 'nov', rate: prev.rate, cur: prev }], 'dez');
  assert.match(h, /Taxa de poupança/); assert.match(h, /60%/); assert.match(h, /70%/); assert.match(h, /nov/); assert.match(h, /voltassem ao nível do mês anterior/); assert.match(h, /id="statement-pdf"/);
});
test('integrado ao Resumo: cartão, script, chamada e exportação PDF', () => {
  const root = path.resolve(__dirname, '..', '..');
  const app = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8'), html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /id="statement-card" data-section-id="statement"/); assert.match(html, /js\/statement\.js/);
  assert.match(app, /this\._renderStatement\(txns, !!per\)/); assert.match(app, /exportStatementPDF\(\)/);
});
