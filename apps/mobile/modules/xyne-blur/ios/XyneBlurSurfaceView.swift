import ExpoModulesCore
import UIKit

/**
 * The iOS side of the frosted surface.
 *
 * UIKit does the capture and the blur itself: a `UIVisualEffectView` blurs
 * whatever is behind it, live, on the render server. What it does not expose is
 * the blur's radius — only private API reaches it, which is not something to
 * ship — so the system's thinnest material stands in for Android's 40dp blur,
 * and the tint on top is the same colour and opacity as on Android.
 *
 * The `glass` material is the system's own Liquid Glass on iOS 26, shaped to
 * the surface's corner radius. It is left untinted: Apple's glass keeps what is
 * on it legible by itself, and a tint at the frost's opacity would hide the
 * glass. Before iOS 26 the surface stays frosted.
 *
 * A surface that fades out towards its bottom edge (`fadeEdge` "bottom") is
 * the fading header: the blur and the tint are each masked by a gradient that
 * runs up from that edge, the blur over 32pt and the tint over 56pt, both
 * eased in and out. iOS does not let an app set the blur's radius, so the
 * system's thinnest material stands in for Android's lighter blur here too.
 *
 * Childless: React's children would be inserted under the effect view.
 */
public final class XyneBlurSurfaceView: ExpoView {
  private let effectView = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterial))
  private let tintView = UIView()

  // Not `tintColor`: UIView already has one, with a different meaning.
  private var surfaceTint: UIColor?
  private var surfaceTintAlpha: CGFloat = 0
  private var usesGlass = false
  private var fadesOut = false
  private let blurMask = CAGradientLayer()
  private let tintMask = CAGradientLayer()

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    isUserInteractionEnabled = false

    for subview in [effectView, tintView] {
      subview.frame = bounds
      subview.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      subview.isUserInteractionEnabled = false
      addSubview(subview)
    }
  }

  func setTint(color: UIColor?) {
    surfaceTint = color
    applyTint()
  }

  func setTint(alpha: CGFloat) {
    surfaceTintAlpha = alpha
    applyTint()
  }

  /** The app has its own light/dark switch, so the material follows it, not the system. */
  func setColorScheme(_ scheme: String?) {
    switch scheme {
    case "dark": overrideUserInterfaceStyle = .dark
    case "light": overrideUserInterfaceStyle = .light
    default: overrideUserInterfaceStyle = .unspecified
    }
  }

  func setMaterial(_ material: String?) {
    var glass = false
    #if compiler(>=6.2)
    if #available(iOS 26.0, *), material == "glass" {
      glass = true
    }
    #endif
    guard glass != usesGlass else { return }
    usesGlass = glass
    applyEffect()
    applyTint()
  }

  func setFadeEdge(_ edge: String?) {
    let fades = edge == "bottom"
    guard fades != fadesOut else { return }
    fadesOut = fades
    effectView.layer.mask = fades ? blurMask : nil
    tintView.layer.mask = fades ? tintMask : nil
    setNeedsLayout()
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    guard fadesOut else { return }
    // Bounds changes must not animate the masks: they would lag the surface.
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    Self.applyRamp(to: blurMask, in: bounds, range: Self.blurFadeRange)
    Self.applyRamp(to: tintMask, in: bounds, range: Self.tintFadeRange)
    CATransaction.commit()
  }

  func setCornerRadius(_ radius: CGFloat) {
    effectView.layer.cornerRadius = radius
    effectView.layer.cornerCurve = .circular
  }

  private func applyEffect() {
    #if compiler(>=6.2)
    if #available(iOS 26.0, *), usesGlass {
      effectView.effect = UIGlassEffect(style: .regular)
      return
    }
    #endif
    effectView.effect = UIBlurEffect(style: .systemUltraThinMaterial)
  }

  private func applyTint() {
    tintView.backgroundColor = usesGlass ? nil : surfaceTint?.withAlphaComponent(surfaceTintAlpha)
  }

  private static let blurFadeRange: CGFloat = 32
  private static let tintFadeRange: CGFloat = 56
  private static let rampStops = 8

  /**
   * Opaque down to `range` above the bottom edge, then clear at the edge, on
   * an ease-in-out curve. A mask uses only the alpha, so the colour is black.
   */
  private static func applyRamp(to layer: CAGradientLayer, in bounds: CGRect, range: CGFloat) {
    layer.frame = bounds
    guard bounds.height > 0 else { return }
    let start = max(0, (bounds.height - range) / bounds.height)
    var colors: [CGColor] = []
    var locations: [NSNumber] = []
    for i in 0..<rampStops {
      let t = CGFloat(i) / CGFloat(rampStops - 1)
      colors.append(UIColor.black.withAlphaComponent(1 - easeInOut(t)).cgColor)
      locations.append(NSNumber(value: Double(start + (1 - start) * t)))
    }
    layer.colors = colors
    layer.locations = locations
    layer.startPoint = CGPoint(x: 0.5, y: 0)
    layer.endPoint = CGPoint(x: 0.5, y: 1)
  }

  /** The cubic Bézier (0.42, 0, 0.58, 1) at `x`, solved for its parameter by bisection. */
  private static func easeInOut(_ x: CGFloat) -> CGFloat {
    func bezier(_ t: CGFloat, _ p1: CGFloat, _ p2: CGFloat) -> CGFloat {
      let u = 1 - t
      return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t
    }
    var low: CGFloat = 0
    var high: CGFloat = 1
    for _ in 0..<20 {
      let mid = (low + high) / 2
      if bezier(mid, 0.42, 0.58) < x { low = mid } else { high = mid }
    }
    return bezier((low + high) / 2, 0, 1)
  }
}
