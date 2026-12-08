import ExpoModulesCore
import UIKit

/// Covers the window with a picture of itself, so the app can change its look
/// underneath, then slides it away from left to right.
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

    AsyncFunction("reveal") { (durationMs: Int, promise: Promise) in
      guard let picture = self.cover else {
        promise.resolve(false)
        return
      }
      let bounds = picture.bounds
      // The picture shows only right of an edge that sweeps across from the
      // left; left of it, the new look.
      let mask = CAShapeLayer()
      let from = UIBezierPath(rect: bounds).cgPath
      let to = UIBezierPath(rect: CGRect(x: bounds.maxX, y: 0, width: 0, height: bounds.height)).cgPath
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
      // Eases in and out, so the edge sets off and arrives gently.
      animation.timingFunction = CAMediaTimingFunction(controlPoints: 0.65, 0, 0.35, 1)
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
