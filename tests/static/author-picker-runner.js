// Executado em processo filho. Cenários do seletor "Autor do lançamento (admin)" no modal de edição.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const ROOT = path.resolve(__dirname, '..', '..');
const dom = new JSDOM(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
const w = dom.window, d = w.document;
w.Chart = function () { return { destroy() {}, update() {} }; };
w.matchMedia = w.matchMedia || (() => ({ matches: false, addEventListener() {}, addListener() {} }));
const ctx = dom.getInternalVMContext();
for (const f of ['utils.js', 'storage.js', 'nlp.js', 'insights.js', 'metrics.js', 'favorites.js', 'favorites-ui.js', 'due-today.js', 'future-bills.js', 'restore.js', 'app.js']) new vm.Script(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), { filename: f }).runInContext(ctx);
new vm.Script("var Auth = { user: { id: 'me', email: 'ana@exemplo.com' }, init: () => new Promise(() => {}) };").runInContext(ctx);
const get = n => new vm.Script(n).runInContext(ctx);
const App = get('App'), Storage = get('Storage'), Auth = get('Auth');

const F = (n, type, owner) => ({ id: n + '0000000-0000-4000-8000-000000000000', name: n, type, owner_id: owner });
const IND = F('a', 'individual', 'me');           // individual, só eu
const FAM = F('b', 'individual', 'me');           // criada como individual, recebeu a Kaira (caso real)
const COMP = F('c', 'compartilhada', 'me');
const ALHEIA = F('d', 'compartilhada', 'dono');   // eu sou só membro
const members = {
  [IND.id]: [{ user_id: 'me', email: 'ana@exemplo.com', role: 'admin' }],
  [FAM.id]: [{ user_id: 'me', email: 'ana@exemplo.com', role: 'admin' }, { user_id: 'kaira', email: 'kaira@exemplo.com', role: 'membro' }],
  [COMP.id]: [{ user_id: 'me', email: 'ana@exemplo.com', role: 'admin' }, { user_id: 'kaira', email: 'kaira@exemplo.com', role: 'membro' }],
  [ALHEIA.id]: [{ user_id: 'dono', email: 'dono@exemplo.com', role: 'admin' }, { user_id: 'me', email: 'ana@exemplo.com', role: 'membro' }],
};
(async () => {
  App.financas = [IND, FAM, COMP, ALHEIA];
  Object.defineProperty(Storage, 'isCloud', { get: () => true });
  Storage.getMembers = async fid => members[fid] || [];
  const roda = async (f, autor = 'kaira@exemplo.com') => {
    App.editingId = 'tx-1'; App.activeFinanca = f;
    await App._setupAuthorPicker({ financa_id: f.id, inserted_by_email: autor });
    const wrap = d.getElementById('modal-author-wrap'), sel = d.getElementById('modal-author');
    return { visivel: !wrap.classList.contains('hidden'), opcoes: [...sel.options].map(o => o.value), valor: sel.value, permitido: App._authorAllowed };
  };
  const out = {};
  out.individualSoEu = await roda(IND, 'ana@exemplo.com');
  out.familiaCriadaIndividual = await roda(FAM);
  out.compartilhadaAdmin = await roda(COMP);
  out.membroComum = await roda(ALHEIA);
  console.log(JSON.stringify(out));
  process.exit(0);
})().catch(e => { console.log(JSON.stringify({ erro: String(e && e.stack || e) })); process.exit(1); });
