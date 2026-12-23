// Sem categoria reconhecida o lançamento vai para a categoria padrão escolhida pelo usuário ("Outros" se não escolheu), nunca para a primeira da lista (carteira que não criou "Outros").
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..', '..');
const r = spawnSync(process.execPath, [path.join(__dirname, 'fallback-category-runner.js')], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
const o = JSON.parse((r.stdout || '').trim().split('\n').pop() || '{}');
test('o runner jsdom terminou sem erro', () => { assert.equal(r.status, 0, r.stderr + (o.erro || '')); });
test('toda carteira tem "Outros", no fim da lista e sem duplicar a que já existe', () => {
  assert.deepEqual(o.lista, ['Aditivo da obra', 'Bônus', 'Transporte', 'Outros']);
  assert.deepEqual(o.listaPropria, ['Aditivo da obra', 'Zelo', 'OUTROS']);
  assert.equal(o.semNenhuma, 10);
});
test('descrição não reconhecida cai em "Outros" (janela, texto rápido e vários de uma vez)', () => {
  assert.equal(o.vazio, 'Outros'); assert.equal(o.digitado, 'Outros'); assert.equal(o.texto, 'Outros');
  assert.deepEqual(o.composto, ['Outros', 'Transporte']);
});
test('categoria reconhecida que a carteira não tem também cai em "Outros"', () => { assert.equal(o.categoriaQueNaoTem, 'Outros'); });
test('trocar a descrição desfaz a sugestão anterior, mas não a escolha do usuário', () => {
  assert.equal(o.reconhecida, 'Transporte'); assert.equal(o.mudouDescricao, 'Outros'); assert.equal(o.escolhidaNoAtalho, 'Transporte');
});
test('"Outros" não muda o tipo do lançamento (entrada continua entrada)', () => {
  assert.deepEqual(o.receita, ['Outros', 'entrada']); assert.deepEqual(o.propria, ['OUTROS', 'entrada']);
});
test('editar lançamento de categoria excluída mantém a categoria gravada', () => {
  assert.equal(o.editando, 'Categoria excluída'); assert.equal(o.editandoAposRecarga, 'Categoria excluída'); assert.equal(o.excluidaSomeDepois, false);
});
test('escolher "Outros" à mão desfaz o que foi aprendido errado', () => {
  assert.equal(o.aprendidoErrado, 'Aditivo da obra'); assert.equal(o.depoisDeCorrigir, 'Outros');
});
test('o lançamento é gravado em "Outros"', () => { assert.deepEqual(o.gravado, [['Picolé', 'Outros', 5]]); });
test('"Outros" não pode ser excluída nem renomeada; as demais continuam livres', () => {
  assert.deepEqual(o.podeExcluir, [['Aditivo da obra', true], ['Bônus', true], ['Transporte', true], ['Outros', false]]);
  assert.equal(o.nomeTravado, true); assert.equal(o.novaTravada, false);
});
test('o usuário escolhe a categoria padrão: vale ao digitar, no texto rápido, em vários de uma vez e nos favoritos', () => {
  assert.equal(o.padraoInicial, 'Outros'); assert.deepEqual(o.padraoMarcada, ['Transporte']);
  assert.equal(o.padraoDigitado, 'Transporte'); assert.equal(o.padraoTexto, 'Transporte');
  assert.deepEqual(o.padraoComposto, ['Transporte', 'Outros']); assert.deepEqual(o.favorito, ['Transporte', 'Outros']);
});
test('padrão só de Saída não recebe Entrada (vai para "Outros", sem trocar o tipo) e avisa na janela', () => {
  assert.equal(o.notaVisivel, true); assert.equal(o.padraoEntrada, 'Outros'); assert.equal(o.padraoVoltaSaida, 'Transporte');
  assert.deepEqual(o.padraoReceita, ['Outros', 'entrada']);
});
test('escolher "Outros" de propósito continua valendo; a padrão usada por falta de opção não é aprendida', () => {
  assert.equal(o.outrosEscolhida, 'Outros'); assert.equal(o.naoAprendeu, true);
});
test('a padrão acompanha o novo nome, é por carteira e volta para "Outros" se a categoria for excluída', () => {
  assert.equal(o.padraoRenomeada, 'Locomoção'); assert.equal(o.outraCarteira, ''); assert.deepEqual(o.padraoExcluida, ['', 'Outros', 'Outros']);
});
