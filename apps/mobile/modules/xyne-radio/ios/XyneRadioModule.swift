import ExpoModulesCore

public final class XyneRadioModule: Module {
  public func definition() -> ModuleDefinition {
    Name("XyneRadio")

    // Named after its class, `XyneRadioView` — the name the JS side asks for.
    View(XyneRadioView.self) {
      Prop("checked") { (view: XyneRadioView, checked: Bool?) in
        view.setChecked(checked ?? false)
      }

      Prop("animated") { (view: XyneRadioView, animated: Bool?) in
        view.setAnimated(animated ?? true)
      }

      // `processColor` on the JS side: an ARGB int, which `UIColor` converts from.
      Prop("color") { (view: XyneRadioView, color: UIColor?) in
        view.setColor(color ?? XyneRadioView.defaultColor)
      }

      Prop("checkedColor") { (view: XyneRadioView, color: UIColor?) in
        view.setCheckedColor(color ?? XyneRadioView.defaultCheckedColor)
      }

      Prop("size") { (view: XyneRadioView, size: Double?) in
        view.setSize(size.map { CGFloat($0) } ?? XyneRadioView.defaultSize)
      }

      OnViewDidUpdateProps { (view: XyneRadioView) in
        view.applyProps()
      }
    }
  }
}
