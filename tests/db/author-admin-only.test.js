// Autor do lançamento só muda por admin/dono (migration 20261202000001). Postgres LOCAL de teste; dados fictícios.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestDb } = require('./harness');
const { A, B, C, D, F, TX_A, seed } = require('./seed');
let db;
test.before(async () => { db = await createTestDb(); await seed(db); });
test.after(async () => { await db.close(); });
const set = (u, email) => db.as(u, async c => {
  const r = await db.try(c, `update transactions set inserted_by_email=$1 where id=$2 returning id`, [email, TX_A]);
  return r;
});

test('admin troca o autor para um membro; resultado persiste', async () => {
  const r = await set(B, C.email);
  assert.equal(r.ok, true, r.error); assert.equal(r.rowCount, 1);
});
test('dono (A) também troca, inclusive para ele mesmo', async () => {
  const r = await set(A, A.email); assert.equal(r.ok, true, r.error); assert.equal(r.rowCount, 1);
});
test('membro comum NÃO troca o autor, nem do próprio lançamento', async () => {
  await db.admin.query(`insert into transactions(id,user_id,financa_id,value,type,category,description) values ('00000000-0000-0000-0000-0000000000c1',$1,$2,5,'saida','Outros','do C')`, [C.id, F]);
  const r = await db.as(C, c => db.try(c, `update transactions set inserted_by_email=$1 where id='00000000-0000-0000-0000-0000000000c1' returning id`, [A.email]));
  assert.equal(r.ok, false); assert.equal(r.code, '42501');
});
test('admin não define autor que não é membro da carteira', async () => {
  const r = await set(B, 'estranho@teste.com'); assert.equal(r.ok, false); assert.equal(r.code, '23514');
});
test('editar outros campos continua permitido ao membro (sem mexer no autor)', async () => {
  const r = await db.as(C, c => db.try(c, `update transactions set description='ok' where id='00000000-0000-0000-0000-0000000000c1' returning id`));
  assert.equal(r.ok, true, r.error); assert.equal(r.rowCount, 1);
});
test('SQL sem usuário (SQL Editor/service_role) continua podendo corrigir', async () => {
  await db.admin.query(`update transactions set inserted_by_email='qualquer@teste.com' where id=$1`, [TX_A]);
});
