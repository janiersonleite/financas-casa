// Fila offline: lançamentos ainda não enviados ganham a etiqueta "pendente de envio".
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..', '..');
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(path.join(root, 'js', 'utils.js'), 'utf8') + ';this.Utils = Utils;', ctx);
const U = ctx.Utils;
test('pendente = id temporário ou marcado _offline; lançamento normal e nulo não', () => {
  assert.equal(U.isPendingSync({ id: 'temp_1700000000' }), true);
  assert.equal(U.isPendingSync({ id: 'abc', _offline: true }), true);
  assert.equal(U.isPendingSync({ id: 'abc' }), false);
  assert.equal(U.isPendingSync({ id: 123 }), false);
  assert.equal(U.isPendingSync(null), false);
});
test('a lista de lançamentos usa a etiqueta e o app já sincroniza ao reconectar', () => {
  const app = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
  assert.match(app, /Utils\.isPendingSync\(t\) \? '<span[^']*pendente de envio/);
  assert.match(app, /window\.addEventListener\('online',\s+\(\) => this\.onReconnect\(\)\)/);
});
