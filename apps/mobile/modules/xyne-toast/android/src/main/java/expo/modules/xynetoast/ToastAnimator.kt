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
  private val spring: Pair<Float, Float>?,
  private val tweenDurationMs: Long,
  private val curve: Curve,
  private val onUpdate: (Float) -> Unit,
) : Choreographer.FrameCallback {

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
      val (stiffness, dampingRatio) = spring
      val (x, v) = springState(from - target, startVelocity, stiffness, dampingRatio, t)
      value = target + x
      velocity = v
      // AndroidX settles within a fraction of a pixel and nearly still.
      if (abs(x) < 0.75f && abs(v) < 30f) {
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

  companion object {
    fun spring(stiffness: Float, dampingRatio: Float, onUpdate: (Float) -> Unit) =
      ToastAnimator(stiffness to dampingRatio, 0L, Curve.LINEAR, onUpdate)

    fun tween(durationMs: Long, curve: Curve, onUpdate: (Float) -> Unit) =
      ToastAnimator(null, durationMs, curve, onUpdate)

    /** Position and velocity of a unit-mass damped spring [t] seconds after release. */
    private fun springState(x0: Float, v0: Float, stiffness: Float, zeta: Float, t: Float): Pair<Float, Float> {
      val omega = sqrt(stiffness)
      if (zeta < 1f) {
        val omegaD = omega * sqrt(1 - zeta * zeta)
        val decay = exp(-zeta * omega * t)
        val a = x0
        val b = (v0 + zeta * omega * x0) / omegaD
        val c = cos(omegaD * t)
        val s = sin(omegaD * t)
        val x = decay * (a * c + b * s)
        val v = decay * ((b * omegaD - zeta * omega * a) * c - (a * omegaD + zeta * omega * b) * s)
        return x to v
      }
      if (zeta == 1f) {
        val decay = exp(-omega * t)
        val b = v0 + omega * x0
        return decay * (x0 + b * t) to decay * (b - omega * (x0 + b * t))
      }
      val root = sqrt(zeta * zeta - 1)
      val gammaPlus = -omega * (zeta - root)
      val gammaMinus = -omega * (zeta + root)
      val b = (gammaMinus * x0 - v0) / (gammaMinus - gammaPlus)
      val a = x0 - b
      val x = a * exp(gammaMinus * t) + b * exp(gammaPlus * t)
      val v = a * gammaMinus * exp(gammaMinus * t) + b * gammaPlus * exp(gammaPlus * t)
      return x to v
    }
  }
}
