// Lembrete com duração: aparece do mês de início até o ÚLTIMO mês (início + N − 1), também ao navegar para meses futuros.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..', '..');
const r = spawnSync(process.execPath, [path.join(__dirname, 'reminder-duration-runner.js')], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
const o = JSON.parse((r.stdout || '').trim().split('\n').pop() || '{}');
test('o runner jsdom terminou sem erro', () => { assert.equal(r.status, 0, r.stderr + (o.erro || '')); });
test('início mai/2026 + 8 meses: aparece de mai a dez/2026; não em abr/2026 nem em jan/2027', () => {
  assert.deepEqual(o.irMeses, ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
});
test('sem mês de início explícito (usa a criação): 8 meses a partir do mês de criação', () => {
  assert.deepEqual(o.criadoMeses, ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
});
test('sem prazo aparece em todos os meses; início futuro explícito só a partir dele', () => {
  assert.equal(o.semPrazoMeses, 15);
  assert.deepEqual(o.futuroMeses, ['2027-03', '2027-04', '2027-05']);
});
test('expira só depois do último mês (31/12 ainda vale; 01/01 já não), mesmo quando criado no meio do mês', () => {
  assert.equal(o.irExpiraDez31, false);
  assert.equal(o.irExpiraJan1, true);
  assert.equal(o.criadoExpiraJan19, true);
});
test('texto "até ..." mostra o último mês (dez), não o mês seguinte', () => { assert.match(o.texto, /dez/i); });
