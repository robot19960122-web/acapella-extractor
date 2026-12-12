#!/usr/bin/env bash
# Rebuild the pinned browser runtime with Emscripten 4.0.23.
# Usage: scripts/compile-demucs.sh /path/to/demucs.cpp /path/to/output
set -euo pipefail
source_dir=$(cd "${1:?Demucs.cpp checkout required}" && pwd)
output_dir=${2:?Output directory required}
[[ $(git -C "$source_dir" rev-parse HEAD) == 4edae497a114de1ccb17ac9b4a2b8fc0144714d7 ]]
[[ $(git -C "$source_dir/vendor/eigen" rev-parse HEAD) == dd8c71e62852b2fe429edb6682ac91fd1c578a26 ]]
em++ --version | grep -F '4.0.23'
mkdir -p "$output_dir"
em++ -std=c++17 -O3 -DNDEBUG -ffast-math -msimd128 -msse4.2 -flto \
  -fno-exceptions -fno-rtti -I"$source_dir/vendor/eigen" -I"$source_dir/src" \
  "$source_dir"/src/*.cpp "$source_dir/src_wasm/demucs.cpp" \
  --no-entry -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=libdemucs \
  -sENVIRONMENT=worker,node -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=5242880 \
  -sMAXIMUM_MEMORY=2147483648 \
  '-sEXPORTED_RUNTIME_METHODS=["HEAPU8","HEAPF32"]' \
  '-sEXPORTED_FUNCTIONS=["_malloc","_free","_modelInit","_modelDemixSegment"]' \
  -o "$output_dir/demucs.mjs"
