package expo.modules.xynethemeengine

import com.facebook.react.bridge.ReactContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Loads the C++ theme engine and installs it on the JS runtime. */
class XyneThemeEngineModule : Module() {
  private external fun nativeInstall(runtimePointer: Long): Boolean

  override fun definition() = ModuleDefinition {
    Name("XyneThemeEngine")

    // Synchronous, so it runs on the JS thread, where the runtime may be touched.
    Function("install") {
      val reactContext = appContext.reactContext as? ReactContext
      val pointer = reactContext?.javaScriptContextHolder?.get() ?: 0L
      if (pointer == 0L) return@Function false
      nativeInstall(pointer)
    }
  }

  companion object {
    init {
      System.loadLibrary("xynethemeengine")
    }
  }
}
