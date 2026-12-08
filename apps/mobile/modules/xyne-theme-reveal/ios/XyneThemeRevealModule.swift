import ExpoModulesCore
import UIKit

/// Covers the window with a picture of itself, so the app can change its look
/// underneath, then reveals the change away from a point.
public final class XyneThemeRevealModule: Module {
  private var cover: UIView?

  public func definition() -> ModuleDefinition {
    Name("XyneThemeReveal")

    AsyncFunction("capture") { (promise: Promise) in
      self.removeCover()
      guard let window = Self.keyWindow(),
            let picture = window.snapshotView(afterScreenUpdates: false) else {
        promise.resolve(false)
        return
      }
      picture.frame = window.bounds
      picture.isUserInteractionEnabled = true
      window.addSubview(picture)
      self.cover = picture
      // Never left up: if no reveal comes, it goes on its own.
      DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self, weak picture] in
        if let picture, self?.cover === picture { self?.removeCover() }
      }
      promise.resolve(true)
    }
    .runOnQueue(.main)

    AsyncFunction("reveal") { (x: Double, y: Double, expand: Bool, durationMs: Int, promise: Promise) in
      guard let picture = self.cover else {
        promise.resolve(false)
        return
      }
      let bounds = picture.bounds
      let centre = CGPoint(x: x, y: y)
      let corners = [
        CGPoint(x: 0, y: 0), CGPoint(x: bounds.width, y: 0),
        CGPoint(x: 0, y: bounds.height), CGPoint(x: bounds.width, y: bounds.height),
      ]
      let farthest = corners.map { hypot($0.x - centre.x, $0.y - centre.y) }.max() ?? 0

      func path(_ radius: CGFloat) -> CGPath {
        let circle = UIBezierPath(
          arcCenter: centre, radius: max(radius, 0.01), startAngle: 0, endAngle: .pi * 2, clockwise: true)
        guard expand else { return circle.cgPath }
        // The picture with a hole: the new look shows through the hole.
        let hole = UIBezierPath(rect: bounds)
        hole.append(circle)
        return hole.cgPath
      }

      let mask = CAShapeLayer()
      mask.fillRule = expand ? .evenOdd : .nonZero
      let from = path(expand ? 0 : farthest)
      let to = path(expand ? farthest : 0)
      mask.path = to
      picture.layer.mask = mask

      CATransaction.begin()
      CATransaction.setCompletionBlock { [weak self, weak picture] in
        if let picture, self?.cover === picture { self?.removeCover() }
        promise.resolve(true)
      }
      let animation = CABasicAnimation(keyPath: "path")
      animation.fromValue = from
      animation.toValue = to
      animation.duration = Double(durationMs) / 1000
      animation.timingFunction = CAMediaTimingFunction(controlPoints: 0.45, 0, 0.55, 1)
      mask.add(animation, forKey: "reveal")
      CATransaction.commit()
    }
    .runOnQueue(.main)

    Function("dismiss") {
      DispatchQueue.main.async { self.removeCover() }
    }
  }

  private func removeCover() {
    cover?.removeFromSuperview()
    cover = nil
  }

  private static func keyWindow() -> UIWindow? {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap { $0.windows }
      .first { $0.isKeyWindow }
  }
}
