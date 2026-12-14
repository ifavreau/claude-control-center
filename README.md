# Claude Control Center

Una pantalla para un iPad (incluso uno viejo, iOS 12+) que te avisa cuando alguna de tus sesiones de **Claude Code** te necesita, y te deja responder desde ahí.

Si trabajas con muchas sesiones de Claude a la vez, es fácil que una se quede esperando tu respuesta durante horas sin que te des cuenta. Control Center muestra cada sesión que te espera como una tarjeta, al estilo de las pantallas de cocina (KDS):

- **Cabecera de color** = el proyecto (o la sección de la barra lateral de la app de Claude).
- **Tipo de aviso**: ❓ pregunta · 📋 plan por aprobar · 🔐 pide permiso (estos parpadean y suenan) · ✓ terminó y te espera.
- **Temporizador**: blanco < 5 min, amarillo 5–15 min, rojo > 15 min.
- **Responder desde el iPad**: los botones de seguimiento del final de cada turno y las preguntas con opciones aparecen en la tarjeta. Tocas y Claude sigue trabajando.
- **Toca la tarjeta** y el Mac abre esa sesión en la app de Claude.
- **LISTO** descarta una tarjeta a mano; también se va sola cuando le respondes a la sesión.
- **📌 Para después**: saca la tarjeta de «esperando» sin olvidarla: deja de sonar y queda en su propia pestaña, «📌 Para después» (aparte de Pendientes), hasta que retomes esa sesión o toques «Ya está».
- **🚗 Modo carro**: el botón 🚗 de arriba. Con el modo carro prendido, tocar una tarjeta la abre ahí mismo a pantalla completa (lo que le pediste, lo que Claude contestó o pregunta, y botones grandes para responder, también varias preguntas a la vez) en vez de abrirla en el Mac. En la app de Android viene prendido; cada aparato recuerda su elección.
- **Recientes**: abajo, una franja con tus sesiones de las últimas 24 h (trabajando, te espera, terminó o en pausa). Toca una y se abre en el Mac.
- **Pendientes**: una pestaña con las sesiones de la semana que terminaron dejando algo sin hacer (sin commit, sin desplegar, una pregunta sin responder…), según el resumen que Claude escribe al cerrar cada turno. «Ya está» la quita; «Mañana» la esconde hasta el día siguiente.
- **Resumen de la mañana**: desde las 5 a. m. aparece un aviso; al tocarlo ves, por proyecto, en qué venías trabajando desde ayer y qué quedó pendiente. Toca una sesión y se abre en el Mac.

## Requisitos

- Un **Mac** con Claude Code (la app de escritorio de Claude, pestaña Code, o `claude` en la terminal).
- **Node.js 18** o más nuevo (`brew install node` o https://nodejs.org).
- Un iPad (o cualquier navegador) en el **mismo Wi-Fi** que el Mac.

## Instalar

```bash
git clone https://github.com/ifavreau/claude-control-center.git ~/claude-control-center
```

```bash
~/claude-control-center/install.sh
```

Al terminar te dice la dirección que debes abrir en el iPad y tu **PIN**. Luego, en el iPad:

1. Abre esa dirección en **Safari** y escribe el PIN.
2. Toca **Instalar** (arriba) y sigue los 3 pasos: queda como una app a pantalla completa en tu pantalla de inicio.
3. Ajustes → Pantalla y brillo → **Bloqueo automático: Nunca**, y déjalo enchufado.

Las sesiones de Claude que ya tenías abiertas empiezan a avisar cuando las reinicias.

## App para Android (pantalla del carro o tablet)

Para pantallas Android que tienen navegador y dejan instalar apps (radios Android de carro, tablets). No es para Android Auto, que solo proyecta el teléfono. La app abre Control Center a pantalla completa, sin barra del navegador, con la pantalla siempre encendida y el sonido activado.

1. En el Mac, arma la app (necesita Android Studio instalado, que trae el SDK de Android y Java):

   ```bash
   ~/claude-control-center/android/build.sh
   ```

2. En la pantalla Android, abre en su navegador `http://<la IP de tu Mac>:7777/app.apk`, descárgala e instálala (te pedirá permitir instalar apps de ese navegador).
3. Ábrela: busca tu Mac sola en la red (o escribe su dirección) y te pide el PIN una vez.

El botón «atrás» abre un menú para cambiar de Mac, recargar o salir. Si el Mac cambia de dirección, la app lo vuelve a buscar sola. La primera vez, `build.sh` crea tu clave de firma en `android/firma/`: guárdala, porque para actualizar la app hay que firmarla siempre con la misma.

## Qué instala

- Un servidor pequeño (`server.js`, sin dependencias) que corre en tu Mac en el puerto 7777 y arranca solo al iniciar sesión (LaunchAgent `local.claude-semaforo`).
- Hooks de Claude Code en `~/.claude/settings.json` (antes guarda una copia de seguridad junto a ese archivo):
  - `hooks/notify.sh` avisa al servidor de cada evento (máximo 2 s, nunca bloquea a Claude).
  - `hooks/wait.sh` (al terminar un turno con botones, o al hacer una pregunta con opciones) espera tu respuesta del iPad. Deja de esperar si respondes en el Mac, si abres esa sesión en el Mac, o a las 3 horas. Si estabas mirando esa sesión en el Mac, no espera.

## Configuración

- **PIN**: el instalador te da uno al azar. Para poner el tuyo:

  ```bash
  ~/claude-control-center/cambiar-pin.sh
  ```

  Te pide el PIN nuevo dos veces (4 a 8 números) y se aplica al instante; el iPad te lo vuelve a pedir. Para ver el actual: `cambiar-pin.sh --ver`.
- `config.json`
  - `pin`: el PIN (lo cambia `cambiar-pin.sh`; también puedes editarlo aquí). Vacío = sin PIN.
  - `responderDesdeIpad`: `"todas"`, `"prueba"` (solo sesiones cuyo primer mensaje contiene `[prueba-semaforo]`) o `"apagado"`.
- `colors.json`: el color de cada proyecto. Los proyectos nuevos se agregan solos; cambia el código hex y se aplica en segundos.

## Privacidad y seguridad

- Nada sale de tu red: el iPad habla directo con tu Mac.
- Todo lo que muestra o permite el iPad pide el PIN. Con 5 intentos fallidos, ese aparato queda bloqueado 5 minutos.
- Desde el iPad solo se puede elegir entre las opciones que Claude ofreció; no se puede escribir texto libre.
- Los eventos de Claude Code solo se aceptan desde el propio Mac.

## Limitaciones

- Solo macOS, y solo sesiones de **Claude Code** (no los chats normales de claude.ai).
- Abrir una sesión desde la tarjeta, los nombres de las secciones y saber qué sesión estás mirando dependen de archivos internos de la app de Claude. Si una actualización de la app los cambia, esas partes pueden dejar de funcionar (lo demás sigue).
- Si el Mac se duerme, el iPad muestra "Sin conexión con el Mac".

## Comandos útiles

Ver tarjetas de prueba, y borrarlas:

```bash
node ~/claude-control-center/demo.js
```

```bash
node ~/claude-control-center/demo.js limpiar
```

Ver el registro del servidor:

```bash
tail -f ~/claude-control-center/logs/server.log
```

Reiniciar el servidor:

```bash
launchctl kickstart -k gui/$(id -u)/local.claude-semaforo
```

## Desinstalar

```bash
~/claude-control-center/uninstall.sh
```

Detiene el servidor y quita los hooks (con copia de seguridad). Luego puedes borrar la carpeta.

---

© 2026 Ivan Favreau · BuroFavro — creado el 1 de diciembre de 2026. Licencia [MIT](LICENSE).
