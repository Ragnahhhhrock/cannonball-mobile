# -----------------------------------------------------------------------------
# CannonBall Emscripten (WebAssembly) Setup
#
# Build:
#   emcmake cmake -S cmake -B build-web -DTARGET=emscripten.cmake -DCMAKE_BUILD_TYPE=Release
#   cmake --build build-web
# -----------------------------------------------------------------------------

set(WEB TRUE)

# SDL2 and Boost headers come from Emscripten ports.
set(web_flags "-sUSE_SDL=2 -sUSE_BOOST_HEADERS=1 -fwasm-exceptions")
set(CMAKE_C_FLAGS   "${CMAKE_C_FLAGS} ${web_flags}")
set(CMAKE_CXX_FLAGS "${CMAKE_CXX_FLAGS} ${web_flags}")

set(CMAKE_EXECUTABLE_SUFFIX ".js")

set(web_shell "${CMAKE_CURRENT_LIST_DIR}/../web")

set(CMAKE_EXE_LINKER_FLAGS "${CMAKE_EXE_LINKER_FLAGS} ${web_flags} \
    -sALLOW_MEMORY_GROWTH=1 \
    -sSTACK_SIZE=2097152 \
    -sINVOKE_RUN=0 \
    -sEXIT_RUNTIME=0 \
    -sEXPORTED_RUNTIME_METHODS=FS,callMain,IDBFS,addRunDependency,removeRunDependency \
    -sMODULARIZE=1 \
    -sEXPORT_NAME=createCannonball \
    -sEXPORTED_FUNCTIONS=_main,_cannonball_pause_audio,_cannonball_set_analog,_cannonball_set_button,_cannonball_get_state,_cannonball_set_gear,_cannonball_get_gear,_cannonball_set_paused,_cannonball_get_paused \
    -sENVIRONMENT=web \
    -lidbfs.js \
    --preload-file ${CMAKE_CURRENT_LIST_DIR}/../res/tilemap.bin@/res/tilemap.bin \
    --preload-file ${CMAKE_CURRENT_LIST_DIR}/../res/tilepatch.bin@/res/tilepatch.bin \
    --preload-file ${CMAKE_CURRENT_LIST_DIR}/../res/gamecontrollerdb.txt@/res/gamecontrollerdb.txt \
    --preload-file ${web_shell}/config.xml@/config.xml")
