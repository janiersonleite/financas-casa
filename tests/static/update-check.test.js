// Aviso de nova versão: version.json publicado no build + js/update-check.js (jsdom, fetch simulado).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..', '..');
const r = spawnSync(process.execPath, [path.join(__dirname, 'update-check-runner.js')], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
const o = JSON.parse((r.stdout || '').trim().split('\n').pop() || '{}');
test('o runner jsdom terminou sem erro', () => { assert.equal(r.status, 0, r.stderr + (o.erro || '')); });
test('versão publicada diferente: aviso aparece, botão Atualizar liberado, consulta sem cache', () => {
  assert.equal(o.nova.estado, 'outdated'); assert.equal(o.nova.banner, true); assert.equal(o.nova.aplicar, true);
  assert.equal(o.nova.instalada, 'v 2026-12-02 22:01'); assert.equal(o.nova.publicada, 'v 2026-12-23 10:14');
  assert.equal(o.nova.semCache, 'no-store'); assert.equal(o.nova.comTempo, true);
});
test('mesma versão: sem aviso, "em dia"', () => {
  assert.equal(o.emDia.estado, 'current'); assert.equal(o.emDia.banner, false); assert.equal(o.emDia.aplicar, false); assert.match(o.emDia.situacao, /em dia/);
});
test('sem version.json (404) ou sem rede: silêncio, sem aviso falso', () => {
  assert.equal(o.semArquivo.banner, false); assert.match(o.semArquivo.situacao, /não foi possível/);
  assert.equal(o.offline.banner, false); assert.equal(o.offline.publicada, '—');
});
test('tocar na versão abre "Sobre o app" e verifica; Fechar fecha', () => {
  assert.equal(o.rotuloEhBotao, true); assert.equal(o.sobre.aberto, true); assert.match(o.sobre.situacao, /atualiza/); assert.equal(o.fechou, true);
});
test('o build publica version.json com a mesma versão injetada em app.js e o sw.js não o guarda em cache', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'site-'));
  const b = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-site.js'), '--out', out], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, BUILD_TIMESTAMP: '2026-12-23 10:14' } });
  assert.equal(b.status, 0, b.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'version.json'), 'utf8')), { version: '2026-12-23 10:14' });
  assert.match(fs.readFileSync(path.join(out, 'js', 'app.js'), 'utf8'), /const APP_VERSION = '2026-12-23 10:14'/);
  assert.ok(fs.existsSync(path.join(out, 'js', 'update-check.js')));
  assert.match(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8'), /version\.json'\)\) return;/);
  fs.rmSync(out, { recursive: true, force: true });
});
