package expo.modules.xynetoast

import android.view.Choreographer
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The motion the toast is built from, driven frame by frame.
 *
 * A spring here is AndroidX `SpringForce`'s model — unit mass, stiffness and
 * damping ratio — solved in closed form, the same code the iOS side runs, so
 * both platforms settle in the same time with the same overshoot. A tween is a
 * fixed duration through one of the platform's interpolators.
 */
class ToastAnimator private constructor(
  private val spring: Spring?,
  private val tweenDurationMs: Long,
  private val curve: Curve,
  private val onUpdate: (Float) -> Unit,
) : Choreographer.FrameCallback {

  /**
   * When a spring counts as settled: within [value] of its target and slower
   * than [velocity] per second. Pixels and scales need their own — half a
   * pixel is nothing, half a scale is the whole pop.
   */
  enum class Precision(val value: Float, val velocity: Float) {
    /** AndroidX's for pixels: three quarters of one, nearly still. */
    PIXELS(0.75f, 30f),
    /** AndroidX's for scale and alpha: a 500th of the range, × 0.75. */
    SCALE(0.0015f, 0.094f),
  }

  private class Spring(val stiffness: Float, val dampingRatio: Float, val precision: Precision)

  enum class Curve {
    LINEAR,
    ACCELERATE,
    ACCELERATE_DECELERATE,
    DECELERATE,
    OVERSHOOT;

    fun value(t: Float): Float = when (this) {
      LINEAR -> t
      ACCELERATE -> t * t
      ACCELERATE_DECELERATE -> (cos((t + 1) * Math.PI) / 2 + 0.5).toFloat()
      DECELERATE -> 1 - (1 - t) * (1 - t)
      OVERSHOOT -> {
        val tension = 1.5f
        val s = t - 1
        s * s * ((tension + 1) * s + tension) + 1
      }
    }
  }

  private var running = false
  private var startNanos = 0L
  private var from = 0f
  var target = 0f
    private set
  private var startVelocity = 0f
  var value = 0f
    private set
  var velocity = 0f
    private set
  private var onEnd: ((Boolean) -> Unit)? = null

  // The spring's state this frame, written by [solveSpring]: no pair per frame.
  private var springX = 0f
  private var springV = 0f

  /** Optional stop condition, checked each frame — the swipe fling uses it. */
  var shouldStop: ((Float) -> Boolean)? = null

  val isRunning: Boolean get() = running

  /**
   * Runs from [from] to [to]. A running animation is replaced and its end
   * callback told it did not finish.
   */
  fun start(from: Float, to: Float, velocity: Float = 0f, onEnd: ((Boolean) -> Unit)? = null) {
    stop(false)
    this.from = from
    this.target = to
    this.startVelocity = velocity
    this.value = from
    this.velocity = velocity
    this.onEnd = onEnd
    startNanos = 0L
    running = true
    onUpdate(from)
    Choreographer.getInstance().postFrameCallback(this)
  }

  /** Moves a running spring's target, keeping its momentum. */
  fun retarget(to: Float) {
    if (!running) return
    val end = onEnd
    onEnd = null
    start(value, to, velocity, end)
  }

  fun cancel() = stop(false)

  private fun stop(finished: Boolean) {
    if (running) {
      Choreographer.getInstance().removeFrameCallback(this)
      running = false
    }
    val end = onEnd
    onEnd = null
    end?.invoke(finished)
  }

  override fun doFrame(frameTimeNanos: Long) {
    if (!running) return
    if (startNanos == 0L) startNanos = frameTimeNanos
    val t = (frameTimeNanos - startNanos) / 1_000_000_000f
    var done = false

    if (spring != null) {
      solveSpring(from - target, startVelocity, spring.stiffness, spring.dampingRatio, t)
      value = target + springX
      velocity = springV
      if (abs(springX) < spring.precision.value && abs(springV) < spring.precision.velocity) {
        value = target
        velocity = 0f
        done = true
      }
    } else {
      val progress = if (tweenDurationMs > 0) minOf(1f, t * 1000f / tweenDurationMs) else 1f
      value = from + (target - from) * curve.value(progress)
      done = progress >= 1f
    }

    onUpdate(value)
    if (shouldStop?.invoke(value) == true) done = true
    if (done) {
      stop(true)
    } else {
      Choreographer.getInstance().postFrameCallback(this)
    }
  }

  /** Position and velocity of a unit-mass damped spring [t] seconds after release, into [springX] and [springV]. */
  private fun solveSpring(x0: Float, v0: Float, stiffness: Float, zeta: Float, t: Float) {
    val omega = sqrt(stiffness)
    if (zeta < 1f) {
      val omegaD = omega * sqrt(1 - zeta * zeta)
      val decay = exp(-zeta * omega * t)
      val a = x0
      val b = (v0 + zeta * omega * x0) / omegaD
      val c = cos(omegaD * t)
      val s = sin(omegaD * t)
      springX = decay * (a * c + b * s)
      springV = decay * ((b * omegaD - zeta * omega * a) * c - (a * omegaD + zeta * omega * b) * s)
      return
    }
    if (zeta == 1f) {
      val decay = exp(-omega * t)
      val b = v0 + omega * x0
      springX = decay * (x0 + b * t)
      springV = decay * (b - omega * (x0 + b * t))
      return
    }
    val root = sqrt(zeta * zeta - 1)
    val gammaPlus = -omega * (zeta - root)
    val gammaMinus = -omega * (zeta + root)
    val b = (gammaMinus * x0 - v0) / (gammaMinus - gammaPlus)
    val a = x0 - b
    springX = a * exp(gammaMinus * t) + b * exp(gammaPlus * t)
    springV = a * gammaMinus * exp(gammaMinus * t) + b * gammaPlus * exp(gammaPlus * t)
  }

  companion object {
    fun spring(
      stiffness: Float,
      dampingRatio: Float,
      precision: Precision = Precision.PIXELS,
      onUpdate: (Float) -> Unit,
    ) = ToastAnimator(Spring(stiffness, dampingRatio, precision), 0L, Curve.LINEAR, onUpdate)

    fun tween(durationMs: Long, curve: Curve, onUpdate: (Float) -> Unit) =
      ToastAnimator(null, durationMs, curve, onUpdate)
  }
}
