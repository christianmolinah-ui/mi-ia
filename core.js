// Lógica sin interfaz: detección de datos sensibles, cifrado, proveedores y lectura de respuestas.

// ---------- Datos sensibles ----------

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

const isDate = (s) =>
  /^(\d{4}[-./ ]\d{1,2}[-./ ]\d{1,2}|\d{1,2}[-./ ]\d{1,2}[-./ ]\d{4})$/.test(s);

const RULES = [
  { type: 'CLAVE_API', re: /\b(?:sk-|gsk_|pk_|ghp_|github_pat_|AIza|AKIA|xox[a-z]-)[A-Za-z0-9_-]{12,}/g },
  // Tras ":" o "=" se oculta cualquier valor; tras "es" solo si lleva un número.
  { type: 'SECRETO', group: 1, re: /(?:contraseña|contrasena|clave|password|pin|cvv|c[oó]digo)(?:\s+del?(?:\s+la)?\s+\p{L}+)?\s*[:=]\s*(\S+)/giu },
  { type: 'SECRETO', group: 1, re: /(?:contraseña|contrasena|clave|password|pin|cvv|c[oó]digo)(?:\s+del?(?:\s+la)?\s+\p{L}+)?\s+es\s+(?=\S*\d)(\S+)/giu },
  { type: 'CORREO', re: /[\p{L}\d._%+-]+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)+/gu },
  { type: 'CUENTA', re: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b/g },
  { type: 'TARJETA', re: /\b\d(?:[ -]?\d){12,18}\b/g, ok: (s) => luhn(s.replace(/\D/g, '')) },
  // Teléfonos, documentos y cuentas. Se omiten fechas y cantidades de dinero.
  {
    type: 'NUMERO', re: /(?<!\d[.,]|[\d$€])\+?\(?\d[\d .()-]{5,}\d(?!\d)/g,
    ok: (s, text, start) => s.replace(/\D/g, '').length >= 7 && !isDate(s) && !/[$€]\s*$/.test(text.slice(0, start)),
  },
];

// Reglas extra para menores: dónde viven y dónde estudian.
const CHILD_RULES = [
  { type: 'LUGAR', group: 1, re: /(?:vivo (?:en|por)|mi (?:direcci[oó]n|casa) (?:es|queda en)|mi (?:colegio|escuela) (?:es|se llama|queda en)|estudio en)\s+([^.,;!?\n]+)/giu },
  { type: 'LUGAR', re: /(?<!\p{L})(?:calle|carrera|cra|avenida|av|diagonal|transversal|manzana)\.?\s*\d+[^,;!?\n]{0,25}/giu },
];

// Reconoce una palabra privada con o sin tildes y mayúsculas.
const FOLD = { a: '[aáà]', e: '[eéè]', i: '[iíì]', o: '[oóò]', u: '[uúüù]', n: '[nñ]' };
function wordRule({ type, value }) {
  const source = [...value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()]
    .map((c) => FOLD[c] ?? c.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&')).join('');
  return { type, re: new RegExp(`(?<![\\p{L}\\d])${source}(?![\\p{L}\\d])`, 'giu') };
}

// `words` (modo familia) son las palabras privadas que define la persona adulta.
export function findSensitive(text, words) {
  const found = [];
  const rules = words ? [...words.filter((w) => w.value.trim()).map(wordRule), ...RULES, ...CHILD_RULES] : RULES;
  for (const { type, re, group, ok } of rules) {
    for (const m of text.matchAll(re)) {
      const value = m[group ?? 0];
      const start = group ? m.index + m[0].length - value.length : m.index;
      const end = start + value.length;
      if (ok && !ok(value, text, start)) continue;
      if (found.some((f) => start < f.end && end > f.start)) continue;
      found.push({ type, value, start, end });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

// Cambia cada dato por una etiqueta. `map` (etiqueta -> dato real) nunca sale del teléfono.
export function mask(text, findings, map) {
  let out = '';
  let pos = 0;
  for (const f of findings) {
    let token = Object.keys(map).find((t) => map[t] === f.value);
    if (!token) {
      let n = 1;
      while (`[${f.type}_${n}]` in map) n++;
      token = `[${f.type}_${n}]`;
      map[token] = f.value;
    }
    out += text.slice(pos, f.start) + token;
    pos = f.end;
  }
  return out + text.slice(pos);
}

export function unmask(text, map) {
  return text.replace(/\[[A-Z_]+_\d+\]/g, (t) => (Object.hasOwn(map, t) ? map[t] : t));
}

// ---------- Cifrado (PBKDF2 + AES-GCM, integrados en el navegador) ----------

const ITERATIONS = 600_000;
const b64 = (bytes) => {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
};
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const newSalt = () => b64(crypto.getRandomValues(new Uint8Array(16)));

export async function hashCode(code, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(salt), iterations: ITERATIONS }, base, 256));
}

export async function deriveKey(pass, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: unb64(salt), iterations: ITERATIONS },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// Llave que entrega el teléfono tras reconocer la cara o la huella.
export const keyFromBytes = (bytes) => crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
export { b64, unb64 };

export async function seal(key, salt, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(data)));
  return JSON.stringify({ v: 1, salt, iv: b64(iv), ct: b64(ct) });
}

export async function unseal(key, sealed) {
  const { iv, ct } = JSON.parse(sealed);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ct));
  return JSON.parse(new TextDecoder().decode(plain));
}

// ---------- Proveedores ----------
// Si agrega uno, añada también su dirección a connect-src en index.html.

export const PROVIDERS = {
  groq: {
    name: 'Groq',
    base: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys',
    note: 'Gratis y no entrena con sus mensajes. Puede conservarlos hasta 30 días si investiga un fallo o abuso; en su consola puede activar "Zero Data Retention" para evitarlo.',
    minors: 'consent', // Su contrato deja en el titular la responsabilidad por el uso de menores: exige autorización expresa.
    childModels: /^(openai\/gpt-oss-(120b|20b)|qwen\/qwen3[^/]*)$/,
    accept: (id) => !/whisper|tts|guard|safeguard|orpheus|embed/i.test(id),
    prefer: [/gpt-oss-120b/, /llama.*70b/, /qwen/],
  },
  openrouter: {
    name: 'OpenRouter',
    base: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/settings/keys',
    note: 'Muchas IA con una sola clave. La app solo muestra las gratuitas (unas 50 preguntas al día).',
    accept: (id) => id.endsWith(':free'),
    prefer: [/glm-\d/, /nemotron.*ultra/, /gemma.*31b/],
  },
  gemini: {
    name: 'Google Gemini',
    base: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyUrl: 'https://aistudio.google.com/apikey',
    note: 'Atención: en el plan gratuito Google usa sus mensajes para mejorar sus productos y personas pueden revisarlos. No lo use para temas privados.',
    lessPrivate: true,
    accept: (id) => /gemini.*flash/.test(id) && !/image|tts|live|audio|embed/.test(id),
    prefer: [/gemini-flash-latest/, /flash(?!-lite)/],
  },
  mistral: {
    name: 'Mistral',
    base: 'https://api.mistral.ai/v1',
    keyUrl: 'https://console.mistral.ai/api-keys',
    note: 'Pide saldo: su modo gratis ya no incluye apps como esta. Además, revise en su consola, menú Privacy, que "Anonymous improvement data" esté apagado.',
    lessPrivate: true,
    minors: true, // Sus condiciones admiten menores con autorización de sus padres.
    accept: (id) => /^(mistral-(small|medium|large)|ministral-\d+b)-latest$/.test(id),
    prefer: [/medium/, /large/, /small/],
  },
};

export function pickModels(provider, ids) {
  const p = PROVIDERS[provider];
  const rank = (id) => { const i = p.prefer.findIndex((re) => re.test(id)); return i < 0 ? 99 : i; };
  return [...new Set(ids.map((id) => id.replace(/^models\//, '')))]
    .filter(p.accept)
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

// La IA que pide saldo queda fuera un día y luego se vuelve a probar, por si es gratis otra vez o se recargó.
const PAUSE = 24 * 3600_000;
export const isPaused = (saved, now = Date.now()) => Boolean(saved.paused) && now - saved.paused < PAUSE;

// Orden en que se intentan las IA. Automático deja fuera las menos privadas, salvo permiso o que sea la única.
// `family` son los ajustes del modo familia, si está activo.
// Modelos gratuitos que entienden fotos.
const SEES = { groq: /^qwen\/qwen3\.[6-9]/, openrouter: /gemma-4|-vl|omni|particle-1/, gemini: /gemini/, mistral: /^mistral-/ };
export const sees = ({ provider, model }) => SEES[provider].test(model);

const PER_SERVICE = 6;
export function candidates(choice, connected, family = null, photo = false) {
  const fits = (provider, model) => !photo || sees({ provider, model });
  if (family) {
    return Object.entries(PROVIDERS)
      .filter(([id, p]) => connected[id] && !isPaused(connected[id]) && (p.minors === true || (p.minors === 'consent' && family[id] === true)))
      .flatMap(([provider, p]) => connected[provider].models
        .filter((m) => (!p.childModels || p.childModels.test(m)) && fits(provider, m)).slice(0, PER_SERVICE).map((model) => ({ provider, model })));
  }
  if (choice !== 'auto') { // Primero la elegida; si no responde, las demás.
    const i = choice.indexOf('|');
    const chosen = { provider: choice.slice(0, i), model: choice.slice(i + 1) };
    return [...(fits(chosen.provider, chosen.model) ? [chosen] : []), ...candidates('auto', connected, null, photo).filter((o) => o.provider !== chosen.provider || o.model !== chosen.model)];
  }
  const ids = Object.keys(PROVIDERS).filter((id) => connected[id]);
  const usable = ids.length === 1 ? ids : ids.filter((id) => connected[id].auto);
  return usable.filter((id) => !isPaused(connected[id])).flatMap((provider) => connected[provider].models.filter((m) => fits(provider, m)).slice(0, PER_SERVICE).map((model) => ({ provider, model })));
}

// ---------- Voz ----------

// Decide, según el volumen, cuándo alguien empezó y terminó de hablar.
export function makeEar({ quiet = 1300, giveUp = 12_000, longest = 60_000 } = {}) {
  let start = null;
  let noise = 0.01;
  let loudSince = null;
  let lastLoud = null;
  let spoke = false;
  return (level, now) => {
    start ??= now;
    const loud = level > Math.max(0.015, noise * 2.5);
    if (loud) {
      loudSince ??= now;
      lastLoud = now;
      if (now - loudSince >= 200) spoke = true; // Un golpe corto no cuenta como voz.
    } else {
      loudSince = null;
      if (!spoke) noise = noise * 0.9 + level * 0.1;
    }
    if (spoke && (now - lastLoud >= quiet || now - start >= longest)) return 'done';
    if (!spoke && now - start >= giveUp) return 'silence';
    return 'listening';
  };
}

// Deja solo lo que se puede leer en voz alta, en trozos cortos: algunos celulares cortan los textos largos.
export function toSpeech(text) {
  const plain = text.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/[*#`_>|]/g, '')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').replace(/^\s*[-•]\s+/gm, '').trim();
  return (plain.match(/[^.!?…\n]+[.!?…]*/g) ?? []).map((s) => s.trim()).filter((s) => /[\p{L}\d]/u.test(s))
    .flatMap((s) => s.match(/.{1,200}(?:\s|$)|.{1,200}/g)).map((s) => s.trim());
}

// ---------- Rotación ----------
// Cuando una IA llega a su límite descansa un rato y se usa la siguiente. Los descansos se alargan si sigue sin responder.
const resting = new Map();
const HOUR = 3600_000;
const keyOf = (o) => `${o.provider}|${o.model}`;
const restOf = (o) => resting.get(keyOf(o))?.until ?? 0;

function rest(option, error) {
  const k = keyOf(option);
  const fails = (resting.get(k)?.fails ?? 0) + 1;
  const { status } = error;
  const temporary = !status || status === 429 || status >= 500;
  const ms = temporary ? Math.max(8000 * 2 ** (fails - 1), (error.retryAfter || 0) * 1000) : HOUR;
  resting.set(k, { fails, until: Date.now() + Math.min(ms, HOUR) });
}

// Prueba cada opción hasta que una funcione. Si todas descansan, espera sin avisar hasta `patience`.
export async function rotate(options, tryOne, { signal, usable = () => true, onFail = () => {}, patience = 90_000 } = {}) {
  const end = Date.now() + patience;
  for (;;) {
    for (const option of options) {
      if (!usable(option) || restOf(option) > Date.now()) continue;
      try {
        const result = await tryOne(option);
        resting.delete(keyOf(option));
        return result;
      } catch (error) {
        if (signal?.aborted) throw error;
        rest(option, error);
        // Clave rechazada: falla la cuenta entera, no solo este modelo.
        if ([401, 403].includes(error.status)) options.filter((o) => o.provider === option.provider).forEach((o) => rest(o, error));
        onFail(option, error);
      }
    }
    const next = Math.min(...options.filter(usable).map(restOf));
    if (next > end || globalThis.navigator?.onLine === false) throw new Error('Ninguna IA disponible');
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, Math.max(next - Date.now(), 200));
      signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
  }
}

// Prepara la conversación. Solo viaja la foto más reciente, y solo mientras se sigue hablando de ella.
export function toHistory(system, messages, photos) {
  const recent = messages.slice(-20);
  const shown = recent.slice(-6).findLast((m) => photos.has(m));
  return {
    photo: shown, // Mensaje que lleva la foto, si hay.
    history: [{ role: 'system', content: system }, ...recent.map((m) => ({
      role: m.role,
      content: m === shown
        ? [{ type: 'text', text: m.content }, { type: 'image_url', image_url: { url: photos.get(m).url } }] : m.content,
    }))],
  };
}

export function buildRequest(provider, model, messages, allowCollection) {
  const body = { model, messages, stream: true };
  if (provider === 'groq' && model.startsWith('qwen/')) body.reasoning_effort = 'none';
  if (provider === 'openrouter' && !allowCollection) body.provider = { data_collection: 'deny' };
  return body;
}

export function explainError(status) {
  if (status === 401 || status === 403) return 'La clave no es válida o no tiene permiso.';
  if (status === 429) return 'Se alcanzó el límite gratuito. Espere un poco o elija otra IA.';
  if (status === 402) return 'Este servicio o modelo pide saldo. Use otro.';
  if (status === 404) return 'Este modelo no está disponible con su nivel de privacidad.';
  if (status === 413) return 'El mensaje es demasiado largo para esta IA.';
  if (status >= 500) return 'El servicio está fallando en este momento.';
  return `El servicio respondió con un error (${status}).`;
}

// Lee la respuesta a medida que llega y entrega cada fragmento de texto.
export async function* readStream(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    buffer += done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data) continue;
      if (data === '[DONE]') return;
      const json = JSON.parse(data);
      if (json.error) throw new Error('El servicio interrumpió la respuesta.');
      const piece = json.choices?.[0]?.delta?.content;
      if (piece) yield piece;
    }
    if (done) return;
  }
}
