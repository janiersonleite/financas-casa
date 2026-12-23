// Executado em processo filho: lançamento sem categoria reconhecida, no jsdom, com uma carteira que NÃO tem "Outros".
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const ROOT = path.resolve(__dirname, '..', '..');
const dom = new JSDOM(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
const w = dom.window;
w.Chart = function () { return { destroy() {}, update() {} }; };
w.matchMedia = w.matchMedia || (() => ({ matches: false, addEventListener() {}, addListener() {} }));
w.HTMLElement.prototype.scrollIntoView = () => {};
const ctx = dom.getInternalVMContext();
new vm.Script("var IS_SUPABASE_CONFIGURED = false; var Auth = { user: { id: 'local', email: 'ana@exemplo.com' }, init: () => new Promise(() => {}) }; var PushNotif = { syncSoon() {} };").runInContext(ctx);
for (const f of ['utils.js', 'storage.js', 'nlp.js', 'insights.js', 'metrics.js', 'favorites.js', 'favorites-ui.js', 'due-today.js', 'future-bills.js', 'restore.js', 'app.js']) new vm.Script(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), { filename: f }).runInContext(ctx);
const get = n => new vm.Script(n).runInContext(ctx);
const App = get('App'), Storage = get('Storage'), $ = id => w.document.getElementById(id);
const espera = ms => new Promise(r => setTimeout(r, ms));
const cat = () => $('modal-category').value;
const digita = async txt => { $('modal-description').value = txt; $('modal-description').dispatchEvent(new w.Event('input')); await espera(380); };
const carteira = async lista => {
  const d = Storage._localGet(); d.categories = lista.map(([name, type, keywords = []], i) => ({ id: 'c' + i, name, emoji: '🏷️', keywords, type })); Storage._localSave(d);
  await App.loadCategories();
};
(async () => {
  const out = {};
  App.bindModal();
  await carteira([['Aditivo da obra', 'saida'], ['Transporte', 'saida'], ['Bônus', 'entrada']]);
  out.lista = App.categories.map(c => c.name);

  await App.openModal({ focusValue: true }); out.vazio = cat();
  await digita('Picolé'); out.digitado = cat();
  await digita('Uber centro'); out.reconhecida = cat();
  await digita('Picolé'); out.mudouDescricao = cat();
  App.closeModal();

  await App.openModal({ category: 'Transporte', type: 'saida' }); await digita('Picolé'); out.escolhidaNoAtalho = cat(); App.closeModal();

  $('quick-input').value = 'picolé 5'; App.processQuickInput(); await espera(50); out.texto = cat(); App.closeModal();
  $('quick-input').value = 'pizza 40'; App.processQuickInput(); await espera(50); out.categoriaQueNaoTem = cat(); App.closeModal();
  $('quick-input').value = 'recebi 50 do vizinho'; App.processQuickInput(); await espera(50); out.receita = [cat(), $('modal-type').value]; App.closeModal();

  App.handleCompoundCommand('picolé 5 e uber 20'); out.composto = App._compoundDraft.map(p => p.category); $('compound-modal').classList.add('hidden');

  // editar lançamento cuja categoria foi excluída: mantém a gravada, inclusive se a lista recarregar com a janela aberta
  await App.openModal({ id: 'x1', value: 10, type: 'saida', category: 'Categoria excluída', description: 'Antigo', date: '2026-12-01' });
  out.editando = cat(); await App.loadCategories(); out.editandoAposRecarga = cat(); App.closeModal();
  await App.openModal({}); out.excluidaSomeDepois = [...$('modal-category').options].some(o => o.value === 'Categoria excluída');

  // aprendeu errado antes; escolher "Outros" à mão desfaz
  App._learnCategory('Picolé', 'Aditivo da obra', 2);
  await digita('Picolé'); out.aprendidoErrado = cat();
  $('modal-category').value = 'Outros'; $('modal-category').dispatchEvent(new w.Event('change')); App.closeModal();
  await App.openModal({}); await digita('Picolé'); out.depoisDeCorrigir = cat(); App.closeModal();

  // salvar grava "Outros"
  await App.openModal({}); await digita('Picolé'); $('modal-value').value = '5,00'; await App.saveModal();
  out.gravado = (await Storage.getTransactions()).map(t => [t.description, t.category, t.value]);

  App.renderCategoryList();
  const linhas = [...$('category-list').children];
  out.podeExcluir = linhas.map(l => [l.querySelector('.text-sm').textContent, !!l.querySelector('.cat-del-btn')]);
  App.openCategoryForm(App.categories.find(c => c.name === 'Outros')); out.nomeTravado = $('cat-name-input').readOnly;
  App.openCategoryForm(); out.novaTravada = $('cat-name-input').readOnly;

  // o usuário escolhe a categoria padrão da carteira
  App.bindCategoryUI(); App.renderCategoryList();
  const ds = $('default-category-select'); out.padraoInicial = ds.value;
  const escolhe = nome => { ds.value = nome; ds.dispatchEvent(new w.Event('change')); };
  escolhe('Transporte'); out.padraoMarcada = [...$('category-list').children].filter(l => l.textContent.includes('Categoria padrão')).map(l => l.querySelector('.text-sm').textContent);
  out.notaVisivel = !$('default-category-note').classList.contains('hidden');
  await App.openModal({}); await digita('Sorvete'); out.padraoDigitado = cat();
  w.document.querySelector('[data-type-btn="entrada"]').click(); out.padraoEntrada = cat();
  w.document.querySelector('[data-type-btn="saida"]').click(); out.padraoVoltaSaida = cat();
  $('modal-value').value = '6,00'; $('modal-budget-alert').classList.add('hidden'); await App.saveModal();
  out.naoAprendeu = !App._getLearnedMap()['__exact__:sorvete'];
  $('quick-input').value = 'sorvete 5'; App.processQuickInput(); await espera(50); out.padraoTexto = cat(); App.closeModal();
  $('quick-input').value = 'recebi 50 do vizinho'; App.processQuickInput(); await espera(50); out.padraoReceita = [cat(), $('modal-type').value]; App.closeModal();
  App.handleCompoundCommand('sorvete 5 e recebi 30 do vizinho'); out.padraoComposto = App._compoundDraft.map(p => p.category); $('compound-modal').classList.add('hidden');
  await App.openModal({ category: 'Outros', type: 'saida' }); out.outrosEscolhida = cat(); App.closeModal();
  out.favorito = [App.defaultCategoryFor('saida'), App.defaultCategoryFor('entrada')];
  // renomear acompanha; outra carteira tem a sua; categoria excluída volta para "Outros"
  App.openCategoryForm(App.categories.find(c => c.name === 'Transporte')); $('cat-name-input').value = 'Locomoção'; await App.saveCategoryForm(); out.padraoRenomeada = Storage.getDefaultCategory();
  out.outraCarteira = Storage.getDefaultCategory('f-outra');
  w.confirm = () => true; [...$('category-list').children].find(l => l.textContent.includes('Locomoção')).querySelector('.cat-del-btn').click(); await espera(50);
  out.padraoExcluida = [Storage.getDefaultCategory(), ds.value, App.defaultCategoryFor('saida')];

  // carteira que já tem a sua (qualquer grafia): não duplica
  await carteira([['Aditivo da obra', 'saida'], ['OUTROS', 'saida'], ['Zelo', 'saida']]);
  out.listaPropria = App.categories.map(c => c.name);
  await App.openModal({ type: 'entrada' }); out.propria = [cat(), $('modal-type').value]; App.closeModal();
  // carteira sem nenhuma categoria: continua recebendo as padrão
  await carteira([]); out.semNenhuma = App.categories.length;
  console.log(JSON.stringify(out)); process.exit(0);
})().catch(e => { console.log(JSON.stringify({ erro: e.stack })); process.exit(1); });
