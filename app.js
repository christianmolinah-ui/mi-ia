import {
  PROVIDERS, buildRequest, candidates, deriveKey, explainError, findSensitive, mask, newSalt,
  pickModels, readStream, seal, unmask, unseal,
} from './core.js';

const $ = (id) => document.getElementById(id);
const STORE = 'mi-ia';
const LOCK_AFTER = 5 * 60_000;
const MIN_PASS = 8;

const AGENTS = {
  general: ['Asistente general', 'Eres un asistente útil y claro.'],
  redactor: ['Redactor', 'Ayudas a escribir y corregir textos en español claro. Entrega el texto listo para usar.'],
  profesor: ['Profesor', 'Explicas paso a paso, con ejemplos sencillos, y compruebas que se haya entendido.'],
  traductor: ['Traductor', 'Traduces entre español y otros idiomas conservando el tono. Si no te dicen el idioma, traduce al inglés.'],
  programador: ['Programador', 'Ayudas a programar con soluciones simples y seguras, y explicas cómo probarlas.'],
};
const BASE_PROMPT = ' Responde en el idioma del usuario. Si no estás seguro de algo, dilo. '
  + 'Las etiquetas entre corchetes como [CORREO_1] son datos ocultos: cópialas tal cual y no pidas el dato real.';

let key, salt, data, abort;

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
  $('lock').hidden = false;
  $('pass').focus();
}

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
  $('chat').hidden = false;
  render();
  if (!Object.keys(data.providers).length) openSettings();
  refreshModels();
});
$('lock-wipe').addEventListener('click', wipe);

let lastUse = Date.now();
const checkIdle = () => { if (key && !abort && Date.now() - lastUse > LOCK_AFTER) lock(); };
for (const ev of ['pointerdown', 'keydown']) {
  addEventListener(ev, () => { checkIdle(); lastUse = Date.now(); }, true);
}
document.addEventListener('visibilitychange', checkIdle);
setInterval(checkIdle, 15_000);

// ---------- Conversaciones ----------

const current = () => data.chats.find((c) => c.id === data.current);

function newChat(agent = 'general') {
  const chat = { id: crypto.randomUUID(), agent, map: {}, messages: [] };
  data.chats.unshift(chat);
  data.current = chat.id;
  return chat;
}

const chatTitle = (c) =>
  c.messages.length ? unmask(c.messages[0].content, c.map).slice(0, 60) : `${AGENTS[c.agent][0]}: chat vacío`;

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
  node.append(body);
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
    node.append(foot);
  }
  if (message.role === 'user' && /\[[A-Z_]+_\d+\]/.test(message.content)) {
    node.append(el('footer', '', 'Datos privados ocultos a la IA'));
  }
  return node;
}

function render() {
  const select = $('model');
  select.replaceChildren(new Option('Automático', 'auto'));
  for (const [id, p] of Object.entries(PROVIDERS)) {
    if (!data.providers[id]) continue;
    const group = el('optgroup');
    group.label = p.lessPrivate ? `${p.name} (menos privado)` : p.name;
    for (const m of data.providers[id].models) group.append(new Option(m, `${id}|${m}`));
    select.append(group);
  }
  select.value = data.choice;
  if (select.selectedIndex < 0) select.value = data.choice = 'auto';

  const box = $('messages');
  box.replaceChildren();
  const chat = current();
  if (!chat?.messages.length) {
    const empty = el('div', 'empty');
    empty.append(el('h1', '', '¿En qué le ayudo?'),
      el('p', '', 'Si escribe correos, teléfonos, tarjetas o contraseñas, la app le avisará antes de enviarlos.'));
    box.append(empty);
  } else {
    box.append(...chat.messages.map((m) => bubble(m, chat.map)));
    box.scrollTop = box.scrollHeight;
  }
}

function renderChats() {
  $('chat-list').replaceChildren(...data.chats.map((c) => {
    const li = el('li');
    const open = el('button', 'link', chatTitle(c));
    open.addEventListener('click', () => {
      if (abort) return;
      data.current = c.id; save(); render(); $('chats').close();
    });
    const del = el('button', 'icon', '✕');
    del.setAttribute('aria-label', `Borrar: ${chatTitle(c)}`);
    del.addEventListener('click', () => {
      if (abort || !confirm('¿Borrar esta conversación? No se puede deshacer.')) return;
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
    headers: { Authorization: `Bearer ${secret}`, ...(options.body && { 'Content-Type': 'application/json' }) },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
}

async function answer(chat) {
  const box = $('messages');
  const options = candidates(data.choice, data.providers);
  if (!options.length) {
    box.append(el('p', 'error', 'Ninguna IA está lista. Conecte una en Ajustes o elíjala en la lista de arriba.'));
    return;
  }
  const history = [
    { role: 'system', content: AGENTS[chat.agent][1] + BASE_PROMPT },
    ...chat.messages.slice(-20).map(({ role, content }) => ({ role, content })),
  ];
  const reply = { role: 'assistant', content: '', by: '' };
  const node = el('article', 'assistant');
  const body = el('div', 'body', 'Pensando…');
  node.append(body);
  box.append(node);
  box.scrollTop = box.scrollHeight;

  abort = new AbortController();
  $('send').textContent = 'Detener';
  let error = '';
  try {
    for (const { provider, model } of options) {
      const label = `${PROVIDERS[provider].name}, ${model}`;
      try {
        const res = await request(provider, '/chat/completions', {
          method: 'POST', signal: abort.signal,
          body: JSON.stringify(buildRequest(provider, model, history, data.collect)),
        });
        if (!res.ok) { error = `${label}: ${explainError(res.status)}`; continue; }
        reply.by = label;
        for await (const piece of readStream(res.body)) {
          reply.content += piece;
          const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
          renderText(body, unmask(reply.content, chat.map));
          if (atEnd) box.scrollTop = box.scrollHeight;
        }
        if (reply.content) { error = ''; break; }
        error = `${label}: no devolvió texto.`;
      } catch (e) {
        if (abort.signal.aborted) { error = 'Respuesta detenida.'; break; }
        error = e instanceof TypeError ? `${label}: sin conexión. Revise su internet.` : `${label}: ${e.message}`;
        if (reply.content) break; // Ya hay texto en pantalla: no se mezcla con otra IA.
      }
    }
  } finally {
    abort = null;
    lastUse = Date.now();
    $('send').textContent = 'Enviar';
  }
  if (reply.content) chat.messages.push(reply);
  await save();
  render();
  if (error) {
    const p = el('p', 'error', `${error} `);
    if (!reply.content) {
      const retry = el('button', 'link', 'Reintentar');
      retry.addEventListener('click', () => { if (!abort) { p.remove(); answer(chat); } });
      p.append(retry);
    }
    box.append(p);
    box.scrollTop = box.scrollHeight;
  }
}

function dispatch(text, findings) {
  const chat = current() ?? newChat();
  chat.messages.push({ role: 'user', content: mask(text, findings, chat.map) });
  $('input').value = '';
  resize();
  save();
  render();
  answer(chat);
}

const TYPE_NAMES = {
  CLAVE_API: 'Clave de acceso', SECRETO: 'Contraseña o código', CORREO: 'Correo',
  CUENTA: 'Cuenta bancaria', TARJETA: 'Tarjeta', NUMERO: 'Teléfono, documento o cuenta',
};

$('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  if (abort) { abort.abort(); return; }
  const text = $('input').value.trim();
  if (!text) return;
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
  card.append(el('h3', '', saved ? `${p.name}: conectado` : p.name), el('p', p.lessPrivate ? 'warn' : '', p.note));

  if (saved) {
    const label = el('label', 'check');
    const auto = el('input');
    auto.type = 'checkbox';
    auto.checked = saved.auto;
    auto.addEventListener('change', () => { saved.auto = auto.checked; save(); });
    label.append(auto, el('span', '', 'Usar en modo Automático'));
    const off = el('button', '', 'Desconectar');
    off.addEventListener('click', () => { delete data.providers[id]; save(); render(); renderProviders(); });
    card.append(label, off);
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
      data.providers[id] = { key: secret, models, auto: !p.lessPrivate };
      await save();
      render();
      renderProviders();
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

function openSettings() {
  renderProviders();
  $('collect').checked = data.collect;
  $('settings').showModal();
}
$('open-settings').addEventListener('click', openSettings);
$('collect').addEventListener('change', () => { data.collect = $('collect').checked; save(); });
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
