import ExpoModulesCore

public final class XyneCheckboxModule: Module {
  public func definition() -> ModuleDefinition {
    Name("XyneCheckbox")

    // Named after its class, `XyneCheckboxView` — the name the JS side asks for.
    View(XyneCheckboxView.self) {
      Prop("checked") { (view: XyneCheckboxView, checked: Bool?) in
        view.setChecked(checked ?? false)
      }

      Prop("indeterminate") { (view: XyneCheckboxView, value: Bool?) in
        view.setIndeterminate(value ?? false)
      }

      Prop("animated") { (view: XyneCheckboxView, animated: Bool?) in
        view.setAnimated(animated ?? true)
      }

      // `processColor` on the JS side: an ARGB int, which `UIColor` converts from.
      Prop("color") { (view: XyneCheckboxView, color: UIColor?) in
        view.setColor(color ?? XyneCheckboxView.defaultColor)
      }

      Prop("checkedColor") { (view: XyneCheckboxView, color: UIColor?) in
        view.setCheckedColor(color ?? XyneCheckboxView.defaultCheckedColor)
      }

      Prop("checkColor") { (view: XyneCheckboxView, color: UIColor?) in
        view.setCheckColor(color ?? XyneCheckboxView.defaultCheckColor)
      }

      Prop("cutoutColor") { (view: XyneCheckboxView, color: UIColor?) in
        view.setCutoutColor(color)
      }

      Prop("size") { (view: XyneCheckboxView, size: Double?) in
        view.setSize(size.map { CGFloat($0) } ?? XyneCheckboxView.defaultSize)
      }

      Prop("cornerRadius") { (view: XyneCheckboxView, radius: Double?) in
        view.setCornerRadius(radius.map { CGFloat($0) })
      }

      OnViewDidUpdateProps { (view: XyneCheckboxView) in
        view.applyProps()
      }
    }
  }
}
