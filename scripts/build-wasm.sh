#!/bin/sh
# Compiles the C++ terrain bake to WebAssembly. Needs Emscripten (em++) on the PATH.
set -e
cd "$(dirname "$0")/../src/terrain/cpp"
em++ -O3 -std=c++20 -fno-exceptions -fno-rtti -Wall -Wextra --no-entry \
  -sSTANDALONE_WASM -sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=1GB bake.cpp -o bake.wasm
chmod 644 bake.wasm
