import UIKit

/** Metrics of the card, in points. */
enum ToastMetrics {
  static let horizontalInset: CGFloat = 16
  static let verticalInset: CGFloat = 8
  static let cornerRadius: CGFloat = 16
  static let minHeight: CGFloat = 48
  static let maxWidth: CGFloat = 480

  static let iconSlotWidth: CGFloat = 56
  static let iconSlotHeight: CGFloat = 48
  static let iconSize: CGFloat = 26
  static let imageSize: CGFloat = 30

  /** Where text starts with an icon, and without one. */
  static let textStartWithIcon: CGFloat = 56
  static let twoLineTextStart: CGFloat = 14
  static let singleTextStart: CGFloat = 16
  static let twoLineTextEnd: CGFloat = 12
  static let singleTextEnd: CGFloat = 16
  static let textVerticalMargin: CGFloat = 8

  static let actionFontSize: CGFloat = 14
  static let actionPaddingH: CGFloat = 12
  static let actionPaddingV: CGFloat = 8
  static let actionMargin: CGFloat = 8
  /** How much of the action's width the text may run under: its outer margin. */
  static let actionOverlap: CGFloat = 12

  static let closeSlotWidth: CGFloat = 44
  static let closeGlyph: CGFloat = 18
}

/** The icon slot: a vector glyph, a spinner, or an image. */
final class ToastIconView: UIView {
  private var shapeLayers: [CAShapeLayer] = []
  private var spinner: UIActivityIndicatorView?
  private var imageView: UIImageView?
  private var imageTask: URLSessionDataTask?
  private var popScale: ToastAnimator?
  private var popAlpha: ToastAnimator?
  private var vector: (paths: [CGPath], viewBox: CGFloat, fill: Bool, strokeWidth: CGFloat)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  func configure(_ icon: ToastConfig.Icon, color: UIColor) {
    reset()
    switch icon {
    case let .vector(paths, viewBox, fill, strokeWidth):
      vector = (paths.map(ToastPath.parse), viewBox, fill, strokeWidth)
      for _ in paths {
        let shape = CAShapeLayer()
        shape.lineCap = .round
        shape.lineJoin = .round
        shape.fillColor = fill ? color.cgColor : UIColor.clear.cgColor
        shape.strokeColor = fill ? UIColor.clear.cgColor : color.cgColor
        layer.addSublayer(shape)
        shapeLayers.append(shape)
      }
    case .spinner:
      let spinner = UIActivityIndicatorView(style: .medium)
      spinner.color = color
      spinner.startAnimating()
      addSubview(spinner)
      self.spinner = spinner
    case let .image(uri, tint, circle):
      let imageView = UIImageView()
      imageView.contentMode = .scaleAspectFill
      imageView.clipsToBounds = true
      imageView.layer.cornerRadius = circle ? ToastMetrics.imageSize / 2 : 6
      imageView.tintColor = color
      addSubview(imageView)
      self.imageView = imageView
      load(uri, into: imageView, tint: tint)
    }
    setNeedsLayout()
  }

  private func reset() {
    shapeLayers.forEach { $0.removeFromSuperlayer() }
    shapeLayers = []
    vector = nil
    spinner?.removeFromSuperview()
    spinner = nil
    imageTask?.cancel()
    imageTask = nil
    imageView?.removeFromSuperview()
    imageView = nil
  }

  private func load(_ uri: String, into imageView: UIImageView, tint: Bool) {
    guard let url = URL(string: uri) else { return }
    if url.isFileURL, let image = UIImage(contentsOfFile: url.path) {
      imageView.image = tint ? image.withRenderingMode(.alwaysTemplate) : image
      return
    }
    imageTask = URLSession.shared.dataTask(with: url) { [weak imageView] data, _, _ in
      guard let data, let image = UIImage(data: data) else { return }
      DispatchQueue.main.async {
        imageView?.image = tint ? image.withRenderingMode(.alwaysTemplate) : image
      }
    }
    imageTask?.resume()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let center = CGPoint(x: bounds.midX, y: bounds.midY)

    if let vector {
      let size = ToastMetrics.iconSize
      let scale = size / vector.viewBox
      var transform = CGAffineTransform(translationX: center.x - size / 2, y: center.y - size / 2).scaledBy(x: scale, y: scale)
      for (shape, path) in zip(shapeLayers, vector.paths) {
        shape.frame = bounds
        shape.path = path.copy(using: &transform)
        shape.lineWidth = vector.strokeWidth * scale
      }
    }
    spinner?.center = center
    if let imageView {
      let size = ToastMetrics.imageSize
      imageView.frame = CGRect(x: center.x - size / 2, y: center.y - size / 2, width: size, height: size)
    }
  }

  /**
   * The icon's entrance, as the toast arrives: it springs up from half size
   * while fading in.
   */
  func playEntrance() {
    alpha = 0
    transform = CGAffineTransform(scaleX: 0.5, y: 0.5)
    popAlpha = ToastAnimator.tween(duration: 0.15, curve: .decelerate) { [weak self] value in
      self?.alpha = value
    }
    popScale = ToastAnimator.spring(stiffness: 500, dampingRatio: 0.5) { [weak self] value in
      self?.transform = CGAffineTransform(scaleX: value, y: value)
    }
    popAlpha?.start(from: 0, to: 1)
    popScale?.start(from: 0.5, to: 1)
  }

  func stopEntrance() {
    popAlpha?.cancel()
    popScale?.cancel()
    alpha = 1
    transform = .identity
  }
}

/** A button whose pressed state is a rounded wash of its own colour. */
private final class ToastActionButton: UIButton {
  var washColor: UIColor = .clear

  override var isHighlighted: Bool {
    didSet {
      backgroundColor = isHighlighted ? washColor : .clear
    }
  }
}

/**
 * The toast's card: background, icon, text and buttons, laid out by hand.
 *
 * One text style with a single line of copy (15pt), and another with a title
 * over a description (14pt medium over 13pt). The action sits at the trailing
 * edge, vertically centred, and the text may run under its outer margin.
 */
final class ToastCardView: UIView {
  let iconView = ToastIconView()
  private let titleLabel = UILabel()
  private let descriptionLabel = UILabel()
  private let actionButton = ToastActionButton(type: .custom)
  private let closeButton = UIButton(type: .custom)
  private let closeGlyph = CAShapeLayer()

  private(set) var config: ToastConfig?

  var onAction: (() -> Void)?
  var onClose: (() -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    layer.cornerRadius = ToastMetrics.cornerRadius
    layer.cornerCurve = .continuous

    titleLabel.lineBreakMode = .byTruncatingTail
    descriptionLabel.lineBreakMode = .byTruncatingTail

    actionButton.titleLabel?.font = scaledFont(ToastMetrics.actionFontSize, weight: .medium)
    actionButton.contentEdgeInsets = UIEdgeInsets(
      top: ToastMetrics.actionPaddingV,
      left: ToastMetrics.actionPaddingH,
      bottom: ToastMetrics.actionPaddingV,
      right: ToastMetrics.actionPaddingH
    )
    actionButton.layer.cornerRadius = 6
    actionButton.addTarget(self, action: #selector(actionTapped), for: .touchUpInside)

    let glyph = UIBezierPath()
    glyph.move(to: CGPoint(x: 0, y: 0))
    glyph.addLine(to: CGPoint(x: ToastMetrics.closeGlyph, y: ToastMetrics.closeGlyph))
    glyph.move(to: CGPoint(x: ToastMetrics.closeGlyph, y: 0))
    glyph.addLine(to: CGPoint(x: 0, y: ToastMetrics.closeGlyph))
    closeGlyph.path = glyph.cgPath
    closeGlyph.lineWidth = 2
    closeGlyph.lineCap = .round
    closeGlyph.fillColor = UIColor.clear.cgColor
    closeButton.layer.addSublayer(closeGlyph)
    closeButton.accessibilityLabel = "Dismiss"
    closeButton.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)

    addSubview(iconView)
    addSubview(titleLabel)
    addSubview(descriptionLabel)
    addSubview(actionButton)
    addSubview(closeButton)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  @objc private func actionTapped() {
    onAction?()
  }

  @objc private func closeTapped() {
    onClose?()
  }

  /** Whether a point, in this view's space, lands on one of its buttons. */
  func isOnButton(_ point: CGPoint) -> Bool {
    (!actionButton.isHidden && actionButton.frame.contains(point)) ||
      (!closeButton.isHidden && closeButton.frame.contains(point))
  }

  func apply(_ config: ToastConfig) {
    self.config = config
    backgroundColor = config.colors.background

    if let icon = config.icon {
      iconView.isHidden = false
      iconView.configure(icon, color: config.colors.icon)
    } else {
      iconView.isHidden = true
    }

    if config.isTwoLine {
      titleLabel.font = scaledFont(14, weight: .medium)
      titleLabel.text = config.title
      titleLabel.textColor = config.colors.title
      titleLabel.numberOfLines = config.titleLines
      descriptionLabel.isHidden = false
      descriptionLabel.attributedText = attributed(config.description ?? "", size: 13, color: config.colors.description, bold: config.descriptionBold)
      descriptionLabel.numberOfLines = config.descriptionLines
    } else {
      let single = config.title ?? config.description ?? ""
      let bold = config.title == nil ? config.descriptionBold : []
      titleLabel.attributedText = attributed(single, size: 15, color: config.colors.title, bold: bold)
      titleLabel.numberOfLines = config.title != nil ? config.titleLines : config.descriptionLines
      descriptionLabel.isHidden = true
    }

    if let label = config.actionLabel {
      actionButton.isHidden = false
      actionButton.setTitle(label, for: .normal)
      actionButton.setTitleColor(config.colors.action, for: .normal)
      actionButton.washColor = config.colors.action.withAlphaComponent(0.1)
      actionButton.accessibilityLabel = label
    } else {
      actionButton.isHidden = true
    }

    closeButton.isHidden = !config.closeButton
    closeGlyph.strokeColor = config.colors.icon.withAlphaComponent(0.7).cgColor

    setNeedsLayout()
  }

  private func attributed(_ text: String, size: CGFloat, color: UIColor, bold: [NSRange]) -> NSAttributedString {
    let result = NSMutableAttributedString(
      string: text,
      attributes: [.font: scaledFont(size), .foregroundColor: color]
    )
    let length = (text as NSString).length
    for range in bold where range.location >= 0 && NSMaxRange(range) <= length {
      result.addAttribute(.font, value: scaledFont(size, weight: .semibold), range: range)
    }
    return result
  }

  // MARK: - Layout

  private struct Frames {
    var icon: CGRect
    var title: CGRect
    var description: CGRect
    var action: CGRect
    var close: CGRect
    var height: CGFloat
  }

  private func frames(for width: CGFloat) -> Frames {
    guard let config else {
      return Frames(icon: .zero, title: .zero, description: .zero, action: .zero, close: .zero, height: ToastMetrics.minHeight)
    }

    var trailing: CGFloat = 0
    var close = CGRect.zero
    if config.closeButton {
      trailing += ToastMetrics.closeSlotWidth
      close = CGRect(x: width - trailing, y: 0, width: ToastMetrics.closeSlotWidth, height: 0)
    }

    var action = CGRect.zero
    if config.actionLabel != nil {
      let size = actionButton.sizeThatFits(CGSize(width: width / 2, height: .greatestFiniteMagnitude))
      let buttonWidth = min(size.width, width / 2)
      action = CGRect(
        x: width - trailing - ToastMetrics.actionMargin - buttonWidth,
        y: 0,
        width: buttonWidth,
        height: size.height
      )
      trailing += buttonWidth + ToastMetrics.actionMargin * 2 - ToastMetrics.actionOverlap
    }

    let hasIcon = config.icon != nil
    let start = hasIcon
      ? ToastMetrics.textStartWithIcon
      : (config.isTwoLine ? ToastMetrics.twoLineTextStart : ToastMetrics.singleTextStart)
    let end = (config.isTwoLine ? ToastMetrics.twoLineTextEnd : ToastMetrics.singleTextEnd) + trailing
    let textWidth = max(0, width - start - end)

    let titleHeight = ceil(titleLabel.sizeThatFits(CGSize(width: textWidth, height: .greatestFiniteMagnitude)).height)
    let descriptionHeight = config.isTwoLine
      ? ceil(descriptionLabel.sizeThatFits(CGSize(width: textWidth, height: .greatestFiniteMagnitude)).height)
      : 0
    let textHeight = titleHeight + descriptionHeight
    let height = max(ToastMetrics.minHeight, textHeight + ToastMetrics.textVerticalMargin * 2)
    let textTop = (height - textHeight) / 2

    let icon = CGRect(
      x: 0,
      y: (height - ToastMetrics.iconSlotHeight) / 2,
      width: ToastMetrics.iconSlotWidth,
      height: ToastMetrics.iconSlotHeight
    )
    action.origin.y = (height - action.height) / 2
    close.size.height = height

    return Frames(
      icon: icon,
      title: CGRect(x: start, y: textTop, width: textWidth, height: titleHeight),
      description: CGRect(x: start, y: textTop + titleHeight, width: textWidth, height: descriptionHeight),
      action: action,
      close: close,
      height: height
    )
  }

  override func sizeThatFits(_ size: CGSize) -> CGSize {
    CGSize(width: size.width, height: frames(for: size.width).height)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let frames = frames(for: bounds.width)
    iconView.frame = frames.icon
    titleLabel.frame = frames.title
    descriptionLabel.frame = frames.description
    actionButton.frame = frames.action
    closeButton.frame = frames.close
    closeGlyph.frame = CGRect(
      x: (frames.close.width - ToastMetrics.closeGlyph) / 2,
      y: (frames.close.height - ToastMetrics.closeGlyph) / 2,
      width: ToastMetrics.closeGlyph,
      height: ToastMetrics.closeGlyph
    )
  }
}

/// The system font at `size`, grown or shrunk with the reader's text size
/// setting as body text is. Applied each time the card is configured, so a
/// toast shown after the setting changes follows it.
private func scaledFont(_ size: CGFloat, weight: UIFont.Weight = .regular) -> UIFont {
  UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: size, weight: weight))
}
