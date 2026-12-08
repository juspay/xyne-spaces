project(XyneThemeEngine)
cmake_minimum_required(VERSION 3.16)

set(CMAKE_CXX_STANDARD 20)

find_package(fbjni REQUIRED CONFIG)
find_package(ReactAndroid REQUIRED CONFIG)

include("${REACT_NATIVE_DIR}/ReactAndroid/cmake-utils/folly-flags.cmake")
add_compile_options(${folly_FLAGS})

add_library(xynethemeengine SHARED
  src/main/cpp/ThemeEngine.cpp
  src/main/cpp/OnLoad.cpp)

include("${REACT_NATIVE_DIR}/ReactCommon/cmake-utils/react-native-flags.cmake")
target_compile_reactnative_options(xynethemeengine PRIVATE)

# Android's own variants of the text and view props, which the prefab leaves out.
set(RENDERER_DIR "${REACT_NATIVE_DIR}/ReactCommon/react/renderer")
target_include_directories(xynethemeengine PRIVATE
  src/main/cpp
  "${RENDERER_DIR}/components/text/platform/android"
  "${RENDERER_DIR}/components/view/platform/android"
  "${RENDERER_DIR}/textlayoutmanager/platform/android")

target_link_libraries(xynethemeengine android log ReactAndroid::reactnative ReactAndroid::jsi fbjni::fbjni)
