// Seletor "Autor do lançamento (admin)": aparece para admin/dono quando a carteira tem 2+ membros (mesmo criada como "individual").
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..', '..');
const r = spawnSync(process.execPath, [path.join(__dirname, 'author-picker-runner.js')], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
const o = JSON.parse((r.stdout || '').trim().split('\n').pop() || '{}');
test('o runner jsdom terminou sem erro', () => { assert.equal(r.status, 0, r.stderr + (o.erro || '')); });
test('carteira criada como individual que recebeu membro: admin VÊ o seletor, com os membros e o autor atual', () => {
  assert.equal(o.familiaCriadaIndividual.visivel, true);
  assert.equal(o.familiaCriadaIndividual.permitido, true);
  assert.deepEqual(o.familiaCriadaIndividual.opcoes.sort(), ['ana@exemplo.com', 'kaira@exemplo.com']);
  assert.equal(o.familiaCriadaIndividual.valor, 'kaira@exemplo.com');
});
test('carteira compartilhada: admin vê o seletor', () => { assert.equal(o.compartilhadaAdmin.visivel, true); });
test('carteira individual com um só membro: sem seletor', () => { assert.equal(o.individualSoEu.visivel, false); });
test('membro comum (não admin, não dono): sem seletor', () => { assert.equal(o.membroComum.visivel, false); assert.equal(o.membroComum.permitido, false); });
