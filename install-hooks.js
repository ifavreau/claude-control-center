#!/usr/bin/env node
// Claude Control Center — © 2026 Ivan Favreau · BuroFavro — Licencia MIT (ver LICENSE)
'use strict';
// Agrega (o quita) los hooks del semáforo en ~/.claude/settings.json.
//   node install-hooks.js            → instala
//   node install-hooks.js --quitar   → desinstala
// Hace una copia de seguridad antes de tocar nada y no modifica otras llaves.
const fs = require('fs');
const os = require('os');
const path = require('path');

const SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');
const CMD = path.join(__dirname, 'hooks', 'notify.sh');
const WAIT = path.join(__dirname, 'hooks', 'wait.sh');
const OURS = [CMD, WAIT];
const WAIT_TIMEOUT = 3 * 3600 + 600; // segundos: un poco más que la espera máxima del servidor
const remove = process.argv[2] === '--quitar';

const raw = fs.readFileSync(SETTINGS, 'utf8');
const settings = JSON.parse(raw);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.writeFileSync(SETTINGS + '.bak-semaforo-' + stamp, raw);

const hooks = settings.hooks || {};

// Quitar entradas anteriores del semáforo (así se puede reinstalar sin duplicar).
for (const ev of Object.keys(hooks)) {
  hooks[ev] = (hooks[ev] || [])
    .map((g) => Object.assign({}, g, { hooks: (g.hooks || []).filter((h) => OURS.indexOf(h.command) === -1) }))
    .filter((g) => g.hooks.length);
  if (!hooks[ev].length) delete hooks[ev];
}

if (!remove) {
  const add = (ev, matcher, command, timeout) => {
    const group = { hooks: [{ type: 'command', command: command || CMD, timeout: timeout || 5 }] };
    if (matcher) group.matcher = matcher;
    (hooks[ev] = hooks[ev] || []).push(group);
  };
  add('UserPromptSubmit');
  add('Notification');
  add('PermissionRequest', '*');
  add('PreToolUse', 'ExitPlanMode');
  add('PostToolUse', '*');
  add('SessionEnd');
  // Estos dos pueden esperar tu respuesta desde el iPad (y también avisan al semáforo).
  add('Stop', null, WAIT, WAIT_TIMEOUT);
  add('PreToolUse', 'AskUserQuestion', WAIT, WAIT_TIMEOUT);
}

if (Object.keys(hooks).length) settings.hooks = hooks;
else delete settings.hooks;

fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + '\n');
console.log((remove ? 'Hooks del semáforo quitados de ' : 'Hooks del semáforo instalados en ') + SETTINGS);
console.log('Copia de seguridad: ' + SETTINGS + '.bak-semaforo-' + stamp);
