package expo.modules.xynetoast

import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class XyneToastModule : Module() {
  private val presenter = ToastPresenter()
  private val main = Handler(Looper.getMainLooper())

  private fun onMain(block: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) block() else main.post(block)
  }

  override fun definition() = ModuleDefinition {
    Name("XyneToast")

    Events("onToastEvent")

    OnCreate {
      presenter.emit = { id, type, extra ->
        sendEvent("onToastEvent", mapOf("id" to id, "type" to type) + extra)
      }
    }

    OnActivityDestroys {
      onMain { presenter.activityDestroyed() }
    }

    OnDestroy {
      onMain { presenter.activityDestroyed() }
    }

    Function("show") { payload: Map<String, Any?> ->
      val config = ToastConfig.from(payload)
      if (config == null) {
        (payload["id"] as? String)?.let { id -> onMain { presenter.reportFailed(id) } }
        return@Function
      }
      onMain {
        val activity = appContext.currentActivity
        if (activity == null) presenter.reportFailed(config.id) else presenter.show(activity, config)
      }
    }

    Function("update") { payload: Map<String, Any?> ->
      val config = ToastConfig.from(payload) ?: return@Function
      onMain { presenter.update(config) }
    }

    Function("hide") { id: String ->
      onMain { presenter.hide(id) }
    }

    Function("hideAll") {
      onMain { presenter.hideAll() }
    }

    Function("setInsets") { top: Double, bottom: Double ->
      onMain { presenter.setInsets(top.toFloat(), bottom.toFloat()) }
    }
  }
}
