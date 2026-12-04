import ExpoModulesCore

public final class XyneNumberTextModule: Module {
  public func definition() -> ModuleDefinition {
    Name("XyneNumberText")

    // Named after its class, `XyneNumberTextView` — the name the JS side asks for.
    View(XyneNumberTextView.self) {
      Prop("value") { (view: XyneNumberTextView, value: Int) in
        view.setValue(value)
      }

      Prop("animated") { (view: XyneNumberTextView, animated: Bool?) in
        view.setAnimated(animated ?? true)
      }

      Prop("fontSize") { (view: XyneNumberTextView, size: Double?) in
        view.setFontSize(size.map { CGFloat($0) } ?? XyneNumberTextView.defaultFontSize)
      }

      Prop("fontWeight") { (view: XyneNumberTextView, weight: Int?) in
        view.setFontWeight(weight ?? XyneNumberTextView.defaultFontWeight)
      }

      // `processColor` on the JS side: an ARGB int, which `UIColor` converts from.
      Prop("color") { (view: XyneNumberTextView, color: UIColor?) in
        view.setTextColor(color ?? .black)
      }

      Prop("max") { (view: XyneNumberTextView, max: Int?) in
        view.setMax(max)
      }

      Prop("center") { (view: XyneNumberTextView, center: Bool?) in
        view.setCenterAlign(center ?? false)
      }

      Prop("hashPrefix") { (view: XyneNumberTextView, enabled: Bool?) in
        view.setHashPrefix(enabled ?? false)
      }

      OnViewDidUpdateProps { (view: XyneNumberTextView) in
        view.applyProps()
      }
    }
  }
}
