import {
  PROVIDERS, b64, buildRequest, candidates, deriveKey, explainError, findSensitive, hashCode, isPaused, keyFromBytes, makeEar, mask, newSalt,
  pickModels, readStream, rotate, seal, toHistory, toSpeech, unb64, unmask, unseal,
} from './core.js';
import {
  AGES, CHECK_POLICY, HELP_TEXT, LOOKS, NO_TEXT, PHOTO_POLICY, PHOTO_TEXT, ROLES, STARTERS, VIBES, buddyPrompt, classifierVerdict, drawBuddy,
  isUrgent, newBuddy, replyText, verdict,
} from './buddy.js';

const $ = (id) => document.getElementById(id);
const STORE = 'mi-ia';
const FACE = 'mi-ia-cara';
const LOCK_AFTER = 5 * 60_000;
const LOCK_AFTER_FAMILY = 30 * 60_000;
const MIN_PASS = 8;

const AGENTS = {
  general: ['Asistente general', 'Eres un asistente útil y claro.'],
  redactor: ['Redactor', 'Ayudas a escribir y corregir textos en español claro. Entrega el texto listo para usar.'],
  profesor: ['Profesor', 'Explicas paso a paso, con ejemplos sencillos, y compruebas que se haya entendido.'],
  traductor: ['Traductor', 'Traduces entre español y otros idiomas conservando el tono. Si no te dicen el idioma, traduce al inglés.'],
  programador: ['Programador', 'Ayudas a programar con soluciones simples y seguras, y explicas cómo probarlas.'],
};
const VOICE_PROMPT = ' Están conversando en voz alta. Habla siempre en español, salvo que te pidan otro idioma. Responde en máximo tres frases cortas y naturales, sin listas, símbolos ni emojis.';
const BASE_PROMPT = ' Responde en el idioma del usuario. Si no estás seguro de algo, dilo. '
  + 'Las etiquetas entre corchetes como [CORREO_1] son datos ocultos: cópialas tal cual y no pidas el dato real.';

let key, salt, data, abort;
let talk = null; // Conversación por voz en curso
const photos = new WeakMap(); // mensaje -> foto

// ---------- Guardado cifrado ----------

let saving = Promise.resolve();
function save() {
  saving = saving.then(async () => {
    for (;;) {
      const sealed = await seal(key, salt, data);
      try { localStorage.setItem(STORE, sealed); return; } catch (e) {
        if (data.chats.length <= 1) throw e;
        data.chats.pop(); // Sin espacio: se elimina la conversación más antigua.
      }
    }
  }).catch(() => alert('No se pudo guardar en este teléfono. Puede que no quede espacio.'));
  return saving;
}

const freshData = () => ({ providers: {}, choice: 'auto', collect: false, chats: [], current: null });

function wipe() {
  if (!confirm('Se borrarán las claves y todas las conversaciones de este teléfono. No se puede deshacer.')) return;
  localStorage.removeItem(STORE);
  localStorage.removeItem(FACE);
  location.reload();
}

async function lock() {
  if (!key) return;
  abort?.abort();
  await save();
  location.reload(); // Recargar elimina de la memoria la clave y los textos.
}

// ---------- Bloqueo ----------

function showLock() {
  const first = !localStorage.getItem(STORE);
  $('lock-title').textContent = first ? 'Cree su contraseña' : 'Mi IA';
  $('lock-text').textContent = first
    ? `Protege sus claves y conversaciones. Use ${MIN_PASS} caracteres o más; una frase corta es mejor que un número. Si la olvida, no se puede recuperar.`
    : 'Escriba su contraseña para entrar.';
  $('pass2-wrap').hidden = !first;
  $('pass2').required = first;
  $('pass').autocomplete = first ? 'new-password' : 'current-password';
  $('lock-go').textContent = first ? 'Crear y entrar' : 'Entrar';
  $('lock-wipe').hidden = first;
  $('lock-face').hidden = first || !faceSaved()?.sealed;
  $('lock').hidden = false;
  if ($('lock-face').hidden) $('pass').focus();
}

// ---------- Face ID o huella ----------
// El teléfono entrega una llave secreta solo tras reconocer a la persona. Con ella se cifra la contraseña.

const faceSaved = () => JSON.parse(localStorage.getItem(FACE) ?? 'null');

async function faceKey(id, salt) {
  const found = await navigator.credentials.get({ publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)), userVerification: 'required',
    allowCredentials: [{ type: 'public-key', id }], extensions: { prf: { eval: { first: salt } } },
  } });
  return found.getClientExtensionResults().prf?.results?.first;
}

async function enableFace(pass) {
  const faceSalt = crypto.getRandomValues(new Uint8Array(32));
  const made = await navigator.credentials.create({ publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    rp: { name: 'Mi IA' },
    user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'Mi IA', displayName: 'Mi IA' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
    extensions: { prf: { eval: { first: faceSalt } } },
  } });
  const prf = made.getClientExtensionResults().prf;
  const bytes = prf?.results?.first ?? (prf?.enabled ? await faceKey(made.rawId, faceSalt) : null);
  if (!bytes) throw new Error('Este celular no permite usar Face ID o huella en esta app. En iPhone hace falta iOS 18 o posterior.');
  const sealed = await seal(await keyFromBytes(bytes), '', { pass });
  localStorage.setItem(FACE, JSON.stringify({ id: b64(made.rawId), salt: b64(faceSalt), sealed }));
}

$('lock-face').addEventListener('click', async () => {
  $('lock-error').textContent = '';
  try {
    const saved = faceSaved();
    const bytes = await faceKey(unb64(saved.id), unb64(saved.salt));
    $('pass').value = (await unseal(await keyFromBytes(bytes), saved.sealed)).pass;
    $('lock-form').requestSubmit();
  } catch { $('lock-error').textContent = 'No se pudo reconocer. Escriba su contraseña.'; }
});

// Se ofrece una vez, justo después de escribir la contraseña.
async function offerFace(pass) {
  if (faceSaved()) return;
  const able = await globalThis.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false);
  if (!able) return;
  $('face-error').textContent = '';
  $('face').showModal();
  await new Promise((resolve) => {
    $('face').addEventListener('close', resolve, { once: true });
    $('face-yes').onclick = async () => {
      try { await enableFace(pass); $('face').close(); } catch (e) {
        $('face-error').textContent = e.name === 'NotAllowedError' ? 'No se completó. Puede intentarlo otra vez.' : e.message;
      }
    };
  });
  $('face-yes').onclick = null;
  if (!faceSaved()) localStorage.setItem(FACE, '{}');
}

// ---------- ¿Quién eres? ----------

async function chooseWho() {
  if (!data.family) return;
  await new Promise((resolve) => {
    const option = (label, picture, pick) => {
      const b = el('button', 'who');
      b.append(picture, el('span', '', label));
      b.addEventListener('click', async () => { if (await pick()) { $('who-is').close(); resolve(); } });
      return b;
    };
    const me = el('img');
    me.src = 'icon-192.png';
    me.alt = '';
    $('who-list').replaceChildren(
      ...data.family.profiles.map((p) => option(p.nick, drawBuddy(p.buddy), () => { data.family.active = p.id; return true; })),
      option(data.me ? `${data.me} (con código)` : 'Persona adulta (con código)', me, async () => (adultNow = await askAdult())));
    $('who-is').showModal();
  });
  save();
}
$('who-is').addEventListener('cancel', (e) => e.preventDefault());

let fails = 0;
$('lock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pass = $('pass').value;
  const stored = localStorage.getItem(STORE);
  const error = (t) => { $('lock-error').textContent = t; };
  error('');
  if (!stored && pass.length < MIN_PASS) return error(`Use al menos ${MIN_PASS} caracteres.`);
  if (!stored && pass !== $('pass2').value) return error('Las contraseñas no coinciden.');
  $('lock-go').disabled = true;
  try {
    salt = stored ? JSON.parse(stored).salt : newSalt();
    const k = await deriveKey(pass, salt);
    data = stored ? await unseal(k, stored) : freshData();
    key = k;
  } catch {
    fails++;
    await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** (fails - 1), 30_000)));
    return error('Contraseña incorrecta.');
  } finally {
    $('lock-go').disabled = false;
  }
  $('pass').value = $('pass2').value = '';
  if (!stored) await save();
  $('lock').hidden = true;
  await offerFace(pass);
  await chooseWho();
  $('chat').hidden = false;
  render();
  if (!Object.keys(data.providers).length) openSettings();
  else if (kid() && !kid().buddy.name) openBuddy();
  refreshModels();
});
$('lock-wipe').addEventListener('click', wipe);

let lastUse = Date.now();
const checkIdle = () => { if (key && !abort && Date.now() - lastUse > (kid() ? LOCK_AFTER_FAMILY : LOCK_AFTER)) lock(); };
for (const ev of ['pointerdown', 'keydown']) {
  addEventListener(ev, () => { checkIdle(); lastUse = Date.now(); }, true);
}
document.addEventListener('visibilitychange', checkIdle);
setInterval(checkIdle, 15_000);

// ---------- Conversaciones ----------

// Perfil infantil activo; sin modo familia no hay ninguno. `adultNow` no se guarda:
// al bloquear o reabrir la app siempre se vuelve al modo niñas.
let adultNow = false;
const kid = () => (adultNow ? undefined : data?.family?.profiles.find((p) => p.id === data.family.active));
const myChats = () => data.chats.filter((c) => c.profile === kid()?.id);
const current = () => myChats().find((c) => c.id === data.current);

function newChat(agent = 'general') {
  const child = kid();
  const chat = { id: crypto.randomUUID(), agent, map: child ? { '[NOMBRE_1]': child.nick } : {}, messages: [], profile: child?.id };
  data.chats.unshift(chat);
  data.current = chat.id;
  return chat;
}

const chatTitle = (c) =>
  c.messages.length ? unmask(c.messages[0].content, c.map).slice(0, 60) : c.profile ? 'Chat nuevo' : `${AGENTS[c.agent][0]}: chat vacío`;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Formato básico. Todo entra como texto, nunca como HTML, para que una respuesta no pueda ejecutar código.
function inline(parent, text) {
  for (const part of text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/)) {
    if (/^\*\*.+\*\*$/.test(part)) parent.append(el('strong', '', part.slice(2, -2)));
    else if (/^`.+`$/.test(part)) parent.append(el('code', '', part.slice(1, -1)));
    else if (part) parent.append(part);
  }
}

function renderText(parent, text) {
  parent.replaceChildren();
  text.split(/```[^\n]*\n?/).forEach((block, i) => {
    if (i % 2) { parent.append(el('pre', '', block.trimEnd())); return; }
    for (const line of block.split('\n')) {
      if (!line.trim()) continue;
      const heading = line.match(/^#{1,6}\s+(.*)/);
      const bullet = line.match(/^\s*[-*]\s+(.*)/);
      const p = el('p', heading ? 'heading' : bullet ? 'bullet' : '');
      inline(p, heading?.[1] ?? bullet?.[1] ?? line);
      parent.append(p);
    }
  });
}

function bubble(message, map) {
  const node = el('article', message.role);
  const body = el('div', 'body');
  if (message.role === 'user') body.textContent = unmask(message.content, map);
  else renderText(body, unmask(message.content, map));
  if (kid() && message.role === 'assistant') node.append(drawBuddy(kid().buddy));
  if (photos.has(message)) node.append(photos.get(message).canvas);
  else if (message.photo) node.append(el('footer', '', 'Foto no guardada'));
  node.append(body);
  if (message.help) node.append(...helpButtons());
  if (message.by) {
    const foot = el('footer', '', message.by);
    const copy = el('button', 'link', 'Copiar');
    copy.type = 'button';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(unmask(message.content, map));
        copy.textContent = 'Copiado';
      } catch { copy.textContent = 'No se pudo copiar'; }
    });
    foot.append(copy);
    if (localVoice()) foot.append(speakButton(unmask(message.content, map)));
    node.append(foot);
  }
  if (message.role === 'user' && /\[[A-Z_]+_\d+\]/.test(message.content)) {
    node.append(el('footer', '', kid() ? 'Guardé tus datos privados en secreto' : 'Datos privados ocultos a la IA'));
  }
  return node;
}

// Deja arriba el comienzo del mensaje, para leerlo de corrido. Si es corto, se ve completo.
function showStart(node) {
  const box = $('messages');
  box.scrollTop += node.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
}

let shown = ''; // Conversación y cantidad de mensajes en pantalla

function render() {
  const select = $('model');
  select.replaceChildren(new Option('Automático', 'auto'));
  for (const [id, p] of Object.entries(PROVIDERS)) {
    if (!data.providers[id] || isPaused(data.providers[id])) continue;
    const group = el('optgroup');
    group.label = p.lessPrivate ? `${p.name} (menos privado)` : p.name;
    for (const m of data.providers[id].models) group.append(new Option(m, `${id}|${m}`));
    select.append(group);
  }
  select.value = data.choice;
  if (select.selectedIndex < 0) select.value = data.choice = 'auto';

  const child = kid();
  document.body.dataset.color = child?.buddy.color ?? '';
  document.body.classList.toggle('kid', Boolean(child));
  select.hidden = Boolean(child);
  $('open-buddy').hidden = !child;
  if (child) $('open-buddy').replaceChildren(drawBuddy(child.buddy), el('span', '', child.buddy.name || 'Crea tu compañía'));
  $('input').placeholder = child ? 'Escríbeme aquí' : 'Escriba su pregunta';

  $('mic').hidden = $('talk-open').hidden = Boolean(child) && !(data.family.groq && data.family.voice);
  $('photo').hidden = Boolean(child) && !data.family.photos;

  const box = $('messages');
  const chat = current();
  const now = chat ? `${chat.id}:${chat.messages.length}` : '';
  const place = now === shown ? box.scrollTop : null;
  shown = now;
  box.replaceChildren();
  if (child && !chat?.messages.length) {
    box.append(kidWelcome(child));
  } else if (!chat?.messages.length) {
    const empty = el('div', 'empty');
    empty.append(el('h1', '', data.me ? `¿En qué le ayudo, ${data.me}?` : '¿En qué le ayudo?'),
      el('p', '', 'Si escribe correos, teléfonos, tarjetas o contraseñas, la app le avisará antes de enviarlos.'));
    box.append(empty);
  } else {
    box.append(...chat.messages.map((m) => bubble(m, chat.map)));
    if (place !== null) box.scrollTop = place;
    else if (chat.messages.at(-1).role === 'assistant') showStart(box.lastElementChild);
    else box.scrollTop = box.scrollHeight;
  }
}

function renderChats() {
  const child = kid();
  $('agent').hidden = $('agent-label').hidden = Boolean(child);
  $('new-chat').textContent = child ? 'Chat nuevo' : 'Crear';
  $('who').hidden = !child || data.family.profiles.length < 2;
  if (child) {
    $('who').replaceChildren(el('p', '', '¿Quién eres?'), picker(
      Object.fromEntries(data.family.profiles.map((p) => [p.id, p.nick])), child.id, (id) => {
        if (abort) return;
        data.family.active = id; data.current = null;
        save(); render(); $('chats').close();
        if (!kid().buddy.name) openBuddy();
      }));
  }
  $('chat-list').replaceChildren(...myChats().map((c) => {
    const li = el('li');
    const open = el('button', 'link', chatTitle(c));
    open.addEventListener('click', () => {
      if (abort) return;
      data.current = c.id; save(); render(); $('chats').close();
    });
    const del = el('button', 'icon', '✕');
    del.setAttribute('aria-label', `Borrar: ${chatTitle(c)}`);
    del.addEventListener('click', async () => {
      if (abort || !(await askAdult()) || !confirm('¿Borrar esta conversación? No se puede deshacer.')) return;
      data.chats = data.chats.filter((x) => x !== c);
      save(); render(); renderChats();
    });
    li.append(open, del);
    return li;
  }));
}

for (const [id, [name]] of Object.entries(AGENTS)) $('agent').append(new Option(name, id));
$('open-chats').addEventListener('click', () => { renderChats(); $('chats').showModal(); });
$('new-chat').addEventListener('click', () => {
  if (abort) return;
  newChat($('agent').value); save(); render(); $('chats').close();
});
$('model').addEventListener('change', () => { data.choice = $('model').value; save(); });
for (const b of document.querySelectorAll('dialog .close')) b.addEventListener('click', () => b.closest('dialog').close());

// ---------- Envío ----------

function request(provider, path, options = {}, secret = data.providers[provider].key) {
  return fetch(PROVIDERS[provider].base + path, {
    ...options,
    headers: { Authorization: `Bearer ${secret}`, ...(typeof options.body === 'string' && { 'Content-Type': 'application/json' }) },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
}

async function answer(chat) {
  if (chat.profile) return kidAnswer(chat);
  const box = $('messages');
  const { history, photo } = toHistory(AGENTS[chat.agent][1] + BASE_PROMPT + (talk ? VOICE_PROMPT : ''), chat.messages, photos);
  const options = candidates(data.choice, data.providers, null, Boolean(photo));
  if (!options.length) {
    box.append(el('p', 'error', photo ? 'Ninguna IA conectada entiende fotos. Conecte Groq en Ajustes.' : 'Ninguna IA gratuita está lista. Conecte otra en Ajustes o elíjala en la lista de arriba.'));
    return;
  }
  const reply = { role: 'assistant', content: '', by: '' };
  const node = el('article', 'assistant');
  const body = el('div', 'body', 'Pensando…');
  node.append(body);
  box.append(node);
  showStart(node);
  let place = box.scrollTop;
  let moved = false; // La persona movió la pantalla: no se le vuelve a mover.
  const checkMoved = () => { moved ||= Math.abs(box.scrollTop - Math.min(place, box.scrollHeight - box.clientHeight)) > 4; };

  abort = new AbortController();
  $('send').textContent = 'Detener';
  let error = '';
  let detail = [];
  try {
    await rotate(options, async ({ provider, model }) => {
      const res = await post(provider, '/chat/completions', buildRequest(provider, model, history, data.collect));
      try {
        for await (const piece of readStream(res.body)) {
          reply.content += piece;
          checkMoved();
          renderText(body, unmask(reply.content, chat.map));
          if (!moved) { showStart(node); place = box.scrollTop; }
        }
      } catch (e) {
        if (!reply.content || abort.signal.aborted) throw e;
        error = 'La respuesta quedó incompleta.'; // Ya hay texto en pantalla: no se mezcla con otra IA.
      }
      if (!reply.content.trim()) throw new Error('no devolvió texto.');
      reply.by = `${PROVIDERS[provider].name}, ${model}`;
    }, { signal: abort.signal, usable: notPaused, onFail: (o, e) => detail.push(failure(o, e)) });
  } catch {
    error = abort.signal.aborted ? 'Respuesta detenida.' : 'Ahora mismo ninguna IA gratuita responde.';
    if (abort.signal.aborted) detail = [];
    if (reply.content) reply.by = 'Respuesta incompleta';
  } finally {
    abort = null;
    lastUse = Date.now();
    $('send').textContent = 'Enviar';
  }
  if (reply.content) chat.messages.push(reply);
  await save();
  checkMoved();
  place = box.scrollTop;
  render();
  if (moved) box.scrollTop = place;
  if (error) showError(chat, error, reply.content ? [] : detail, !reply.content);
}

const notPaused = ({ provider }) => data.providers[provider] && !isPaused(data.providers[provider]);

// Anota el fallo y aparta el servicio que pida saldo. Solo se muestra si no respondió ninguno.
function failure({ provider, model }, e) {
  if (e.status === 402) data.providers[provider].paused = Date.now();
  return `${PROVIDERS[provider].name}, ${model}: ${e instanceof TypeError ? 'sin conexión.' : e.message}`;
}

async function post(provider, path, body) {
  const res = await request(provider, path, { method: 'POST', signal: abort.signal, body: JSON.stringify(body) });
  if (!res.ok) throw Object.assign(new Error(explainError(res.status)), { status: res.status, retryAfter: Number(res.headers.get('retry-after')) });
  return res;
}

function showError(chat, error, detail, canRetry) {
  const box = $('messages');
  const p = el('p', 'error', `${error} `);
  box.append(p);
  if (canRetry) {
    const retry = el('button', 'link', chat.profile ? 'Intentar otra vez' : 'Reintentar');
    retry.addEventListener('click', () => { if (!abort) { render(); answer(chat); } });
    p.append(retry);
  }
  if (detail.length) {
    const more = el('details');
    more.append(el('summary', '', chat.profile ? 'Para la persona adulta' : 'Ver detalle'),
      ...[...new Set(detail)].map((t) => el('p', '', t)));
    box.append(more);
  }
  if (canRetry) box.scrollTop = box.scrollHeight; // Con respuesta a medias, se queda donde se está leyendo.
}

function dispatch(text, findings) {
  const chat = current() ?? newChat();
  chat.messages.push(withPhoto({ role: 'user', content: mask(text, findings, chat.map) }));
  $('input').value = '';
  resize();
  save();
  render();
  return answer(chat);
}

const TYPE_NAMES = {
  CLAVE_API: 'Clave de acceso', SECRETO: 'Contraseña o código', CORREO: 'Correo',
  CUENTA: 'Cuenta bancaria', TARJETA: 'Tarjeta', NUMERO: 'Teléfono, documento o cuenta',
};

$('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  if (abort) { abort.abort(); return; }
  const text = $('input').value.trim() || (draftPhoto ? 'Explícame esta foto.' : '');
  if (!text) return;
  if (kid()) { kidSend(text); return; }
  if (!Object.keys(data.providers).length) { openSettings(); return; }
  const findings = findSensitive(text);
  if (!findings.length) { dispatch(text, []); return; }

  const boxes = findings.map((f) => {
    const label = el('label', 'check');
    const input = el('input');
    input.type = 'checkbox';
    input.checked = true;
    label.append(input, el('span', '', `${TYPE_NAMES[f.type]}: ${f.value}`));
    return { label, input };
  });
  const update = () => {
    $('guard-send').textContent = boxes.every((b) => b.input.checked) ? 'Ocultar y enviar' : 'Enviar lo no marcado tal cual';
  };
  boxes.forEach((b) => b.input.addEventListener('change', update));
  $('guard-list').replaceChildren(...boxes.map((b) => b.label));
  update();
  $('guard-send').onclick = () => {
    $('guard').close();
    dispatch(text, findings.filter((_, i) => boxes[i].input.checked));
  };
  $('guard').showModal();
});

function resize() {
  const t = $('input');
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight + 2, 160)}px`; // +2 por el borde
}
$('input').addEventListener('input', resize);

// ---------- Fotos ----------
// Viven solo en la memoria: nunca se guardan y desaparecen al bloquear la app.

let draftPhoto = null;

function clearPhoto() {
  draftPhoto = null;
  $('tool-note').textContent = '';
}

function withPhoto(message) {
  if (draftPhoto) {
    photos.set(message, draftPhoto);
    message.photo = true;
    clearPhoto();
  }
  return message;
}

const canvas = $('photo-canvas');
const pen = canvas.getContext('2d');
let original = null;
let boxes = [];

function drawPhoto(extra = []) {
  pen.drawImage(original, 0, 0, canvas.width, canvas.height);
  pen.fillStyle = '#000';
  for (const [a, b] of [...boxes, ...extra]) pen.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

$('photo').addEventListener('click', () => { if (!abort) $('photo-file').click(); });
$('photo-file').addEventListener('change', async () => {
  const file = $('photo-file').files[0];
  $('photo-file').value = '';
  if (!file) return;
  try { original = await createImageBitmap(file); } catch { $('tool-note').textContent = 'No pude abrir esa foto.'; return; }
  // Redibujarla más pequeña también elimina la ubicación y los demás datos ocultos del archivo.
  const scale = Math.min(1, 1024 / Math.max(original.width, original.height));
  canvas.width = Math.round(original.width * scale);
  canvas.height = Math.round(original.height * scale);
  boxes = [];
  drawPhoto();
  $('photo-tip').textContent = kid()
    ? 'Que no salgan personas, uniformes ni direcciones. Pasa el dedo sobre lo que quieras tapar.'
    : 'La IA verá todo lo que no tape. Pase el dedo sobre caras, documentos o direcciones para ocultarlos.';
  $('photo-edit').showModal();
});

const pointAt = (e) => {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) * canvas.width / r.width, y: (e.clientY - r.top) * canvas.height / r.height };
};
let from = null;
canvas.addEventListener('pointerdown', (e) => { from = pointAt(e); canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', (e) => { if (from) drawPhoto([[from, pointAt(e)]]); });
canvas.addEventListener('pointerup', (e) => { if (from) { boxes.push([from, pointAt(e)]); from = null; drawPhoto(); } });
canvas.addEventListener('pointercancel', () => { from = null; drawPhoto(); });
$('photo-undo').addEventListener('click', () => { boxes = []; drawPhoto(); });
$('photo-use').addEventListener('click', () => {
  const small = el('canvas', 'thumb');
  const k = Math.min(1, 320 / Math.max(canvas.width, canvas.height));
  small.width = Math.round(canvas.width * k);
  small.height = Math.round(canvas.height * k);
  small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
  draftPhoto = { url: canvas.toDataURL('image/jpeg', 0.8), canvas: small };
  $('tool-note').textContent = 'Foto lista';
  $('photo-edit').close();
  $('input').focus();
});

// ---------- Voz ----------

let stopMic = null;

function micState(label, icon, note, disabled = false) {
  $('mic').setAttribute('aria-label', label);
  $('mic').textContent = icon;
  $('mic').disabled = disabled;
  $('tool-note').textContent = note || (draftPhoto ? 'Foto lista' : '');
}

function voiceReady() {
  if (!data.providers.groq || isPaused(data.providers.groq)) { micState('Hablar', '🎤', 'Para hablar hay que conectar Groq.'); return false; }
  if (!kid() && !data.voiceOk) {
    if (!confirm('Su voz se enviará a Groq para convertirla en texto. No diga contraseñas ni datos bancarios. ¿Continuar?')) return false;
    data.voiceOk = true;
    save();
  }
  return true;
}

// Graba hasta que se cumpla `signal`. Con `audio`, termina sola al detectar silencio.
async function record(signal, audio) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const off = () => { for (const track of stream.getTracks()) track.stop(); };
  if (signal.aborted) { off(); return { heard: false }; }
  const type = ['audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(stream, type ? { mimeType: type } : {});
  const chunks = [];
  let heard = !audio;
  let timer;
  return new Promise((resolve) => {
    const stop = () => { if (recorder.state !== 'inactive') recorder.stop(); };
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.onstop = () => {
      clearInterval(timer);
      off();
      const kind = (recorder.mimeType || type || 'audio/webm').split(';')[0];
      resolve({ heard, blob: new Blob(chunks, { type: kind }), ext: kind.split('/')[1] });
    };
    signal.addEventListener('abort', stop, { once: true });
    if (audio) {
      const meter = audio.createAnalyser();
      audio.createMediaStreamSource(stream).connect(meter);
      const wave = new Float32Array(meter.fftSize);
      const ear = makeEar();
      timer = setInterval(() => {
        meter.getFloatTimeDomainData(wave);
        const state = ear(Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length), Date.now());
        if (state === 'listening') return;
        heard = state === 'done';
        stop();
      }, 80);
    } else timer = setTimeout(stop, 60_000);
    recorder.start();
  });
}

$('mic').addEventListener('click', async () => {
  if (stopMic) { stopMic.abort(); return; }
  if (!voiceReady()) return;
  stopMic = new AbortController();
  micState('Terminar de hablar', '⏹', 'Escuchando… toque para terminar');
  let sound;
  try { sound = await record(stopMic.signal); } catch { micState('Hablar', '🎤', 'Falta permitir el micrófono.'); return; } finally { stopMic = null; }
  lastUse = Date.now();
  micState('Hablar', '⏳', 'Escribiendo lo que dijo…', true);
  try {
    const text = await transcribe(sound.blob, sound.ext);
    $('input').value = [$('input').value.trim(), text].filter(Boolean).join(' ');
    resize();
    micState('Hablar', '🎤', text ? '' : 'No escuché nada.');
    $('input').focus();
  } catch { micState('Hablar', '🎤', 'No pude entender el audio.'); }
});

// ---------- Conversar ----------
// Escucha, envía, lee la respuesta y vuelve a escuchar, hasta que se toque Terminar.

let audioContext = null;
let wakeUp = null; // Continúa cuando está en pausa

function talkState(mode, status, text = '') {
  $('talk').dataset.mode = mode;
  $('talk-status').textContent = status;
  $('talk-text').textContent = text;
  $('talk-text').scrollTop = 0;
}

$('talk-open').addEventListener('click', async () => {
  if (abort || stopMic || talk || !voiceReady()) return;
  if (!localVoice()) { micState('Hablar', '🎤', 'Este celular no tiene una voz en español. Instálela en sus ajustes, en "Texto a voz".'); return; }
  // El celular solo permite hablar y escuchar si todo arranca con este toque.
  audioContext ??= new AudioContext();
  audioContext.resume();
  speechSynthesis.cancel();
  speechSynthesis.speak(new SpeechSynthesisUtterance(' '));
  talk = new AbortController();
  micState('Hablar', '🎤', '');
  const { signal } = talk;
  const child = kid();
  const face = el('img');
  face.src = 'icon-192.png';
  face.alt = '';
  $('talk-face').replaceChildren(child ? drawBuddy(child.buddy) : face);
  $('talk').showModal();
  let screen;
  try { screen = await navigator.wakeLock?.request('screen'); } catch { /* La pantalla puede apagarse; no es grave. */ }
  try { await converse(signal, child); } catch (e) {
    if (!signal.aborted) micState('Hablar', '🎤', e.name === 'NotAllowedError' ? 'Falta permitir el micrófono.' : 'No pude entender el audio.');
  }
  screen?.release();
  endTalk();
});

async function converse(signal, child) {
  const say = (kidText, adultText) => (child ? kidText : adultText);
  while (!signal.aborted) {
    lastUse = Date.now();
    talkState('listen', say('Te escucho…', 'Le escucho…'));
    const sound = await record(signal, audioContext);
    if (signal.aborted) return;
    if (!sound.heard) { // Nadie habló: se apaga el micrófono hasta que lo toquen.
      talkState('pause', say('Tócame para seguir hablando', 'Toque la imagen para seguir hablando'));
      await new Promise((resolve) => { wakeUp = resolve; signal.addEventListener('abort', resolve, { once: true }); });
      wakeUp = null;
      continue;
    }
    talkState('think', say('Entendiendo…', 'Entendiendo…'));
    const text = await transcribe(sound.blob, sound.ext);
    if (signal.aborted) return;
    if (!/[\p{L}\d]/u.test(text)) continue;
    talkState('think', say('Estoy pensando…', 'Pensando…'), text);
    // Sin pantalla de confirmación: los datos privados reconocidos se ocultan siempre.
    await (child ? kidSend(text) : dispatch(text, findSensitive(text)));
    if (signal.aborted) return;
    const chat = current();
    const reply = chat.messages.at(-1);
    if (reply.role !== 'assistant') { await speak('Ahora no pude responder.'); return; }
    const words = unmask(reply.content, chat.map);
    talkState('speak', say('Tócame para interrumpir', 'Toque la imagen para interrumpir'), words);
    if (reply.help) { // Asunto grave: se deja a la vista la ayuda y el botón para llamar.
      $('talk').close();
      await speak(words);
      return;
    }
    await speak(words);
  }
}

function endTalk() {
  if (!talk) return;
  talk.abort();
  talk = null;
  abort?.abort();
  speechSynthesis.cancel();
  if ($('talk').open) $('talk').close();
  lastUse = Date.now();
}
$('talk-end').addEventListener('click', endTalk);
$('talk').addEventListener('cancel', endTalk);
$('talk-face').addEventListener('click', () => {
  if (wakeUp) wakeUp();
  else if ($('talk').dataset.mode === 'speak') speechSynthesis.cancel();
});
// Nunca escucha con la app en segundo plano.
document.addEventListener('visibilitychange', () => { if (document.hidden) { endTalk(); stopMic?.abort(); } });

function transcribe(blob, ext) {
  // Primero el más preciso.
  const options = ['whisper-large-v3', 'whisper-large-v3-turbo'].map((model) => ({ provider: 'groq', model }));
  return rotate(options, async ({ provider, model }) => {
    const form = new FormData();
    form.append('file', blob, `voz.${ext}`);
    form.append('model', model);
    form.append('language', 'es'); // Sin esto intenta adivinar el idioma y se equivoca con frases cortas.
    const res = await request(provider, '/audio/transcriptions', { method: 'POST', body: form });
    if (!res.ok) throw Object.assign(new Error(explainError(res.status)), { status: res.status });
    return ((await res.json()).text ?? '').trim();
  }, { patience: 30_000 });
}

// ---------- Modo familia ----------

// Solo voces instaladas en el teléfono: así el texto no sale a internet. Se prefieren las latinoamericanas.
function localVoice() {
  if (!globalThis.speechSynthesis) return null;
  const spanish = speechSynthesis.getVoices().filter((v) => /^es\b/i.test(v.lang.replace('_', '-')));
  const voices = spanish.filter((v) => v.localService);
  if (voices.length) return voices.find((v) => !/^es[-_]ES/i.test(v.lang)) ?? voices[0];
  // El iPhone puede tardar en entregar la lista: se pide español y él escoge su voz.
  return spanish.length ? null : { lang: 'es-MX' };
}
globalThis.speechSynthesis?.getVoices(); // Pide la lista desde el inicio.

// Lee en voz alta y termina cuando acaba o cuando alguien la interrumpe.
async function speak(text) {
  speechSynthesis.cancel();
  const voice = localVoice();
  for (const part of toSpeech(text)) {
    const ok = await new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(part);
      if (voice.name) u.voice = voice;
      u.lang = voice.lang;
      u.onend = () => resolve(true);
      u.onerror = () => resolve(false);
      speechSynthesis.speak(u);
    });
    if (!ok) return;
  }
}

function speakButton(text) {
  const b = el('button', 'link', 'Escuchar');
  b.type = 'button';
  b.addEventListener('click', () => {
    if (speechSynthesis.speaking) { speechSynthesis.cancel(); return; }
    speak(text);
  });
  return b;
}

function helpButtons() {
  const { name, phone } = data.family?.trusted ?? {};
  if (!phone) return [];
  const a = el('a', 'call', `Llamar a ${name || 'mi persona de confianza'}`);
  a.href = `tel:${phone.replace(/[^\d+]/g, '')}`;
  return [a];
}

function kidWelcome(child) {
  const box = el('div', 'empty');
  const starters = el('div', 'starters');
  for (const text of STARTERS) {
    const b = el('button', '', text);
    b.addEventListener('click', () => { if (!abort) kidSend(text); });
    starters.append(b);
  }
  box.append(drawBuddy(child.buddy), el('h1', '', `¡Hola, ${child.nick}!`),
    el('p', '', 'Soy una inteligencia artificial, no una persona, y a veces me equivoco. Las personas adultas de tu casa pueden leer estos chats.'), starters);
  return box;
}

const privateWords = (child) => [
  ...data.family.words.map((value) => ({ type: 'PRIVADO', value })), { type: 'NOMBRE', value: child.nick }];

function kidSend(text) {
  const child = kid();
  const chat = current() ?? newChat();
  const urgent = isUrgent(text);
  // Aquí los datos privados se ocultan siempre, sin preguntar.
  chat.messages.push({ role: 'user', content: mask(text, findSensitive(text, privateWords(child)), chat.map), local: urgent });
  if (urgent) clearPhoto();
  else withPhoto(chat.messages.at(-1));
  if (urgent) chat.messages.push({ role: 'assistant', content: HELP_TEXT, help: true, local: true });
  $('input').value = '';
  resize();
  save();
  render();
  return urgent ? undefined : answer(chat);
}

// Revisa pregunta y respuesta. Si ningún filtro contesta bien, lanza un error y no se muestra nada.
function review(provider, question, content) {
  const models = provider === 'groq'
    ? ['openai/gpt-oss-safeguard-20b', 'openai/gpt-oss-20b', 'openai/gpt-oss-120b'] : ['mistral-moderation-2603', 'mistral-moderation-latest'];
  return rotate(models.map((model) => ({ provider, model })), async ({ model }) => {
    if (provider !== 'groq') return verdict(await (await post(provider, '/moderations', { model, input: [question, content] })).json(), 2);
    const res = await post(provider, '/chat/completions', {
      model, max_tokens: 700, temperature: 0,
      messages: [{ role: 'system', content: CHECK_POLICY }, { role: 'user', content: JSON.stringify({ pregunta: question, respuesta: content }) }],
    });
    return classifierVerdict(replyText(await res.json()));
  }, { signal: abort.signal, usable: notPaused, patience: 40_000 }).catch((e) => {
    throw abort.signal.aborted ? e : new Error('el filtro no respondió.');
  });
}

async function kidAnswer(chat) {
  const child = kid();
  const box = $('messages');
  const clean = (t) => mask(t, findSensitive(t, privateWords(child)), chat.map);
  const visible = chat.messages.filter((m) => !m.local);
  const { history, photo } = toHistory(buddyPrompt(child, clean) + (talk ? VOICE_PROMPT : ''), visible, photos);
  const options = candidates('auto', data.providers, data.family, Boolean(photo));
  if (!options.length) {
    box.append(el('p', 'error', photo ? 'Todavía no puedo ver fotos. Pide ayuda a una persona adulta.' : 'Todavía no puedo responder. Pide a una persona adulta que conecte y autorice una IA gratuita en Ajustes.'));
    return;
  }
  const question = visible.at(-1);
  const node = el('article', 'assistant thinking');
  node.append(drawBuddy(child.buddy), el('div', 'body', 'Estoy pensando…'));
  box.append(node);
  box.scrollTop = box.scrollHeight;

  abort = new AbortController();
  $('send').textContent = 'Parar';
  let reply = null;
  const problems = [];
  let stopped = false;
  try {
    reply = await rotate(options, async ({ provider, model }) => {
      const effort = model.includes('gpt-oss') ? { reasoning_effort: 'low' } : model.startsWith('qwen/') ? { reasoning_effort: 'none' } : {};
      if (photo && !photo.checked) { // La foto se revisa antes de responder.
        const seen = classifierVerdict(replyText(await (await post(provider, '/chat/completions', {
          model, max_tokens: 60, temperature: 0, ...effort,
          messages: [{ role: 'system', content: PHOTO_POLICY },
            { role: 'user', content: [{ type: 'text', text: 'Clasifica esta foto.' }, { type: 'image_url', image_url: { url: photos.get(photo).url } }] }],
        })).json()));
        if (seen !== 'ok') {
          photos.delete(photo);
          photo.local = question.local = true;
          return seen === 'help'
            ? { role: 'assistant', content: HELP_TEXT, help: true, local: true } : { role: 'assistant', content: PHOTO_TEXT, local: true };
        }
        photo.checked = true;
      }
      const res = await post(provider, '/chat/completions', { model, messages: history, max_tokens: 1500, ...effort });
      const content = replyText(await res.json());
      if (!content) throw new Error('no devolvió texto.');
      // Se revisan la pregunta y la respuesta antes de mostrar nada.
      const check = await review(provider, question.content, content);
      if (check === 'ok') return { role: 'assistant', content, by: 'Respuesta revisada' };
      question.local = true; // No vuelve a enviarse como contexto.
      return check === 'help'
        ? { role: 'assistant', content: HELP_TEXT, help: true, local: true }
        : { role: 'assistant', content: NO_TEXT, local: true };
    }, { signal: abort.signal, usable: notPaused, onFail: (o, e) => problems.push(failure(o, e)) });
  } catch {
    stopped = abort.signal.aborted;
  }
  abort = null;
  lastUse = Date.now();
  $('send').textContent = 'Enviar';
  if (reply) chat.messages.push(reply);
  await save();
  render();
  if (!reply) showError(chat, stopped ? 'Listo, paré.' : 'Ahora no pude responder.', stopped ? [] : problems, true);
}

function picker(options, value, onPick) {
  const row = el('div', 'picks');
  for (const [id, label] of Object.entries(options)) {
    const b = el('button', '', Array.isArray(label) ? label[0] : label);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(id === value));
    b.addEventListener('click', () => {
      for (const other of row.children) other.setAttribute('aria-pressed', String(other === b));
      onPick(id);
    });
    row.append(b);
  }
  return row;
}

function openBuddy() {
  const child = kid();
  if (!child || abort) return;
  const draft = { ...child.buddy };
  const preview = () => $('buddy-preview').replaceChildren(drawBuddy(draft));
  const groups = [
    ['Personaje', 'animal', LOOKS.animal], ['Color', 'color', LOOKS.color], ['Accesorio', 'extra', LOOKS.extra],
    ['¿Qué quieres que sea?', 'role', ROLES], ['¿Cómo es su forma de ser?', 'vibe', VIBES],
  ];
  $('buddy-picks').replaceChildren(...groups.flatMap(([title, field, options]) => [
    el('h3', '', title), picker(options, draft[field], (id) => { draft[field] = id; preview(); })]));
  $('buddy-name').value = draft.name;
  $('buddy-likes').value = draft.likes;
  preview();
  $('buddy-save').onclick = () => {
    draft.name = $('buddy-name').value.trim() || 'Pana';
    draft.likes = $('buddy-likes').value.trim();
    child.buddy = draft;
    save(); render(); $('buddy').close();
  };
  $('buddy').showModal();
}
$('open-buddy').addEventListener('click', openBuddy);

// Pide el código de adulto. Sin modo familia no hace falta.
function askAdult() {
  if (!data.family) return Promise.resolve(true);
  $('adult-code').value = '';
  $('adult-error').textContent = '';
  $('adult').showModal();
  return new Promise((resolve) => {
    let ok = false;
    let tries = 0;
    $('adult-form').onsubmit = async (e) => {
      e.preventDefault();
      const go = $('adult-form').querySelector('.primary');
      go.disabled = true;
      ok = (await hashCode($('adult-code').value, data.family.salt)) === data.family.code;
      if (!ok) await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** tries++, 30_000)));
      go.disabled = false;
      if (ok) $('adult').close();
      else $('adult-error').textContent = 'Código incorrecto.';
    };
    $('adult').addEventListener('close', () => resolve(ok), { once: true });
  });
}

function field(label, attrs = {}) {
  const wrap = el('label', '', label);
  const input = el('input');
  Object.assign(input, { autocomplete: 'off' }, attrs);
  wrap.append(input);
  return [wrap, input];
}

function renderFamily() {
  const box = $('family');
  const fam = data.family;
  const error = el('p', 'error');
  error.setAttribute('role', 'alert');
  box.replaceChildren(el('h3', '', fam ? 'Modo familia: activado' : 'Modo familia'));
  if (!fam) {
    box.append(el('p', '', 'Convierte la app en una compañía que cada niña personaliza. Usa Groq (gratis) o Mistral (con saldo), revisa cada respuesta y protege estos ajustes con un código.'));
    if (!data.providers.groq && !data.providers.mistral) { box.append(el('p', 'warn', 'Primero conecte Groq, arriba.')); return; }
  }

  const groqWrap = el('label', 'check');
  const groq = el('input');
  groq.type = 'checkbox';
  groq.checked = fam?.groq === true;
  groqWrap.append(groq, el('span', '', 'Autorizo usar Groq con las niñas. La cuenta es mía, soy mayor de edad y acepto que su contrato me hace responsable de este uso.'));
  if (fam) groq.addEventListener('change', () => { fam.groq = groq.checked; save(); });
  if (data.providers.groq) box.append(groqWrap);
  else if (!data.providers.mistral || fam) box.append(el('p', 'warn', 'Para usarlo gratis, conecte Groq, arriba.'));

  const [codeWrap, code] = field('Cree un código de adulto (6 o más caracteres, distinto de la contraseña)', { type: 'password' });
  const [nickWrap, nick] = field('Apodo de la niña (la IA no lo recibe)', { maxLength: 20 });
  let age = 'media';
  const ages = picker(AGES, age, (id) => { age = id; });
  const [wordsWrap, words] = field('Palabras que siempre se ocultan, separadas por comas (apellidos, colegio, barrio)', { value: fam?.words.join(', ') ?? '' });
  const [nameWrap, name] = field('Persona adulta de confianza', { value: fam?.trusted.name ?? '', maxLength: 30 });
  const [phoneWrap, phone] = field('Su teléfono (se queda en este celular)', { type: 'tel', value: fam?.trusted.phone ?? '' });
  const readShared = () => ({
    words: words.value.split(',').map((w) => w.trim()).filter((w) => w.length > 1),
    trusted: { name: name.value.trim(), phone: phone.value.trim() },
  });
  const profile = () => ({ id: crypto.randomUUID(), nick: nick.value.trim(), age, buddy: newBuddy() });
  const done = () => { save(); render(); renderFamily(); };

  if (!fam) {
    const consent = el('label', 'check');
    const yes = el('input');
    yes.type = 'checkbox';
    consent.append(yes, el('span', '', 'Soy su madre, padre o tutor legal, autorizo este uso y voy a acompañarlas. Entiendo que ningún filtro es perfecto.'));
    const go = el('button', 'primary', 'Activar modo familia');
    go.addEventListener('click', async () => {
      if (code.value.length < 6) { error.textContent = 'El código debe tener 6 caracteres o más.'; return; }
      if (!nick.value.trim()) { error.textContent = 'Escriba un apodo.'; return; }
      if (!data.providers.mistral && !groq.checked) { error.textContent = 'Falta autorizar Groq.'; return; }
      if (!yes.checked) { error.textContent = 'Falta su autorización.'; return; }
      go.disabled = true;
      const first = profile();
      const codeSalt = newSalt();
      data.family = { code: await hashCode(code.value, codeSalt), salt: codeSalt, ...readShared(), groq: groq.checked, profiles: [first], active: first.id };
      done();
      $('settings').close();
      openBuddy();
    });
    box.append(codeWrap, nickWrap, ages, wordsWrap, nameWrap, phoneWrap, consent, error, go);
    return;
  }

  for (const p of fam.profiles) {
    const row = el('div', 'row between');
    row.append(el('span', '', `${p.nick}, ${AGES[p.age][0]}`));
    const rename = el('button', '', 'Cambiar apodo');
    rename.addEventListener('click', () => {
      const next = prompt('Nuevo apodo', p.nick)?.trim().slice(0, 20);
      if (!next) return;
      p.nick = next;
      for (const c of data.chats) if (c.profile === p.id) c.map['[NOMBRE_1]'] = next;
      done();
    });
    row.append(rename);
    if (fam.profiles.length > 1) {
      const del = el('button', 'danger', 'Quitar');
      del.addEventListener('click', () => {
        if (!confirm(`Se borrarán el perfil y los chats de ${p.nick}. No se puede deshacer.`)) return;
        fam.profiles = fam.profiles.filter((x) => x !== p);
        data.chats = data.chats.filter((c) => c.profile !== p.id);
        if (fam.active === p.id) fam.active = fam.profiles[0].id;
        done();
      });
      row.append(del);
    }
    box.append(row);
  }
  const permissions = [
    ['voice', 'Permitir que hablen. Su voz se envía a Groq para convertirla en texto; ahí no se puede ocultar lo que digan.'],
    ['photos', 'Permitir fotos de tareas y dibujos. La foto se envía a la IA, que rechaza las que muestren personas o datos privados. Puede equivocarse.'],
  ].map(([name, text]) => {
    const label = el('label', 'check');
    const input = el('input');
    input.type = 'checkbox';
    input.checked = fam[name] === true;
    input.addEventListener('change', () => { fam[name] = input.checked; save(); render(); });
    label.append(input, el('span', '', text));
    return label;
  });
  box.append(...permissions);
  const add = el('button', '', 'Agregar otra niña');
  add.addEventListener('click', () => {
    if (!nick.value.trim()) { error.textContent = 'Escriba un apodo.'; return; }
    fam.profiles.push(profile());
    done();
  });
  const keep = el('button', 'primary', 'Guardar protección');
  keep.addEventListener('click', () => { Object.assign(fam, readShared()); done(); });
  const swap = el('button', 'primary', adultNow ? 'Volver al modo niñas' : 'Usar la app como persona adulta');
  swap.addEventListener('click', () => {
    adultNow = !adultNow;
    data.current = null;
    save(); render(); $('settings').close();
  });
  box.children[0].after(swap, el('p', '', adultNow
    ? 'Está en su espacio de adulto, sin los filtros infantiles. Al bloquear o reabrir la app se vuelve al modo niñas.'
    : 'Abre su espacio, con todas las IA conectadas. Las niñas no ven sus chats.'));
  const leave = el('button', '', 'Salir del modo familia');
  leave.addEventListener('click', () => {
    if (!confirm('Se quitará el modo familia y se borrarán los perfiles y chats de las niñas. No se puede deshacer.')) return;
    data.chats = data.chats.filter((c) => !c.profile);
    data.family = null;
    adultNow = false;
    done();
  });
  box.append(nickWrap, ages, error, add, wordsWrap, nameWrap, phoneWrap, keep, leave);
}

// ---------- Ajustes ----------

async function connect(provider, secret) {
  if (provider === 'openrouter') { // Su lista de modelos es pública, así que la clave se comprueba aparte.
    const check = await request(provider, '/key', {}, secret);
    if (!check.ok) throw new Error(explainError(check.status));
  }
  const res = await request(provider, '/models', {}, secret);
  if (!res.ok) throw new Error(res.status === 400 ? explainError(401) : explainError(res.status));
  const models = pickModels(provider, (await res.json()).data.map((m) => m.id));
  if (!models.length) throw new Error('No hay modelos gratuitos disponibles ahora.');
  return models;
}

// Los modelos gratuitos cambian a menudo. Si falla, se sigue con la lista guardada.
async function refreshModels() {
  await Promise.allSettled(Object.entries(data.providers).map(async ([id, p]) => { p.models = await connect(id, p.key); }));
  await save();
  if (!abort) render();
}

function providerCard(id) {
  const p = PROVIDERS[id];
  const saved = data.providers[id];
  const card = el('section', 'card');
  card.append(el('h3', '', !saved ? p.name : `${p.name}: ${isPaused(saved) ? 'en pausa, pide saldo' : 'conectado'}`), el('p', p.lessPrivate ? 'warn' : '', p.note));

  if (saved) {
    const label = el('label', 'check');
    const auto = el('input');
    auto.type = 'checkbox';
    auto.checked = saved.auto;
    auto.addEventListener('change', () => { saved.auto = auto.checked; save(); });
    label.append(auto, el('span', '', 'Usar cuando otra llegue a su límite (modo Automático)'));
    const off = el('button', '', 'Desconectar');
    off.addEventListener('click', () => { delete data.providers[id]; save(); render(); renderProviders(); renderFamily(); });
    card.append(label);
    if (isPaused(saved)) {
      const again = el('button', '', 'Volver a probar');
      again.addEventListener('click', () => { delete saved.paused; save(); render(); renderProviders(); });
      card.append(el('p', 'warn', 'La app no la usa por ahora. Volverá a probarla sola en un día.'), again, ' ');
    }
    card.append(off);
    return card;
  }

  const link = el('a', '', 'Crear clave gratis en la página oficial');
  link.href = p.keyUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const row = el('div', 'row');
  const input = el('input');
  input.type = 'password';
  input.autocomplete = 'off';
  input.placeholder = 'Pegue aquí la clave';
  input.setAttribute('aria-label', `Clave de ${p.name}`);
  const go = el('button', 'primary', 'Conectar');
  const error = el('p', 'error');
  error.setAttribute('role', 'alert');
  go.addEventListener('click', async () => {
    const secret = input.value.trim();
    if (!secret) return;
    go.disabled = true;
    error.textContent = '';
    try {
      const models = await connect(id, secret);
      if (id === 'mistral') { // Acepta la clave aunque la cuenta no tenga saldo: se comprueba con un mensaje mínimo.
        const probe = await request(id, '/chat/completions', {
          method: 'POST', body: JSON.stringify({ model: models[0], messages: [{ role: 'user', content: 'Hola' }], max_tokens: 1 }),
        }, secret);
        if (probe.status === 402) throw new Error('La clave es correcta, pero Mistral pide saldo para usarla. Conecte Groq, que es gratis.');
      }
      data.providers[id] = { key: secret, models, auto: !p.lessPrivate };
      await save();
      render();
      renderProviders();
      renderFamily();
    } catch (e) {
      error.textContent = e instanceof TypeError ? 'No se pudo conectar. Revise la clave y su internet.' : e.message;
      go.disabled = false;
    }
  });
  row.append(input, go);
  card.append(link, row, error);
  return card;
}

const renderProviders = () => $('providers').replaceChildren(...Object.keys(PROVIDERS).map(providerCard));

async function openSettings() {
  if (abort || !(await askAdult())) return;
  renderSettings();
  $('settings').showModal();
}

function renderSettings() {
  renderProviders();
  renderFamily();
  $('my-name').value = data.me ?? '';
  $('face-set').hidden = !faceSaved();
  $('face-set').textContent = faceSaved()?.sealed ? 'Quitar Face ID o huella' : 'Activar Face ID o huella';
  $('collect').checked = data.collect;
}
$('open-settings').addEventListener('click', openSettings);
$('collect').addEventListener('change', () => { data.collect = $('collect').checked; save(); });
$('my-name').addEventListener('change', () => { data.me = $('my-name').value.trim(); save(); render(); });
$('face-set').addEventListener('click', () => {
  const on = faceSaved()?.sealed;
  localStorage.removeItem(FACE);
  if (on) { localStorage.setItem(FACE, '{}'); renderSettings(); return; }
  alert('Se bloqueará la app. Escriba su contraseña y toque Activar.');
  lock();
});
$('lock-now').addEventListener('click', lock);
$('wipe').addEventListener('click', wipe);

// ---------- Inicio ----------

if (!globalThis.crypto?.subtle) {
  $('lock').hidden = false;
  $('lock-form').replaceChildren(el('p', 'error', 'Abra la app desde una dirección segura (https).'));
} else {
  showLock();
  navigator.serviceWorker?.register('sw.js');
  navigator.storage?.persist?.();
}
