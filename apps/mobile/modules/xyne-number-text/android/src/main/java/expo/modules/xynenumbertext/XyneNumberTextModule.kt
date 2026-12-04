package expo.modules.xynenumbertext

import android.graphics.Color
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class XyneNumberTextModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("XyneNumberText")

    View(XyneNumberTextView::class) {
      Name("XyneNumberTextView")

      Prop("value") { view: XyneNumberTextView, value: Int -> view.setValue(value) }

      Prop("animated") { view: XyneNumberTextView, animated: Boolean? ->
        view.setAnimated(animated ?: true)
      }

      Prop("fontSize") { view: XyneNumberTextView, size: Float? ->
        view.setFontSize(size ?: XyneNumberTextView.DEFAULT_FONT_SIZE)
      }

      Prop("fontWeight") { view: XyneNumberTextView, weight: Int? ->
        view.setFontWeight(weight ?: XyneNumberTextView.DEFAULT_FONT_WEIGHT)
      }

      // `processColor` on the JS side: an ARGB int.
      Prop("color") { view: XyneNumberTextView, color: Int? -> view.setTextColor(color ?: Color.BLACK) }

      Prop("max") { view: XyneNumberTextView, max: Int? -> view.setMax(max) }

      Prop("center") { view: XyneNumberTextView, center: Boolean? -> view.setCenterAlign(center ?: false) }

      Prop("hashPrefix") { view: XyneNumberTextView, enabled: Boolean? ->
        view.setHashPrefix(enabled ?: false)
      }

      OnViewDidUpdateProps { view -> view.applyProps() }
    }
  }
}
