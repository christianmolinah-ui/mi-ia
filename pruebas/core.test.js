import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../mi-ia/core.js';

const types = (t) => c.findSensitive(t).map((f) => f.type);

test('detecta datos privados', () => {
  assert.deepEqual(types('escribe a ana.perez@correo.com'), ['CORREO']);
  assert.deepEqual(types('tarjeta 4111 1111 1111 1111'), ['TARJETA']);
  assert.deepEqual(types('llama al +57 300 123 4567'), ['NUMERO']);
  assert.deepEqual(types('mi cédula 1.020.304.050'), ['NUMERO']);
  assert.deepEqual(types('contraseña: perrito'), ['SECRETO']);
  assert.deepEqual(types('la clave del wifi es Casa2026'), ['SECRETO']);
  assert.deepEqual(types('usa gsk_abcdefghijklmnop1234'), ['CLAVE_API']);
  assert.deepEqual(types('ES91 2100 0418 4502 0005 1332'), ['CUENTA']);
});

test('no molesta con texto normal', () => {
  for (const t of ['la clave es estudiar', 'el 2026-12-22 o 22/12/2026', 'cuesta $ 1.500.000', 'vale $1.500.000.000', 'son 25 personas', 'hola']) {
    assert.deepEqual(types(t), [], t);
  }
});

test('ocultar y restaurar', () => {
  const map = {};
  const t = 'de a@b.com para c@d.com y a@b.com';
  const m = c.mask(t, c.findSensitive(t), map);
  assert.equal(m, 'de [CORREO_1] para [CORREO_2] y [CORREO_1]');
  assert.equal(c.unmask(m, map), t);
  assert.equal(c.unmask('[OTRO_1]', map), '[OTRO_1]');
});

test('cifrado: abre con la contraseña y falla con otra', async () => {
  const salt = c.newSalt();
  const s = await c.seal(await c.deriveKey('correcta1', salt), salt, { k: 'secreto ñ' });
  assert.ok(!s.includes('secreto'));
  assert.deepEqual(await c.unseal(await c.deriveKey('correcta1', salt), s), { k: 'secreto ñ' });
  await assert.rejects(async () => c.unseal(await c.deriveKey('otra12345', salt), s));
});

test('solo modelos gratuitos de OpenRouter y sin recolección por defecto', () => {
  assert.deepEqual(c.pickModels('openrouter', ['x/caro', 'z-ai/glm-5.3:free']), ['z-ai/glm-5.3:free']);
  assert.deepEqual(c.buildRequest('openrouter', 'm', [], false).provider, { data_collection: 'deny' });
  assert.equal(c.buildRequest('groq', 'm', [], false).provider, undefined);
});

test('automático evita Gemini salvo que sea la única o se autorice', () => {
  const groq = { auto: true, models: ['g'] }, gemini = { auto: false, models: ['f'] };
  assert.deepEqual(c.candidates('auto', { groq, gemini }).map((x) => x.provider), ['groq']);
  assert.deepEqual(c.candidates('auto', { gemini }).map((x) => x.provider), ['gemini']);
  assert.deepEqual(c.candidates('openrouter|a/b:free', {}), [{ provider: 'openrouter', model: 'a/b:free' }]);
});

test('lee respuestas partidas en trozos', async () => {
  const bytes = new TextEncoder().encode(': ping\n\ndata: {"choices":[{"delta":{"content":"añ"}}]}\n\ndata: {"choices":[{"delta":{"content":"o"}}]}\n\ndata: [DONE]\n\n');
  const body = new ReadableStream({ start(x) { for (const b of bytes) x.enqueue(Uint8Array.of(b)); x.close(); } });
  let out = '';
  for await (const p of c.readStream(body)) out += p;
  assert.equal(out, 'año');
});
