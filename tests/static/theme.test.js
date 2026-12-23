// Tema escuro: escolha (auto/claro/escuro) com persistência, resolução pelo aparelho e CSS de apoio.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..', '..');
const code = fs.readFileSync(path.join(root, 'js', 'theme.js'), 'utf8').replace('if (typeof document !== \'undefined\') Theme.init();', '');
function make(prefDark, saved) {
  const store = saved ? { app_theme: saved } : {};
  const el = { dataset: {} }, meta = { c: '', setAttribute(k, v) { this.c = v; } };
  const ctx = vm.createContext({ localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } },
    matchMedia: () => ({ matches: prefDark }), document: { documentElement: el, querySelector: () => meta, querySelectorAll: () => [] } });
  vm.runInContext(code + ';this.Theme = Theme;', ctx);
  return { T: ctx.Theme, el, meta, store };
}
test('automático segue o aparelho; claro e escuro ignoram o aparelho', () => {
  assert.equal(make(true).T.resolved(), 'dark'); assert.equal(make(false).T.resolved(), 'light');
  assert.equal(make(true, 'light').T.resolved(), 'light'); assert.equal(make(false, 'dark').T.resolved(), 'dark');
});
test('set grava, aplica data-theme e a cor da barra do navegador; valor inválido vira automático', () => {
  const m = make(false); m.T.set('dark');
  assert.equal(m.store.app_theme, 'dark'); assert.equal(m.el.dataset.theme, 'dark'); assert.equal(m.meta.c, '#0b1f17');
  m.T.set('light'); assert.equal(m.el.dataset.theme, 'light'); assert.equal(m.meta.c, '#065f46');
  m.T.set('xyz'); assert.equal(m.store.app_theme, 'auto');
});
test('index.html: script no head, CSS escuro com as classes principais e seletor no Sobre o app', () => {
  const h = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.ok(h.indexOf('js/theme.js') < h.indexOf('</head>'));
  for (const c of ['.bg-white', '.text-gray-800', '.border-gray-100', '--clr-bg: #08150f']) assert.ok(h.includes('html[data-theme="dark"]') && h.includes(c), c);
  for (const o of ['auto', 'light', 'dark']) assert.ok(h.includes(`data-theme-opt="${o}"`), o);
});
