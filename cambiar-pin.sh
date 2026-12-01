#!/bin/sh
# Claude Control Center — cambiar el PIN del iPad
# © 2026 Ivan Favreau · BuroFavro — Licencia MIT (ver LICENSE)
#
#   ./cambiar-pin.sh          → te pide el PIN nuevo (dos veces)
#   ./cambiar-pin.sh 4821     → lo cambia directo
#   ./cambiar-pin.sh --ver    → muestra el PIN actual
#   ./cambiar-pin.sh --quitar → deja la página sin PIN (no recomendado)
# El cambio se aplica al instante: el iPad te pedirá el PIN nuevo.

DIR="$(cd "$(dirname "$0")" && pwd)"
CONFIG="$DIR/config.json"
NODE="$(command -v node || true)"
[ -z "$NODE" ] && for c in /opt/homebrew/bin/node /usr/local/bin/node; do [ -x "$c" ] && NODE="$c" && break; done
[ -n "$NODE" ] || { echo "No encuentro Node.js."; exit 1; }
[ -f "$CONFIG" ] || { echo "No encuentro config.json. Primero corre: $DIR/install.sh"; exit 1; }

current() { "$NODE" -p 'require(process.argv[1]).pin || ""' "$CONFIG"; }

save() {
  "$NODE" -e '
    const fs = require("fs"), f = process.argv[1];
    const c = JSON.parse(fs.readFileSync(f, "utf8"));
    c.pin = process.argv[2];
    fs.writeFileSync(f, JSON.stringify(c, null, 2) + "\n");' "$CONFIG" "$1"
}

case "$1" in
  --ver)
    P="$(current)"
    if [ -n "$P" ]; then echo "Tu PIN actual: $P"; else echo "La página no tiene PIN."; fi
    exit 0 ;;
  --quitar)
    save ""
    echo "Listo: la página ya no pide PIN. Cualquiera en tu Wi-Fi puede verla y responder."
    exit 0 ;;
esac

PIN="$1"
if [ -z "$PIN" ]; then
  printf 'PIN nuevo (4 a 8 números): '
  stty -echo 2>/dev/null; read -r PIN; stty echo 2>/dev/null; echo
  printf 'Repítelo: '
  stty -echo 2>/dev/null; read -r OTRO; stty echo 2>/dev/null; echo
  [ "$PIN" = "$OTRO" ] || { echo "No coinciden. No cambié nada."; exit 1; }
fi

case "$PIN" in
  *[!0-9]*|'') echo "El PIN solo puede tener números. No cambié nada."; exit 1 ;;
esac
if [ ${#PIN} -lt 4 ] || [ ${#PIN} -gt 8 ]; then
  echo "El PIN debe tener de 4 a 8 números. No cambié nada."; exit 1
fi

save "$PIN"
echo "Listo: tu PIN ahora es $PIN. El iPad te lo pedirá la próxima vez que se conecte."
