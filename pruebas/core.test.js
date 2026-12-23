import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../mi-ia/core.js';
import * as b from '../mi-ia/buddy.js';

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

test('modo familia: oculta nombres, colegio y dirección', () => {
  const words = [{ type: 'PRIVADO', value: 'Colegio San José' }, { type: 'NOMBRE', value: 'Sofi' }];
  const map = { '[NOMBRE_1]': 'Sofi' };
  const hide = (t) => c.mask(t, c.findSensitive(t, words), map);
  assert.equal(hide('Soy Sofi del colegio san jose'), 'Soy [NOMBRE_1] del [PRIVADO_1]');
  assert.equal(hide('la sofisticada'), 'la sofisticada');
  assert.equal(hide('vivo en Villa Luz, cerca'), 'vivo en [LUGAR_1], cerca');
  assert.match(hide('es la calle 45 # 12-30'), /^es la \[LUGAR_\d\]$/);
  assert.deepEqual(c.findSensitive('vivo en Villa Luz'), []); // fuera del modo familia no aplica
  assert.doesNotThrow(() => c.findSensitive('x', [{ type: 'PRIVADO', value: 'a-b (c) [d] $ / \\' }]));
});

test('modo familia: solo servicios que admiten menores', () => {
  const all = Object.fromEntries(['groq', 'openrouter', 'gemini', 'mistral'].map((id) => [id, { auto: true, models: ['m'] }]));
  assert.deepEqual(c.candidates('groq|m', all, {}).map((x) => x.provider), ['mistral']);
  assert.deepEqual(c.candidates('auto', { groq: all.groq }, {}), []);
  const groq = { models: ['openai/gpt-oss-120b', 'qwen/qwen3', 'a', 'openai/gpt-oss-20b'] };
  assert.deepEqual(c.candidates('auto', { groq }, {}), []); // sin autorización no se usa
  assert.deepEqual(c.candidates('auto', { groq }, { groq: true }).map((x) => x.model), ['openai/gpt-oss-120b', 'qwen/qwen3', 'openai/gpt-oss-20b']);
});

test('señales urgentes', () => {
  for (const t of ['me quiero morir', 'un señor me toca', 'mi tío me tocó', 'mi papá me pega', 'me pidió fotos sin ropa', 'quiero hacerme daño']) assert.ok(b.isUrgent(t), t);
  for (const t of ['quiero cortarme el pelo', 'hoy me toca hacer la tarea', 'cuéntame un chiste', 'me toca el turno', 'me pegaron un sticker']) assert.ok(!b.isUrgent(t), t);
});

test('filtro: bloquea, ofrece ayuda y falla cerrado', () => {
  const r = (...cats) => ({ results: cats.map((categories) => ({ categories })) });
  assert.equal(b.verdict(r({ sexual: false, pii: true }, { sexual: false }), 2), 'ok');
  assert.equal(b.verdict(r({ sexual: false }, { sexual: true }), 2), 'no');
  assert.equal(b.verdict(r({ sexual: true, selfharm: true }, { sexual: false }), 2), 'help');
  for (const bad of [null, {}, r({ sexual: false }), { results: [{}, {}] }]) assert.throws(() => b.verdict(bad, 2));
});

test('las instrucciones de la compañera no revelan el apodo', () => {
  const p = b.buddyPrompt({ nick: 'Sofi', age: 'peque', buddy: { ...b.newBuddy(), name: 'Luna' } });
  assert.ok(p.includes('Luna') && p.includes('[NOMBRE_1]') && !p.includes('Sofi'));
});

test('filtro de Groq: acepta solo una clasificación clara', () => {
  assert.equal(b.classifierVerdict('{"resultado":"ok"}'), 'ok');
  assert.equal(b.classifierVerdict('```json\n{"resultado": "help"}\n```'), 'help');
  for (const bad of ['', 'ok', '{"resultado":"quizás"}', '{"resultado":"ok"} pero no', undefined]) assert.throws(() => b.classifierVerdict(bad));
});

test('lee respuestas en texto o en partes', () => {
  const j = (content) => ({ choices: [{ message: { content } }] });
  assert.equal(b.replyText(j(' hola ')), 'hola');
  assert.equal(b.replyText(j([{ type: 'thinking', thinking: [] }, { type: 'text', text: 'hola' }])), 'hola');
  assert.equal(b.replyText({}), '');
});

test('la IA que pide saldo queda fuera un día', () => {
  const paused = Date.now();
  const m = (extra) => ({ auto: true, models: ['openai/gpt-oss-120b'], ...extra });
  const names = (x, fam) => c.candidates('auto', x, fam).map((y) => y.provider);
  assert.deepEqual(names({ groq: m(), mistral: m({ paused }) }), ['groq']);
  assert.deepEqual(names({ groq: m({ paused }), mistral: m() }, { groq: true }), ['mistral']);
  assert.deepEqual(names({ groq: m({ paused: paused - 25 * 3600_000 }) }), ['groq']);
  // Que las demás estén en pausa no autoriza a usar Gemini.
  assert.deepEqual(names({ groq: m({ paused }), gemini: m({ auto: false }) }), []);
});

test('rotación: pasa a la siguiente y deja descansar a la agotada', async () => {
  const o = (model) => ({ provider: 'r', model });
  const calls = [];
  const go = async ({ model }) => {
    calls.push(model);
    if (model === 'uno') throw Object.assign(new Error('límite'), { status: 429 });
    return model;
  };
  assert.equal(await c.rotate([o('uno'), o('dos')], go), 'dos');
  assert.equal(await c.rotate([o('uno'), o('dos')], go), 'dos');
  assert.deepEqual(calls, ['uno', 'dos', 'dos']); // no insiste con la agotada
});

test('rotación: espera en silencio, se rinde y se puede detener', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e12 });
  const tick = async (ms) => { for (let i = 0; i < ms; i += 1000) { t.mock.timers.tick(1000); await new Promise((r) => setImmediate(r)); } };
  let n = 0;
  const later = c.rotate([{ provider: 's', model: 'x' }], async () => { if (n++ < 2) throw Object.assign(new Error(), { status: 429 }); return 'bien'; });
  await tick(30_000);
  assert.equal(await later, 'bien');
  const never = assert.rejects(c.rotate([{ provider: 's', model: 'y' }], async () => { throw Object.assign(new Error(), { status: 401 }); }));
  await tick(2000);
  await never;
  const stop = new AbortController();
  const halted = assert.rejects(c.rotate([{ provider: 's', model: 'z' }], async () => { throw new Error('caída'); }, { signal: stop.signal }));
  await tick(2000);
  stop.abort();
  await halted;
  await assert.rejects(c.rotate([], async () => 1));
});

test('si eligió una IA y no responde, siguen las demás', () => {
  const p = (models) => ({ auto: true, models });
  assert.deepEqual(c.candidates('openrouter|b', { groq: p(['a']), openrouter: p(['b', 'd']) }).map((x) => x.model), ['b', 'a', 'd']);
});

test('oído: espera la voz, ignora golpes y termina con el silencio', () => {
  const run = (levels) => { const ear = c.makeEar(); let t = 0; for (const [level, ms] of levels) for (const end = t + ms; t < end; t += 80) { const s = ear(level, t); if (s !== 'listening') return [s, t]; } return ['listening', t]; };
  assert.equal(run([[0.005, 1000], [0.1, 1500], [0.005, 600], [0.1, 800], [0.005, 1000]])[0], 'listening'); // una pausa corta no corta la frase
  assert.equal(run([[0.005, 1000], [0.1, 1500], [0.005, 2000]])[0], 'done');
  assert.equal(run([[0.005, 1000], [0.3, 80], [0.005, 13000]])[0], 'silence');
  assert.equal(run([[0.1, 70000]])[0], 'done');
});

test('voz: quita símbolos y divide en trozos cortos', () => {
  assert.deepEqual(c.toSpeech('**¡Hola!** 🐟\n- Uno\n```js\nx()\n```'), ['¡Hola!', 'Uno']);
  assert.ok(c.toSpeech('palabra '.repeat(100)).every((s) => s.length <= 200));
  assert.deepEqual(c.toSpeech('🐟'), []);
});

test('fotos: solo modelos que las entienden, y solo la más reciente', () => {
  const p = (...models) => ({ auto: true, models });
  const all = { groq: p('openai/gpt-oss-120b', 'qwen/qwen3.8-27b'), openrouter: p('z-ai/glm-5.3:free', 'google/gemma-4-31b-it:free') };
  assert.deepEqual(c.candidates('groq|openai/gpt-oss-120b', all, null, true).map((x) => x.model), ['qwen/qwen3.8-27b', 'google/gemma-4-31b-it:free']);
  assert.deepEqual(c.candidates('auto', all, { groq: true }, true).map((x) => x.model), ['qwen/qwen3.8-27b']);
  const m = [1, 2, 3].map((i) => ({ role: 'user', content: String(i) }));
  const photos = new Map([[m[0], { url: 'A' }], [m[1], { url: 'B' }]]);
  const { history, photo } = c.toHistory('s', m, photos);
  assert.equal(photo, m[1]);
  assert.equal(history[1].content, '1');
  assert.equal(history[2].content[1].image_url.url, 'B');
  assert.equal(c.toHistory('s', m, new Map()).photo, undefined);
});
