import ExpoModulesCore
import UIKit

/**
 * A radio button whose ring fills in, then hollows out into its dot.
 *
 * One `progress` runs 0 → 1 to check and 1 → 0 to uncheck, over 200ms with
 * Android's accelerate-decelerate curve. In its first half the ring's inside
 * fills in from the edge until it is a solid disc in the resting colour; in
 * its second the disc hollows out again, leaving a dot, while the colour turns
 * to the checked one. Unchecking plays the same frames backwards.
 *
 * Drawn in `draw(_:)` from a display link, with the same geometry per frame as
 * the Android view. Props arrive in any order, so they are applied
 * together in `applyProps`; the first `checked` never animates.
 */
final class XyneRadioView: ExpoView {
  static let duration: CFTimeInterval = 0.2
  static let defaultSize: CGFloat = 20
  static let defaultColor = UIColor(red: 0xB3 / 255.0, green: 0xB3 / 255.0, blue: 0xB3 / 255.0, alpha: 1)
  static let defaultCheckedColor = UIColor(red: 0x3E / 255.0, green: 0x88 / 255.0, blue: 0xF7 / 255.0, alpha: 1)

  private var color = XyneRadioView.defaultColor
  private var checkedColor = XyneRadioView.defaultCheckedColor
  private var size = XyneRadioView.defaultSize

  private var pendingChecked = false
  private var pendingAnimated = true
  private var isChecked = false
  private var hasAppliedChecked = false

  private var progress: CGFloat = 0 {
    didSet { if progress != oldValue { setNeedsDisplay() } }
  }

  // The animation in flight.
  private var displayLink: CADisplayLink?
  private var animationStart: CFTimeInterval = 0
  private var animationFrom: CGFloat = 0
  private var animationTo: CGFloat = 0

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isOpaque = false
    backgroundColor = .clear
    contentMode = .redraw
    isUserInteractionEnabled = false
  }

  func setChecked(_ checked: Bool) {
    pendingChecked = checked
  }

  func setAnimated(_ animated: Bool) {
    pendingAnimated = animated
  }

  func setColor(_ value: UIColor) {
    color = value
    setNeedsDisplay()
  }

  func setCheckedColor(_ value: UIColor) {
    checkedColor = value
    setNeedsDisplay()
  }

  func setSize(_ value: CGFloat) {
    size = value
    setNeedsDisplay()
  }

  func applyProps() {
    let checked = pendingChecked
    if hasAppliedChecked && checked == isChecked { return }

    let shouldAnimate = hasAppliedChecked && pendingAnimated && window != nil
    hasAppliedChecked = true
    isChecked = checked

    if shouldAnimate {
      animate(to: checked ? 1 : 0)
    } else {
      stopAnimation()
      progress = checked ? 1 : 0
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      // Off screen there is nothing to watch: land on the end state.
      stopAnimation()
      progress = isChecked ? 1 : 0
    }
  }

  // MARK: - Animation

  /** From wherever the last animation left off, for the full 200ms, as the Android animator does. */
  private func animate(to target: CGFloat) {
    stopAnimation()
    animationFrom = progress
    animationTo = target
    animationStart = CACurrentMediaTime()
    let link = CADisplayLink(target: DisplayLinkProxy(self), selector: #selector(DisplayLinkProxy.tick))
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  private func stopAnimation() {
    displayLink?.invalidate()
    displayLink = nil
  }

  fileprivate func tick() {
    let elapsed = CACurrentMediaTime() - animationStart
    let t = min(1, CGFloat(elapsed / XyneRadioView.duration))
    // Android's AccelerateDecelerateInterpolator.
    let eased = (cos((t + 1) * .pi) / 2) + 0.5
    progress = animationFrom + (animationTo - animationFrom) * eased
    if t >= 1 { stopAnimation() }
  }

  // MARK: - Drawing

  override func draw(_ rect: CGRect) {
    guard let context = UIGraphicsGetCurrentContext() else { return }

    // 0 → 1 → 0 across the animation: how far the ring has filled in.
    let circleProgress: CGFloat
    let paint: UIColor
    if progress <= 0.5 {
      circleProgress = progress / 0.5
      paint = color
    } else {
      circleProgress = 2 - progress / 0.5
      paint = XyneRadioView.blend(color, checkedColor, amount: 1 - circleProgress)
    }

    let center = CGPoint(x: bounds.midX, y: bounds.midY)
    let rad = size / 2 - (1 + circleProgress)
    let inner = rad - 1

    // A transparency layer, so the clear below punches through to the view
    // behind rather than to black.
    context.beginTransparencyLayer(auxiliaryInfo: nil)
    context.setStrokeColor(paint.cgColor)
    context.setFillColor(paint.cgColor)
    context.setLineWidth(2)
    context.strokeEllipse(in: XyneRadioView.circle(center, rad))

    if progress <= 0.5 {
      context.fillEllipse(in: XyneRadioView.circle(center, inner))
      context.setBlendMode(.clear)
      context.fillEllipse(in: XyneRadioView.circle(center, inner * (1 - circleProgress)))
      context.setBlendMode(.normal)
    } else {
      context.fillEllipse(in: XyneRadioView.circle(center, size / 4 + (inner - size / 4) * circleProgress))
    }
    context.endTransparencyLayer()
  }

  private static func circle(_ center: CGPoint, _ radius: CGFloat) -> CGRect {
    let r = max(0, radius)
    return CGRect(x: center.x - r, y: center.y - r, width: r * 2, height: r * 2)
  }

  /** Whole 0–255 steps per channel, opaque, matching the Android view. */
  private static func blend(_ from: UIColor, _ to: UIColor, amount: CGFloat) -> UIColor {
    let a = channels(from)
    let b = channels(to)
    func mix(_ x: Int, _ y: Int) -> CGFloat {
      CGFloat(x + Int(CGFloat(y - x) * amount)) / 255
    }
    return UIColor(red: mix(a.0, b.0), green: mix(a.1, b.1), blue: mix(a.2, b.2), alpha: 1)
  }

  private static func channels(_ color: UIColor) -> (Int, Int, Int) {
    var r: CGFloat = 0
    var g: CGFloat = 0
    var b: CGFloat = 0
    var a: CGFloat = 0
    color.getRed(&r, green: &g, blue: &b, alpha: &a)
    return (Int((r * 255).rounded()), Int((g * 255).rounded()), Int((b * 255).rounded()))
  }
}

/** Holds the view weakly, so a running display link cannot keep it alive. */
private final class DisplayLinkProxy {
  private weak var view: XyneRadioView?

  init(_ view: XyneRadioView) {
    self.view = view
  }

  @objc func tick(_ link: CADisplayLink) {
    guard let view else {
      link.invalidate()
      return
    }
    view.tick()
  }
}
