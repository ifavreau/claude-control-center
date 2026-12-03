#!/bin/sh
# Claude Control Center — arma la app de Android (ControlCenter.apk)
# © 2026 Ivan Favreau · BuroFavro — Licencia MIT (ver LICENSE)
#
# Necesita el SDK de Android (lo instala Android Studio) y Java 17. No usa Gradle.
#   ./android/build.sh
# Deja el archivo en android/ControlCenter.apk.
# La primera vez crea tu clave de firma en android/firma/ (guárdala: para actualizar
# la app en el carro hay que firmarla siempre con la misma clave).

set -e
cd "$(dirname "$0")"
VERSION_CODE=1
VERSION_NAME=1.0
MIN_SDK=21
TARGET_SDK=34

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
[ -d "$SDK/build-tools" ] || { echo "No encuentro el SDK de Android en $SDK (instala Android Studio)."; exit 1; }
BT="$(ls -d "$SDK"/build-tools/* | tail -1)"
JAR="$(ls -d "$SDK"/platforms/android-* | tail -1)/android.jar"
[ -f "$JAR" ] || { echo "Falta una plataforma de Android en $SDK/platforms."; exit 1; }

if [ -z "$JAVA_HOME" ]; then JAVA_HOME="$(/usr/libexec/java_home -v 17+ 2>/dev/null || true)"; fi
JAVAC="${JAVA_HOME:+$JAVA_HOME/bin/}javac"
KEYTOOL="${JAVA_HOME:+$JAVA_HOME/bin/}keytool"
"$JAVAC" -version >/dev/null 2>&1 || { echo "Falta Java 17 o más nuevo."; exit 1; }
export JAVA_HOME

echo "· SDK: $(basename "$BT") / $(basename "$(dirname "$JAR")")"
rm -rf build && mkdir -p build/gen build/classes build/dex

# 1. Recursos y manifiesto
"$BT/aapt2" compile --dir res -o build/res.zip
"$BT/aapt2" link -I "$JAR" --manifest AndroidManifest.xml \
  --min-sdk-version $MIN_SDK --target-sdk-version $TARGET_SDK \
  --version-code $VERSION_CODE --version-name $VERSION_NAME \
  --java build/gen -o build/base.apk build/res.zip

# 2. Código Java → .dex
"$JAVAC" -nowarn -Xlint:-options -source 8 -target 8 -encoding UTF-8 -bootclasspath "$JAR" \
  -d build/classes $(find src build/gen -name '*.java')
"$BT/d8" --release --min-api $MIN_SDK --lib "$JAR" --output build/dex $(find build/classes -name '*.class')

# 3. Empaquetar, alinear y firmar
cp build/base.apk build/unsigned.apk
(cd build/dex && zip -q ../unsigned.apk classes.dex)
"$BT/zipalign" -f -p 4 build/unsigned.apk build/aligned.apk

mkdir -p firma
if [ ! -f firma/control-center.keystore ]; then
  echo "· Creando tu clave de firma (android/firma/)…"
  LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 24 > firma/clave.txt
  "$KEYTOOL" -genkeypair -keystore firma/control-center.keystore -storetype PKCS12 \
    -alias controlcenter -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Claude Control Center" \
    -storepass "$(cat firma/clave.txt)" -keypass "$(cat firma/clave.txt)" >/dev/null 2>&1
fi
"$BT/apksigner" sign --ks firma/control-center.keystore --ks-key-alias controlcenter \
  --ks-pass file:firma/clave.txt \
  --out ControlCenter.apk build/aligned.apk
rm -f ControlCenter.apk.idsig

echo "✅ Listo: $(pwd)/ControlCenter.apk ($(du -h ControlCenter.apk | cut -f1 | tr -d ' '))"
