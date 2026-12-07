import UIKit

/** The overlay's root: lays every toast out again when the screen changes size. */
private final class ToastRootView: ToastPassthroughView {
  var onLayout: (() -> Void)?

  override func layoutSubviews() {
    super.layoutSubviews()
    onLayout?()
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    onLayout?()
  }
}

private final class ToastRootViewController: UIViewController {
  let rootView = ToastRootView()

  override func loadView() {
    view = rootView
  }

  override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .all }
}

/**
 * A window above the app's own, so a toast shows over sheets and modals too.
 * It never becomes key — the keyboard stays where it is — and a touch that
 * misses every toast falls through to the app beneath.
 */
private final class ToastWindow: UIWindow {
  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    let hit = super.hitTest(point, with: event)
    return hit === self || hit === rootViewController?.view ? nil : hit
  }
}

/**
 * Shows, updates and removes toasts, one visible at a time.
 *
 * A new toast replaces the one on screen: the old slides away while the new
 * one rises, both at once. A toast shown again under the same id while it is
 * still up is updated in place instead.
 */
final class ToastPresenter: ToastControllerDelegate {
  static let shared = ToastPresenter()

  /** `(id, type, extra)` for every event, sent on to JavaScript. */
  var emit: ((String, String, [String: Any]) -> Void)?

  private var window: ToastWindow?
  private var toasts: [ToastController] = []
  private var insetTop: CGFloat = 0
  private var insetBottom: CGFloat = 0
  private var keyboardHeight: CGFloat = 0

  private init() {
    let center = NotificationCenter.default
    center.addObserver(
      self,
      selector: #selector(keyboardWillChange(_:)),
      name: UIResponder.keyboardWillChangeFrameNotification,
      object: nil
    )
    center.addObserver(
      self,
      selector: #selector(keyboardWillHide(_:)),
      name: UIResponder.keyboardWillHideNotification,
      object: nil
    )
  }

  private var reduceMotion: Bool { UIAccessibility.isReduceMotionEnabled }

  // MARK: - API

  func show(_ config: ToastConfig) {
    if let existing = toasts.first(where: { $0.id == config.id && !$0.isExiting }) {
      existing.update(config)
      return
    }

    for toast in toasts where !toast.isExiting {
      toast.exit(reason: .replaced, animated: true, reduceMotion: reduceMotion)
    }
    for toast in toasts where toast.id == config.id {
      toast.isSilenced = true
    }

    guard let root = ensureWindow() else {
      reportFailed(id: config.id)
      return
    }
    let toast = ToastController(config: config, delegate: self)
    toasts.append(toast)
    root.addSubview(toast.clipView)
    toast.enter(reduceMotion: reduceMotion)
  }

  /// Tells JS a toast it asked for never showed, so it can let go of it: no
  /// other event will ever come for that id.
  func reportFailed(id: String) {
    emit?(id, "dismiss", ["reason": ToastDismissReason.failed.rawValue])
  }

  func update(_ config: ToastConfig) {
    toasts.first(where: { $0.id == config.id && !$0.isExiting })?.update(config)
  }

  func hide(id: String) {
    for toast in toasts where toast.id == id {
      toast.exit(reason: .programmatic, animated: true, reduceMotion: reduceMotion)
    }
  }

  func hideAll() {
    for toast in toasts {
      toast.exit(reason: .programmatic, animated: true, reduceMotion: reduceMotion)
    }
  }

  func setInsets(top: CGFloat, bottom: CGFloat) {
    guard top != insetTop || bottom != insetBottom else { return }
    insetTop = top
    insetBottom = bottom
    toasts.forEach { $0.updateEdge(animated: true) }
  }

  // MARK: - Window

  private func ensureWindow() -> ToastRootView? {
    if let window, let root = window.rootViewController?.view as? ToastRootView {
      window.isHidden = false
      return root
    }

    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first else {
      return nil
    }

    let window = ToastWindow(windowScene: scene)
    window.windowLevel = .alert + 1
    window.backgroundColor = .clear
    let controller = ToastRootViewController()
    window.rootViewController = controller
    controller.rootView.onLayout = { [weak self] in
      self?.toasts.forEach { $0.containerDidLayout() }
    }
    window.isHidden = false
    self.window = window
    // The safe area is only known once laid out, and the first toast needs it.
    controller.view.layoutIfNeeded()
    return controller.rootView
  }

  // MARK: - Keyboard

  @objc private func keyboardWillChange(_ notification: Notification) {
    guard let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
    let screen = window?.windowScene?.screen.bounds ?? UIScreen.main.bounds
    keyboardHeight = max(0, screen.maxY - frame.minY)
    toasts.forEach { $0.updateEdge(animated: true) }
  }

  @objc private func keyboardWillHide(_ notification: Notification) {
    keyboardHeight = 0
    toasts.forEach { $0.updateEdge(animated: true) }
  }

  // MARK: - ToastControllerDelegate

  func toastEdgeOffset(for config: ToastConfig) -> CGFloat {
    let safe = window?.rootViewController?.view.safeAreaInsets ?? .zero
    switch config.position {
    case .bottom:
      let resting = safe.bottom + (config.offset ?? insetBottom)
      return config.avoidKeyboard ? max(resting, keyboardHeight) : resting
    case .top:
      return safe.top + (config.offset ?? insetTop)
    }
  }

  func toast(_ toast: ToastController, emit type: String, extra: [String: Any]) {
    guard !toast.isSilenced else { return }
    emit?(toast.id, type, extra)
  }

  func toastRequestsDismiss(_ toast: ToastController, reason: ToastDismissReason) {
    // A swipe has already carried the card off-screen; it only needs removing.
    toast.exit(reason: reason, animated: reason != .swipe, reduceMotion: reduceMotion)
  }

  func toastDidFinish(_ toast: ToastController) {
    toasts.removeAll { $0 === toast }
    if toasts.isEmpty {
      // Hidden, not torn down: the next toast reuses it.
      window?.isHidden = true
    }
  }
}
