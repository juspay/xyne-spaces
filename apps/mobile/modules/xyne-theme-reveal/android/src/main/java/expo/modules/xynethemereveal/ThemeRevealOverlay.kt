package expo.modules.xynethemereveal

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.view.MotionEvent
import android.view.View
import android.view.animation.PathInterpolator

/**
 * A picture of the window, laid over it while the app changes underneath, then
 * slid away from left to right.
 *
 * Until `reveal` it draws the picture whole, so the switch underneath is never
 * seen half done. Then an edge sweeps across from the left: left of it the
 * new look shows, right of it the old picture stays. It takes every touch
 * while it is up.
 */
@SuppressLint("ViewConstructor")
internal class ThemeRevealOverlay(context: Context, private val picture: Bitmap) : View(context) {
  private val picturePaint = Paint(Paint.FILTER_BITMAP_FLAG)

  /** Where the edge is, in pixels from the left. */
  private var edge = 0f
  private var animator: ValueAnimator? = null

  override fun onDraw(canvas: Canvas) {
    canvas.save()
    canvas.clipRect(edge, 0f, width.toFloat(), height.toFloat())
    canvas.drawBitmap(picture, 0f, 0f, picturePaint)
    canvas.restore()
  }

  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean = true

  fun reveal(durationMs: Long, onEnd: () -> Unit) {
    animator?.cancel()
    animator = ValueAnimator.ofFloat(0f, width.toFloat()).apply {
      duration = durationMs
      // Eases in and out, so the edge sets off and arrives gently.
      interpolator = PathInterpolator(0.65f, 0f, 0.35f, 1f)
      addUpdateListener {
        edge = it.animatedValue as Float
        invalidate()
      }
      addListener(object : AnimatorListenerAdapter() {
        private var ended = false

        override fun onAnimationEnd(animation: Animator) {
          if (ended) return
          ended = true
          onEnd()
        }
      })
      start()
    }
  }

  /** Stops any reveal and lets go of the picture. */
  fun release() {
    animator?.removeAllListeners()
    animator?.cancel()
    animator = null
    if (!picture.isRecycled) picture.recycle()
  }
}
