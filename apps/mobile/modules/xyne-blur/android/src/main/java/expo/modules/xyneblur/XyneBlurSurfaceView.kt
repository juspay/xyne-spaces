package expo.modules.xyneblur

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import android.util.Log
import android.util.LongSparseArray
import android.view.View
import android.view.ViewTreeObserver
import androidx.annotation.RequiresApi
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * A frosted surface — the header's or the bottom bar's background.
 *
 * Three layers, back to front:
 *
 *  1. The content behind it — every `XyneBlurTargetView` it overlaps — on the
 *     screen's background colour, shrunk to 1/8, colour-boosted 3x, blurred,
 *     and scaled back up.
 *  2. A tint: the surface's own colour at [tintAlpha], so text on it
 *     stays readable and the content only shows through as colour and shape.
 *  3. Nothing else. Children, if any, draw on top as usual.
 *
 * The blurred layer is a `RenderNode` that points at the targets' nodes. When a
 * list scrolls, its node changes and the renderer redraws this one on its own;
 * this view only does work when something *moves* — the surface, or a target
 * (a screen sliding in). That check runs before each frame and costs a handful
 * of position reads.
 *
 * Before API 31 there is no `RenderEffect`, and the surface is the solid
 * background colour under the tint.
 *
 * [fadeHeight] fades the whole surface in from its top edge, so the blur
 * seems to build up towards the bottom (see [XyneBlurSpec.Fade]). From API 33
 * the frost fades in the same shader pass that lays its tint, at the capture's
 * size; below that, and for glass, the surface is drawn into a layer of its
 * own and masked there.
 *
 * [Material.GLASS] swaps the frost for liquid glass (see [XyneBlurSpec.Glass]):
 * a sharper capture, refracted through the surface's rounded rim by a shader
 * that runs at the capture's size, with the tint applied in the same pass. It
 * needs API 33 for runtime shaders; below that the surface stays frosted.
 */
class XyneBlurSurfaceView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  /** The screen's background, drawn under the content and wherever there is none. */
  var baseColor: Int = Color.TRANSPARENT
    set(value) {
      if (field == value) return
      field = value
      capture?.forceRecord()
      invalidate()
    }

  /** The surface's own colour, laid over the blur at [tintAlpha]. */
  var tintColor: Int = Color.TRANSPARENT
    set(value) {
      if (field == value) return
      field = value
      invalidate()
    }

  var tintAlpha: Float = 0f
    set(value) {
      if (field == value) return
      field = value
      invalidate()
    }

  enum class Material { FROST, GLASS }

  var material: Material = Material.FROST
    set(value) {
      if (field == value) return
      field = value
      capture?.release()
      glass?.release()
      glass = createGlass()
      capture = createCapture()
      invalidate()
    }

  /** The corner radius of the shape the surface is clipped to, in px. Glass bends light along it. */
  var cornerRadius: Float = 0f
    set(value) {
      if (field == value) return
      field = value
      if (glass != null) invalidate()
    }

  /**
   * How far below the top edge the surface reaches full strength, in px; 0 for
   * no fade. Above that it is masked by the fade gradient.
   */
  var fadeHeight: Float = 0f
    set(value) {
      if (field == value) return
      field = value
      fadePaint.shader =
        if (value > 0f) {
          LinearGradient(0f, 0f, 0f, value, FADE_COLORS, null, Shader.TileMode.CLAMP)
        } else {
          null
        }
      invalidate()
    }

  /** Keeps what is under it only as far as the gradient is opaque. */
  private val fadePaint =
    Paint(Paint.ANTI_ALIAS_FLAG).apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN) }

  /** The one-pass fade, made the first time the frost fades on API 33. */
  private var fade: Fade? = null
  private var fadeUnavailable = false

  private fun fadePass(): Fade? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || fadeUnavailable) return null
    fade?.let { return it }
    return try {
      Fade().also { fade = it }
    } catch (error: IllegalArgumentException) {
      // As with the glass: a driver that rejects the shader gets the layer mask instead.
      Log.w(TAG, "Fade shader unavailable; masking a layer instead", error)
      fadeUnavailable = true
      null
    }
  }

  private val density = resources.displayMetrics.density

  /** Set when glass was asked for and the device can draw it; frost otherwise. */
  private var glass: Glass? = createGlass()
  private var capture: Capture? = createCapture()

  private fun createCapture(): Capture? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null
    return if (glass != null) {
      Capture(XyneBlurSpec.Glass.DOWNSCALE, XyneBlurSpec.Glass.createEffect(density), XyneBlurSpec.Glass.CAPTURE_MARGIN_DP)
    } else {
      Capture(XyneBlurSpec.DOWNSCALE, XyneBlurSpec.createEffect(density), XyneBlurSpec.CAPTURE_MARGIN_DP)
    }
  }

  private fun createGlass(): Glass? {
    if (material != Material.GLASS || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return null
    return try {
      Glass()
    } catch (error: IllegalArgumentException) {
      // The shader is compiled on the device. Should a GPU driver reject it,
      // the surface stays frosted rather than taking the screen down.
      Log.w(TAG, "Liquid glass shader unavailable; using the frost", error)
      null
    }
  }

  private val preDrawListener = ViewTreeObserver.OnPreDrawListener {
    // Invalidating here does not cost an extra frame: the frame this runs in
    // has not drawn yet, so the redraw joins it.
    if (isShown && !isTintOpaque() && capture?.update(this) == true) invalidate()
    true
  }

  init {
    setWillNotDraw(false)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnPreDrawListener(preDrawListener)
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(preDrawListener)
    capture?.release()
    glass?.release()
    fade?.release()
    super.onDetachedFromWindow()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    // Everything stays inside the surface. A parent that does not clip its
    // children would otherwise let `drawColor` cover the whole screen.
    val saved = canvas.save()
    canvas.clipRect(0, 0, width, height)
    val tint = tint()
    val capture = capture
    val glass = glass

    // The frost on API 33 fades in its own shader pass: no layer, no mask.
    if (
      fadeHeight > 0f &&
      glass == null &&
      Color.alpha(tint) != 255 &&
      capture != null &&
      canvas.isHardwareAccelerated
    ) {
      val fade = fadePass()
      if (fade != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        if (!capture.hasContent()) capture.update(this)
        fade.draw(canvas, capture, tint)
        if (capture.waitingForTarget) postInvalidateOnAnimation()
        canvas.restoreToCount(saved)
        return
      }
    }

    // Otherwise the surface goes into a layer of its own, so the mask drawn
    // over it at the end cuts into the surface and nothing beneath.
    val fading = fadePaint.shader != null
    if (fading) canvas.saveLayer(0f, 0f, width.toFloat(), height.toFloat(), null)

    if (Color.alpha(tint) == 255) {
      // Nothing shows through an opaque tint: no capture, no blur, no glass.
      canvas.drawColor(tint)
    } else if (capture != null && canvas.isHardwareAccelerated) {
      if (!capture.hasContent()) capture.update(this)
      canvas.drawColor(baseColor)
      if (glass != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        // The glass pass lays the tint itself, under its own highlights.
        glass.draw(canvas, capture, width, height, tint)
      } else {
        canvas.translate(capture.originX.toFloat(), capture.originY.toFloat())
        canvas.drawRenderNode(capture.node)
        canvas.translate(-capture.originX.toFloat(), -capture.originY.toFloat())
        if (Color.alpha(tint) != 0) canvas.drawColor(tint)
      }
      // A target that had not drawn yet has nothing to show; look again next frame.
      if (capture.waitingForTarget) postInvalidateOnAnimation()
    } else {
      canvas.drawColor(baseColor)
      if (Color.alpha(tint) != 0) canvas.drawColor(tint)
    }

    if (fading) canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), fadePaint)
    canvas.restoreToCount(saved)
  }

  /** [tintColor] at [tintAlpha]: what is laid over the blur. */
  private fun tint(): Int = Color.argb(
    (Color.alpha(tintColor) * tintAlpha).roundToInt().coerceIn(0, 255),
    Color.red(tintColor),
    Color.green(tintColor),
    Color.blue(tintColor),
  )

  private fun isTintOpaque(): Boolean = Color.alpha(tint()) == 255

  /**
   * The liquid glass layer: the capture at its own, downscaled size, with the
   * glass shader as the node's effect, scaled up over the surface.
   *
   * The shader runs on the capture's pixels, not the screen's: at the glass's
   * 1/4, a sixteenth of them. Its lengths go in as capture pixels to match.
   *
   * The node only holds a pointer to the capture, so content scrolling under
   * the glass updates it without this view redrawing. The shape's inputs are
   * pushed only when one of them changes: a resize, a radius step of the menu
   * morph, a theme switch.
   */
  @RequiresApi(Build.VERSION_CODES.TIRAMISU)
  private inner class Glass {
    private val node = RenderNode("XyneGlassSurface").apply {
      setPivotX(0f)
      setPivotY(0f)
    }
    private val shader = RuntimeShader(XyneBlurSpec.Glass.SHADER)
    private val thicknessPx = XyneBlurSpec.Glass.THICKNESS_DP * density

    private var appliedWidth = -1
    private var appliedHeight = -1
    private var appliedRadius = -1f
    private var appliedTint = 0
    private var appliedDownscale = 0

    /**
     * An effect keeps the uniforms it was built with, so each position of the
     * shape within the capture needs its own. The capture snaps to a grid, so
     * there are only a few of those; each is built once per shape and kept
     * here, by [positionKey], rather than rebuilt as the surface moves.
     */
    private val effects = LongSparseArray<RenderEffect>()
    private var effect: RenderEffect? = null

    fun draw(canvas: Canvas, capture: Capture, width: Int, height: Int, tint: Int) {
      val downscale = capture.downscale
      node.setPosition(0, 0, capture.smallWidth, capture.smallHeight)
      node.setScaleX(downscale.toFloat())
      node.setScaleY(downscale.toFloat())
      val recording = node.beginRecording(capture.smallWidth, capture.smallHeight)
      try {
        // The capture draws itself scaled up; undo that to read its pixels 1:1.
        recording.scale(1f / downscale, 1f / downscale)
        recording.drawRenderNode(capture.node)
      } finally {
        node.endRecording()
      }
      applyShape(width, height, tint, downscale)
      applyPosition(capture.originX, capture.originY, width, height, downscale)

      canvas.translate(capture.originX.toFloat(), capture.originY.toFloat())
      canvas.drawRenderNode(node)
      canvas.translate(-capture.originX.toFloat(), -capture.originY.toFloat())
    }

    fun release() {
      node.discardDisplayList()
    }

    private fun applyShape(width: Int, height: Int, tint: Int, downscale: Int) {
      val shortSide = min(width, height).toFloat()
      val radius = cornerRadius.coerceIn(0f, shortSide / 2f)
      if (
        width == appliedWidth &&
        height == appliedHeight &&
        abs(radius - appliedRadius) < 0.1f &&
        tint == appliedTint &&
        downscale == appliedDownscale
      ) {
        return
      }
      appliedWidth = width
      appliedHeight = height
      appliedRadius = radius
      appliedTint = tint
      appliedDownscale = downscale

      // A narrow surface keeps a flat middle: the rim takes at most a fifth of it.
      val thickness = thicknessPx.coerceAtMost(shortSide / 5f).coerceAtLeast(1f)
      val alpha = Color.alpha(tint) / 255f
      val scale = 1f / downscale

      shader.setFloatUniform("halfSize", width / 2f * scale, height / 2f * scale)
      shader.setFloatUniform("cornerRadius", radius * scale)
      shader.setFloatUniform("thickness", thickness * scale)
      shader.setFloatUniform("refractiveIndex", XyneBlurSpec.Glass.REFRACTIVE_INDEX)
      shader.setFloatUniform("strength", XyneBlurSpec.Glass.REFRACTION_STRENGTH)
      // Premultiplied, as the shader composites it over the content directly.
      shader.setFloatUniform(
        "tint",
        Color.red(tint) / 255f * alpha,
        Color.green(tint) / 255f * alpha,
        Color.blue(tint) / 255f * alpha,
        alpha,
      )
      // Every effect built so far has the old shape.
      effects.clear()
    }

    /** Points the shader at where the surface sits in the capture: its centre, in capture pixels. */
    private fun applyPosition(originX: Int, originY: Int, width: Int, height: Int, downscale: Int) {
      val key = positionKey(originX, originY)
      var next = effects.get(key)
      if (next == null) {
        shader.setFloatUniform(
          "center",
          (width / 2f - originX) / downscale,
          (height / 2f - originY) / downscale,
        )
        next = RenderEffect.createRuntimeShaderEffect(shader, "content")
        effects.put(key, next)
      }
      if (next !== effect) {
        effect = next
        node.setRenderEffect(next)
      }
    }
  }

  /**
   * The fade in one pass: the capture at its own, downscaled size, with the
   * fade shader as the node's effect, scaled up over the surface.
   *
   * The shader lays the tint over the blurred content and multiplies the
   * result by the fade, so the surface comes out already faded: there is no
   * layer the size of the surface to draw into and then mask, and no full-size
   * pass. Like the glass, it keeps one effect per position in the capture.
   */
  @RequiresApi(Build.VERSION_CODES.TIRAMISU)
  private inner class Fade {
    private val node = RenderNode("XyneFadeSurface").apply {
      setPivotX(0f)
      setPivotY(0f)
    }
    private val shader = RuntimeShader(XyneBlurSpec.Fade.SHADER).apply {
      val alphas = XyneBlurSpec.Fade.ALPHAS
      setFloatUniform("ramp", alphas[0] / 255f, alphas[1] / 255f, alphas[2] / 255f, alphas[3] / 255f)
      setFloatUniform("rampEnd", alphas[4] / 255f)
    }

    private var appliedFadeHeight = -1f
    private var appliedTint = 0
    private var appliedDownscale = 0

    private val effects = LongSparseArray<RenderEffect>()
    private var effect: RenderEffect? = null

    fun draw(canvas: Canvas, capture: Capture, tint: Int) {
      val downscale = capture.downscale
      node.setPosition(0, 0, capture.smallWidth, capture.smallHeight)
      node.setScaleX(downscale.toFloat())
      node.setScaleY(downscale.toFloat())
      val recording = node.beginRecording(capture.smallWidth, capture.smallHeight)
      try {
        // The capture draws itself scaled up; undo that to read its pixels 1:1.
        recording.scale(1f / downscale, 1f / downscale)
        recording.drawRenderNode(capture.node)
      } finally {
        node.endRecording()
      }
      applyLook(tint, downscale)
      applyPosition(capture.originY, downscale)

      canvas.translate(capture.originX.toFloat(), capture.originY.toFloat())
      canvas.drawRenderNode(node)
      canvas.translate(-capture.originX.toFloat(), -capture.originY.toFloat())
    }

    fun release() {
      node.discardDisplayList()
    }

    private fun applyLook(tint: Int, downscale: Int) {
      if (fadeHeight == appliedFadeHeight && tint == appliedTint && downscale == appliedDownscale) return
      appliedFadeHeight = fadeHeight
      appliedTint = tint
      appliedDownscale = downscale

      val alpha = Color.alpha(tint) / 255f
      shader.setFloatUniform("fadeLength", fadeHeight / downscale)
      // Premultiplied, as the shader composites it over the content directly.
      shader.setFloatUniform(
        "tint",
        Color.red(tint) / 255f * alpha,
        Color.green(tint) / 255f * alpha,
        Color.blue(tint) / 255f * alpha,
        alpha,
      )
      // Every effect built so far has the old look.
      effects.clear()
    }

    /** Points the shader at where the surface's top edge falls in the capture. */
    private fun applyPosition(originY: Int, downscale: Int) {
      val key = originY.toLong()
      var next = effects.get(key)
      if (next == null) {
        shader.setFloatUniform("fadeTop", -originY.toFloat() / downscale)
        next = RenderEffect.createRuntimeShaderEffect(shader, "content")
        effects.put(key, next)
      }
      if (next !== effect) {
        effect = next
        node.setRenderEffect(next)
      }
    }
  }

  /**
   * The blurred copy of what is behind the surface.
   *
   * Recorded at 1/[downscale] size: the targets are drawn into a node that
   * much smaller than the capture area, the node blurs and saturates itself,
   * and it is drawn back scaled up. For the frost's 1/8 the blur runs on 1/64
   * of the pixels.
   */
  @RequiresApi(Build.VERSION_CODES.S)
  private inner class Capture(
    val downscale: Int,
    private val effect: RenderEffect,
    marginDp: Float,
  ) {
    val node = RenderNode("XyneBlurSurface")

    /**
     * Where the node's top-left corner is drawn, relative to the surface: the
     * capture area's corner, raised by the scroll shift (see [update]).
     */
    var originX = 0
      private set
    var originY = 0
      private set

    /** The node's own size: the capture area over [downscale]. */
    var smallWidth = 0
      private set
    var smallHeight = 0
      private set
    var waitingForTarget = false
      private set

    private val margin = (marginDp * density).roundToInt()
    private val surfaceLocation = IntArray(2)
    private val targetLocation = IntArray(2)
    private var recordedKey = 0L
    private var recorded = false

    init {
      node.setPivotX(0f)
      node.setPivotY(0f)
      node.setScaleX(downscale.toFloat())
      node.setScaleY(downscale.toFloat())
      node.setRenderEffect(effect)
    }

    fun hasContent(): Boolean = recorded && node.hasDisplayList()

    fun forceRecord() {
      recorded = false
    }

    fun release() {
      node.discardDisplayList()
      recorded = false
    }

    /**
     * Re-records the node if the surface or anything behind it moved. Returns
     * whether it did, so the caller can redraw at the new origin.
     *
     * Scrolling inside a target is not a move: the node already points at the
     * target's content, which updates by itself. Only the scroll's remainder
     * over [downscale] is. The capture keeps one in every [downscale] pixels,
     * and a list scrolls a pixel at a time: left alone, the same text lands on
     * different kept pixels from one frame to the next, and the blur shimmers
     * as it scrolls. So the content is recorded that remainder lower, which
     * puts it on the same pixels every frame, and the node is drawn that much
     * higher, which puts it back where it is on screen.
     */
    fun update(surface: View): Boolean {
      val width = surface.width
      val height = surface.height
      if (width == 0 || height == 0 || !surface.isAttachedToWindow) return false

      surface.getLocationInWindow(surfaceLocation)
      val grid = XyneBlurSpec.GRID_PX
      val left = floorTo(surfaceLocation[0] - margin, grid)
      val top = floorTo(surfaceLocation[1] - margin, grid)
      val right = ceilTo(surfaceLocation[0] + width + margin, grid)
      val bottom = ceilTo(surfaceLocation[1] + height + margin, grid)
      val smallWidth = ceilDiv(right - left, downscale)
      val smallHeight = ceilDiv(bottom - top, downscale)

      // The first target behind sets the shift; the others are moved by the same
      // amount and moved back, which leaves them where they were.
      var shift = -1

      // What would be recorded, reduced to one number. Equal means nothing moved.
      var key = mix(mix(mix(mix(17L, left), top), smallWidth), smallHeight)
      var waiting = false
      forEachTargetBehind(surface, left, top, right, bottom) { target, x, y ->
        if (shift < 0) shift = Math.floorMod(target.contentScrollY, downscale)
        if (target.renderNode?.hasDisplayList() != true) {
          waiting = true
        } else {
          key = mix(mix(mix(mix(mix(key, System.identityHashCode(target)), x), y), target.width), target.height)
        }
      }
      waitingForTarget = waiting
      if (shift < 0) shift = 0
      key = mix(key, shift)

      originX = left - surfaceLocation[0]
      originY = top - surfaceLocation[1] - shift

      if (recorded && key == recordedKey && node.hasDisplayList()) return false
      recordedKey = key
      recorded = true

      this.smallWidth = smallWidth
      this.smallHeight = smallHeight
      node.setPosition(0, 0, smallWidth, smallHeight)
      val canvas = node.beginRecording(smallWidth, smallHeight)
      try {
        // The screen's own background goes in first, so the blur has something to mix with beyond the content's edges.
        canvas.drawColor(baseColor)
        canvas.scale(1f / downscale, 1f / downscale)
        forEachTargetBehind(surface, left, top, right, bottom) { target, x, y ->
          val targetNode = target.renderNode
          if (targetNode != null && targetNode.hasDisplayList()) {
            canvas.save()
            canvas.translate(x.toFloat(), (y + shift).toFloat())
            canvas.drawRenderNode(targetNode)
            canvas.restore()
          }
        }
      } finally {
        node.endRecording()
      }

      // API 31 does not re-render a node with an effect when only its content
      // changes; setting the effect again forces it (as Dimezis' BlurView does).
      if (Build.VERSION.SDK_INT == Build.VERSION_CODES.S) node.setRenderEffect(effect)
      return true
    }

    /**
     * Every on-screen target that overlaps the capture area, with its position
     * relative to that area's top-left corner. A target that contains the
     * surface is skipped — it would draw itself.
     */
    private inline fun forEachTargetBehind(
      surface: View,
      left: Int,
      top: Int,
      right: Int,
      bottom: Int,
      block: (XyneBlurTargetView, Int, Int) -> Unit,
    ) {
      BlurTargets.forEach { target ->
        if (!target.isAttachedToWindow || target.windowToken != surface.windowToken) return@forEach
        if (!target.isShown || target.width == 0 || target.height == 0) return@forEach
        if (isAncestor(target, surface)) return@forEach
        target.getLocationInWindow(targetLocation)
        val targetLeft = targetLocation[0]
        val targetTop = targetLocation[1]
        if (targetLeft >= right || targetLeft + target.width <= left) return@forEach
        if (targetTop >= bottom || targetTop + target.height <= top) return@forEach
        block(target, targetLeft - left, targetTop - top)
      }
    }
  }

  private companion object {
    const val TAG = "XyneBlur"

    val FADE_COLORS = XyneBlurSpec.Fade.ALPHAS.map { Color.argb(it, 0, 0, 0) }.toIntArray()

    fun isAncestor(candidate: View, view: View): Boolean {
      var parent = view.parent
      while (parent is View) {
        if (parent === candidate) return true
        parent = parent.parent
      }
      return false
    }

    fun floorTo(value: Int, step: Int): Int = Math.floorDiv(value, step) * step

    fun ceilTo(value: Int, step: Int): Int = -Math.floorDiv(-value, step) * step

    fun ceilDiv(value: Int, divisor: Int): Int = (value + divisor - 1) / divisor

    fun mix(hash: Long, value: Int): Long = hash * 31 + value

    fun positionKey(x: Int, y: Int): Long = (x.toLong() shl 32) or (y.toLong() and 0xffffffffL)
  }
}
