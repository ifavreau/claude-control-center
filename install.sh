#!/bin/sh
# Claude Control Center — instalador
# © 2026 Ivan Favreau · BuroFavro — Licencia MIT (ver LICENSE)
#
# Qué hace:
#   1. Revisa que estés en macOS y tengas Node.js 18 o más nuevo.
#   2. Crea tu config.json con un PIN al azar (si no existe).
#   3. Deja el servidor corriendo solo (LaunchAgent: arranca al iniciar sesión en el Mac).
#   4. Agrega los hooks a ~/.claude/settings.json (con copia de seguridad antes).
#   5. Te dice qué dirección abrir en el iPad y tu PIN.
# Se puede correr de nuevo sin problema (por ejemplo, si mueves la carpeta).

set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
LABEL="local.claude-semaforo"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
PORT=7777

say() { printf '%s\n' "$*"; }

[ "$(uname)" = "Darwin" ] || { say "Control Center solo funciona en macOS."; exit 1; }

NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then
  for c in /opt/homebrew/bin/node /usr/local/bin/node; do [ -x "$c" ] && NODE="$c" && break; done
fi
if [ -z "$NODE" ]; then
  say "Falta Node.js (18 o más nuevo). Instálalo desde https://nodejs.org o con:  brew install node"
  exit 1
fi
MAJOR=$("$NODE" -p 'process.versions.node.split(".")[0]')
if [ "$MAJOR" -lt 18 ]; then say "Tu Node.js es la versión $MAJOR; necesitas la 18 o más nueva."; exit 1; fi

cd "$DIR"
mkdir -p logs
chmod +x hooks/*.sh install.sh uninstall.sh cambiar-pin.sh 2>/dev/null || true

# Tu configuración (solo la primera vez: si ya existe, se respeta).
if [ ! -f config.json ]; then
  "$NODE" -e '
    const pin = String(require("crypto").randomInt(0, 1e6)).padStart(6, "0");
    require("fs").writeFileSync("config.json", JSON.stringify({
      _ayuda: "responderDesdeIpad: \"todas\", \"prueba\" (solo sesiones con [prueba-semaforo] en el primer mensaje) o \"apagado\". pin: el código que pide el iPad (vacío = sin PIN). Se aplica al instante.",
      responderDesdeIpad: "todas",
      sesionesDePrueba: [],
      pin: pin
    }, null, 2) + "\n");'
fi
if [ ! -f colors.json ]; then
  cat > colors.json <<'EOF'
{
  "_ayuda": "Color de cada proyecto. Cambia el código hex y se aplica en segundos. Los proyectos nuevos se agregan solos.",
  "Sin carpeta": "#6B7280"
}
EOF
fi

# Servidor que arranca solo.
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$DIR/server.js</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$DIR</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$DIR/logs/server.log</string>
  <key>StandardErrorPath</key>
  <string>$DIR/logs/server.log</string>
</dict>
</plist>
EOF
launchctl bootout "gui/$(id -u)" "$PLIST" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

# Hooks de Claude Code.
mkdir -p "$HOME/.claude"
[ -f "$HOME/.claude/settings.json" ] || printf '{}\n' > "$HOME/.claude/settings.json"
"$NODE" install-hooks.js

# Esperar a que el servidor responda.
i=0
while [ $i -lt 20 ]; do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break
  i=$((i + 1)); sleep 0.5
done

HOST="$(scutil --get LocalHostName 2>/dev/null || hostname -s).local"
IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"
PIN="$("$NODE" -p 'require("./config.json").pin || "(sin PIN)"')"

say ""
say "✅ Claude Control Center instalado."
say ""
say "   En el iPad, abre en Safari:  http://$HOST:$PORT"
[ -n "$IP" ] && say "   (si no carga, prueba:        http://$IP:$PORT)"
say "   Tu PIN:                      $PIN   (para cambiarlo: $DIR/cambiar-pin.sh)"
say ""
say "   Luego toca «Instalar» arriba para dejarlo en la pantalla de inicio."
say "   Si macOS pregunta si «node» puede aceptar conexiones, responde Permitir."
say "   Las sesiones de Claude que ya estaban abiertas empiezan a avisar cuando las reinicias."
say ""
