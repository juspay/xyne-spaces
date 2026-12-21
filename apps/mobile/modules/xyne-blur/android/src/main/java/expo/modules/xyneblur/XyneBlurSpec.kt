package expo.modules.xyneblur

import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.RenderEffect
import android.graphics.Shader
import android.os.Build
import android.view.animation.PathInterpolator
import androidx.annotation.RequiresApi
import kotlin.math.max

/**
 * The numbers behind Xyne Blur's frosted header and bottom bar. Kept together so
 * the whole look can be tuned in one place.
 */
internal object XyneBlurSpec {
  /** The content is drawn at 1/8 size before it is blurred, then scaled back up. */
  const val DOWNSCALE = 8

  /** Blur radius, in dp of the full-size screen. */
  const val RADIUS_DP = 40f

  /** Colour boost applied before the blur, so colours bleed through the frost. */
  const val SATURATION = 3f

  /**
   * How far past the surface's edges the content is captured. The blur near an
   * edge then mixes in the real content beyond it rather than a clamped edge.
   */
  const val CAPTURE_MARGIN_DP = 48f

  /**
   * The capture area snaps to a 16px grid in window coordinates, so the 8x
   * downscale samples the same pixels from frame to frame instead of shimmering
   * as the surface moves.
   */
  const val GRID_PX = 16

  // Android's blur takes a "radius" and turns it into a Gaussian sigma with this
  // factor (frameworks/base/libs/hwui/utils/Blur.cpp). Converting through sigma
  // makes blurring the shrunk copy match blurring the full-size content.
  private const val BLUR_SIGMA_SCALE = 0.57735f

  private fun radiusToSigma(radius: Float): Float =
    if (radius > 0f) BLUR_SIGMA_SCALE * radius + 0.5f else 0f

  private fun sigmaToRadius(sigma: Float): Float =
    if (sigma > 0.5f) (sigma - 0.5f) / BLUR_SIGMA_SCALE else 0f

  /**
   * Saturation first, then the blur: `createChainEffect(outer, inner)` applies
   * its inner (second) effect first.
   */
  @RequiresApi(Build.VERSION_CODES.S)
  fun createEffect(density: Float): RenderEffect =
    createSaturatedBlur(downscaledRadius(RADIUS_DP * density, DOWNSCALE))

  @RequiresApi(Build.VERSION_CODES.S)
  private fun createSaturatedBlur(radius: Float): RenderEffect {
    val saturation = ColorMatrix().apply { setSaturation(SATURATION) }
    return RenderEffect.createChainEffect(
      RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP),
      RenderEffect.createColorFilterEffect(ColorMatrixColorFilter(saturation)),
    )
  }

  /**
   * Liquid glass, for the bar's floating pieces.
   *
   * Glass is clear, not frosted: what it shows is only lightly softened, and
   * the effect comes from the rim, which bends the content behind it the way a
   * thick rounded pane of glass would.
   */
  object Glass {
    /** The content is captured at 1/4 size — sharper than the frost's 1/8. */
    const val DOWNSCALE = 4

    /** Just enough blur to take the edge off text passing under the glass. */
    const val RADIUS_DP = 6f

    /** Glass only bends what is right behind its rim, so it needs little margin. */
    const val CAPTURE_MARGIN_DP = 16f

    /** Width of the curved rim, before it is capped to a fifth of the shorter side. */
    const val THICKNESS_DP = 11f

    /** Refractive index of the glass: 1.5, about that of window glass. */
    const val REFRACTIVE_INDEX = 1.5f

    /** How far the rim's bend is applied, from 0 (flat pane) to 1. */
    const val REFRACTION_STRENGTH = 0.75f

    @RequiresApi(Build.VERSION_CODES.S)
    fun createEffect(density: Float): RenderEffect =
      createSaturatedBlur(downscaledRadius(RADIUS_DP * density, DOWNSCALE))

    /**
     * The glass pass, run over the capture's pixels: every length here is in
     * those, and `center` is where the surface's middle falls in the capture.
     *
     * The surface is a rounded rect, described by its signed distance field.
     * Inside the rim the pane is flat and passes the content straight through.
     * Across the rim its cross-section is a quarter circle: the surface normal
     * tilts outward until it lies flat at the very edge. A ray looking straight
     * down is refracted through that normal and lands on the content some way
     * inward — further the deeper the glass is at that point — which is what
     * gives the edge its lens. The surface's tint then goes over the top.
     *
     * Past the edge the lens carries on as it is at the edge. The surface's
     * rounded clip hides those pixels, but scaling the glass back up blends
     * each edge pixel with its neighbours, so they have to match it.
     *
     * Wherever the lens points, it reads from inside the shape: on a small or
     * narrow surface the rim would otherwise reach past the far side and pull
     * in what lies beyond it.
     *
     * The shape's maths runs in half precision, which mobile GPUs do faster;
     * at the capture's size its distances stay well within it. Where the
     * content is read from stays in full precision.
     */
    const val SHADER = """
      uniform shader content;
      uniform float2 center;
      uniform float2 halfSize;
      uniform float cornerRadius;
      uniform float thickness;
      uniform float refractiveIndex;
      uniform float strength;
      uniform float4 tint;

      half edgeDistance(half2 p) {
        half2 q = abs(p) - half2(halfSize) + half(cornerRadius);
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - half(cornerRadius);
      }

      half4 main(float2 coord) {
        half2 p = half2(coord - center);
        half edge = edgeDistance(p);
        half d = min(edge, 0.0);
        half rim = half(thickness);
        float2 uv = coord;
        if (d > -rim) {
          half2 outward = half2(edgeDistance(p + half2(1.0, 0.0)) - edge,
                                edgeDistance(p + half2(0.0, 1.0)) - edge);
          half tilt = (rim + d) / rim;
          half3 normal = normalize(half3(outward * tilt, sqrt(1.0 - tilt * tilt)));
          half3 ray = refract(half3(0.0, 0.0, -1.0), normal, half(1.0 / refractiveIndex));
          half depth = sqrt(-d * (2.0 * rim + d));
          uv += float2(ray.xy * (depth + 8.0 * rim) / -ray.z * half(strength));
        }
        uv = clamp(uv, center - halfSize + 0.5, center + halfSize - 0.5);
        half4 below = content.eval(uv);
        return half4(tint) + below * (1.0 - half(tint.a));
      }
    """
  }

  /**
   * The fading header: a light blur under a tint, both fading out towards the
   * surface's bottom edge, so the content seems to soften as it slides under
   * the header rather than meet a hard-edged bar.
   *
   * It is one blur, not a blur that gets stronger: the blurred copy is masked
   * by a gradient, and the tint fades on its own, longer gradient over it.
   */
  object Fade {
    /**
     * The content is captured at 1/4 size. 4 divides the capture's 16px grid,
     * so a resting header samples the same pixels from frame to frame.
     */
    const val DOWNSCALE = 4

    /** Light enough that text under the header still reads as text, only soft. */
    const val RADIUS_DP = 7f

    /** About three sigmas of the blur, so its edge mixes in real content. */
    const val CAPTURE_MARGIN_DP = 24f

    /** The blur fades in over this much, up from the surface's bottom edge. */
    const val BLUR_RANGE_DP = 32f

    /** The tint fades in over this much, up from the surface's bottom edge. */
    const val TINT_RANGE_DP = 56f

    /** Without a blur (before API 31): a stronger tint alone, over this much. */
    const val FALLBACK_RANGE_DP = 48f
    const val FALLBACK_ALPHA = 210f / 255f

    /** Stops along each gradient; enough that the eased ramp shows no bands. */
    private const val STOPS = 8

    private val EASE = PathInterpolator(0.42f, 0f, 0.58f, 1f)

    /** Where each stop sits along a ramp, 0 at its clear end and 1 at its full end. */
    val RAMP_POSITIONS = FloatArray(STOPS) { it / (STOPS - 1f) }

    /** How opaque each stop is: an ease-in-out from clear to full. */
    val RAMP_ALPHAS = FloatArray(STOPS) { EASE.getInterpolation(RAMP_POSITIONS[it]) }

    /** A blur and nothing else: no colour boost, so the content keeps its own colours. */
    @RequiresApi(Build.VERSION_CODES.S)
    fun createEffect(density: Float): RenderEffect {
      val radius = downscaledRadius(RADIUS_DP * density, DOWNSCALE)
      return RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP)
    }
  }

  /** The radius to use on a copy shrunk by [downscale] for a given full-size radius. */
  private fun downscaledRadius(radiusPx: Float, downscale: Int): Float =
    max(1f, sigmaToRadius(radiusToSigma(radiusPx) / downscale))
}
