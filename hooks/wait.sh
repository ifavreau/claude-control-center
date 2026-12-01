#!/bin/sh
# Claude Control Center — © 2026 Ivan Favreau · BuroFavro — Licencia MIT (ver LICENSE)
# Hook de Claude Code (Stop y PreToolUse de AskUserQuestion).
# Avisa al semáforo y, si la sesión terminó con botones o hace una pregunta con opciones,
# espera a que respondas desde el iPad. Imprime la respuesta para Claude Code.
# Si el servidor no está, o no hay nada que esperar, sale enseguida sin bloquear a Claude.

IN=$(cat)
FIRST=1
FAILS=0
END=$(( $(date +%s) + 3 * 3600 + 300 ))

while [ "$(date +%s)" -lt "$END" ]; do
  STARTED=$(date +%s)
  OUT=$(printf '%s' "$IN" | curl -s -m 600 -w '\n%{http_code}' \
    -H 'Content-Type: application/json' --data-binary @- \
    "http://127.0.0.1:7777/wait?first=$FIRST")
  CODE=$(printf '%s\n' "$OUT" | tail -n 1)
  BODY=$(printf '%s\n' "$OUT" | sed '$d')
  # Si la conexión duró, el servidor ya había aceptado la espera: un corte después
  # (p. ej. el servidor se reinició) no es motivo para soltar; se vuelve a preguntar.
  if [ "$CODE" != "200" ] && [ "$CODE" != "202" ] && [ $(( $(date +%s) - STARTED )) -ge 1 ]; then
    FIRST=0
  fi
  case "$CODE" in
    200)
      printf '%s' "$BODY"
      exit 0 ;;
    202)
      FIRST=0 ;;                      # sigue esperando: volver a preguntar
    *)
      # Servidor caído o reiniciándose: reintentar un poco y luego no bloquear.
      if [ "$FIRST" = "1" ]; then exit 0; fi
      FAILS=$((FAILS + 1))
      if [ "$FAILS" -gt 15 ]; then exit 0; fi
      sleep 2 ;;
  esac
done
exit 0
