package expo.modules.xyneradio

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.view.animation.AccelerateDecelerateInterpolator
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/**
 * A radio button whose ring fills in, then hollows out into its dot.
 *
 * One `progress` runs 0 → 1 to check and 1 → 0 to uncheck, over 200ms with an
 * accelerate-decelerate curve. In its first half the ring's inside fills in
 * from the edge until it is a solid disc in the resting colour; in its second
 * the disc hollows out again, leaving a dot, while the colour turns to the
 * checked one. Unchecking plays the same frames backwards, so a group whose
 * selection moves shows the old dot growing and emptying while the new ring
 * fills and empties into a dot.
 *
 * Props arrive in any order, so they are collected and applied together in
 * `applyProps`. The first `checked` never animates: a radio that appears
 * already selected is drawn selected.
 */
class XyneRadioView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val density = resources.displayMetrics.density

  private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = dp(2f)
  }
  private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val eraser = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = 0
    xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR)
  }

  private var color = DEFAULT_COLOR
  private var checkedColor = DEFAULT_CHECKED_COLOR
  private var size = dp(DEFAULT_SIZE)

  private var pendingChecked = false
  private var pendingAnimated = true
  private var isChecked = false
  private var hasAppliedChecked = false

  private var progress = 0f
  private var animator: ValueAnimator? = null

  init {
    // ExpoView is a ViewGroup, which skips onDraw unless told otherwise.
    setWillNotDraw(false)
  }

  private fun dp(value: Float): Float = value * density

  fun setChecked(checked: Boolean) {
    pendingChecked = checked
  }

  fun setAnimated(animated: Boolean) {
    pendingAnimated = animated
  }

  fun setColor(value: Int) {
    if (color == value) return
    color = value
    invalidate()
  }

  fun setCheckedColor(value: Int) {
    if (checkedColor == value) return
    checkedColor = value
    invalidate()
  }

  fun setSize(value: Float) {
    val next = dp(value)
    if (size == next) return
    size = next
    invalidate()
  }

  fun applyProps() {
    val checked = pendingChecked
    if (hasAppliedChecked && checked == isChecked) return

    val animate = hasAppliedChecked && pendingAnimated && isAttachedToWindow
    hasAppliedChecked = true
    isChecked = checked

    if (animate) {
      animateTo(if (checked) 1f else 0f)
    } else {
      animator?.cancel()
      animator = null
      setProgress(if (checked) 1f else 0f)
    }
  }

  /**
   * From wherever the last animation left off, for the full 200ms: a
   * selection that moves mid-animation turns around without a jump.
   */
  private fun animateTo(target: Float) {
    animator?.cancel()
    animator = ValueAnimator.ofFloat(progress, target).apply {
      duration = DURATION_MS
      interpolator = AccelerateDecelerateInterpolator()
      addUpdateListener { setProgress(it.animatedValue as Float) }
      start()
    }
  }

  private fun setProgress(value: Float) {
    if (progress == value) return
    progress = value
    invalidate()
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    // A recycled view must not finish someone else's animation.
    animator?.cancel()
    animator = null
    setProgress(if (isChecked) 1f else 0f)
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)

    // 0 → 1 → 0 across the animation: how far the ring has filled in.
    val circleProgress: Float
    val paintColor: Int
    if (progress <= 0.5f) {
      circleProgress = progress / 0.5f
      paintColor = color
    } else {
      circleProgress = 2f - progress / 0.5f
      paintColor = blend(color, checkedColor, 1f - circleProgress)
    }
    ringPaint.color = paintColor
    fillPaint.color = paintColor

    val cx = width / 2f
    val cy = height / 2f
    val rad = size / 2f - (1f + circleProgress) * density

    // A layer, so the eraser clears to transparent rather than to black.
    val save = canvas.saveLayer(0f, 0f, width.toFloat(), height.toFloat(), null)
    canvas.drawCircle(cx, cy, rad, ringPaint)
    val inner = rad - dp(1f)
    if (progress <= 0.5f) {
      canvas.drawCircle(cx, cy, inner, fillPaint)
      canvas.drawCircle(cx, cy, inner * (1f - circleProgress), eraser)
    } else {
      canvas.drawCircle(cx, cy, size / 4f + (inner - size / 4f) * circleProgress, fillPaint)
    }
    canvas.restoreToCount(save)
  }

  /** Blends channel by channel and keeps the result opaque. */
  private fun blend(from: Int, to: Int, amount: Float): Int {
    val r = Color.red(from) + ((Color.red(to) - Color.red(from)) * amount).toInt()
    val g = Color.green(from) + ((Color.green(to) - Color.green(from)) * amount).toInt()
    val b = Color.blue(from) + ((Color.blue(to) - Color.blue(from)) * amount).toInt()
    return Color.rgb(r, g, b)
  }

  companion object {
    const val DURATION_MS = 200L
    const val DEFAULT_SIZE = 20f
    val DEFAULT_COLOR = Color.rgb(0xB3, 0xB3, 0xB3)
    val DEFAULT_CHECKED_COLOR = Color.rgb(0x3E, 0x88, 0xF7)
  }
}
