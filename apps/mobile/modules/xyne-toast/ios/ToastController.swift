import UIKit

/** A view that is never the target of a touch itself, only its subviews are. */
class ToastPassthroughView: UIView {
  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    let hit = super.hitTest(point, with: event)
    return hit === self ? nil : hit
  }
}

/** Receives the touches the card does not handle itself: the press and the swipe. */
final class ToastTouchView: UIView {
  var onBegan: ((CGPoint) -> Void)?
  var onMoved: ((CGPoint) -> Void)?
  var onEnded: ((CGPoint, Bool) -> Void)?

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard let touch = touches.first else { return }
    onBegan?(touch.location(in: superview?.superview))
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard let touch = touches.first else { return }
    onMoved?(touch.location(in: superview?.superview))
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard let touch = touches.first else { return }
    onEnded?(touch.location(in: superview?.superview), false)
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard let touch = touches.first else { return }
    onEnded?(touch.location(in: superview?.superview), true)
  }
}

enum ToastDismissReason: String {
  case timeout
  case swipe
  case action
  case close
  case press
  case programmatic
  case replaced
  /// It could not be shown: there was no window scene to show it in.
  case failed
}

protocol ToastControllerDelegate: AnyObject {
  func toastEdgeOffset(for config: ToastConfig) -> CGFloat
  func toast(_ toast: ToastController, emit type: String, extra: [String: Any])
  func toastDidFinish(_ toast: ToastController)
  func toastRequestsDismiss(_ toast: ToastController, reason: ToastDismissReason)
}

/**
 * One toast, from arrival to removal.
 *
 * Views, outermost first:
 * - `clipView` spans the screen down to the edge line — the bottom inset, or
 *   the keyboard — and clips, so the card rises out of that line rather than
 *   sliding across whatever sits below it.
 * - `slideView` carries the enter and exit offset.
 * - `touchView` carries the swipe, and receives the press.
 * - `card` carries the press scale.
 */
final class ToastController {
  private enum Phase {
    case entering
    case shown
    case exiting
  }

  /** Card press scale: 2% smaller, in 80ms; back with an overshoot over 350ms. */
  private static let pressedScale: CGFloat = 0.98
  private static let touchSlop: CGFloat = 8
  /** A fling sends the toast away past 2000px/s, measured in pixels as Android does. */
  private static var flingVelocity: CGFloat { 2000 / UIScreen.main.scale }

  let clipView = ToastPassthroughView()
  private let slideView = ToastPassthroughView()
  private let touchView = ToastTouchView()
  let card = ToastCardView()

  private(set) var config: ToastConfig
  private weak var delegate: ToastControllerDelegate?
  private var phase: Phase = .entering
  private var dismissReason: ToastDismissReason?

  /** The enter and exit offset, away from the edge: 0 when resting. */
  private var inOut: CGFloat = 0
  /** The distance of the edge line from the screen edge, as currently drawn. */
  private var edge: CGFloat = 0
  private var cardHeight: CGFloat = 0

  private lazy var slideAnimator = ToastAnimator.spring(stiffness: 400, dampingRatio: 0.8) { [weak self] value in
    self?.setInOut(value)
  }
  private lazy var fadeAnimator = ToastAnimator.tween(duration: 0.2, curve: .decelerate) { [weak self] value in
    self?.slideView.alpha = value
  }
  private lazy var edgeAnimator = ToastAnimator.spring(stiffness: 900, dampingRatio: 1) { [weak self] value in
    self?.edge = value
    self?.layout()
  }
  private lazy var swipeAnimator = ToastAnimator.tween(duration: 0.2, curve: .accelerateDecelerate) { [weak self] value in
    self?.touchView.transform = CGAffineTransform(translationX: value, y: 0)
  }
  /** Past a third of the width on release: carried the rest of the way off, speeding up. */
  private lazy var swipeOutAnimator = ToastAnimator.tween(duration: 0.2, curve: .accelerate) { [weak self] value in
    self?.touchView.transform = CGAffineTransform(translationX: value, y: 0)
  }
  private lazy var flingAnimator = ToastAnimator.spring(stiffness: 100, dampingRatio: 1) { [weak self] value in
    self?.touchView.transform = CGAffineTransform(translationX: value, y: 0)
  }
  private lazy var pressAnimator = ToastAnimator.tween(duration: 0.08, curve: .accelerateDecelerate) { [weak self] value in
    self?.card.transform = CGAffineTransform(scaleX: value, y: value)
  }

  // Touch state.
  private var pressed = false
  private var wasCanHide = false
  private var scrolling = false
  private var hideAnimationRunning = false
  private var touchStart = CGPoint.zero
  private var swipeStart: CGFloat = 0
  private var samples: [(time: CFTimeInterval, x: CGFloat)] = []

  // Auto-hide.
  private var canHide = false
  private var hideWork: DispatchWorkItem?

  init(config: ToastConfig, delegate: ToastControllerDelegate) {
    self.config = config
    self.delegate = delegate

    clipView.clipsToBounds = true
    clipView.addSubview(slideView)
    slideView.addSubview(touchView)
    touchView.addSubview(card)

    card.apply(config)
    card.onAction = { [weak self] in self?.actionTapped() }
    card.onClose = { [weak self] in self?.requestDismiss(.close) }

    touchView.onBegan = { [weak self] point in self?.touchBegan(point) }
    touchView.onMoved = { [weak self] point in self?.touchMoved(point) }
    touchView.onEnded = { [weak self] point, cancelled in self?.touchEnded(point, cancelled: cancelled) }

    edge = delegate.toastEdgeOffset(for: config)
  }

  var id: String { config.id }
  var isExiting: Bool { phase == .exiting }
  /**
   * Set once a new toast takes this one's id while it is still leaving: the
   * id lives on in the new one, so this one's remaining events are not sent.
   */
  var isSilenced = false

  // MARK: - Layout

  /** Lays the toast out in its container, at the current edge and offset. */
  func layout() {
    guard let container = clipView.superview else { return }
    let bounds = container.bounds
    let cardWidth = min(bounds.width - ToastMetrics.horizontalInset * 2, ToastMetrics.maxWidth)
    cardHeight = card.sizeThatFits(CGSize(width: cardWidth, height: .greatestFiniteMagnitude)).height

    switch config.position {
    case .bottom:
      clipView.frame = CGRect(x: 0, y: 0, width: bounds.width, height: max(0, bounds.height - edge))
      slideView.frame = CGRect(
        x: (bounds.width - cardWidth) / 2,
        y: clipView.bounds.height - ToastMetrics.verticalInset - cardHeight,
        width: cardWidth,
        height: cardHeight
      )
    case .top:
      clipView.frame = CGRect(x: 0, y: edge, width: bounds.width, height: max(0, bounds.height - edge))
      slideView.frame = CGRect(
        x: (bounds.width - cardWidth) / 2,
        y: ToastMetrics.verticalInset,
        width: cardWidth,
        height: cardHeight
      )
    }

    // Frames are set under an identity transform, then the motion is put back.
    let swipe = touchView.transform
    let scale = card.transform
    touchView.transform = .identity
    card.transform = .identity
    touchView.frame = slideView.bounds
    card.frame = touchView.bounds
    touchView.transform = swipe
    card.transform = scale
    applyInOut()
  }

  /** How far the card travels to be wholly past the edge: its height and both insets. */
  private var travel: CGFloat { cardHeight + ToastMetrics.verticalInset * 2 }

  private func setInOut(_ value: CGFloat) {
    inOut = value
    applyInOut()
  }

  private func applyInOut() {
    let sign: CGFloat = config.position == .bottom ? 1 : -1
    slideView.transform = CGAffineTransform(translationX: 0, y: inOut * sign)
  }

  /**
   * The container was laid out — a rotation, or the safe area arriving. Takes
   * the edge as it now is, unless a spring is already carrying it there.
   */
  func containerDidLayout() {
    if !edgeAnimator.isRunning {
      edge = delegate?.toastEdgeOffset(for: config) ?? edge
    }
    layout()
  }

  /** The edge moved — the keyboard, or the inset. Follows it on a stiff spring that does not bounce. */
  func updateEdge(animated: Bool) {
    let target = delegate?.toastEdgeOffset(for: config) ?? edge
    if abs(target - edge) < 0.5 && !edgeAnimator.isRunning { return }
    if animated && phase != .exiting {
      if edgeAnimator.isRunning {
        edgeAnimator.retarget(target)
      } else {
        edgeAnimator.start(from: edge, to: target)
      }
    } else {
      edgeAnimator.cancel()
      edge = target
      layout()
    }
  }

  // MARK: - Arrival and departure

  func enter(reduceMotion: Bool) {
    layout()
    delegate?.toast(self, emit: "show", extra: [:])
    UIAccessibility.post(notification: .announcement, argument: config.announcement)

    if config.iconAnimated && config.icon != nil {
      card.iconView.playEntrance()
    }

    if reduceMotion {
      setInOut(0)
      fadeAnimator.start(from: 0, to: 1) { [weak self] finished in
        if finished { self?.didEnter() }
      }
      return
    }

    setInOut(travel)
    slideAnimator.start(from: travel, to: 0) { [weak self] finished in
      if finished { self?.didEnter() }
    }
  }

  private func didEnter() {
    guard phase == .entering else { return }
    phase = .shown
    if !pressed { setCanHide(true) }
  }

  /** Leaves. Animated, it slides back past the edge; otherwise it is simply gone. */
  func exit(reason: ToastDismissReason, animated: Bool, reduceMotion: Bool) {
    guard phase != .exiting else { return }
    phase = .exiting
    dismissReason = reason
    setCanHide(false)
    touchView.isUserInteractionEnabled = false
    card.iconView.stopEntrance()
    pressAnimator.cancel()
    edgeAnimator.cancel()

    guard animated else {
      finish()
      return
    }

    if reduceMotion {
      fadeAnimator.start(from: slideView.alpha, to: 0) { [weak self] _ in self?.finish() }
      return
    }

    slideAnimator.start(from: inOut, to: travel, velocity: slideAnimator.isRunning ? slideAnimator.velocity : 0) { [weak self] _ in
      self?.finish()
    }
  }

  private func finish() {
    slideAnimator.cancel()
    fadeAnimator.cancel()
    swipeAnimator.cancel()
    swipeOutAnimator.cancel()
    flingAnimator.cancel()
    clipView.removeFromSuperview()
    delegate?.toast(self, emit: "dismiss", extra: ["reason": (dismissReason ?? .programmatic).rawValue])
    delegate?.toastDidFinish(self)
  }

  /** New content for the same toast, crossfaded, with the card resizing to fit. */
  func update(_ next: ToastConfig) {
    let previous = config
    config = next

    if let snapshot = card.snapshotView(afterScreenUpdates: false) {
      snapshot.frame = card.frame
      touchView.addSubview(snapshot)
      UIView.animate(withDuration: 0.15, delay: 0, options: [.curveEaseOut], animations: {
        snapshot.alpha = 0
      }, completion: { _ in snapshot.removeFromSuperview() })
    }

    card.apply(next)
    card.alpha = 0
    UIView.animate(withDuration: 0.25, delay: 0, options: [.curveEaseOut, .beginFromCurrentState], animations: {
      self.card.alpha = 1
      self.layout()
      self.card.layoutIfNeeded()
    })

    if next.iconAnimated, next.icon != nil, !ToastController.sameIconKind(previous.icon, next.icon) {
      card.iconView.playEntrance()
    }
    UIAccessibility.post(notification: .announcement, argument: next.announcement)

    // The new duration counts from now.
    if canHide {
      setCanHide(false)
      setCanHide(true)
    }
    updateEdge(animated: true)
  }

  private static func sameIconKind(_ a: ToastConfig.Icon?, _ b: ToastConfig.Icon?) -> Bool {
    switch (a, b) {
    case (.spinner, .spinner): return true
    case let (.vector(pathsA, _, _, _), .vector(pathsB, _, _, _)): return pathsA == pathsB
    case let (.image(uriA, _, _), .image(uriB, _, _)): return uriA == uriB
    default: return false
    }
  }

  // MARK: - Auto-hide

  /** Runs the clock only while the toast is settled and untouched. */
  private func setCanHide(_ value: Bool) {
    let next = value && phase == .shown
    guard next != canHide else { return }
    canHide = next
    hideWork?.cancel()
    hideWork = nil
    guard next, config.duration >= 0 else { return }
    let work = DispatchWorkItem { [weak self] in self?.requestDismiss(.timeout) }
    hideWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(config.duration), execute: work)
  }

  private func requestDismiss(_ reason: ToastDismissReason) {
    delegate?.toastRequestsDismiss(self, reason: reason)
  }

  private func actionTapped() {
    guard phase != .exiting else { return }
    delegate?.toast(self, emit: "action", extra: [:])
    if config.actionDismisses {
      requestDismiss(.action)
    }
  }

  // MARK: - Touch

  private var swipeWidth: CGFloat { clipView.bounds.width }

  private func touchBegan(_ point: CGPoint) {
    guard phase != .exiting, !hideAnimationRunning else { return }
    swipeAnimator.cancel()
    pressed = true
    scrolling = false
    touchStart = point
    swipeStart = touchView.transform.tx
    samples = [(CACurrentMediaTime(), point.x)]
    wasCanHide = phase == .shown
    setCanHide(false)
    if config.pressable {
      pressAnimator.start(from: currentScale, to: ToastController.pressedScale)
    }
  }

  private func touchMoved(_ point: CGPoint) {
    guard pressed else { return }
    let dx = point.x - touchStart.x
    let dy = point.y - touchStart.y
    if hypot(dx, dy) > ToastController.touchSlop { scrolling = true }
    samples.append((CACurrentMediaTime(), point.x))
    if samples.count > 6 { samples.removeFirst() }

    guard wasCanHide, config.swipeToDismiss else { return }
    touchView.transform = CGAffineTransform(translationX: swipeStart + dx, y: 0)
  }

  private func touchEnded(_ point: CGPoint, cancelled: Bool) {
    guard pressed else { return }
    pressed = false
    let translation = touchView.transform.tx
    var hidden = false

    if wasCanHide && config.swipeToDismiss && !hideAnimationRunning {
      let velocity = currentVelocity()
      if scrolling && abs(velocity) > ToastController.flingVelocity {
        fling(velocity: velocity)
        hidden = true
      } else if abs(translation) > swipeWidth / 3 {
        let target = translation < 0 ? -swipeWidth : swipeWidth
        hideAnimationRunning = true
        swipeOutAnimator.start(from: translation, to: target) { [weak self] finished in
          if finished { self?.requestDismiss(.swipe) }
        }
        hidden = true
      } else if translation != 0 {
        swipeAnimator.start(from: translation, to: 0)
      }
    }

    if config.pressable {
      // Back to full size with a slight overshoot, as a released button does.
      let release = ToastAnimator.tween(duration: 0.35, curve: .overshoot(1.5)) { [weak self] value in
        self?.card.transform = CGAffineTransform(scaleX: value, y: value)
      }
      pressAnimator.cancel()
      pressAnimator = release
      release.start(from: currentScale, to: 1)
    }

    if !hidden && !cancelled && !scrolling && config.pressable && touchView.bounds.contains(touchView.convert(point, from: touchView.superview?.superview)) {
      delegate?.toast(self, emit: "press", extra: [:])
      if config.dismissOnPress {
        requestDismiss(.press)
        return
      }
    }

    if !hidden { setCanHide(true) }
  }

  private var currentScale: CGFloat { card.transform.a }

  private func currentVelocity() -> CGFloat {
    guard let first = samples.first, let last = samples.last, last.time > first.time else { return 0 }
    return (last.x - first.x) / CGFloat(last.time - first.time)
  }

  /** Thrown off-screen: a slow, undamped spring toward twice the width, cut off once past it. */
  private func fling(velocity: CGFloat) {
    hideAnimationRunning = true
    let width = swipeWidth
    let target = (velocity < 0 ? -1 : 1) * width * 2
    flingAnimator.shouldStop = { abs($0) > width }
    flingAnimator.start(from: touchView.transform.tx, to: target, velocity: velocity) { [weak self] _ in
      self?.requestDismiss(.swipe)
    }
  }
}
