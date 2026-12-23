// Executado em processo filho. Duração de lembretes: último mês, mês visualizado e texto "até ...".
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
const ctx = dom.getInternalVMContext();
for (const f of ['utils.js', 'storage.js', 'nlp.js', 'insights.js', 'metrics.js', 'favorites.js', 'favorites-ui.js', 'due-today.js', 'future-bills.js', 'restore.js', 'app.js']) new vm.Script(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), { filename: f }).runInContext(ctx);
new vm.Script("var Auth = { user: { id: 'me', email: 'ana@exemplo.com' }, init: () => new Promise(() => {}) };").runInContext(ctx);
const App = new vm.Script('App').runInContext(ctx);
const meses = (r, de, ate) => { const o = []; let [y, m] = de.split('-').map(Number); const [ey, em] = ate.split('-').map(Number);
  while (y < ey || (y === ey && m <= em)) { const ym = `${y}-${String(m).padStart(2, '0')}`; if (!App._reminderOutOfMonth(r, ym)) o.push(ym); m++; if (m > 12) { m = 1; y++; } } return o; };
const IR = { id: 'r1', name: 'Imposto de Renda', day: 20, duration_months: 8, start_month: '2026-05' };
const CRIADO = { id: 'r2', name: 'Criado em maio', day: 20, duration_months: 8, created_at: '2026-05-20T12:00:00' };
const SEMPRAZO = { id: 'r3', name: 'Sem prazo', day: 5, duration_months: 0, created_at: '2026-01-10T12:00:00' };
const FUTURO = { id: 'r4', name: 'Começa em março', day: 5, duration_months: 0, start_month: '2027-03' };
const out = {
  irMeses: meses(IR, '2026-03', '2027-03'),
  criadoMeses: meses(CRIADO, '2026-05', '2027-03'),
  semPrazoMeses: meses(SEMPRAZO, '2026-01', '2027-03').length,
  futuroMeses: meses(FUTURO, '2027-01', '2027-05'),
  irExpiraDez31: App._isReminderExpired(IR, new Date(2026, 11, 31, 23, 59)),
  irExpiraJan1: App._isReminderExpired(IR, new Date(2027, 0, 1, 0, 1)),
  criadoExpiraJan19: App._isReminderExpired(CRIADO, new Date(2027, 0, 19, 12, 0)),
  texto: App._reminderDurationText(IR),
};
console.log(JSON.stringify(out));
process.exit(0);
