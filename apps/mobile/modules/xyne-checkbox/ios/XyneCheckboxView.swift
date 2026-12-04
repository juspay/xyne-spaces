import ExpoModulesCore
import UIKit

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
 * The ring and fill are drawn in `draw(_:)`; the marks are shape layers above
 * them, trimmed by `strokeEnd`. Same geometry per frame as the Android view.
 * Props arrive in any order, so they are applied together in `applyProps`;
 * the first state never animates.
 */
final class XyneCheckboxView: ExpoView {
  private enum Mark {
    case check
    case dash
  }

  static let duration: CFTimeInterval = 0.2
  static let defaultSize: CGFloat = 20
  static let defaultColor = UIColor(red: 0xB3 / 255.0, green: 0xB3 / 255.0, blue: 0xB3 / 255.0, alpha: 1)
  static let defaultCheckedColor = UIColor(red: 0xF0 / 255.0, green: 0x71 / 255.0, blue: 0x6A / 255.0, alpha: 1)
  static let defaultCheckColor = UIColor.white

  /** The marks are drawn on a 21-unit square, scaled to the box. */
  private static let artwork: CGFloat = 21
  private static let markWidth: CGFloat = 1.9
  /** The check's corner, a little left of and below the middle. */
  private static let checkCorner = CGPoint(x: 9, y: 14.5)
  /** Each arm's run along x (and y): 4 and 9 units long at 45°. */
  private static let shortArmRun: CGFloat = 2.8284271
  private static let longArmRun: CGFloat = 6.3639610
  private static let dashHalf: CGFloat = 4.6
  /** The badge ring, in the artwork's units: 3 wide, centred just inside the edge. */
  private static let cutoutWidth: CGFloat = 3
  private static let cutoutInset: CGFloat = 0.2
  private static let cutoutSweep: CGFloat = .pi * 1.5
  /** The ring: 1.5pt wide, its centre line 1.5pt in from the box's edge. */
  private static let ringWidth: CGFloat = 1.5
  private static let ringInset: CGFloat = 1.5
  /** The fill stops half a point short of the edge, just covering the ring. */
  private static let fillInset: CGFloat = 0.5

  private var color = XyneCheckboxView.defaultColor
  private var checkedColor = XyneCheckboxView.defaultCheckedColor
  private var checkColor = XyneCheckboxView.defaultCheckColor
  /** The badge ring's colour; `nil` for a plain checkbox. */
  private var cutoutColor: UIColor?
  private var size = XyneCheckboxView.defaultSize
  /** Negative is a circle. */
  private var cornerRadius: CGFloat = -1

  private var pendingChecked = false
  private var pendingIndeterminate = false
  private var pendingAnimated = true
  private var hasApplied = false
  private var filled = false
  private var mark = Mark.check

  private var progress: CGFloat = 0 {
    didSet {
      guard progress != oldValue else { return }
      setNeedsDisplay()
      updateMarks()
    }
  }

  private let checkLayers = [CAShapeLayer(), CAShapeLayer()]
  private let dashLayers = [CAShapeLayer(), CAShapeLayer()]
  private var builtFor: (size: CGFloat, bounds: CGRect)?

  // The animation in flight.
  private var displayLink: CADisplayLink?
  private var animationStart: CFTimeInterval = 0
  private var animationDuration: CFTimeInterval = 0
  private var animationFrom: CGFloat = 0
  private var animationTo: CGFloat = 0
  private var animationThen: (() -> Void)?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isOpaque = false
    backgroundColor = .clear
    contentMode = .redraw
    isUserInteractionEnabled = false
    for shape in checkLayers + dashLayers {
      shape.fillColor = UIColor.clear.cgColor
      shape.lineCap = .round
      shape.lineJoin = .round
      shape.strokeEnd = 0
      layer.addSublayer(shape)
    }
  }

  func setChecked(_ value: Bool) {
    pendingChecked = value
  }

  func setIndeterminate(_ value: Bool) {
    pendingIndeterminate = value
  }

  func setAnimated(_ value: Bool) {
    pendingAnimated = value
  }

  func setColor(_ value: UIColor) {
    color = value
    setNeedsDisplay()
  }

  func setCheckedColor(_ value: UIColor) {
    checkedColor = value
    setNeedsDisplay()
  }

  func setCheckColor(_ value: UIColor) {
    checkColor = value
    withoutActions {
      for shape in checkLayers + dashLayers {
        shape.strokeColor = value.cgColor
      }
    }
  }

  func setCutoutColor(_ value: UIColor?) {
    cutoutColor = value
    setNeedsDisplay()
  }

  func setSize(_ value: CGFloat) {
    size = value
    setNeedsDisplay()
    setNeedsLayout()
  }

  func setCornerRadius(_ value: CGFloat?) {
    cornerRadius = value.map { $0 < 0 ? -1 : $0 } ?? -1
    setNeedsDisplay()
  }

  func applyProps() {
    let nextFilled = pendingChecked || pendingIndeterminate
    let nextMark: Mark = pendingIndeterminate ? .dash : .check
    if hasApplied && nextFilled == filled && (!nextFilled || nextMark == mark) { return }

    let shouldAnimate = hasApplied && pendingAnimated && window != nil
    hasApplied = true
    filled = nextFilled

    guard shouldAnimate else {
      stopAnimation()
      if nextFilled { mark = nextMark }
      progress = nextFilled ? 1 : 0
      updateMarks()
      return
    }

    if !nextFilled {
      // Leaving: whatever mark is showing goes back in with the fill.
      animate(to: 0, duration: XyneCheckboxView.duration)
    } else if nextMark == mark || progress <= 0.5 {
      // The mark is not drawn yet, so it can simply be the new one.
      mark = nextMark
      animate(to: 1, duration: XyneCheckboxView.duration)
    } else {
      // Filled, with the other mark: take it back in, then draw this one.
      animate(to: 0.5, duration: XyneCheckboxView.duration / 2) { [weak self] in
        guard let self else { return }
        self.mark = nextMark
        self.animate(to: 1, duration: XyneCheckboxView.duration / 2)
      }
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      // Off screen there is nothing to watch: land on the end state.
      stopAnimation()
      if filled { mark = pendingIndeterminate ? .dash : .check }
      progress = filled ? 1 : 0
      updateMarks()
    }
  }

  // MARK: - Animation

  /** From wherever the last animation left off: a change mid-animation turns around without a jump. */
  private func animate(to target: CGFloat, duration: CFTimeInterval, then: (() -> Void)? = nil) {
    stopAnimation()
    animationFrom = progress
    animationTo = target
    animationDuration = duration
    animationThen = then
    animationStart = CACurrentMediaTime()
    let link = CADisplayLink(target: CheckboxDisplayLinkProxy(self), selector: #selector(CheckboxDisplayLinkProxy.tick))
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  private func stopAnimation() {
    displayLink?.invalidate()
    displayLink = nil
    animationThen = nil
  }

  fileprivate func tick() {
    let elapsed = CACurrentMediaTime() - animationStart
    let t = min(1, CGFloat(elapsed / animationDuration))
    progress = animationFrom + (animationTo - animationFrom) * XyneCheckboxView.easeOut(t)
    guard t >= 1 else { return }
    let then = animationThen
    stopAnimation()
    then?()
  }

  /** Ease-out, cubic-bezier(0, 0, 0.58, 1): Android's `PathInterpolator` with the same points. */
  private static func easeOut(_ x: CGFloat) -> CGFloat {
    let x1: CGFloat = 0, x2: CGFloat = 0.58, y1: CGFloat = 0, y2: CGFloat = 1
    func bezier(_ t: CGFloat, _ p1: CGFloat, _ p2: CGFloat) -> CGFloat {
      let u = 1 - t
      return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t
    }
    func slope(_ t: CGFloat, _ p1: CGFloat, _ p2: CGFloat) -> CGFloat {
      let u = 1 - t
      return 3 * u * u * p1 + 6 * u * t * (p2 - p1) + 3 * t * t * (1 - p2)
    }
    // Newton's method for the curve parameter at this x, then bisection if it stalls.
    var t = x
    for _ in 0 ..< 8 {
      let error = bezier(t, x1, x2) - x
      if abs(error) < 1e-5 { return bezier(t, y1, y2) }
      let d = slope(t, x1, x2)
      if abs(d) < 1e-6 { break }
      t -= error / d
    }
    var low: CGFloat = 0
    var high: CGFloat = 1
    t = x
    for _ in 0 ..< 30 {
      let value = bezier(t, x1, x2)
      if abs(value - x) < 1e-5 { break }
      if value < x { low = t } else { high = t }
      t = (low + high) / 2
    }
    return bezier(t, y1, y2)
  }

  // MARK: - Marks

  override func layoutSubviews() {
    super.layoutSubviews()
    buildMarks()
  }

  private func buildMarks() {
    if let builtFor, builtFor.size == size, builtFor.bounds == bounds { return }
    builtFor = (size, bounds)

    let s = size / XyneCheckboxView.artwork
    let origin = CGPoint(x: bounds.midX - size / 2, y: bounds.midY - size / 2)
    func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
      CGPoint(x: origin.x + x * s, y: origin.y + y * s)
    }

    // The check: two straight arms at 45°, split at their corner so both grow
    // out of it — a short one up to the left and a long one up to the right.
    let corner = XyneCheckboxView.checkCorner
    let shortRun = XyneCheckboxView.shortArmRun
    let longRun = XyneCheckboxView.longArmRun
    let shortArm = UIBezierPath()
    shortArm.move(to: p(corner.x, corner.y))
    shortArm.addLine(to: p(corner.x - shortRun, corner.y - shortRun))

    let longArm = UIBezierPath()
    longArm.move(to: p(corner.x, corner.y))
    longArm.addLine(to: p(corner.x + longRun, corner.y - longRun))

    // The dash, split at its middle so it grows out both ways.
    let middle = XyneCheckboxView.artwork / 2
    let dashHalf = XyneCheckboxView.dashHalf
    let dashLeft = UIBezierPath()
    dashLeft.move(to: p(middle, middle))
    dashLeft.addLine(to: p(middle - dashHalf, middle))
    let dashRight = UIBezierPath()
    dashRight.move(to: p(middle, middle))
    dashRight.addLine(to: p(middle + dashHalf, middle))

    withoutActions {
      for (shape, path) in zip(checkLayers + dashLayers, [shortArm, longArm, dashLeft, dashRight]) {
        shape.frame = bounds
        shape.path = path.cgPath
        shape.lineWidth = XyneCheckboxView.markWidth * s
        shape.strokeColor = checkColor.cgColor
      }
    }
    updateMarks()
  }

  private func updateMarks() {
    let markProgress = max(0, (progress - 0.5) / 0.5)
    withoutActions {
      for shape in checkLayers {
        shape.strokeEnd = mark == .check ? markProgress : 0
        shape.isHidden = mark != .check || markProgress <= 0
      }
      for shape in dashLayers {
        shape.strokeEnd = mark == .dash ? markProgress : 0
        shape.isHidden = mark != .dash || markProgress <= 0
      }
    }
  }

  private func withoutActions(_ body: () -> Void) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    body()
    CATransaction.commit()
  }

  // MARK: - Drawing

  override func draw(_ rect: CGRect) {
    guard let context = UIGraphicsGetCurrentContext() else { return }
    let center = CGPoint(x: bounds.midX, y: bounds.midY)
    let half = size / 2
    let fillProgress = min(1, progress / 0.5)

    if let cutoutColor {
      drawCutout(context, center, half, cutoutColor)
    } else {
      // The resting ring, under everything.
      let ringHalf = half - XyneCheckboxView.ringInset
      let ringCorner = cornerRadius < 0
        ? ringHalf
        : max(0, min(cornerRadius - (XyneCheckboxView.ringInset - XyneCheckboxView.fillInset), ringHalf))
      context.setStrokeColor(color.cgColor)
      context.setLineWidth(XyneCheckboxView.ringWidth)
      context.addPath(shape(center, ringHalf, corner: ringCorner))
      context.strokePath()
    }

    guard fillProgress > 0 else { return }

    // The fill, with a hole that closes as it comes in. A transparency layer,
    // so the hole clears to the ring beneath rather than to black.
    let fillHalf = half - XyneCheckboxView.fillInset
    context.beginTransparencyLayer(auxiliaryInfo: nil)
    context.setFillColor(checkedColor.cgColor)
    context.addPath(shape(center, fillHalf, corner: corner(for: fillHalf)))
    context.fillPath()
    if fillProgress < 1 {
      let holeHalf = fillHalf * (1 - fillProgress)
      if holeHalf > 0 {
        context.setBlendMode(.clear)
        context.addPath(shape(center, holeHalf, corner: corner(for: holeHalf)))
        context.fillPath()
        context.setBlendMode(.normal)
      }
    }
    context.endTransparencyLayer()
  }

  /**
   * The badge's ring: an arc from the bottom, clockwise, three quarters round
   * when checked, its colour fading in with the sweep.
   */
  private func drawCutout(_ context: CGContext, _ center: CGPoint, _ half: CGFloat, _ cutout: UIColor) {
    guard progress > 0 else { return }
    let unit = size / XyneCheckboxView.artwork
    let start: CGFloat = .pi / 2
    let arc = UIBezierPath(
      arcCenter: center,
      radius: half - XyneCheckboxView.cutoutInset * unit,
      startAngle: start,
      endAngle: start + XyneCheckboxView.cutoutSweep * progress,
      clockwise: true
    )
    var alpha: CGFloat = 0
    cutout.getRed(nil, green: nil, blue: nil, alpha: &alpha)
    context.setStrokeColor(cutout.withAlphaComponent(alpha * progress).cgColor)
    context.setLineWidth(XyneCheckboxView.cutoutWidth * unit)
    context.setLineCap(.butt)
    context.addPath(arc.cgPath)
    context.strokePath()
  }

  private func corner(for half: CGFloat) -> CGFloat {
    cornerRadius < 0 ? half : min(cornerRadius, half)
  }

  private func shape(_ center: CGPoint, _ half: CGFloat, corner: CGFloat) -> CGPath {
    let rect = CGRect(x: center.x - half, y: center.y - half, width: half * 2, height: half * 2)
    if corner >= half { return CGPath(ellipseIn: rect, transform: nil) }
    return CGPath(roundedRect: rect, cornerWidth: corner, cornerHeight: corner, transform: nil)
  }
}

/** Holds the view weakly, so a running display link cannot keep it alive. */
private final class CheckboxDisplayLinkProxy {
  private weak var view: XyneCheckboxView?

  init(_ view: XyneCheckboxView) {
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
