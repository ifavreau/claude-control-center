#!/bin/sh
# Claude Control Center — desinstalador
# © 2026 Ivan Favreau · BuroFavro — Licencia MIT (ver LICENSE)
# Detiene el servidor y quita los hooks de ~/.claude/settings.json (con copia de seguridad).
# No borra esta carpeta: hazlo tú si ya no la quieres.

DIR="$(cd "$(dirname "$0")" && pwd)"
PLIST="$HOME/Library/LaunchAgents/local.claude-semaforo.plist"
NODE="$(command -v node || true)"
[ -z "$NODE" ] && for c in /opt/homebrew/bin/node /usr/local/bin/node; do [ -x "$c" ] && NODE="$c" && break; done

launchctl bootout "gui/$(id -u)" "$PLIST" >/dev/null 2>&1 || true
rm -f "$PLIST"
if [ -n "$NODE" ] && [ -f "$HOME/.claude/settings.json" ]; then
  "$NODE" "$DIR/install-hooks.js" --quitar
fi
printf '%s\n' "" "Claude Control Center desinstalado. Puedes borrar la carpeta $DIR si ya no la quieres." ""
