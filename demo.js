#!/usr/bin/env node
// Claude Control Center — © 2026 Ivan Favreau · BuroFavro — Licencia MIT (ver LICENSE)
'use strict';
// Manda comandas de prueba a Control Center.
//   node demo.js          → crea comandas de ejemplo
//   node demo.js limpiar  → las borra
const http = require('http');
const os = require('os');
const path = require('path');

const P = path.join(os.homedir(), 'Projects');

function send(ev) {
  return new Promise((resolve) => {
    const body = JSON.stringify(ev);
    const req = http.request({
      host: '127.0.0.1', port: 7777, path: '/event', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => { res.resume(); res.on('end', resolve); });
    req.on('error', (e) => { console.error('¿Está corriendo el servidor? ' + e.message); resolve(); });
    req.end(body);
  });
}

const demo = [
  { session_id: 'demo-1', cwd: P + '/mi-tienda', prompt: 'Agrega el cálculo del envío al checkout', then: {
    hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', _ago: 90,
    tool_input: { questions: [{ question: '¿El envío se cobra por peso o con tarifa fija?', options: [{ label: 'Por peso' }, { label: 'Tarifa fija' }] }] } } },
  { session_id: 'demo-2', cwd: P + '/sitio-web', prompt: 'Revisa el formulario de contacto', then: {
    hook_event_name: 'Stop', _ago: 420,
    last_assistant_message: 'Listo: el formulario ya valida el correo y el teléfono, y agregué mensajes de error en español.' } },
  { session_id: 'demo-3', cwd: P + '/catalogo', prompt: 'Publica la nueva versión del catálogo', then: {
    hook_event_name: 'PermissionRequest', tool_name: 'Bash', _ago: 1300,
    tool_input: { command: 'npm run deploy -- --prod' } } },
  { session_id: 'demo-4', cwd: P + '/app-movil', prompt: 'Diseña el flujo de onboarding', then: {
    hook_event_name: 'PreToolUse', tool_name: 'ExitPlanMode', _ago: 20,
    tool_input: { plan: '# Onboarding en 3 pasos\n\n1. Registro...' } } },
  { session_id: 'demo-5', cwd: P + '/carrito', prompt: 'Arregla el bug del carrito', then: {
    hook_event_name: 'Stop', _ago: 3 * 3600,
    last_assistant_message: 'Encontré el problema: el total no sumaba el envío. Ya lo corregí en **cart.ts**.\n\n¿Quieres que también actualice los tests?' } },
  { session_id: 'demo-6', cwd: P + '/blog', prompt: 'Optimiza las imágenes de la home', then: null },
  { session_id: 'demo-7', cwd: P + '/api', prompt: 'Migra la base de datos', then: null },
];

(async () => {
  if (process.argv[2] === 'limpiar') {
    for (const d of demo) await send({ session_id: d.session_id, hook_event_name: 'SessionEnd', reason: 'clear' }); // cierre de verdad: se borra aunque te esté esperando
    console.log('Demo borrada.');
    return;
  }
  for (const d of demo) {
    await send({ session_id: d.session_id, hook_event_name: 'UserPromptSubmit', cwd: d.cwd, prompt: d.prompt });
    if (d.then) await send(Object.assign({ session_id: d.session_id, cwd: d.cwd }, d.then));
  }
  console.log('Demo enviada: 5 comandas y 2 sesiones trabajando. Bórrala con: node demo.js limpiar');
})();
