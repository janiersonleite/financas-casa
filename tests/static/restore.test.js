// Importar sem duplicar: compara com o que já existe (data + valor + descrição), um-para-um.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../../js/restore.js');
const T = (date, value, description) => ({ date, value, description });
test('o que já existe é ignorado; o novo é importado (ignora caixa, acento e espaços)', () => {
  const existing = [T('2026-12-01', 50, 'Padaria'), T('2026-12-02', 120.5, 'Mercado Pão de Açúcar')];
  const parsed = [T('2026-12-01', 50, '  padaria '), T('2026-12-02', '120.50'.replace(',', '.') * 1, 'mercado pao de acucar'), T('2026-12-03', 30, 'Novo')];
  const r = R.split(parsed, existing);
  assert.deepEqual(r.fresh.map(t => t.description), ['Novo']); assert.equal(r.dup.length, 2);
});
test('contagem um-para-um: duas compras idênticas na planilha e uma na carteira importam uma', () => {
  const r = R.split([T('2026-12-01', 10, 'Café'), T('2026-12-01', 10, 'Café')], [T('2026-12-01', 10, 'Café')]);
  assert.equal(r.fresh.length, 1); assert.equal(r.dup.length, 1);
});
test('valor negativo do backup (saída) casa com o valor positivo da carteira; datas/valores diferentes não casam', () => {
  assert.equal(R.split([T('2026-12-01', -50, 'Padaria')], [T('2026-12-01', 50, 'Padaria')]).dup.length, 1);
  assert.equal(R.split([T('2026-12-02', 50, 'Padaria')], [T('2026-12-01', 50, 'Padaria')]).fresh.length, 1);
  assert.equal(R.split([T('2026-12-01', 51, 'Padaria')], [T('2026-12-01', 50, 'Padaria')]).fresh.length, 1);
});
test('mensagem de confirmação informa novos e já existentes; fluxo integrado ao confirmImport', () => {
  const m = R.message(5, { fresh: [1, 2], dup: [1, 2, 3] }, '💰 Casa');
  assert.match(m, /2 lançamentos novos/); assert.match(m, /3 já existem/); assert.match(m, /de 5 na planilha/);
  const root = path.resolve(__dirname, '..', '..'), app = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
  assert.match(app, /Restore\.split\(parsedAll, existing\)/); assert.match(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), /js\/restore\.js/);
});
