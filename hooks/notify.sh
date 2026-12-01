#!/bin/sh
# Claude Control Center — © 2026 Ivan Favreau · BuroFavro — Licencia MIT (ver LICENSE)
# Hook de Claude Code: manda el evento al semáforo del iPad.
# Nunca falla ni bloquea a Claude: máximo 2 segundos y siempre sale con 0.
curl -s -m 2 -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:7777/event >/dev/null 2>&1
exit 0
