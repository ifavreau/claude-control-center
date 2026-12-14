// Claude Control Center — © 2026 Ivan Favreau · BuroFavro — Licencia MIT (ver LICENSE)
'use strict';
/*
 * Claude Semáforo — servidor tipo KDS (pantalla de comandas de cocina).
 *
 * Los hooks de Claude Code mandan cada evento a POST /event (solo desde este Mac).
 * El iPad consulta GET /api/state cada pocos segundos y muestra una "comanda"
 * por cada sesión que te está esperando.
 *
 * Sin dependencias: solo Node.
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 7777;
const ROOT = __dirname;
const STATE_FILE = path.join(ROOT, 'state.json');
const COLORS_FILE = path.join(ROOT, 'colors.json');
const INDEX_FILE = path.join(ROOT, 'public', 'index.html');
const HOME = os.homedir();
// Donde la app de escritorio guarda sus sesiones (une el id de Claude Code con el de la app).
const DESKTOP_DIR = path.join(HOME, 'Library', 'Application Support', 'Claude', 'claude-code-sessions');
const DESKTOP_RESCAN_MS = 30 * 1000;

const HOUR = 3600 * 1000;
const KEEP_WAITING_MS = 7 * 24 * HOUR;  // una comanda olvidada se borra sola a los 7 días
const KEEP_WORKING_MS = 24 * HOUR;      // sesión trabajando sin señales en 24 h → se olvida
const KEEP_PINNED_MS = 30 * 24 * HOUR;  // una guardada con 📌 aguanta un mes sin tocarla
const WORKING_VISIBLE_MS = 2 * HOUR;    // solo se muestran como "trabajando" si hubo actividad en 2 h
const MAX_BODY = 50 * 1024 * 1024;
const NO_FOLDER = 'Sin carpeta';
const URGENT = { question: true, plan: true, permission: true };

// Paleta para proyectos nuevos: evita rojo, amarillo y verde puros
// (esos colores están reservados para la urgencia del temporizador).
const PALETTE = [
  '#2563EB', '#9333EA', '#0891B2', '#DB2777', '#EA580C', '#0D9488',
  '#4F46E5', '#C026D3', '#0284C7', '#7C3AED', '#BE185D', '#0F766E',
  '#1D4ED8', '#A21CAF', '#0E7490', '#C2410C',
];

// ---------------------------------------------------------------- estado

let db = { seq: 0, sessions: {} };
try { db = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (e) { /* primer arranque */ }
db.seq = db.seq || 0;
db.sessions = db.sessions || {};
db.pend = db.pend || {}; // pendientes que marcaste «Ya está» o «Mañana»

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const tmp = STATE_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(db), (err) => {
      if (!err) fs.rename(tmp, STATE_FILE, () => {});
    });
  }, 500);
}

// ---------------------------------------------------------------- colores por proyecto

function readColors() {
  try { return JSON.parse(fs.readFileSync(COLORS_FILE, 'utf8')); } catch (e) { return {}; }
}

function hash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h;
}

// Compara nombres sin emojis, espacios, signos ni mayúsculas ("🛒 Mi Tienda" → "mitienda").
function norm(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
}

// Busca el color en colors.json: nombre exacto o el prefijo más largo
// ("mi-tienda-web" y la sección "🛒 Mi Tienda" usan el color de "mi-tienda").
// Si no existe y persist es true, le asigna uno libre de la paleta y lo guarda.
// Con persist false (títulos de sesión) usa un color fijo calculado, sin llenar colors.json.
function colorFor(label, colors, onNew, persist, inheritFrom) {
  const n = norm(label);
  let prefixKey = null;
  let prefixLen = 0;
  for (const key of Object.keys(colors)) {
    if (key.charAt(0) === '_') continue;
    const k = norm(key);
    if (!k) continue;
    if (k === n) return colors[key];
    if (n.indexOf(k) === 0 && k.length > prefixLen) { prefixKey = key; prefixLen = k.length; }
  }
  if (prefixKey) return colors[prefixKey];
  const lower = n || label;
  const project = label;
  const used = new Set(
    Object.keys(colors).filter((k) => k.charAt(0) !== '_').map((k) => String(colors[k]).toLowerCase())
  );
  if (!persist) {
    // Títulos de sesión: un color estable que no use ningún proyecto ni sección.
    const free = PALETTE.filter((c) => !used.has(c.toLowerCase()));
    const pool = free.length ? free : PALETTE;
    return pool[hash(lower) % pool.length];
  }
  // Una sección nueva hereda el color de la carpeta de su proyecto, si ya tenía uno.
  if (inheritFrom) {
    const inherited = colorFor(inheritFrom, colors, () => {}, false);
    const known = Object.keys(colors).some((k) => k.charAt(0) !== '_' && norm(k) && norm(inheritFrom).indexOf(norm(k)) === 0);
    if (known) { colors[project] = inherited; onNew(); return inherited; }
  }
  const color = PALETTE.find((c) => !used.has(c.toLowerCase())) || PALETTE[hash(lower) % PALETTE.length];
  colors[project] = color;
  onNew();
  return color;
}

// ---------------------------------------------------------------- nombre del proyecto

const projectCache = new Map();
function projectFrom(cwd) {
  if (!cwd) return NO_FOLDER;
  if (!projectCache.has(cwd)) projectCache.set(cwd, findProject(cwd));
  return projectCache.get(cwd);
}

// Raíz del repo git (o carpeta de trabajo si no hay repo). Los worktrees
// cuentan como el repo principal para que mantengan el mismo color.
function findProject(cwd) {
  if (cwd.indexOf('/scratch-workspaces/') !== -1) return NO_FOLDER;
  let start = cwd;
  const wt = start.indexOf('/.claude/worktrees/');
  if (wt !== -1) start = start.slice(0, wt);
  let dir = start;
  while (dir && dir !== HOME && dir !== path.dirname(dir)) {
    const gitPath = path.join(dir, '.git');
    let st = null;
    try { st = fs.statSync(gitPath); } catch (e) { /* no es repo */ }
    if (st) {
      if (st.isFile()) {
        try {
          const m = /gitdir:\s*(.+)/.exec(fs.readFileSync(gitPath, 'utf8'));
          const main = m && /^(.*)\/\.git\/worktrees\//.exec(m[1].trim());
          if (main) return path.basename(main[1]);
        } catch (e) { /* ignorar */ }
      }
      return path.basename(dir);
    }
    dir = path.dirname(dir);
  }
  return path.basename(start) || NO_FOLDER;
}

// ---------------------------------------------------------------- sesiones de la app de escritorio

let desktopIndex = new Map(); // id de Claude Code → archivo local_*.json de la app
let lastDesktopScan = 0;
// Sesiones que nacieron de otra (forks y sesiones lanzadas desde otra sesión):
// id de la hija → id de la madre. Sirve para que hereden la sección de la madre.
const parentOf = new Map();

function noteParent(d) {
  const p = (d.spawnedFrom && d.spawnedFrom.sessionId) || d.forkedFromSessionId;
  if (d.sessionId && p && p !== d.sessionId) parentOf.set(d.sessionId, p);
}

function listDirs(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name)); }
  catch (e) { return []; }
}

function scanDesktop() {
  lastDesktopScan = Date.now();
  const idx = new Map();
  for (const account of listDirs(DESKTOP_DIR)) {
    for (const org of listDirs(account)) {
      let files = [];
      try { files = fs.readdirSync(org); } catch (e) { continue; }
      for (const f of files) {
        if (f.indexOf('local_') !== 0 || !/\.json$/.test(f)) continue;
        const file = path.join(org, f);
        try {
          const d = JSON.parse(fs.readFileSync(file, 'utf8'));
          noteParent(d);
          if (d.cliSessionId) idx.set(d.cliSessionId, file);
          if (d.lastAssistantCliSessionId && !idx.has(d.lastAssistantCliSessionId)) idx.set(d.lastAssistantCliSessionId, file);
        } catch (e) { /* archivo a medio escribir */ }
      }
    }
  }
  desktopIndex = idx;
}

// Devuelve { localId, title } de la sesión de la app que corresponde, o null (p. ej. sesiones de terminal).
function desktopInfo(cliId, force) {
  const read = () => {
    const file = desktopIndex.get(cliId);
    if (!file) return null;
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (d.cliSessionId !== cliId && d.lastAssistantCliSessionId !== cliId) return null;
      return { localId: d.sessionId, title: d.title || '' };
    } catch (e) { return null; }
  };
  let info = read();
  if (!info && (force || Date.now() - lastDesktopScan > DESKTOP_RESCAN_MS)) { scanDesktop(); info = read(); }
  return info;
}

function refreshDesktop(s, force) {
  const info = desktopInfo(s.id, force);
  if (info) { s.desktopId = info.localId; if (info.title) s.desktopTitle = info.title; }
}

// Secciones de la barra lateral de la app ("🛒 Mi Tienda", "📝 Blog"…):
// id de sesión de la app → nombre de la sección. Se relee solo cuando cambia el archivo.
const DESKTOP_CONFIG = path.join(HOME, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
let groupCache = { mtime: 0, map: new Map() };

// Una sesión sin sección propia usa la de su madre (o abuela…), si la tiene.
function desktopSections() {
  const map = groupMap();
  return {
    get(id) {
      for (let i = 0; id && i < 6; i++) {
        const name = map.get(id);
        if (name) return name;
        id = parentOf.get(id);
      }
      return undefined;
    },
  };
}

function groupMap() {
  let st;
  try { st = fs.statSync(DESKTOP_CONFIG); } catch (e) { return groupCache.map; }
  if (st.mtimeMs === groupCache.mtime) return groupCache.map;
  const map = new Map();
  try {
    const d = JSON.parse(fs.readFileSync(DESKTOP_CONFIG, 'utf8'));
    const scopes = ((d.preferences || {}).epitaxyPrefs || {})['dframe-group-scopes'] || {};
    for (const scope of Object.values(scopes)) {
      const names = {};
      for (const g of scope.groups || []) names[g.id] = g.name;
      for (const key of Object.keys(scope.assignments || {})) {
        const name = names[scope.assignments[key]];
        if (key.indexOf('code:') === 0 && name) map.set(key.slice(5), name);
      }
    }
  } catch (e) {
    return groupCache.map; // archivo a medio escribir: usar lo último que se leyó
  }
  groupCache = { mtime: st.mtimeMs, map: map };
  return map;
}

// Abre la sesión en la app de Claude del Mac usando el mismo enlace que usa su menú.
function openOnMac(s) {
  refreshDesktop(s, true);
  if (s.desktopId && /^local_[0-9a-f-]+$/i.test(s.desktopId)) {
    execFile('/usr/bin/open', ['claude://code/continue?session=' + s.desktopId + '&source=desktop_action']);
    return 'session';
  }
  // Sin sesión de la app (p. ej. es de la terminal): al menos abre "Sesiones esperándote".
  execFile('/usr/bin/open', ['claude://code/needs-input?source=desktop_action']);
  return 'app';
}

// ---------------------------------------------------------------- transcript

function readChunk(file, fromEnd, bytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(bytes, size);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, fromEnd ? size - len : 0);
    return buf.toString('utf8');
  } catch (e) {
    return '';
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (e) { /* ignorar */ } }
  }
}

function parseLines(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try { out.push(JSON.parse(line)); } catch (e) { /* línea cortada */ }
  }
  return out;
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

function stripNoise(t) {
  return String(t || '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<\/?[a-zA-Z][\w-]*(\s[^>]*)?>/g, '');
}

function toDisplay(t) {
  return stripNoise(t)
    .replace(/```[\w-]*\n?([\s\S]*?)```/g, '$1') // el código se muestra tal cual, sin las comillas
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '') // títulos de Markdown (no «#17»)
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Las preguntas suelen ir al final del mensaje, así que mostramos la cola.
function tailOf(t, max) {
  t = toDisplay(t);
  if (t.length <= max) return t;
  let cut = t.slice(-max);
  const sp = cut.search(/\s/);
  if (sp > 0 && sp < 40) cut = cut.slice(sp + 1);
  return '…' + cut;
}

function headOf(t, max) {
  t = toDisplay(t).replace(/\s+/g, ' ');
  return t.length <= max ? t : t.slice(0, max - 1) + '…';
}

function short(v, max) {
  v = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return v.length > max ? v.slice(0, max - 1) + '…' : v;
}

function lastAssistantText(file) {
  if (!file) return '';
  const entries = parseLines(readChunk(file, true, 512 * 1024));
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type === 'assistant' && e.message && !e.isSidechain) {
      const t = contentText(e.message.content);
      if (t.trim()) return t;
    }
  }
  return '';
}

function firstUserPrompt(file) {
  if (!file) return '';
  for (const e of parseLines(readChunk(file, false, 512 * 1024))) {
    if (e.type !== 'user' || e.isMeta || !e.message) continue;
    const t = stripNoise(contentText(e.message.content)).trim();
    if (t && !/^Caveat:/.test(t)) return t;
  }
  return '';
}

// Lo último que le escribiste a la sesión (para el modo carro). Se salta lo que no
// escribiste tú: avisos de los hooks, notificaciones de tareas, resultados de herramientas.
const askedCache = new Map(); // archivo → { size, mtime, text }

// Mensajes que llegan como "del usuario" pero no los escribiste tú.
const NOT_TYPED_RE = /^\s*(Caveat:|Stop hook feedback|\[Request interrupted|<task-notification>|<command-|<local-command|<scheduled-task|<artifact-content|This session is being continued|Something went wrong while you were working|Background \(from the session)/;

function lastUserPrompt(file) {
  if (!file) return '';
  let st;
  try { st = fs.statSync(file); } catch (e) { return ''; }
  const c = askedCache.get(file);
  if (c && c.size === st.size && c.mtime === st.mtimeMs) return c.text;
  let text = '';
  // Las conversaciones largas tienen mucho de herramientas al final: se mira 2 MB y, si no aparece, 12 MB.
  for (const bytes of [2 * 1024 * 1024, 12 * 1024 * 1024]) {
    const lines = parseLines(readChunk(file, true, bytes));
    for (let i = lines.length - 1; i >= 0 && !text; i--) {
      const e = lines[i];
      if (e.type !== 'user' || e.isMeta || e.isCompactSummary || !e.message) continue;
      const raw = contentText(e.message.content);
      if (!raw || NOT_TYPED_RE.test(raw)) continue;
      text = stripNoise(raw).trim();
    }
    if (text || st.size <= bytes) break;
  }
  askedCache.set(file, { size: st.size, mtime: st.mtimeMs, text: text });
  if (askedCache.size > 200) askedCache.delete(askedCache.keys().next().value);
  return text;
}

// ---------------------------------------------------------------- textos de la comanda

function questionText(input) {
  const qs = (input && input.questions) || [];
  if (!qs.length) return 'Te hace una pregunta';
  return qs.map((q) => {
    const opts = (q.options || []).map((o) => o && o.label).filter(Boolean);
    return (q.question || '') + (opts.length ? '\n→ ' + opts.join(' · ') : '');
  }).join('\n\n');
}

function planText(input) {
  const plan = (input && input.plan) || '';
  const first = plan.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean);
  return 'Plan listo para que lo apruebes' + (first ? ':\n' + first : '');
}

function permissionText(ev) {
  const i = ev.tool_input || {};
  const what = i.command || i.file_path || i.url || i.pattern || i.description || i.prompt || '';
  return 'Quiere usar ' + (ev.tool_name || 'una herramienta') + (what ? ':\n' + short(what, 300) : '');
}

// ---------------------------------------------------------------- máquina de estados

function setWorking(s) {
  if (s.state !== 'working') s.stateAt = Date.now(); // para ordenar los recientes sin que salten
  s.state = 'working';
  s.pendingTool = null;
  s.text = '';
  s.asks = false;
  s.dismissed = false;
  s.pinned = null; // la retomaste: ya no hace falta el 📌
}

function setWaiting(s, kind, text, tool, agoMs) {
  if (s.state === 'working' || !s.ticket) {
    s.ticket = ++db.seq;
    s.since = Date.now() - (agoMs || 0);
    s.dismissed = false;
    s.pinned = null;
  }
  if (URGENT[kind]) { s.dismissed = false; s.pinned = null; } // vuelve a ser tarjeta
  if (s.state !== kind) s.stateAt = Date.now() - (agoMs || 0);
  s.state = kind;
  s.pendingTool = tool || null;
  s.text = tailOf(text || '', 8000);
  s.asks = kind === 'done' && /[?？][\s*_)"'»]*$/.test(s.text);
}

function onEvent(ev, agoMs) {
  const id = ev && ev.session_id;
  const name = ev && ev.hook_event_name;
  if (!id || !name) return;

  if (name === 'SessionEnd') {
    const s = db.sessions[id];
    if (!s) return;
    releaseWait(s, null, 'la sesión terminó');
    // La app de Claude "pausa" las sesiones quietas (cierra su proceso) y eso también
    // llega como SessionEnd, aunque la sesión sigue ahí. Si la guardaste con 📌 o todavía
    // te espera, la tarjeta se queda; solo se borra si ya no había nada pendiente o si la
    // cerraste de verdad (/clear, cerrar sesión).
    const reallyGone = ev.reason === 'clear' || ev.reason === 'logout';
    if (!reallyGone && (s.pinned || (s.state !== 'working' && !s.dismissed))) {
      console.log(new Date().toISOString(), 'SESIÓN PAUSADA · la tarjeta se queda ·', s.desktopTitle || s.title || s.project);
    } else {
      delete db.sessions[id];
    }
    save();
    return;
  }

  let s = db.sessions[id];
  if (!s) s = db.sessions[id] = { id: id, state: 'working', ticket: 0, since: Date.now(), dismissed: false };
  s.lastSeen = Date.now();
  if (ev.cwd) s.cwd = ev.cwd;
  if (ev.transcript_path) s.transcript = ev.transcript_path;
  s.project = projectFrom(s.cwd);
  if (name !== 'PostToolUse') {
    if (!s.title) s.title = headOf(firstUserPrompt(s.transcript) || (name === 'UserPromptSubmit' ? ev.prompt : '') || '', 90);
    refreshDesktop(s, false);
  }

  switch (name) {
    case 'UserPromptSubmit':
      releaseWait(s, null, 'respondiste en el Mac');
      setWorking(s);
      break;

    case 'PreToolUse':
      if (ev.tool_name === 'AskUserQuestion') setWaiting(s, 'question', questionText(ev.tool_input), 'AskUserQuestion', agoMs);
      else if (ev.tool_name === 'ExitPlanMode') setWaiting(s, 'plan', planText(ev.tool_input), 'ExitPlanMode', agoMs);
      break;

    case 'PermissionRequest':
      // Las preguntas y planes ya se marcan en PreToolUse con un texto mejor.
      if (ev.tool_name === 'AskUserQuestion' || ev.tool_name === 'ExitPlanMode') break;
      setWaiting(s, 'permission', permissionText(ev), ev.tool_name, agoMs);
      break;

    case 'PostToolUse':
      if (s.state === 'working') break;
      // Con herramientas en paralelo, solo limpia si terminó la que esperaba tu permiso.
      if (URGENT[s.state] && s.pendingTool && ev.tool_name && ev.tool_name !== s.pendingTool) break;
      setWorking(s);
      break;

    case 'Notification': {
      const msg = ev.message || '';
      const type = ev.notification_type || '';
      if (type === 'idle_prompt' || /waiting for your input/i.test(msg)) {
        if (s.state === 'working') setWaiting(s, 'done', lastAssistantText(s.transcript) || msg, null, agoMs);
      } else if (type === 'permission_prompt' || /permission/i.test(msg)) {
        if (!URGENT[s.state]) setWaiting(s, 'permission', msg, null, agoMs);
      } else if (type === 'elicitation_dialog') {
        if (!URGENT[s.state]) setWaiting(s, 'question', msg, null, agoMs);
      }
      break;
    }

    case 'Stop': {
      const direct = ev.last_assistant_message;
      setWaiting(s, 'done', direct || lastAssistantText(s.transcript), null, agoMs);
      if (!direct && s.transcript) {
        // El transcript a veces termina de escribirse justo después del hook.
        const ticket = s.ticket;
        setTimeout(() => {
          if (db.sessions[id] !== s || s.state !== 'done' || s.ticket !== ticket) return;
          const t = lastAssistantText(s.transcript);
          if (t) { s.text = tailOf(t, 8000); s.asks = /[?？][\s*_)"'»]*$/.test(s.text); save(); }
        }, 2000);
      }
      break;
    }

    default:
      break;
  }

  if (name !== 'PostToolUse') console.log(new Date().toISOString(), name, '·', s.project, '→', s.state);
  save();
}

// ---------------------------------------------------------------- responder desde el iPad
//
// Cuando una sesión termina su turno con botones de seguimiento, o hace una pregunta con
// opciones, el hook hooks/wait.sh se queda esperando (long-poll a POST /wait). Si tocas
// una opción en el iPad, el servidor le contesta al hook y Claude sigue trabajando:
//   - fin de turno: {"decision":"block","reason":"…"} hace que Claude continúe con tu elección;
//   - pregunta: updatedInput con "answers" responde la pregunta sin pasar por el Mac.
// Se suelta sola (Claude termina normal y respondes en el Mac) si abres esa sesión en el Mac,
// si respondes allí, o a las MAX_WAIT_MS horas.

const CONFIG_FILE = path.join(ROOT, 'config.json');
const TEST_MARK = '[prueba-semaforo]';
const MAX_WAIT_MS = 3 * HOUR;
const LONGPOLL_MS = 9 * 60 * 1000;
const waiters = new Map(); // id de sesión → lista de respuestas HTTP pendientes del hook

function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch (e) { return {}; }
}

// "todas" | "prueba" (solo sesiones cuyo primer mensaje lleva [prueba-semaforo]) | "apagado"
function waitEnabledFor(s) {
  const cfg = readConfig();
  const mode = cfg.responderDesdeIpad || 'prueba';
  if (mode === 'todas') return true;
  if (mode === 'prueba') {
    if ([].concat(cfg.sesionesDePrueba || []).indexOf(s.id) !== -1) return true;
    return firstUserPrompt(s.transcript).indexOf(TEST_MARK) !== -1;
  }
  return false;
}

function isRealUserEntry(e) {
  if (e.type !== 'user' || e.isMeta || !e.message) return false;
  const c = e.message.content;
  if (typeof c === 'string') return !!c.trim();
  return Array.isArray(c) && c.some((b) => b && b.type === 'text' && b.text && b.text.trim());
}

// Botones de seguimiento del último turno (la caja "siguiente paso" de la app).
// Solo los que son respuestas de texto; los de la app (commit, PR…) no se pueden tocar desde fuera.
function wrapUpChoices(file) {
  if (!file) return null;
  const entries = parseLines(readChunk(file, true, 512 * 1024));
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (isRealUserEntry(e)) return null; // ya hubo un mensaje tuyo después
    if (e.type !== 'assistant' || !e.message || !Array.isArray(e.message.content)) continue;
    for (const b of e.message.content) {
      if (!b || b.type !== 'tool_use' || !/wrap_up$/.test(b.name || '') || !b.input) continue;
      const labels = (b.input.actions || []).filter((a) => a && a.label && !a.action).map((a) => String(a.label));
      if (!b.input.ask || !labels.length) return null;
      return { type: 'buttons', ask: String(b.input.ask), labels: labels, toolId: b.id || '' };
    }
  }
  return null;
}

function askChoices(input) {
  const qs = (input && input.questions) || [];
  if (!qs.length) return null;
  return {
    type: 'ask',
    raw: qs,
    questions: qs.map((q) => ({
      question: String(q.question || ''),
      multi: !!q.multiSelect,
      options: (q.options || []).map((o) => String((o && o.label) || '')).filter(Boolean),
    })),
  };
}

function publicChoices(c) {
  if (c.type === 'buttons') return { type: 'buttons', ask: c.ask, labels: c.labels };
  return { type: 'ask', questions: c.questions };
}

function isWaiting(s) {
  return (waiters.get(s.id) || []).length > 0;
}

function lastFocusedAt(file) {
  try {
    const m = /"lastFocusedAt"\s*:\s*(\d+)/.exec(fs.readFileSync(file, 'utf8'));
    return m ? Number(m[1]) : 0;
  } catch (e) { return 0; }
}

// ¿Es la sesión que está abierta ahora en la app del Mac? (la enfocada más recientemente)
function isOpenOnMac(s) {
  if (!s.desktopId) return false;
  const own = desktopIndex.get(s.id);
  if (!own) return false;
  const mine = lastFocusedAt(own);
  if (!mine) return false;
  for (const account of listDirs(DESKTOP_DIR)) {
    for (const org of listDirs(account)) {
      let files = [];
      try { files = fs.readdirSync(org); } catch (e) { continue; }
      for (const f of files) {
        if (f.indexOf('local_') !== 0) continue;
        const file = path.join(org, f);
        if (file === own) continue;
        let st;
        try { st = fs.statSync(file); } catch (e) { continue; }
        if (st.mtimeMs <= mine) continue; // no pudo enfocarse después
        if (lastFocusedAt(file) > mine) return false;
      }
    }
  }
  return true;
}

function replyHook(res, code, body) {
  try { send(res, code, 'application/json; charset=utf-8', body); } catch (e) { /* conexión cerrada */ }
}

// Suelta la espera. output = JSON para el hook (tu respuesta) o null (Claude termina normal).
function releaseWait(s, output, why) {
  const list = waiters.get(s.id) || [];
  waiters.delete(s.id);
  const had = !!s.choices;
  s.choices = null;
  s.waitStart = 0;
  for (const w of list) { clearTimeout(w.timer); replyHook(w.res, 200, output || ''); }
  if (had || list.length) console.log(new Date().toISOString(), 'ESPERA SUELTA ·', s.desktopTitle || s.project, '·', why);
  save();
}

function addWaiter(s, res) {
  const w = { res: res, timer: null };
  w.timer = setTimeout(() => {
    // Respuesta "sigue esperando": el hook vuelve a preguntar (evita conexiones eternas).
    const list = (waiters.get(s.id) || []).filter((x) => x !== w);
    if (list.length) waiters.set(s.id, list); else waiters.delete(s.id);
    replyHook(res, 202, '');
  }, LONGPOLL_MS);
  res.on('close', () => {
    clearTimeout(w.timer);
    const list = (waiters.get(s.id) || []).filter((x) => x !== w);
    if (list.length) waiters.set(s.id, list); else waiters.delete(s.id);
  });
  waiters.set(s.id, (waiters.get(s.id) || []).concat([w]));
}

function handleWait(ev, first, res) {
  if (first) {
    try { onEvent(ev, 0); } catch (e) { console.error('Error procesando evento:', e); }
  }
  const s = ev && ev.session_id && db.sessions[ev.session_id];
  if (!s) return replyHook(res, 200, '');

  if (first) {
    refreshDesktop(s, true);
    let choices = null;
    if (ev.hook_event_name === 'PreToolUse' && ev.tool_name === 'AskUserQuestion') choices = askChoices(ev.tool_input);
    else if (ev.hook_event_name === 'Stop') choices = wrapUpChoices(s.transcript);
    if (!choices || !waitEnabledFor(s)) return replyHook(res, 200, '');
    // Nunca volver a ofrecer los mismos botones (p. ej. al terminar después de responderlos).
    if (choices.toolId && choices.toolId === s.lastChoiceToolId) return replyHook(res, 200, '');
    if (choices.toolId) s.lastChoiceToolId = choices.toolId;
    if (isOpenOnMac(s)) {
      console.log(new Date().toISOString(), 'NO ESPERA (abierta en el Mac) ·', s.desktopTitle || s.project);
      return replyHook(res, 200, '');
    }
    s.choices = choices;
    s.waitStart = Date.now();
    s.dismissed = false;
    save();
    console.log(new Date().toISOString(), 'ESPERANDO RESPUESTA DEL IPAD ·', s.desktopTitle || s.project);
  } else if (!s.choices || !s.waitStart) {
    return replyHook(res, 200, ''); // ya se soltó mientras el hook volvía a preguntar
  }

  if (Date.now() - s.waitStart > MAX_WAIT_MS) {
    releaseWait(s, null, 'pasó el tiempo máximo');
    return replyHook(res, 200, '');
  }
  addWaiter(s, res);
}

// Construye la respuesta para el hook a partir de lo que tocaste en el iPad.
function answerOutput(s, body) {
  const c = s.choices;
  if (!c) return null;
  if (c.type === 'buttons') {
    const label = body && body.label;
    if (c.labels.indexOf(label) === -1) return null;
    return {
      log: label,
      json: JSON.stringify({
        decision: 'block',
        reason: 'El usuario respondió desde el iPad (Control Center) tocando el botón «' + label +
          '» a tu pregunta «' + c.ask + '». Trátalo como su respuesta en la conversación y continúa.',
      }),
    };
  }
  const answers = (body && body.answers) || {};
  const out = {};
  for (const q of c.questions) {
    const picked = [].concat(answers[q.question] || []).filter((l) => q.options.indexOf(l) !== -1);
    if (!picked.length) return null;
    out[q.question] = q.multi ? picked.join(', ') : picked[0];
  }
  return {
    log: Object.keys(out).map((k) => out[k]).join(' / '),
    json: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput: { questions: c.raw, answers: out },
      },
    }),
  };
}

// Revisa cada 2 s si abriste en el Mac alguna sesión que está esperando al iPad.
setInterval(() => {
  for (const id of Array.from(waiters.keys())) {
    const s = db.sessions[id];
    if (!s || !s.waitStart) continue;
    const file = desktopIndex.get(id);
    if (file && lastFocusedAt(file) > s.waitStart) releaseWait(s, null, 'la abriste en el Mac');
    else if (Date.now() - s.waitStart > MAX_WAIT_MS) releaseWait(s, null, 'pasó el tiempo máximo');
  }
}, 2000);

// ---------------------------------------------------------------- vista para el iPad

// Nombre grande y color de una sesión:
//   1. la sección de la barra lateral, si la sesión está en una;
//   2. si no tiene carpeta, el título de la sesión;
//   3. si no, el nombre de la carpeta del proyecto.
function naming(project, section, sessionTitle) {
  if (section) return { label: section, sub: sessionTitle, persist: true, inherit: project !== NO_FOLDER ? project : null };
  if (project === NO_FOLDER && sessionTitle) return { label: sessionTitle, sub: '', persist: false, inherit: null };
  return { label: project, sub: sessionTitle, persist: true, inherit: null };
}

// ---------------------------------------------------------------- recientes
// Sesiones con actividad en las últimas 24 h: las de la app de Claude (aunque este
// servidor todavía no las haya visto) y las de la terminal que mandaron eventos.
const RECENT_MS = 24 * HOUR;
const RECENT_MAX = 15;
const RECENT_RESCAN_MS = 10 * 1000;
let recentCache = { at: 0, list: [] };
const recentFiles = new Map(); // archivo → { mtime, info }

const PEND_MS = 7 * 24 * HOUR; // los pendientes miran una semana atrás

// Sesiones de la app con actividad en los últimos 7 días (sin las archivadas).
function desktopAll() {
  const now = Date.now();
  if (now - recentCache.at < RECENT_RESCAN_MS) return recentCache.list;
  const list = [];
  for (const account of listDirs(DESKTOP_DIR)) {
    for (const org of listDirs(account)) {
      let files = [];
      try { files = fs.readdirSync(org); } catch (e) { continue; }
      for (const f of files) {
        if (f.indexOf('local_') !== 0 || !/\.json$/.test(f)) continue;
        const file = path.join(org, f);
        let st;
        try { st = fs.statSync(file); } catch (e) { continue; }
        if (now - st.mtimeMs > PEND_MS) continue; // sin cambios en 7 días: ni reciente ni pendiente
        let c = recentFiles.get(file);
        if (!c || c.mtime !== st.mtimeMs) {
          try {
            const d = JSON.parse(fs.readFileSync(file, 'utf8'));
            noteParent(d);
            c = { mtime: st.mtimeMs, info: {
              local: d.sessionId, cliIds: [d.cliSessionId, d.lastAssistantCliSessionId].filter(Boolean),
              title: d.title || '', cwd: d.cwd || d.originCwd || '', activity: Number(d.lastActivityAt) || 0,
              archived: !!d.isArchived,
            } };
            recentFiles.set(file, c);
          } catch (e) { continue; } // a medio escribir
        }
        const i = c.info;
        if (!i.archived && i.local && now - i.activity < PEND_MS) list.push(i);
      }
    }
  }
  recentCache = { at: now, list: list };
  return list;
}

function desktopRecent() {
  const now = Date.now();
  return desktopAll().filter((i) => now - i.activity < RECENT_MS);
}

function recentState(s, now) {
  if (!s) return 'idle';
  if (s.state === 'working') return now - (s.lastSeen || 0) < WORKING_VISIBLE_MS ? 'working' : 'idle';
  if (s.dismissed) return 'idle';
  if (URGENT[s.state] || s.asks || (s.choices && isWaiting(s))) return 'asks';
  return 'done';
}

function recentList(now, colors, markDirty, sections) {
  const out = [];
  const seen = new Set();
  for (const d of desktopRecent()) {
    let s = null;
    for (const c of d.cliIds) if (db.sessions[c]) { s = db.sessions[c]; break; }
    if (s) seen.add(s.id);
    const project = s && s.project ? s.project : (d.cwd ? findProject(d.cwd) : NO_FOLDER);
    const n = naming(project, sections.get(d.local), d.title || (s && (s.desktopTitle || s.title)) || '');
    out.push({
      id: s ? s.id : null, local: d.local, project: n.label, title: n.sub,
      color: colorFor(n.label, colors, markDirty, n.persist, n.inherit),
      state: recentState(s, now), at: Math.max(d.activity, s ? s.lastSeen || 0 : 0), canOpen: true,
      order: s ? s.stateAt || s.since || s.lastSeen || d.activity : d.activity,
    });
  }
  // Sesiones de la terminal (no están en la app): solo las conoce el servidor.
  for (const id of Object.keys(db.sessions)) {
    const s = db.sessions[id];
    if (seen.has(id) || s.desktopId || now - (s.lastSeen || 0) > RECENT_MS) continue;
    const n = naming(s.project || NO_FOLDER, null, s.title || '');
    out.push({
      id: s.id, local: null, project: n.label, title: n.sub,
      color: colorFor(n.label, colors, markDirty, n.persist, n.inherit),
      state: recentState(s, now), at: s.lastSeen || 0, canOpen: false,
      order: s.stateAt || s.since || s.lastSeen || 0,
    });
  }
  // Orden por el último cambio de estado (empezó, terminó, preguntó…), no por cada acción:
  // así dos sesiones trabajando a la vez no se intercambian el lugar cada pocos segundos.
  out.sort((a, b) => b.order - a.order);
  return out.slice(0, RECENT_MAX).map((r) => { delete r.order; return r; });
}

// ---------------------------------------------------------------- pendientes y resumen
// Al cerrar cada turno, Claude escribe un resumen corto (la caja «siguiente paso» de la app):
// qué quedó hecho y qué no. Aquí se lee ese resumen y se buscan frases que dicen que algo
// quedó a medias («sin commit», «nada desplegado», «falta…», «not merged»…) o una pregunta
// sin responder. Todo local: no se le pregunta nada a Claude.
const PROJECTS_DIR = path.join(HOME, '.claude', 'projects');
let transcriptIndex = { at: 0, map: new Map() };

// Archivo de historial de una sesión de la app (por sus ids de Claude Code).
function transcriptFor(cliIds) {
  const now = Date.now();
  if (now - transcriptIndex.at > 60 * 1000) {
    const map = new Map();
    for (const d of listDirs(PROJECTS_DIR)) {
      let files = [];
      try { files = fs.readdirSync(d); } catch (e) { continue; }
      for (const f of files) if (/\.jsonl$/.test(f)) map.set(f.slice(0, -6), path.join(d, f));
    }
    transcriptIndex = { at: now, map: map };
  }
  let best = null, bestM = 0;
  for (const id of cliIds) {
    const f = transcriptIndex.map.get(id) || (db.sessions[id] && db.sessions[id].transcript);
    if (!f) continue;
    try { const m = fs.statSync(f).mtimeMs; if (m > bestM) { best = f; bestM = m; } } catch (e) { /* no existe */ }
  }
  return best;
}

// Último turno de una sesión: el resumen y la pregunta de la caja «siguiente paso»,
// o (sesiones de terminal, que no tienen esa caja) el final del último mensaje.
const turnCache = new Map(); // archivo → { mtime, info }
function lastTurn(file) {
  let st;
  try { st = fs.statSync(file); } catch (e) { return null; }
  const c = turnCache.get(file);
  if (c && c.mtime === st.mtimeMs) return c.info;
  const entries = parseLines(readChunk(file, true, 1024 * 1024));
  let recap = '', ask = '', text = '';
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (isRealUserEntry(e)) break; // solo el último turno
    if (e.type !== 'assistant' || !e.message || e.isSidechain) continue;
    const content = e.message.content;
    if (!text) text = contentText(content);
    if (!recap && Array.isArray(content)) {
      for (const b of content) {
        if (b && b.type === 'tool_use' && /wrap_up$/.test(b.name || '') && b.input && b.input.recap) {
          recap = String(b.input.recap);
          ask = b.input.ask ? String(b.input.ask) : '';
          break;
        }
      }
    }
  }
  const info = { recap: recap, ask: ask, text: text, mtime: st.mtimeMs };
  turnCache.set(file, { mtime: st.mtimeMs, info: info });
  return info;
}

const PEND_RE = new RegExp([
  '\\bfalta(n)?\\b', '\\bpendiente', '\\bborrador',
  '\\bsin (commit|commitear|mezclar|desplegar|subir|probar|verificar|enviar|compilar|publicar|revisar|confirmar)',
  '\\bsigue(n)? (sin|esperando|abiert|en borrador|corriendo|apagad)', '\\btodavia no\\b', '\\baun no\\b',
  '\\bno (se )?(ha|han|he|hemos)? ?(sido )?(enviado|mezclado|desplegado|commiteado|subido|probado|verificado|compilado|publicado)',
  '\\bnada (mezclado|desplegado|enviado|commiteado|subido|compilado|publicado)',
  '\\bno se (envio|probo|mezclo|desplego|compilo|subio)', '\\bno (pude )?(probe|probar|verifique)',
  '\\bnadie (lo |la )?ha visto', '\\bhasta que\\b', '\\bqueda(n)? (para|por)\\b', '\\bespera (la|el|tu|que)\\b',
  '\\bnot (yet )?(merged|deployed|sent|committed|pushed|built|tested|verified|seen|checked|run|published)',
  '\\bnothing (has been |was |is )?(sent|merged|deployed|committed|pushed|built|published)',
  '\\buncommitted\\b', '\\bunverified\\b', '\\buntested\\b', '\\bunchecked\\b', '\\bstill\\b', '\\buntil\\b',
  '\\bnobody has\\b', '\\bpending\\b', '\\bremain', '\\bleft to\\b', '\\bdraft', '\\bwaiting (for|on)\\b', '\\bneeds? (you|your)\\b',
].join('|'));
const NOTHING_RE = /\b(nada pendiente|no queda nada|sin pendientes|nothing (left|pending))\b/;

function plain(t) { return String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }

// Frases que se parecen a un pendiente pero dicen lo contrario («ya no hace falta»,
// «ya no están en borrador»…): se quitan antes de buscar.
const NOT_PEND_RE = /\b(ya no |no )?(hace|hara|haga|hacia|hizo) falta\b|\bya no (esta|estan|sigue|siguen|queda|quedan)( en borrador| pendientes?)?\b|\bno longer( a)? (draft|pending|waiting)\b/g;
function looksPending(sentence) { return PEND_RE.test(plain(sentence).replace(NOT_PEND_RE, ' ')); }

function sentencesOf(t) {
  return toDisplay(t).replace(/\s+/g, ' ').trim()
    .split(/(?<=[.!?…])\s+(?=[A-ZÁÉÍÓÚÑ¿¡"«(#0-9•])/)
    .filter((x) => x.trim());
}

// { done, falta, ask, pending } a partir del último turno.
function analyzeTurn(t) {
  let src = t.recap;
  if (!src) {
    // Sin caja «siguiente paso»: el último párrafo del mensaje.
    const paras = toDisplay(t.text).split(/\n\s*\n/).filter((x) => x.trim());
    src = paras.length ? paras[paras.length - 1] : '';
    if (src.length > 600) src = src.slice(-600);
  }
  const sents = sentencesOf(src);
  const falta = [], done = [];
  if (!NOTHING_RE.test(plain(src))) {
    for (const x of sents) (looksPending(x) ? falta : done).push(x);
  } else done.push.apply(done, sents);
  return {
    done: short(done.slice(0, 2).join(' ') || (falta.length ? '' : headOf(t.text, 160)), 240),
    falta: short(falta.join(' '), 260),
    ask: short(t.ask, 160),
    pending: falta.length > 0 || !!t.ask,
  };
}

// Una ficha por sesión de los últimos 7 días (se recalcula como mucho cada 10 s).
let digestCache = { at: 0, list: [] };
function digests(now, colors, markDirty, sections) {
  if (now - digestCache.at < 10 * 1000) return digestCache.list;
  const out = [];
  const seen = new Set();
  const add = (s, local, cliIds, file, project, title, activity) => {
    if (!file) return;
    const t = lastTurn(file);
    if (!t || (!t.recap && !t.text)) return;
    const a = analyzeTurn(t);
    const n = naming(project, local ? sections.get(local) : null, title);
    const key = local || (s && s.id);
    out.push({
      key: key, local: local, id: s ? s.id : null,
      project: n.label, title: n.sub || '', color: colorFor(n.label, colors, markDirty, n.persist, n.inherit),
      at: Math.max(activity || 0, t.mtime || 0), done: a.done, falta: a.falta, ask: a.ask, pending: a.pending,
      // Si el resumen cambia (otro turno), lo que marcaste antes ya no aplica.
      hash: crypto.createHash('sha1').update(t.recap + '|' + t.ask + '|' + (t.recap ? '' : t.text.slice(-300))).digest('hex').slice(0, 12),
      busy: false, waiting: false,
    });
    const d = out[out.length - 1];
    if (s) {
      d.busy = s.state === 'working' && now - (s.lastSeen || 0) < WORKING_VISIBLE_MS;
      d.waiting = s.state !== 'working' && !s.dismissed; // ya está como tarjeta arriba
    } else if (now - (t.mtime || 0) < 3 * 60 * 1000) d.busy = true; // quizá sigue trabajando
  };
  for (const d of desktopAll()) {
    let s = null;
    for (const c of d.cliIds) if (db.sessions[c]) { s = db.sessions[c]; break; }
    if (s) seen.add(s.id);
    const project = s && s.project ? s.project : (d.cwd ? findProject(d.cwd) : NO_FOLDER);
    add(s, d.local, d.cliIds, transcriptFor(d.cliIds), project, d.title || (s && (s.desktopTitle || s.title)) || '', d.activity);
  }
  for (const id of Object.keys(db.sessions)) {
    const s = db.sessions[id];
    if (seen.has(id) || s.desktopId || now - (s.lastSeen || 0) > PEND_MS) continue;
    add(s, null, [id], s.transcript, s.project || NO_FOLDER, s.title || '', s.lastSeen);
  }
  out.sort((a, b) => b.at - a.at);
  digestCache = { at: now, list: out };
  return out;
}

// Tarjetas que guardaste con 📌 «Para después»: van primero en Pendientes.
function pinnedList(now, colors, markDirty, sections) {
  const out = [];
  for (const id of Object.keys(db.sessions)) {
    const s = db.sessions[id];
    if (!s.pinned || s.state === 'working') continue;
    const m = db.pend['pin:' + s.id];
    if (m && m.until && now < m.until) continue; // «Mañana»
    const section = s.desktopId ? sections.get(s.desktopId) : null;
    const n = naming(s.project || NO_FOLDER, section, s.desktopTitle || s.title || '');
    const text = tailOf(s.text || '', 240);
    const asks = !!(URGENT[s.state] || s.asks);
    out.push({
      key: 'pin:' + s.id, local: s.desktopId || null, id: s.id, project: n.label, title: n.sub || '',
      color: colorFor(n.label, colors, markDirty, n.persist, n.inherit),
      at: s.pinned.at || now, since: s.since || 0, done: asks ? '' : text, falta: '', ask: asks ? text : '',
      hash: 'pin', pinned: true,
    });
  }
  out.sort((a, b) => b.at - a.at);
  return out;
}

function pendList(now, all) {
  return all.filter((d) => {
    if (!d.pending || d.busy || d.waiting) return false;
    if (d.id && db.sessions[d.id] && db.sessions[d.id].pinned) return false; // ya está como 📌
    const m = db.pend[d.key];
    if (m && m.done === d.hash) return false;          // «Ya está»
    if (m && m.until && now < m.until) return false;    // «Mañana»
    return true;
  }).slice(0, 30).map((d) => ({
    key: d.key, local: d.local, id: d.id, project: d.project, title: d.title, color: d.color,
    at: d.at, done: d.done, falta: d.falta, ask: d.ask, hash: d.hash,
  }));
}

// Desde las 5 de la mañana de ayer (o de anteayer, si aún no son las 5).
function summaryStart(now) {
  const d = new Date(now);
  d.setHours(5, 0, 0, 0);
  if (d.getTime() > now) d.setDate(d.getDate() - 1);
  d.setDate(d.getDate() - 1);
  return d.getTime();
}

function summary(now) {
  const colors = readColors();
  let dirty = false;
  const all = digests(now, colors, () => { dirty = true; }, desktopSections());
  if (dirty) { try { fs.writeFileSync(COLORS_FILE, JSON.stringify(colors, null, 2) + '\n'); } catch (e) { /* ignorar */ } }
  const from = summaryStart(now);
  const groups = new Map();
  let count = 0, pend = 0;
  for (const d of all) {
    if (d.at < from) continue;
    count++;
    if (d.pending && !d.busy) pend++;
    if (!groups.has(d.project)) groups.set(d.project, { project: d.project, color: d.color, at: d.at, items: [] });
    const g = groups.get(d.project);
    // Si sigue trabajando, su último mensaje está a medias: no se adivina nada de él.
    if (g.items.length < 4) {
      g.items.push(d.busy
        ? { title: d.title, done: '', falta: '', ask: '', busy: true, local: d.local, id: d.id }
        : { title: d.title, done: d.done, falta: d.falta, ask: d.ask, busy: false, local: d.local, id: d.id });
    }
  }
  return { now: now, from: from, count: count, pend: pend, groups: Array.from(groups.values()).slice(0, 12) };
}

function snapshot() {
  const now = Date.now();
  const colors = readColors();
  let dirty = false;
  const markDirty = () => { dirty = true; };
  const sections = desktopSections();
  const tickets = [];
  const working = [];

  for (const id of Object.keys(db.sessions)) {
    const s = db.sessions[id];
    const age = now - (s.lastSeen || 0);
    if (age > (s.state === 'working' ? KEEP_WORKING_MS : s.pinned ? KEEP_PINNED_MS : KEEP_WAITING_MS)) {
      delete db.sessions[id];
      save();
      continue;
    }
    const project = s.project || NO_FOLDER;
    if (!s.desktopId) refreshDesktop(s, false); // como mucho un escaneo cada 30 s

    const section = s.desktopId ? sections.get(s.desktopId) : null;
    const n = naming(project, section, s.desktopTitle || s.title || '');
    const base = {
      id: s.id, project: n.label,
      color: colorFor(n.label, colors, markDirty, n.persist, n.inherit),
      title: n.sub, canOpen: !!s.desktopId,
    };
    if (s.state === 'working') {
      if (age < WORKING_VISIBLE_MS) working.push(base);
    } else if (!s.dismissed) {
      tickets.push(Object.assign(base, {
        ticket: s.ticket, kind: s.state, text: s.text || '', since: s.since, asks: !!s.asks,
        asked: headOf(lastUserPrompt(s.transcript), 400), // lo que le pediste (modo carro)
        // Opciones que se pueden responder desde el iPad (solo mientras la sesión espera).
        choices: s.choices && isWaiting(s) ? publicChoices(s.choices) : null,
      }));
    }
  }

  let recent = [];
  try { recent = recentList(now, colors, markDirty, sections); } catch (e) { console.error('Error armando recientes:', e); }
  let pend = [];
  let day = 0;
  try {
    const all = digests(now, colors, markDirty, sections);
    pend = pinnedList(now, colors, markDirty, sections).concat(pendList(now, all));
    const from = summaryStart(now);
    day = all.filter((d) => d.at >= from).length;
  } catch (e) { console.error('Error armando pendientes:', e); }

  if (dirty) {
    try { fs.writeFileSync(COLORS_FILE, JSON.stringify(colors, null, 2) + '\n'); } catch (e) { /* ignorar */ }
  }
  tickets.sort((a, b) => a.since - b.since);
  working.sort((a, b) => a.project.localeCompare(b.project));
  // Versión de la página: si cambia, el iPad se recarga solo (la app instalada no lo hace sola).
  let v = 0;
  try { v = Math.floor(fs.statSync(INDEX_FILE).mtimeMs); } catch (e) { /* ignorar */ }
  return { now: now, v: v, tickets: tickets, working: working, recent: recent, pend: pend, day: day };
}

// ---------------------------------------------------------------- HTTP

function send(res, code, type, body) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

// ------------------------------------------------------------ PIN del iPad
// Todo lo que está bajo /api/ pide el PIN de config.json (cabecera X-Pin).
// 5 intentos fallidos desde un mismo aparato lo bloquean 5 minutos.
const PIN_MAX_FAILS = 5;
const PIN_LOCK_MS = 5 * 60 * 1000;
const pinFails = new Map(); // ip → { n, until }

function pinCheck(req) {
  const pin = String(readConfig().pin || '').trim();
  if (!pin) return { ok: true };
  const ip = req.socket.remoteAddress || '';
  const now = Date.now();
  let f = pinFails.get(ip);
  if (f && f.until > now) return { ok: false, locked: Math.ceil((f.until - now) / 1000) };
  if (f && f.until) f = null; // el bloqueo ya pasó: empieza de cero
  const given = String(req.headers['x-pin'] || '');
  const hash = (v) => crypto.createHash('sha256').update(v).digest();
  if (crypto.timingSafeEqual(hash(given), hash(pin))) { pinFails.delete(ip); return { ok: true }; }
  if (!given) return { ok: false };
  const n = (f ? f.n : 0) + 1;
  const until = n >= PIN_MAX_FAILS ? now + PIN_LOCK_MS : 0;
  pinFails.set(ip, { n: n, until: until });
  console.log(new Date().toISOString(), 'PIN INCORRECTO desde', ip, '(' + n + '/' + PIN_MAX_FAILS + ')', until ? '→ BLOQUEADO 5 min' : '');
  return until ? { ok: false, locked: Math.ceil(PIN_LOCK_MS / 1000) } : { ok: false, wrong: true, left: PIN_MAX_FAILS - n };
}

function isLocal(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function readBody(req, cb) {
  const chunks = [];
  let size = 0;
  let tooBig = false;
  let head = '';
  req.on('data', (c) => {
    if (head.length < 65536) head += c.toString('utf8', 0, Math.min(c.length, 65536));
    size += c.length;
    if (size > MAX_BODY) tooBig = true; else chunks.push(c);
  });
  req.on('end', () => cb(null, tooBig ? null : Buffer.concat(chunks).toString('utf8'), head));
  req.on('error', (e) => cb(e));
}

// Si el cuerpo es gigante (p. ej. el resultado de una herramienta), basta con los campos del inicio.
function parseEvent(body, head) {
  if (body) { try { return JSON.parse(body); } catch (e) { /* usar respaldo */ } }
  const pick = (k) => {
    const m = new RegExp('"' + k + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"').exec(head || '');
    try { return m ? JSON.parse('"' + m[1] + '"') : undefined; } catch (e) { return undefined; }
  };
  return {
    session_id: pick('session_id'), hook_event_name: pick('hook_event_name'),
    tool_name: pick('tool_name'), cwd: pick('cwd'), transcript_path: pick('transcript_path'), reason: pick('reason'),
  };
}

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];

  if (req.method === 'POST' && url === '/event') {
    if (!isLocal(req.socket.remoteAddress)) return send(res, 403, 'text/plain', 'solo desde este Mac');
    return readBody(req, (err, body, head) => {
      send(res, 204, 'text/plain', '');
      if (err) return;
      const ev = parseEvent(body, head);
      try { onEvent(ev, (Number(ev && ev._ago) || 0) * 1000); } catch (e) { console.error('Error procesando evento:', e); }
    });
  }

  if (url.indexOf('/api/') === 0) {
    const c = pinCheck(req);
    if (!c.ok) {
      return send(res, 401, 'application/json', JSON.stringify({ pin: true, wrong: !!c.wrong, left: c.left, locked: c.locked || 0 }));
    }
  }

  if (req.method === 'GET' && url === '/api/state') {
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(snapshot()));
  }

  if (req.method === 'GET' && url === '/api/resumen') {
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(summary(Date.now())));
  }

  // «Ya está» (no mostrar más este pendiente) o «Mañana» (esconderlo hasta mañana a las 5).
  if (req.method === 'POST' && url === '/api/pend') {
    return readBody(req, (err, body) => {
      let b = null;
      try { b = JSON.parse(body); } catch (e) { /* ignorar */ }
      if (!b || typeof b.key !== 'string' || b.key.length > 80 || !/^(done|later)$/.test(b.action)) {
        return send(res, 400, 'application/json', JSON.stringify({ ok: false }));
      }
      const now = Date.now();
      const pinned = b.key.indexOf('pin:') === 0 && db.sessions[b.key.slice(4)];
      if (b.action === 'done' && pinned) { pinned.pinned = null; delete db.pend[b.key]; }
      else if (b.action === 'done') db.pend[b.key] = { done: String(b.hash || '').slice(0, 20), at: now };
      else {
        const t = new Date(now);
        t.setHours(5, 0, 0, 0);
        if (t.getTime() <= now) t.setDate(t.getDate() + 1);
        db.pend[b.key] = { until: t.getTime(), at: now };
      }
      // Olvidar marcas de hace más de 2 semanas.
      for (const k of Object.keys(db.pend)) if (now - (db.pend[k].at || 0) > 2 * PEND_MS) delete db.pend[k];
      save();
      console.log(new Date().toISOString(), b.action === 'done' ? 'PENDIENTE LISTO ·' : 'PENDIENTE MAÑANA ·', b.key);
      send(res, 200, 'application/json', JSON.stringify({ ok: true }));
    });
  }

  // 📌 «Para después»: la tarjeta sale de «esperando» y queda en Pendientes hasta que la retomes.
  if (req.method === 'POST' && url === '/api/later') {
    return readBody(req, (err, body) => {
      let id = null;
      try { id = JSON.parse(body).id; } catch (e) { /* ignorar */ }
      const s = id && db.sessions[id];
      if (!s || s.state === 'working') return send(res, 409, 'application/json', JSON.stringify({ ok: false }));
      // Si esperaba tu respuesta desde la pantalla, se suelta: en el Mac queda normal.
      releaseWait(s, null, 'la guardaste para después');
      s.dismissed = true;
      s.pinned = { at: Date.now() };
      delete db.pend['pin:' + s.id];
      save();
      console.log(new Date().toISOString(), 'PARA DESPUÉS ·', s.desktopTitle || s.project);
      send(res, 200, 'application/json', JSON.stringify({ ok: true }));
    });
  }

  if (req.method === 'POST' && url === '/api/dismiss') {
    return readBody(req, (err, body) => {
      let id = null;
      try { id = JSON.parse(body).id; } catch (e) { /* ignorar */ }
      const s = id && db.sessions[id];
      if (s) { s.dismissed = true; save(); console.log(new Date().toISOString(), 'LISTO ·', s.project); }
      send(res, 200, 'application/json', JSON.stringify({ ok: !!s }));
    });
  }

  if (req.method === 'POST' && url === '/wait') {
    if (!isLocal(req.socket.remoteAddress)) return send(res, 403, 'text/plain', 'solo desde este Mac');
    const first = /[?&]first=1/.test(req.url || '');
    return readBody(req, (err, body, head) => {
      if (err) return replyHook(res, 200, '');
      handleWait(parseEvent(body, head), first, res);
    });
  }

  if (req.method === 'POST' && url === '/api/answer') {
    return readBody(req, (err, body) => {
      let data = null;
      try { data = JSON.parse(body); } catch (e) { /* ignorar */ }
      const s = data && data.id && db.sessions[data.id];
      if (!s || !s.choices || !isWaiting(s)) {
        return send(res, 409, 'application/json', JSON.stringify({ ok: false, why: 'Esa sesión ya no está esperando respuesta' }));
      }
      const out = answerOutput(s, data);
      if (!out) return send(res, 400, 'application/json', JSON.stringify({ ok: false, why: 'Respuesta incompleta' }));
      console.log(new Date().toISOString(), 'RESPUESTA DESDE IPAD ·', s.desktopTitle || s.project, '→', out.log);
      releaseWait(s, out.json, 'respondiste desde el iPad');
      setWorking(s);
      save();
      send(res, 200, 'application/json', JSON.stringify({ ok: true }));
    });
  }

  if (req.method === 'POST' && url === '/api/open') {
    return readBody(req, (err, body) => {
      let id = null;
      let local = null;
      try { const b = JSON.parse(body); id = b.id; local = b.local; } catch (e) { /* ignorar */ }
      if (!(id && db.sessions[id]) && typeof local === 'string' && /^local_[0-9a-f-]+$/i.test(local)) {
        const d = desktopAll().find((x) => x.local === local);
        if (!d) return send(res, 404, 'application/json', JSON.stringify({ ok: false }));
        execFile('/usr/bin/open', ['claude://code/continue?session=' + local + '&source=desktop_action']);
        console.log(new Date().toISOString(), 'ABRIR (reciente) ·', d.title);
        return send(res, 200, 'application/json', JSON.stringify({ ok: true, how: 'session', title: d.title || 'la sesión' }));
      }
      const s = id && db.sessions[id];
      if (!s) return send(res, 404, 'application/json', JSON.stringify({ ok: false }));
      const how = openOnMac(s);
      console.log(new Date().toISOString(), 'ABRIR ·', s.project, '→', how);
      send(res, 200, 'application/json', JSON.stringify({ ok: true, how: how, title: s.desktopTitle || s.title || s.project }));
    });
  }

  if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
    return fs.readFile(INDEX_FILE, (err, html) => {
      if (err) send(res, 500, 'text/plain', 'Falta public/index.html');
      else send(res, 200, 'text/html; charset=utf-8', html);
    });
  }

  // Ícono para la pantalla de inicio del iPad (iOS lo pide sin PIN).
  const ICONS = {
    '/apple-touch-icon.png': 'image/png',
    '/apple-touch-icon-precomposed.png': 'image/png',
    '/favicon.ico': 'image/png',
    '/icon.svg': 'image/svg+xml',
  };
  if (req.method === 'GET' && ICONS[url]) {
    const file = path.join(ROOT, 'public', url === '/icon.svg' ? 'icon.svg' : 'apple-touch-icon.png');
    return fs.readFile(file, (err, data) => {
      if (err) return send(res, 404, 'text/plain', 'No existe');
      res.writeHead(200, { 'Content-Type': ICONS[url], 'Cache-Control': 'max-age=86400' });
      res.end(data);
    });
  }

  // La app de Android (para la pantalla del carro), si ya la armaste con android/build.sh.
  // Sin PIN: es solo la app; para ver o responder igual pide el PIN.
  if (req.method === 'GET' && (url === '/app.apk' || url === '/ControlCenter.apk')) {
    return fs.readFile(path.join(ROOT, 'android', 'ControlCenter.apk'), (err, data) => {
      if (err) return send(res, 404, 'text/plain; charset=utf-8', 'Todavía no hay app de Android: en el Mac corre android/build.sh');
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': 'attachment; filename="ControlCenter.apk"',
        'Cache-Control': 'no-store',
      });
      res.end(data);
    });
  }

  send(res, 404, 'text/plain', 'No existe');
});

// Al arrancar, recarga el texto completo de las comandas "terminó" que ya existían.
for (const s of Object.values(db.sessions)) {
  if (s.state !== 'done' || !s.transcript) continue;
  const t = lastAssistantText(s.transcript);
  if (t) { s.text = tailOf(t, 8000); s.asks = /[?？][\s*_)"'»]*$/.test(s.text); }
}
save();

scanDesktop(); // conoce desde el arranque qué sesión nació de cuál (para las secciones)
server.listen(PORT, '0.0.0.0', () => {
  console.log(new Date().toISOString(), 'Claude Semáforo escuchando en http://' + os.hostname() + ':' + PORT);
});
