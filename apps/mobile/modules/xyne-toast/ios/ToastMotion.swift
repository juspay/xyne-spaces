import QuartzCore
import UIKit

/**
 * The motion the toast is built from, driven frame by frame so iOS moves with
 * exactly the physics the Android side uses.
 *
 * `ToastSpring` is a damped spring solved in closed form — the same model as
 * AndroidX's `SpringForce`, stiffness and damping ratio included, with unit
 * mass — so a toast settles in the same time and with the same overshoot on
 * both platforms. `ToastTween` runs a fixed duration through one of Android's
 * interpolators.
 */
final class ToastAnimator {
  enum Curve {
    case linear
    case accelerate
    case accelerateDecelerate
    case decelerate
    /** Android's `OvershootInterpolator` with this tension. */
    case overshoot(CGFloat)

    func value(_ t: CGFloat) -> CGFloat {
      switch self {
      case .linear:
        return t
      case .accelerate:
        return t * t
      case .accelerateDecelerate:
        return (cos((t + 1) * .pi) / 2) + 0.5
      case .decelerate:
        return 1 - (1 - t) * (1 - t)
      case let .overshoot(tension):
        let s = t - 1
        return s * s * ((tension + 1) * s + tension) + 1
      }
    }
  }

  private enum Kind {
    case spring(stiffness: CGFloat, dampingRatio: CGFloat)
    case tween(duration: CFTimeInterval, curve: Curve)
  }

  private let kind: Kind
  private let onUpdate: (CGFloat) -> Void
  private var onEnd: ((Bool) -> Void)?

  private var link: CADisplayLink?
  private var startTime: CFTimeInterval = 0
  private var from: CGFloat = 0
  private(set) var target: CGFloat = 0
  private var startVelocity: CGFloat = 0
  private(set) var value: CGFloat = 0
  private(set) var velocity: CGFloat = 0
  /** Optional stop condition checked every frame, as the swipe fling uses. */
  var shouldStop: ((CGFloat) -> Bool)?

  var isRunning: Bool { link != nil }

  private init(kind: Kind, onUpdate: @escaping (CGFloat) -> Void) {
    self.kind = kind
    self.onUpdate = onUpdate
  }

  static func spring(
    stiffness: CGFloat,
    dampingRatio: CGFloat,
    onUpdate: @escaping (CGFloat) -> Void
  ) -> ToastAnimator {
    ToastAnimator(kind: .spring(stiffness: stiffness, dampingRatio: dampingRatio), onUpdate: onUpdate)
  }

  static func tween(
    duration: CFTimeInterval,
    curve: Curve,
    onUpdate: @escaping (CGFloat) -> Void
  ) -> ToastAnimator {
    ToastAnimator(kind: .tween(duration: duration, curve: curve), onUpdate: onUpdate)
  }

  /**
   * Runs from `from` to `to`. A running animation is replaced, and its
   * completion called with `false`. For a spring, starting again from the
   * current value and velocity is how the target is moved mid-flight.
   */
  func start(from: CGFloat, to: CGFloat, velocity: CGFloat = 0, completion: ((Bool) -> Void)? = nil) {
    stop(finished: false)
    self.from = from
    self.target = to
    self.startVelocity = velocity
    self.value = from
    self.velocity = velocity
    self.onEnd = completion
    startTime = CACurrentMediaTime()

    let link = CADisplayLink(target: ToastLinkTarget(self), selector: #selector(ToastLinkTarget.tick))
    link.add(to: .main, forMode: .common)
    self.link = link
    onUpdate(from)
  }

  /** Moves a running spring's target, keeping its momentum. */
  func retarget(_ to: CGFloat) {
    guard isRunning else { return }
    let completion = onEnd
    onEnd = nil
    start(from: value, to: to, velocity: velocity, completion: completion)
  }

  /** Stops where it is. The completion, if any, is told it did not finish. */
  func cancel() {
    stop(finished: false)
  }

  private func stop(finished: Bool) {
    link?.invalidate()
    link = nil
    let completion = onEnd
    onEnd = nil
    completion?(finished)
  }

  fileprivate func tick() {
    let t = CACurrentMediaTime() - startTime
    var done = false

    switch kind {
    case let .spring(stiffness, dampingRatio):
      let state = ToastAnimator.springState(
        displacement: from - target,
        velocity: startVelocity,
        stiffness: stiffness,
        dampingRatio: dampingRatio,
        time: CGFloat(t)
      )
      value = target + state.displacement
      velocity = state.velocity
      // AndroidX settles a spring once it is within a fraction of a pixel
      // and nearly still; these are the same thresholds in points.
      if abs(state.displacement) < 0.25 && abs(state.velocity) < 10 {
        value = target
        velocity = 0
        done = true
      }
    case let .tween(duration, curve):
      let progress = duration > 0 ? min(1, CGFloat(t / duration)) : 1
      value = from + (target - from) * curve.value(progress)
      done = progress >= 1
    }

    onUpdate(value)
    if let shouldStop, shouldStop(value) {
      done = true
    }
    if done { stop(finished: true) }
  }

  /** Position and velocity of a unit-mass damped spring, `time` seconds after release. */
  private static func springState(
    displacement x0: CGFloat,
    velocity v0: CGFloat,
    stiffness: CGFloat,
    dampingRatio zeta: CGFloat,
    time t: CGFloat
  ) -> (displacement: CGFloat, velocity: CGFloat) {
    let omega = sqrt(stiffness)

    if zeta < 1 {
      let omegaD = omega * sqrt(1 - zeta * zeta)
      let decay = exp(-zeta * omega * t)
      let a = x0
      let b = (v0 + zeta * omega * x0) / omegaD
      let cosT = cos(omegaD * t)
      let sinT = sin(omegaD * t)
      let x = decay * (a * cosT + b * sinT)
      let v = decay * ((b * omegaD - zeta * omega * a) * cosT - (a * omegaD + zeta * omega * b) * sinT)
      return (x, v)
    }

    if zeta == 1 {
      let decay = exp(-omega * t)
      let b = v0 + omega * x0
      let x = decay * (x0 + b * t)
      let v = decay * (b - omega * (x0 + b * t))
      return (x, v)
    }

    let root = sqrt(zeta * zeta - 1)
    let gammaPlus = -omega * (zeta - root)
    let gammaMinus = -omega * (zeta + root)
    let a = x0 - (gammaMinus * x0 - v0) / (gammaMinus - gammaPlus)
    let b = (gammaMinus * x0 - v0) / (gammaMinus - gammaPlus)
    let x = a * exp(gammaMinus * t) + b * exp(gammaPlus * t)
    let v = a * gammaMinus * exp(gammaMinus * t) + b * gammaPlus * exp(gammaPlus * t)
    return (x, v)
  }
}

/** Holds the animator weakly, so a running display link cannot keep it alive. */
private final class ToastLinkTarget {
  private weak var animator: ToastAnimator?

  init(_ animator: ToastAnimator) {
    self.animator = animator
  }

  @objc func tick(_ link: CADisplayLink) {
    guard let animator else {
      link.invalidate()
      return
    }
    animator.tick()
  }
}
