#include <jni.h>

#include "ThemeEngine.h"

extern "C" JNIEXPORT jboolean JNICALL
Java_expo_modules_xynethemeengine_XyneThemeEngineModule_nativeInstall(JNIEnv *, jobject, jlong runtimePointer) {
  auto *runtime = reinterpret_cast<facebook::jsi::Runtime *>(runtimePointer);
  if (runtime == nullptr) {
    return JNI_FALSE;
  }
  return xyne::installThemeEngine(*runtime) ? JNI_TRUE : JNI_FALSE;
}
