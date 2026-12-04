package expo.modules.xyneradio

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class XyneRadioModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("XyneRadio")

    View(XyneRadioView::class) {
      Name("XyneRadioView")

      Prop("checked") { view: XyneRadioView, checked: Boolean? -> view.setChecked(checked ?: false) }

      Prop("animated") { view: XyneRadioView, animated: Boolean? -> view.setAnimated(animated ?: true) }

      // `processColor` on the JS side: an ARGB int.
      Prop("color") { view: XyneRadioView, color: Int? ->
        view.setColor(color ?: XyneRadioView.DEFAULT_COLOR)
      }

      Prop("checkedColor") { view: XyneRadioView, color: Int? ->
        view.setCheckedColor(color ?: XyneRadioView.DEFAULT_CHECKED_COLOR)
      }

      Prop("size") { view: XyneRadioView, size: Float? -> view.setSize(size ?: XyneRadioView.DEFAULT_SIZE) }

      OnViewDidUpdateProps { view -> view.applyProps() }
    }
  }
}
