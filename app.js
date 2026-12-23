import {
  PROVIDERS, buildRequest, candidates, deriveKey, explainError, findSensitive, hashCode, isPaused, mask, newSalt,
  joinMessages, pickModels, readStream, seal, teams, unmask, unseal,
} from './core.js';
import {
  AGES, CHECK_POLICY, HELP_TEXT, LOOKS, NO_TEXT, ROLES, STARTERS, VIBES, buddyPrompt, classifierVerdict, drawBuddy,
  isUrgent, newBuddy, replyText, verdict,
} from './buddy.js';

const $ = (id) => document.getElementById(id);
const STORE = 'mi-ia';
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
  node.append(body);
  if (message.help) node.append(...helpButtons());
  if (message.parts) {
    const more = el('details');
    more.append(el('summary', '', 'Ver qué dijo cada IA'));
    for (const part of message.parts) {
      const text = el('div', 'part');
      renderText(text, unmask(part.content, map));
      more.append(el('h3', '', part.by), text);
    }
    node.append(more);
  }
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
    if (kid() && localVoice()) foot.append(speakButton(unmask(message.content, map)));
    node.append(foot);
  }
  if (message.role === 'user' && /\[[A-Z_]+_\d+\]/.test(message.content)) {
    node.append(el('footer', '', kid() ? 'Guardé tus datos privados en secreto' : 'Datos privados ocultos a la IA'));
  }
  return node;
}

function render() {
  const select = $('model');
  select.replaceChildren(new Option('Automático', 'auto'), new Option('Varias a la vez', 'team'));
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

  const box = $('messages');
  box.replaceChildren();
  const chat = current();
  if (child && !chat?.messages.length) {
    box.append(kidWelcome(child));
  } else if (!chat?.messages.length) {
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
    headers: { Authorization: `Bearer ${secret}`, ...(options.body && { 'Content-Type': 'application/json' }) },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
}

async function answer(chat) {
  if (chat.profile) return kidAnswer(chat);
  if (data.choice === 'team') return teamAnswer(chat);
  const box = $('messages');
  const options = candidates(data.choice, data.providers);
  if (!options.length) {
    box.append(el('p', 'error', 'Ninguna IA gratuita está lista. Conecte otra en Ajustes o elíjala en la lista de arriba.'));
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
      if (isPaused(data.providers[provider])) continue;
      const label = `${PROVIDERS[provider].name}, ${model}`;
      try {
        const res = await request(provider, '/chat/completions', {
          method: 'POST', signal: abort.signal,
          body: JSON.stringify(buildRequest(provider, model, history, data.collect)),
        });
        if (!res.ok) {
          if (res.status === 402) data.providers[provider].paused = Date.now();
          error = `${label}: ${explainError(res.status)}`;
          continue;
        }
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
  if (error) showError(chat, error, !reply.content);
}

function showError(chat, error, canRetry) {
  const box = $('messages');
  const p = el('p', 'error', `${error} `);
  if (canRetry) {
    const retry = el('button', 'link', 'Reintentar');
    retry.addEventListener('click', () => { if (!abort) { p.remove(); answer(chat); } });
    p.append(retry);
  }
  box.append(p);
  box.scrollTop = box.scrollHeight;
}

// Prueba los modelos de un equipo hasta que uno conteste.
async function askTeam(team, messages) {
  let error;
  for (const { provider, model } of team) {
    const by = `${PROVIDERS[provider].name}, ${model}`;
    try {
      const res = await request(provider, '/chat/completions', {
        method: 'POST', signal: AbortSignal.any([abort.signal, AbortSignal.timeout(60_000)]),
        body: JSON.stringify(buildRequest(provider, model, messages, data.collect)),
      });
      if (res.status === 402) data.providers[provider].paused = Date.now();
      if (!res.ok) throw new Error(explainError(res.status));
      let content = '';
      for await (const piece of readStream(res.body)) content += piece;
      if (!content.trim()) throw new Error('no devolvió texto.');
      return { by, content, team: [{ provider, model }] };
    } catch (e) {
      if (abort.signal.aborted) throw e;
      const why = e.name === 'TimeoutError' ? 'tardó demasiado.' : e instanceof TypeError ? 'sin conexión.' : e.message;
      error = new Error(`${by}: ${why}`);
      if (isPaused(data.providers[provider])) break;
    }
  }
  throw error;
}

async function teamAnswer(chat) {
  const box = $('messages');
  const groups = teams(data.providers);
  if (!groups.length) {
    showError(chat, 'Ninguna IA gratuita está lista. En Ajustes, conecte una y marque "Usar en Automático y en Varias a la vez".', false);
    return;
  }
  const history = [
    { role: 'system', content: AGENTS[chat.agent][1] + BASE_PROMPT },
    ...chat.messages.slice(-20).map(({ role, content }) => ({ role, content })),
  ];
  const node = el('article', 'assistant');
  const body = el('div', 'body', `Preguntando a ${groups.length} IA…`);
  node.append(body);
  box.append(node);
  box.scrollTop = box.scrollHeight;

  abort = new AbortController();
  $('send').textContent = 'Detener';
  let reply = null;
  let errors = [];
  try {
    let done = 0;
    const results = await Promise.allSettled(groups.map((g) => askTeam(g, history).finally(() => {
      body.textContent = `Terminaron ${++done} de ${groups.length} IA…`;
    })));
    const parts = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    errors = results.filter((r) => r.status === 'rejected').map((r) => r.reason.message);
    if (abort.signal.aborted) errors = ['Respuesta detenida.'];
    if (parts.length === 1) reply = { role: 'assistant', content: parts[0].content, by: parts[0].by };
    if (parts.length > 1) {
      reply = { role: 'assistant', content: parts[0].content, by: parts[0].by, parts: parts.map(({ by, content }) => ({ by, content })) };
      if (!abort.signal.aborted) {
        body.textContent = 'Uniendo las respuestas…';
        try {
          const joined = await askTeam(parts.flatMap((p) => p.team), joinMessages(history.at(-1).content, parts));
          reply.content = joined.content;
          reply.by = `Respuesta unida de ${parts.length} IA`;
        } catch { errors = ['No se pudieron unir las respuestas. Abajo está lo que dijo cada IA.']; }
      }
    }
  } finally {
    abort = null;
    lastUse = Date.now();
    $('send').textContent = 'Enviar';
  }
  if (reply) chat.messages.push(reply);
  await save();
  render();
  if (errors.length) showError(chat, errors.join(' '), !reply);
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

// ---------- Modo familia ----------

const localVoice = () => globalThis.speechSynthesis?.getVoices().find((v) => v.localService && v.lang.startsWith('es'));

function speakButton(text) {
  const b = el('button', 'link', 'Escuchar');
  b.type = 'button';
  b.addEventListener('click', () => {
    if (speechSynthesis.speaking) { speechSynthesis.cancel(); return; }
    const u = new SpeechSynthesisUtterance(text.replace(/[*#`]/g, ''));
    u.voice = localVoice(); // Voz del propio teléfono: el texto no sale a internet.
    u.lang = u.voice.lang;
    speechSynthesis.speak(u);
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
  if (urgent) chat.messages.push({ role: 'assistant', content: HELP_TEXT, help: true, local: true });
  $('input').value = '';
  resize();
  save();
  render();
  if (!urgent) answer(chat);
}

async function kidPost(provider, path, body) {
  const send = () => request(provider, path, { method: 'POST', signal: abort.signal, body: JSON.stringify(body) });
  let res = await send();
  if (res.status === 429) { // El plan gratuito limita las peticiones por segundo.
    await new Promise((r) => setTimeout(r, 1500));
    res = await send();
  }
  if (!res.ok) throw Object.assign(new Error(explainError(res.status)), { status: res.status });
  return res.json();
}

// Revisa pregunta y respuesta. Si ningún filtro contesta bien, lanza un error y no se muestra nada.
async function review(provider, question, content) {
  const models = provider === 'groq'
    ? ['openai/gpt-oss-safeguard-20b', 'openai/gpt-oss-20b'] : ['mistral-moderation-2603', 'mistral-moderation-latest'];
  let last;
  for (const model of models) {
    try {
      if (provider !== 'groq') return verdict(await kidPost(provider, '/moderations', { model, input: [question, content] }), 2);
      return classifierVerdict(replyText(await kidPost(provider, '/chat/completions', {
        model, max_tokens: 700, temperature: 0,
        messages: [{ role: 'system', content: CHECK_POLICY }, { role: 'user', content: JSON.stringify({ pregunta: question, respuesta: content }) }],
      })));
    } catch (e) {
      if (abort.signal.aborted) throw e;
      last = e;
    }
  }
  throw new Error(`filtro: ${last.message}`);
}

async function kidAnswer(chat) {
  const child = kid();
  const box = $('messages');
  const options = candidates('auto', data.providers, data.family);
  if (!options.length) {
    box.append(el('p', 'error', 'Todavía no puedo responder. Pide a una persona adulta que conecte y autorice una IA gratuita en Ajustes.'));
    return;
  }
  const clean = (t) => mask(t, findSensitive(t, privateWords(child)), chat.map);
  const visible = chat.messages.filter((m) => !m.local);
  const history = [
    { role: 'system', content: buddyPrompt(child, clean) },
    ...visible.slice(-20).map(({ role, content }) => ({ role, content })),
  ];
  const question = visible.at(-1);
  const node = el('article', 'assistant thinking');
  node.append(drawBuddy(child.buddy), el('div', 'body', 'Estoy pensando…'));
  box.append(node);
  box.scrollTop = box.scrollHeight;

  abort = new AbortController();
  $('send').textContent = 'Parar';
  let reply = null;
  let stopped = false;
  let busy = false;
  const problems = [];
  const skip = new Set();
  for (const { provider, model } of options) {
    if (skip.has(provider)) continue;
    try {
      const json = await kidPost(provider, '/chat/completions', {
        model, messages: history, max_tokens: 1500, ...(provider === 'groq' && { reasoning_effort: 'low' }),
      });
      const content = replyText(json);
      if (!content) throw new Error('no devolvió texto.');
      // Se revisan la pregunta y la respuesta antes de mostrar nada.
      const check = await review(provider, question.content, content);
      if (check === 'ok') reply = { role: 'assistant', content, by: 'Respuesta revisada' };
      else {
        question.local = true; // No vuelve a enviarse como contexto.
        reply = check === 'help'
          ? { role: 'assistant', content: HELP_TEXT, help: true, local: true }
          : { role: 'assistant', content: NO_TEXT, local: true };
      }
      break;
    } catch (e) {
      if (abort.signal.aborted) { stopped = true; break; }
      busy ||= e.status === 429;
      if (e.status === 402) data.providers[provider].paused = Date.now();
      if ([401, 402, 403].includes(e.status)) skip.add(provider); // Falla la cuenta, no el modelo.
      problems.push(`${PROVIDERS[provider].name}, ${model}: ${e instanceof TypeError ? 'sin conexión.' : e.message}`);
    }
  }
  abort = null;
  lastUse = Date.now();
  $('send').textContent = 'Enviar';
  if (reply) chat.messages.push(reply);
  await save();
  render();
  if (!reply) {
    const p = el('p', 'error', stopped ? 'Listo, paré. ' : busy ? 'Necesito descansar un minuto. ' : 'No pude responder ahora. ');
    const retry = el('button', 'link', 'Intentar otra vez');
    retry.addEventListener('click', () => { if (!abort) { render(); answer(chat); } });
    p.append(retry);
    box.append(p);
    if (problems.length) {
      const more = el('details');
      more.append(el('summary', '', 'Para la persona adulta'), ...problems.map((t) => el('p', '', t)));
      box.append(more);
    }
    box.scrollTop = box.scrollHeight;
  }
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
    label.append(auto, el('span', '', 'Usar en Automático y en Varias a la vez'));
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
  renderProviders();
  renderFamily();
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
