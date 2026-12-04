package expo.modules.xynecheckbox

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class XyneCheckboxModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("XyneCheckbox")

    View(XyneCheckboxView::class) {
      Name("XyneCheckboxView")

      Prop("checked") { view: XyneCheckboxView, checked: Boolean? -> view.setChecked(checked ?: false) }

      Prop("indeterminate") { view: XyneCheckboxView, value: Boolean? -> view.setIndeterminate(value ?: false) }

      Prop("animated") { view: XyneCheckboxView, animated: Boolean? -> view.setAnimated(animated ?: true) }

      // `processColor` on the JS side: an ARGB int.
      Prop("color") { view: XyneCheckboxView, color: Int? ->
        view.setColor(color ?: XyneCheckboxView.DEFAULT_COLOR)
      }

      Prop("checkedColor") { view: XyneCheckboxView, color: Int? ->
        view.setCheckedColor(color ?: XyneCheckboxView.DEFAULT_CHECKED_COLOR)
      }

      Prop("checkColor") { view: XyneCheckboxView, color: Int? ->
        view.setCheckColor(color ?: XyneCheckboxView.DEFAULT_CHECK_COLOR)
      }

      Prop("cutoutColor") { view: XyneCheckboxView, color: Int? -> view.setCutoutColor(color) }

      Prop("size") { view: XyneCheckboxView, size: Float? -> view.setSize(size ?: XyneCheckboxView.DEFAULT_SIZE) }

      Prop("cornerRadius") { view: XyneCheckboxView, radius: Float? -> view.setCornerRadius(radius) }

      OnViewDidUpdateProps { view -> view.applyProps() }
    }
  }
}
