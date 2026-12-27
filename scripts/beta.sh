#!/bin/sh
# Hace una beta: la app «Aedo Beta» y su servidor, que conviven con los de siempre sin tocarles nada.
#   scripts/beta.sh 3          deja en beta/ todo lo que se sube a la versión beta-3 de GitHub
#   scripts/beta.sh 3 --web    sin la app de Android
# Para el APK hacen falta JAVA_HOME, ANDROID_HOME, AEDO_KEYSTORE y AEDO_KEYSTORE_PASSWORD, como en apk.sh.
set -eu
cd "$(dirname "$0")/.."
N=$1
NEXT=1.1.0 # la versión que se está preparando
REPO=${AEDO_BETA_SITE:-https://github.com/Ismatse6/aedo/releases/download/beta-$N}
OUT=$PWD/beta
rm -rf "$OUT" && mkdir -p "$OUT/server"

(cd app && { [ -d node_modules ] || npm ci; } && VITE_BETA=$N AEDO_VERSION=$NEXT-beta.$N npx vite build --outDir "$OUT/web" --emptyOutDir)
cp server/pyproject.toml server/README.md server/LICENSE* "$OUT/server/"
cp -r server/aedo_server "$OUT/server/"
rm -rf "$OUT/server/aedo_server/web"
cp -r "$OUT/web" "$OUT/server/aedo_server/web"
# La orden, el paquete y el servicio se llaman de otra manera; el puerto y la carpeta salen de BETA.
find "$OUT/server" -name '*.py' -o -name pyproject.toml | xargs sed -i 's/aedo-server/aedo-server-beta/g'
sed -i "s/^BETA = 0$/BETA = $N/" "$OUT/server/aedo_server/config.py"
sed -i "s/^version = .*/version = \"${NEXT}b$N\"/" "$OUT/server/pyproject.toml"
sed -i "s/^__version__ = .*/__version__ = \"${NEXT}b$N\"/" "$OUT/server/aedo_server/__init__.py"
(cd "$OUT/server" && uv build --wheel --out-dir "$OUT")
(cd "$OUT" && ls aedo_server_beta-*.whl >latest.txt && rm -f .gitignore)
for f in install.sh install.ps1; do
  sed -e "s#https://aedo.fyi#$REPO#g" -e 's#\$SITE/dl/#$SITE/#g' -e 's#\$site/dl/#$site/#g' -e 's/aedo-server/aedo-server-beta/g' site/public/$f >"$OUT/$f"
done

if [ "${2:-}" != --web ]; then
  rm -rf app/dist && cp -r "$OUT/web" app/dist
  (cd app && npx cap sync android && cd android && ./gradlew --console=plain -q assembleRelease -PaedoVersion=$NEXT -PaedoBeta="$N")
  cp app/android/app/build/outputs/apk/release/app-release.apk "$OUT/aedo-beta.apk"
  rm -rf app/dist
fi
rm -rf "$OUT/server" "$OUT/web"
ls -lh "$OUT"
