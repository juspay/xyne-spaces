package expo.modules.xynethemereveal

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.view.MotionEvent
import android.view.View
import android.view.animation.PathInterpolator
import kotlin.math.hypot
import kotlin.math.max

/**
 * A picture of the window, laid over it while the app changes underneath, then
 * revealed away from a point.
 *
 * Until `reveal` it draws the picture whole, so the switch underneath is never
 * seen half done. Then a circle centred on the point either opens a hole in
 * the picture that grows to the farthest corner (the new look spreads out from
 * the point) or shrinks the picture into the point (the old look draws back
 * into it). It takes every touch while it is up.
 */
@SuppressLint("ViewConstructor")
internal class ThemeRevealOverlay(context: Context, private val picture: Bitmap) : View(context) {
  private val picturePaint = Paint(Paint.FILTER_BITMAP_FLAG)
  private val holePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR)
  }
  private val circlePaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply {
    shader = android.graphics.BitmapShader(picture, android.graphics.Shader.TileMode.CLAMP, android.graphics.Shader.TileMode.CLAMP)
  }

  private var centreX = 0f
  private var centreY = 0f
  /** Below zero: no circle yet, the picture is drawn whole. */
  private var radius = -1f
  private var expanding = true
  private var animator: ValueAnimator? = null

  init {
    // The hole is cut with CLEAR, which needs a layer of its own to cut into.
    setLayerType(LAYER_TYPE_HARDWARE, null)
  }

  override fun onDraw(canvas: Canvas) {
    when {
      radius < 0f -> canvas.drawBitmap(picture, 0f, 0f, picturePaint)
      expanding -> {
        canvas.drawBitmap(picture, 0f, 0f, picturePaint)
        canvas.drawCircle(centreX, centreY, radius, holePaint)
      }
      else -> canvas.drawCircle(centreX, centreY, radius, circlePaint)
    }
  }

  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean = true

  fun reveal(x: Float, y: Float, expand: Boolean, durationMs: Long, onEnd: () -> Unit) {
    animator?.cancel()
    centreX = x
    centreY = y
    expanding = expand
    val farthest = max(
      max(hypot(x, y), hypot(width - x, y)),
      max(hypot(x, height - y), hypot(width - x, height - y)),
    )
    radius = if (expand) 0f else farthest
    invalidate()

    animator = ValueAnimator.ofFloat(radius, if (expand) farthest else 0f).apply {
      duration = durationMs
      // Ease in and out: it starts gently from the finger and settles at the edges.
      interpolator = PathInterpolator(0.45f, 0f, 0.55f, 1f)
      addUpdateListener {
        radius = it.animatedValue as Float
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
