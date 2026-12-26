#!/bin/bash
# Compila libqwen, el motor de voz en C++, para el sistema en que se ejecuta. Lo usa .github/workflows/voz.yml.
# En Linux y Windows usa Vulkan (hace falta su SDK, con glslc); en macOS, Metal.
# Uso: scripts/voz.sh <carpeta de salida>
set -euo pipefail
COMMIT=f7e9ad57e01b2fb6a3f55785d683e09a19cc0153
TAG=${COMMIT:0:7}-2  # súbelo al cambiar algo aquí: las bibliotecas publicadas no se sustituyen
OUT=$(mkdir -p "$1" && cd "$1" && pwd)
WORK=${VOZ_WORK:-$(mktemp -d)}
cd "$WORK"
if [ ! -d src ]; then
  git init -q src
  git -C src fetch -q --depth 1 https://github.com/ServeurpersoCom/qwentts.cpp.git $COMMIT
  git -C src checkout -q FETCH_HEAD
  git -C src submodule update -q --init --recursive --depth 1
fi
# Reserva memoria para textos de más de cinco minutos seguidos. Aquí se lee por frases: con la mitad sobra y se
# ahorran 450 MB de la tarjeta. qwen_ggml.py limita la longitud para no pasarse.
sed -i.bak 's/pt->talker.head_dim, 4096, pt->max_batch/pt->talker.head_dim, 2048, pt->max_batch/' src/src/pipeline-tts.cpp
grep -q 'head_dim, 2048, pt->max_batch' src/src/pipeline-tts.cpp
# Sin OpenMP ni bibliotecas de C++ del sistema: tiene que funcionar en ordenadores que no tienen nada instalado.
ARGS=(-DCMAKE_BUILD_TYPE=Release -DQWEN_SHARED=ON -DBUILD_SHARED_LIBS=OFF -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF)
case "$(uname -s)" in
  Linux) NAME=libqwen-$TAG-linux-$(uname -m).so BUILT=libqwen.so
    ARGS+=(-DGGML_VULKAN=ON "-DCMAKE_SHARED_LINKER_FLAGS=-static-libstdc++ -static-libgcc -Wl,--exclude-libs,ALL") ;;
  Darwin) NAME=libqwen-$TAG-macos-arm64.dylib BUILT=libqwen.dylib
    ARGS+=(-DGGML_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON -DCMAKE_OSX_DEPLOYMENT_TARGET=14.0) ;;
  *) NAME=libqwen-$TAG-windows-x86_64.dll BUILT=Release/qwen.dll
    ARGS+=(-DGGML_VULKAN=ON -DCMAKE_POLICY_DEFAULT_CMP0091=NEW -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded) ;;
esac
cmake -S src -B build "${ARGS[@]}"
cmake --build build --config Release --target qwen -j "${VOZ_JOBS:-4}"
LIB=$(find build -path "*$BUILT" | head -1)
[ "$(uname -s)" = Linux ] && strip "$LIB"
PACK='import lzma, sys; open(sys.argv[2], "wb").write(lzma.compress(open(sys.argv[1], "rb").read(), preset=9))'
python3 -c "$PACK" "$LIB" "$OUT/$NAME.xz" 2>/dev/null || python -c "$PACK" "$LIB" "$OUT/$NAME.xz"
{ echo "qwentts.cpp ($COMMIT)"; cat src/LICENSE; printf '\n\nggml\n'; cat src/ggml/LICENSE; } >"$OUT/LICENCIAS.txt"
ls -l "$LIB" "$OUT"
