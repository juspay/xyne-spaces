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
 * [FadeEdge.BOTTOM] turns the surface into a fading header (see
 * [XyneBlurSpec.Fade]): a lighter blur that fades out towards the bottom edge,
 * under a tint that fades out on a longer ramp of its own. Only the band the
 * blur fades over is drawn through an offscreen layer; above it the blur is
 * drawn as it is. Before API 31 the tint alone fades. A fading surface is
 * never glass.
 *
 * [Material.GLASS] swaps the frost for liquid glass (see [XyneBlurSpec.Glass]):
 * a sharper capture, refracted through the surface's rounded rim by a shader
 * that runs at the capture's size, with the tint applied in the same pass. It needs API 33 for runtime shaders;
 * below that the surface stays frosted.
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

  enum class FadeEdge { NONE, BOTTOM }

  /** The edge the surface fades out towards, or [FadeEdge.NONE] for a solid surface. */
  var fadeEdge: FadeEdge = FadeEdge.NONE
    set(value) {
      if (field == value) return
      field = value
      capture?.release()
      glass?.release()
      glass = createGlass()
      capture = createCapture()
      fadeShapeHeight = -1
      invalidate()
    }

  private val density = resources.displayMetrics.density

  /** Keeps what is under it only as far as its gradient is opaque. */
  private val fadeMaskPaint = Paint().apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN) }

  /** The fading tint: the tint colour on a gradient of its own. */
  private val fadeTintPaint = Paint()

  /** What the fade gradients were last built for; they depend on all three. */
  private var fadeShapeHeight = -1
  private var fadeShapeTint = 0
  private var fadeShapeFallback = false

  /** Set when glass was asked for and the device can draw it; frost otherwise. */
  private var glass: Glass? = createGlass()
  private var capture: Capture? = createCapture()

  private fun createCapture(): Capture? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null
    return if (fadeEdge != FadeEdge.NONE) {
      Capture(XyneBlurSpec.Fade.DOWNSCALE, XyneBlurSpec.Fade.createEffect(density), XyneBlurSpec.Fade.CAPTURE_MARGIN_DP)
    } else if (glass != null) {
      Capture(XyneBlurSpec.Glass.DOWNSCALE, XyneBlurSpec.Glass.createEffect(density), XyneBlurSpec.Glass.CAPTURE_MARGIN_DP)
    } else {
      Capture(XyneBlurSpec.DOWNSCALE, XyneBlurSpec.createEffect(density), XyneBlurSpec.CAPTURE_MARGIN_DP)
    }
  }

  private fun createGlass(): Glass? {
    if (material != Material.GLASS || fadeEdge != FadeEdge.NONE) return null
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return null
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
    // A fading surface shows the content through its band however opaque its tint.
    val showsContent = fadeEdge != FadeEdge.NONE || !isTintOpaque()
    if (isShown && showsContent && capture?.update(this) == true) invalidate()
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
    super.onDetachedFromWindow()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    // Everything stays inside the surface. A parent that does not clip its
    // children would otherwise let `drawColor` cover the whole screen.
    val saved = canvas.save()
    canvas.clipRect(0, 0, width, height)

    val tint = tint()

    if (fadeEdge != FadeEdge.NONE) {
      drawFade(canvas, tint)
      canvas.restoreToCount(saved)
      return
    }

    val capture = capture
    val glass = glass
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

    canvas.restoreToCount(saved)
  }

  /**
   * The fading header, bottom edge clear.
   *
   * The blur is at full strength down to [XyneBlurSpec.Fade.BLUR_RANGE_DP]
   * above the bottom edge and fades out below that. That band alone is drawn
   * into an offscreen layer, which the mask cuts into; the rest is drawn
   * straight. The tint then goes over the whole surface on its own gradient.
   */
  private fun drawFade(canvas: Canvas, tint: Int) {
    val w = width.toFloat()
    val h = height.toFloat()
    val capture = capture
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || capture == null || !canvas.isHardwareAccelerated) {
      // Nothing to blur with: the tint alone, stronger, keeps the header readable.
      applyFadeShape(tint, fallback = true)
      canvas.drawRect(0f, 0f, w, h, fadeTintPaint)
      return
    }

    if (!capture.hasContent()) capture.update(this)
    applyFadeShape(tint, fallback = false)

    val bandTop = (h - XyneBlurSpec.Fade.BLUR_RANGE_DP * density).coerceAtLeast(0f)
    if (bandTop > 0f) {
      canvas.save()
      canvas.clipRect(0f, 0f, w, bandTop)
      drawBlurred(canvas, capture)
      canvas.restore()
    }
    canvas.saveLayer(0f, bandTop, w, h, null)
    drawBlurred(canvas, capture)
    canvas.drawRect(0f, bandTop, w, h, fadeMaskPaint)
    canvas.restore()

    if (Color.alpha(tint) != 0) canvas.drawRect(0f, 0f, w, h, fadeTintPaint)
    // A target that had not drawn yet has nothing to show; look again next frame.
    if (capture.waitingForTarget) postInvalidateOnAnimation()
  }

  /** The blurred content on the screen's background, where it sits on screen. */
  @RequiresApi(Build.VERSION_CODES.S)
  private fun drawBlurred(canvas: Canvas, capture: Capture) {
    canvas.drawColor(baseColor)
    canvas.translate(capture.originX.toFloat(), capture.originY.toFloat())
    canvas.drawRenderNode(capture.node)
    canvas.translate(-capture.originX.toFloat(), -capture.originY.toFloat())
  }

  /**
   * Builds the mask and tint gradients for the current height and tint. They
   * run up from the bottom edge, so they change only when one of those does.
   */
  private fun applyFadeShape(tint: Int, fallback: Boolean) {
    if (height == fadeShapeHeight && tint == fadeShapeTint && fallback == fadeShapeFallback) return
    fadeShapeHeight = height
    fadeShapeTint = tint
    fadeShapeFallback = fallback

    val bottom = height.toFloat()
    val spec = XyneBlurSpec.Fade
    fadeMaskPaint.shader = rampGradient(bottom, spec.BLUR_RANGE_DP * density, Color.BLACK, 1f)
    fadeTintPaint.shader =
      if (fallback) {
        rampGradient(bottom, spec.FALLBACK_RANGE_DP * density, tintColor, Color.alpha(tintColor) / 255f * spec.FALLBACK_ALPHA)
      } else {
        rampGradient(bottom, spec.TINT_RANGE_DP * density, tint, Color.alpha(tint) / 255f)
      }
  }

  /** [color] at [alpha], clear at [bottom] and reaching full [range] above it, eased. */
  private fun rampGradient(bottom: Float, range: Float, color: Int, alpha: Float): LinearGradient {
    val alphas = XyneBlurSpec.Fade.RAMP_ALPHAS
    val colors = IntArray(alphas.size) {
      Color.argb((alphas[it] * alpha * 255f).roundToInt().coerceIn(0, 255), Color.red(color), Color.green(color), Color.blue(color))
    }
    return LinearGradient(0f, bottom, 0f, bottom - range, colors, XyneBlurSpec.Fade.RAMP_POSITIONS, Shader.TileMode.CLAMP)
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
     * surface is skipped — it would draw itself — and so is one drawn in front
     * of it: glass shows what is behind it, never what lies over it (a title
     * over a header's frost would otherwise blur into a halo under itself).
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
        if (isDrawnAbove(target, surface)) return@forEach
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

    fun isAncestor(candidate: View, view: View): Boolean {
      var parent = view.parent
      while (parent is View) {
        if (parent === candidate) return true
        parent = parent.parent
      }
      return false
    }

    /**
     * Whether [view] is drawn after [other], so over it. Where their ancestors
     * meet, the child holding each is compared: by elevation, then by its place
     * among its siblings, which under Fabric is the drawing order (z-index is
     * settled before the views are mounted).
     */
    fun isDrawnAbove(view: View, other: View): Boolean {
      val viewChain = chainOf(view)
      val otherChain = chainOf(other)
      // From the root down, the first place the two chains part.
      var depth = 0
      while (depth < viewChain.size && depth < otherChain.size && viewChain[depth] === otherChain[depth]) depth++
      if (depth == 0 || depth >= viewChain.size || depth >= otherChain.size) return false
      val parent = viewChain[depth - 1] as? android.view.ViewGroup ?: return false
      val viewSide = viewChain[depth]
      val otherSide = otherChain[depth]
      if (viewSide.z != otherSide.z) return viewSide.z > otherSide.z
      return parent.indexOfChild(viewSide) > parent.indexOfChild(otherSide)
    }

    /** [view] and its ancestors, root first. */
    private fun chainOf(view: View): List<View> {
      val chain = ArrayList<View>()
      var current: View? = view
      while (current != null) {
        chain.add(current)
        current = current.parent as? View
      }
      chain.reverse()
      return chain
    }

    fun floorTo(value: Int, step: Int): Int = Math.floorDiv(value, step) * step

    fun ceilTo(value: Int, step: Int): Int = -Math.floorDiv(-value, step) * step

    fun ceilDiv(value: Int, divisor: Int): Int = (value + divisor - 1) / divisor

    fun mix(hash: Long, value: Int): Long = hash * 31 + value

    fun positionKey(x: Int, y: Int): Long = (x.toLong() shl 32) or (y.toLong() and 0xffffffffL)
  }
}
