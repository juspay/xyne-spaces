import UIKit

/** One toast as JavaScript described it, already resolved: no defaults are left to apply. */
struct ToastConfig {
  enum Position {
    case top
    case bottom
  }

  enum Icon {
    case vector(paths: [String], viewBox: CGFloat, fill: Bool, strokeWidth: CGFloat)
    case spinner
    case image(uri: String, tint: Bool, circle: Bool)
  }

  struct Colors {
    var background: UIColor
    var title: UIColor
    var description: UIColor
    var action: UIColor
    var icon: UIColor
  }

  var id: String
  var title: String?
  var description: String?
  /** Ranges of `description` to set in bold, in UTF-16 offsets. */
  var descriptionBold: [NSRange]
  var icon: Icon?
  var iconAnimated: Bool
  var actionLabel: String?
  var actionDismisses: Bool
  var closeButton: Bool
  /** Milliseconds on screen once settled; negative stays until dismissed. */
  var duration: Int
  var swipeToDismiss: Bool
  var pressable: Bool
  var dismissOnPress: Bool
  var position: Position
  /** Distance from the screen edge, past the safe area; `nil` takes the app-wide inset. */
  var offset: CGFloat?
  var avoidKeyboard: Bool
  var colors: Colors
  var titleLines: Int
  var descriptionLines: Int
  var announcement: String

  init?(_ payload: [String: Any]) {
    guard let id = payload["id"] as? String else { return nil }
    self.id = id
    title = ToastConfig.text(payload["title"])
    description = ToastConfig.text(payload["description"])
    guard title != nil || description != nil else { return nil }

    let flat = (payload["descriptionBold"] as? [NSNumber])?.map(\.intValue) ?? []
    descriptionBold = stride(from: 0, to: flat.count - 1, by: 2).map {
      NSRange(location: flat[$0], length: max(0, flat[$0 + 1] - flat[$0]))
    }

    icon = ToastConfig.icon(payload["icon"] as? [String: Any])
    iconAnimated = payload["iconAnimated"] as? Bool ?? true
    actionLabel = ToastConfig.text(payload["actionLabel"])
    actionDismisses = payload["actionDismisses"] as? Bool ?? true
    closeButton = payload["closeButton"] as? Bool ?? false
    duration = (payload["duration"] as? NSNumber)?.intValue ?? 2750
    swipeToDismiss = payload["swipeToDismiss"] as? Bool ?? true
    pressable = payload["pressable"] as? Bool ?? false
    dismissOnPress = payload["dismissOnPress"] as? Bool ?? false
    position = (payload["position"] as? String) == "top" ? .top : .bottom
    offset = (payload["offset"] as? NSNumber).map { CGFloat($0.doubleValue) }
    avoidKeyboard = payload["avoidKeyboard"] as? Bool ?? true
    titleLines = (payload["titleLines"] as? NSNumber)?.intValue ?? 2
    descriptionLines = (payload["descriptionLines"] as? NSNumber)?.intValue ?? 3
    announcement = payload["announcement"] as? String ?? [title, description].compactMap { $0 }.joined(separator: ". ")

    let colors = payload["colors"] as? [String: Any] ?? [:]
    self.colors = Colors(
      background: ToastConfig.color(colors["background"]) ?? UIColor(argb: 0xF5_18_18_18),
      title: ToastConfig.color(colors["title"]) ?? .white,
      description: ToastConfig.color(colors["description"]) ?? .white,
      action: ToastConfig.color(colors["action"]) ?? UIColor(argb: 0xFF_6C_B7_FF),
      icon: ToastConfig.color(colors["icon"]) ?? .white
    )
  }

  /** Whether the layout is the two-line one: a bold title over a description. */
  var isTwoLine: Bool { title != nil && description != nil }

  private static func text(_ value: Any?) -> String? {
    guard let string = value as? String, !string.isEmpty else { return nil }
    return string
  }

  private static func color(_ value: Any?) -> UIColor? {
    guard let number = value as? NSNumber else { return nil }
    return UIColor(argb: UInt32(truncatingIfNeeded: number.int64Value))
  }

  private static func icon(_ payload: [String: Any]?) -> Icon? {
    guard let payload, let kind = payload["kind"] as? String else { return nil }
    switch kind {
    case "vector":
      guard let paths = payload["paths"] as? [String], !paths.isEmpty else { return nil }
      return .vector(
        paths: paths,
        viewBox: CGFloat((payload["viewBox"] as? NSNumber)?.doubleValue ?? 24),
        fill: (payload["style"] as? String) == "fill",
        strokeWidth: CGFloat((payload["strokeWidth"] as? NSNumber)?.doubleValue ?? 2)
      )
    case "spinner":
      return .spinner
    case "image":
      guard let uri = payload["uri"] as? String else { return nil }
      return .image(uri: uri, tint: payload["tint"] as? Bool ?? false, circle: (payload["shape"] as? String) == "circle")
    default:
      return nil
    }
  }
}

extension UIColor {
  /** From the ARGB integer `processColor` produces. */
  convenience init(argb: UInt32) {
    self.init(
      red: CGFloat((argb >> 16) & 0xFF) / 255,
      green: CGFloat((argb >> 8) & 0xFF) / 255,
      blue: CGFloat(argb & 0xFF) / 255,
      alpha: CGFloat((argb >> 24) & 0xFF) / 255
    )
  }
}
