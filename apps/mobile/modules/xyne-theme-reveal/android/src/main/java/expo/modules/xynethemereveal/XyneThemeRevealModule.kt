package expo.modules.xynethemereveal

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Choreographer
import android.view.PixelCopy
import android.view.ViewGroup
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Covers the window with a picture of itself, so the app can change its look
 * underneath, then reveals the change away from a point.
 *
 * `capture` resolves `true` once the picture is up, `false` when there is no
 * window to picture. `reveal` resolves once the picture is gone.
 */
class XyneThemeRevealModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var overlay: ThemeRevealOverlay? = null

  private fun onMain(block: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) block() else main.post(block)
  }

  override fun definition() = ModuleDefinition {
    Name("XyneThemeReveal")

    OnActivityDestroys {
      onMain { removeOverlay() }
    }

    AsyncFunction("capture") { promise: Promise ->
      onMain {
        val activity = appContext.currentActivity
        if (activity == null) {
          promise.resolve(false)
          return@onMain
        }
        capture(activity) { captured -> promise.resolve(captured) }
      }
    }

    AsyncFunction("reveal") { x: Double, y: Double, expand: Boolean, durationMs: Int, promise: Promise ->
      onMain {
        val current = overlay
        if (current == null) {
          promise.resolve(false)
          return@onMain
        }
        val density = current.resources.displayMetrics.density
        // One more frame first, so the change underneath is on screen before
        // any of it shows through.
        Choreographer.getInstance().postFrameCallback {
          if (overlay !== current) {
            promise.resolve(false)
            return@postFrameCallback
          }
          current.reveal(x.toFloat() * density, y.toFloat() * density, expand, durationMs.toLong()) {
            if (overlay === current) removeOverlay()
            promise.resolve(true)
          }
        }
      }
    }

    Function("dismiss") {
      onMain { removeOverlay() }
    }
  }

  private fun capture(activity: Activity, done: (Boolean) -> Unit) {
    removeOverlay()
    val window = activity.window
    val decor = window.decorView as? ViewGroup
    if (decor == null || decor.width == 0 || decor.height == 0) {
      done(false)
      return
    }
    val picture = Bitmap.createBitmap(decor.width, decor.height, Bitmap.Config.ARGB_8888)

    val attach = {
      val cover = ThemeRevealOverlay(activity, picture)
      // Above anything the content has lifted with elevation.
      cover.translationZ = Float.MAX_VALUE
      decor.addView(cover, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
      overlay = cover
      // Never left up: if no reveal comes, it goes on its own.
      main.postDelayed({ if (overlay === cover) removeOverlay() }, SAFETY_TIMEOUT_MS)
      // Resolved once it has drawn, so whatever changes next happens under it.
      Choreographer.getInstance().postFrameCallback { done(true) }
    }

    // What is actually on screen, blur and video included. The view-tree
    // drawing below misses those, so it is only the fallback.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      try {
        PixelCopy.request(window, picture, { result ->
          if (result == PixelCopy.SUCCESS) {
            attach()
          } else {
            drawInto(decor, picture)
            attach()
          }
        }, main)
        return
      } catch (_: IllegalArgumentException) {
        // No surface yet: draw the views instead.
      }
    }
    drawInto(decor, picture)
    attach()
  }

  private fun drawInto(decor: ViewGroup, picture: Bitmap) {
    decor.draw(Canvas(picture))
  }

  private fun removeOverlay() {
    val current = overlay ?: return
    overlay = null
    (current.parent as? ViewGroup)?.removeView(current)
    current.release()
  }

  private companion object {
    const val SAFETY_TIMEOUT_MS = 3000L
  }
}
