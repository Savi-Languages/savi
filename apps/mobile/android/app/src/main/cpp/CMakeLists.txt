cmake_minimum_required(VERSION 3.22)
project(savi_transcription LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_TESTS OFF CACHE BOOL "" FORCE)
add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native/vendor/whisper.cpp-1.7.6" "${CMAKE_CURRENT_BINARY_DIR}/whisper")
# Android debug shells still need optimized inference kernels. -O0 made the
# first encoder operation delay cancellation for tens of seconds on the emulator.
foreach(engine_target whisper ggml ggml-base ggml-cpu)
  if(TARGET ${engine_target})
    target_compile_options(${engine_target} PRIVATE -O3)
  endif()
endforeach()
add_library(savi_transcription SHARED transcription.cpp)
target_link_libraries(savi_transcription whisper log android)
# Attach the cancellation callback to scheduled CPU graphs in the pinned
# static whisper.cpp build without editing the shared vendor checkout.
target_link_options(savi_transcription PRIVATE "LINKER:--wrap=ggml_backend_sched_graph_compute")
