package expo.modules.xynecheckbox

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PathMeasure
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import android.view.animation.PathInterpolator
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.max
import kotlin.math.min

/**
 * A checkbox that fills in from its edge, then draws its check.
 *
 * One `progress` runs 0 → 1 to check and 1 → 0 to uncheck, over 200ms on an
 * ease-out curve. A thin ring in the resting colour is always there. In the
 * first half the checked colour comes in over it from the outside — a solid
 * shape with a hole that closes — until it is solid; in the second the mark
 * draws itself, both arms of the check growing out of its corner at once.
 * Unchecking plays the same frames backwards.
 *
 * Round by default; with a corner radius, the same motion in a rounded square.
 *
 * With a cut-out colour it is a badge for a corner of an avatar: no resting
 * ring, and a ring of the cut-out colour around it that sweeps in from the
 * bottom with the fill and fades in as it goes, setting the badge apart from
 * the picture under it. The ring leaves out the quarter facing away from the
 * avatar, where there is nothing to cut.
 *
 * Indeterminate shows a dash in place of the check. Moving between the two
 * while filled takes the old mark back in and draws the new one, each in half
 * the time, without the fill moving.
 *
 * Props arrive in any order, so they are collected and applied together in
 * `applyProps`. The first state never animates: a checkbox that appears
 * already checked is drawn checked.
 */
class XyneCheckboxView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private enum class Mark { CHECK, DASH }

  private val density = resources.displayMetrics.density
  private fun dp(value: Float): Float = value * density

  private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = dp(RING_WIDTH)
  }
  private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val cutoutPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
  }
  private val eraser = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR)
  }
  private val markPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }

  private var color = DEFAULT_COLOR
  private var checkedColor = DEFAULT_CHECKED_COLOR
  private var checkColor = DEFAULT_CHECK_COLOR
  /** The badge ring's colour; `null` for a plain checkbox. */
  private var cutoutColor: Int? = null
  private var size = dp(DEFAULT_SIZE)
  /** Corner radius in px; negative is a circle. */
  private var cornerRadius = -1f

  private var pendingChecked = false
  private var pendingIndeterminate = false
  private var pendingAnimated = true
  private var hasApplied = false
  private var filled = false
  private var mark = Mark.CHECK

  private var progress = 0f
  private var animator: ValueAnimator? = null

  // Mark geometry, in the 21-unit box of the check's artwork, rebuilt per size.
  private val shortArm = Path()
  private val longArm = Path()
  private val dashLeft = Path()
  private val dashRight = Path()
  private val shortMeasure = PathMeasure()
  private val longMeasure = PathMeasure()
  private val dashLeftMeasure = PathMeasure()
  private val dashRightMeasure = PathMeasure()
  private val segment = Path()
  private val rect = RectF()
  private var builtForSize = -1f

  init {
    // ExpoView is a ViewGroup, which skips onDraw unless told otherwise.
    setWillNotDraw(false)
  }

  fun setChecked(value: Boolean) {
    pendingChecked = value
  }

  fun setIndeterminate(value: Boolean) {
    pendingIndeterminate = value
  }

  fun setAnimated(value: Boolean) {
    pendingAnimated = value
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

  fun setCheckColor(value: Int) {
    if (checkColor == value) return
    checkColor = value
    invalidate()
  }

  fun setCutoutColor(value: Int?) {
    if (cutoutColor == value) return
    cutoutColor = value
    invalidate()
  }

  fun setSize(value: Float) {
    val next = dp(value)
    if (size == next) return
    size = next
    invalidate()
  }

  fun setCornerRadius(value: Float?) {
    val next = if (value == null || value < 0f) -1f else dp(value)
    if (cornerRadius == next) return
    cornerRadius = next
    invalidate()
  }

  fun applyProps() {
    val nextFilled = pendingChecked || pendingIndeterminate
    val nextMark = if (pendingIndeterminate) Mark.DASH else Mark.CHECK
    if (hasApplied && nextFilled == filled && (!nextFilled || nextMark == mark)) return

    val animate = hasApplied && pendingAnimated && isAttachedToWindow
    hasApplied = true
    filled = nextFilled

    if (!animate) {
      animator?.cancel()
      animator = null
      if (nextFilled) mark = nextMark
      setProgress(if (nextFilled) 1f else 0f)
      return
    }

    when {
      // Leaving: whatever mark is showing goes back in with the fill.
      !nextFilled -> animateTo(0f, DURATION_MS)
      // The mark is not drawn yet, so it can simply be the new one.
      nextMark == mark || progress <= 0.5f -> {
        mark = nextMark
        animateTo(1f, DURATION_MS)
      }
      // Filled, with the other mark: take it back in, then draw this one.
      else -> animateTo(0.5f, DURATION_MS / 2) {
        mark = nextMark
        animateTo(1f, DURATION_MS / 2)
      }
    }
  }

  /** From wherever the last animation left off: a change mid-animation turns around without a jump. */
  private fun animateTo(target: Float, durationMs: Long, then: (() -> Unit)? = null) {
    animator?.cancel()
    animator = ValueAnimator.ofFloat(progress, target).apply {
      duration = durationMs
      interpolator = EASE_OUT
      addUpdateListener { setProgress(it.animatedValue as Float) }
      if (then != null) {
        addListener(object : AnimatorListenerAdapter() {
          private var cancelled = false
          override fun onAnimationCancel(animation: Animator) {
            cancelled = true
          }
          override fun onAnimationEnd(animation: Animator) {
            if (!cancelled) then()
          }
        })
      }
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
    if (filled) mark = if (pendingIndeterminate) Mark.DASH else Mark.CHECK
    setProgress(if (filled) 1f else 0f)
  }

  // ─── Drawing ───────────────────────────────────────────────────────────────

  private fun buildMarks() {
    if (builtForSize == size) return
    builtForSize = size
    val s = size / ARTWORK
    fun x(v: Float) = v * s
    fun y(v: Float) = v * s

    // The check: two straight arms at 45°, split at their corner so both grow
    // out of it — a short one up to the left and a long one up to the right.
    shortArm.reset()
    shortArm.moveTo(x(CHECK_CORNER_X), y(CHECK_CORNER_Y))
    shortArm.lineTo(x(CHECK_CORNER_X - SHORT_ARM_RUN), y(CHECK_CORNER_Y - SHORT_ARM_RUN))

    longArm.reset()
    longArm.moveTo(x(CHECK_CORNER_X), y(CHECK_CORNER_Y))
    longArm.lineTo(x(CHECK_CORNER_X + LONG_ARM_RUN), y(CHECK_CORNER_Y - LONG_ARM_RUN))

    // The dash, split at its middle so it grows out both ways.
    val middle = ARTWORK / 2f
    dashLeft.reset()
    dashLeft.moveTo(x(middle), y(middle))
    dashLeft.lineTo(x(middle - DASH_HALF), y(middle))
    dashRight.reset()
    dashRight.moveTo(x(middle), y(middle))
    dashRight.lineTo(x(middle + DASH_HALF), y(middle))

    shortMeasure.setPath(shortArm, false)
    longMeasure.setPath(longArm, false)
    dashLeftMeasure.setPath(dashLeft, false)
    dashRightMeasure.setPath(dashRight, false)
  }

  private fun drawShape(canvas: Canvas, cx: Float, cy: Float, half: Float, paint: Paint) {
    if (half <= 0f) return
    rect.set(cx - half, cy - half, cx + half, cy + half)
    val corner = if (cornerRadius < 0f) half else min(cornerRadius, half)
    canvas.drawRoundRect(rect, corner, corner, paint)
  }

  private fun drawTrimmed(canvas: Canvas, measure: PathMeasure, fraction: Float) {
    segment.reset()
    measure.getSegment(0f, measure.length * fraction, segment, true)
    canvas.drawPath(segment, markPaint)
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    buildMarks()

    val cx = width / 2f
    val cy = height / 2f
    val half = size / 2f
    val fillProgress = min(1f, progress / 0.5f)
    val markProgress = max(0f, (progress - 0.5f) / 0.5f)

    val cutout = cutoutColor
    if (cutout != null) {
      drawCutout(canvas, cx, cy, half, cutout)
    } else {
      // The resting ring, under everything.
      ringPaint.color = color
      val ringHalf = half - dp(RING_INSET)
      rect.set(cx - ringHalf, cy - ringHalf, cx + ringHalf, cy + ringHalf)
      val ringCorner = if (cornerRadius < 0f) ringHalf else max(0f, min(cornerRadius - dp(RING_INSET - FILL_INSET), ringHalf))
      canvas.drawRoundRect(rect, ringCorner, ringCorner, ringPaint)
    }

    if (fillProgress <= 0f) return

    // The fill, with a hole that closes as it comes in. A layer, so the hole
    // clears to the ring beneath rather than to black.
    fillPaint.color = checkedColor
    val fillHalf = half - dp(FILL_INSET)
    if (fillProgress < 1f) {
      val save = canvas.saveLayer(cx - half, cy - half, cx + half, cy + half, null)
      drawShape(canvas, cx, cy, fillHalf, fillPaint)
      drawShape(canvas, cx, cy, fillHalf * (1f - fillProgress), eraser)
      canvas.restoreToCount(save)
    } else {
      drawShape(canvas, cx, cy, fillHalf, fillPaint)
    }

    if (markProgress <= 0f) return
    markPaint.color = checkColor
    markPaint.strokeWidth = MARK_WIDTH * size / ARTWORK
    canvas.save()
    canvas.translate(cx - half, cy - half)
    when (mark) {
      Mark.CHECK -> {
        drawTrimmed(canvas, shortMeasure, markProgress)
        drawTrimmed(canvas, longMeasure, markProgress)
      }
      Mark.DASH -> {
        drawTrimmed(canvas, dashLeftMeasure, markProgress)
        drawTrimmed(canvas, dashRightMeasure, markProgress)
      }
    }
    canvas.restore()
  }

  /**
   * The badge's ring: an arc from the bottom, clockwise, three quarters round
   * when checked, its colour fading in with the sweep.
   */
  private fun drawCutout(canvas: Canvas, cx: Float, cy: Float, half: Float, cutout: Int) {
    if (progress <= 0f) return
    val unit = size / ARTWORK
    val radius = half - CUTOUT_INSET * unit
    cutoutPaint.color = cutout
    cutoutPaint.alpha = (Color.alpha(cutout) * progress).toInt()
    cutoutPaint.strokeWidth = CUTOUT_WIDTH * unit
    rect.set(cx - radius, cy - radius, cx + radius, cy + radius)
    canvas.drawArc(rect, CUTOUT_START_DEGREES, CUTOUT_SWEEP_DEGREES * progress, false, cutoutPaint)
  }

  companion object {
    const val DURATION_MS = 200L
    const val DEFAULT_SIZE = 20f
    val DEFAULT_COLOR = Color.rgb(0xB3, 0xB3, 0xB3)
    val DEFAULT_CHECKED_COLOR = Color.rgb(0xF0, 0x71, 0x6A)
    val DEFAULT_CHECK_COLOR = Color.WHITE

    /** The marks are drawn on a 21-unit square, scaled to the box. */
    private const val ARTWORK = 21f
    private const val MARK_WIDTH = 1.9f
    /** The check's corner, a little left of and below the middle. */
    private const val CHECK_CORNER_X = 9f
    private const val CHECK_CORNER_Y = 14.5f
    /** Each arm's run along x (and y): 4 and 9 units long at 45°. */
    private const val SHORT_ARM_RUN = 2.8284271f
    private const val LONG_ARM_RUN = 6.3639610f
    private const val DASH_HALF = 4.6f

    /** The badge ring, in the artwork's units: 3 wide, centred just inside the edge. */
    private const val CUTOUT_WIDTH = 3f
    private const val CUTOUT_INSET = 0.2f
    private const val CUTOUT_START_DEGREES = 90f
    private const val CUTOUT_SWEEP_DEGREES = 270f

    /** The ring: 1.5dp wide, its centre line 1.5dp in from the box's edge. */
    private const val RING_WIDTH = 1.5f
    private const val RING_INSET = 1.5f
    /** The fill stops half a dp short of the edge, just covering the ring. */
    private const val FILL_INSET = 0.5f

    /** Ease-out: cubic-bezier(0, 0, 0.58, 1). */
    private val EASE_OUT = PathInterpolator(0f, 0f, 0.58f, 1f)
  }
}
