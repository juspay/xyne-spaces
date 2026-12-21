import ExpoModulesCore

public final class XyneToastModule: Module {
  public func definition() -> ModuleDefinition {
    Name("XyneToast")

    Events("onToastEvent")

    OnCreate {
      ToastPresenter.shared.emit = { [weak self] id, type, extra in
        var body: [String: Any] = ["id": id, "type": type]
        body.merge(extra) { current, _ in current }
        self?.sendEvent("onToastEvent", body)
      }
    }

    Function("show") { (payload: [String: Any]) in
      guard let config = ToastConfig(payload) else {
        if let id = payload["id"] as? String {
          DispatchQueue.main.async { ToastPresenter.shared.reportFailed(id: id) }
        }
        return
      }
      DispatchQueue.main.async { ToastPresenter.shared.show(config) }
    }

    Function("update") { (payload: [String: Any]) in
      guard let config = ToastConfig(payload) else { return }
      DispatchQueue.main.async { ToastPresenter.shared.update(config) }
    }

    Function("hide") { (id: String) in
      DispatchQueue.main.async { ToastPresenter.shared.hide(id: id) }
    }

    Function("hideAll") {
      DispatchQueue.main.async { ToastPresenter.shared.hideAll() }
    }

    Function("setInsets") { (top: Double, bottom: Double) in
      DispatchQueue.main.async {
        ToastPresenter.shared.setInsets(top: CGFloat(top), bottom: CGFloat(bottom))
      }
    }
  }
}
