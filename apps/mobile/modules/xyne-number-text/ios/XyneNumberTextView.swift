import ExpoModulesCore
import UIKit

/**
 * A number that rolls the digits that change, as Telegram counts the chats
 * selected in its chat list.
 *
 * Telegram's `NumberTextView` (Android) on Core Animation. The rules are the
 * same — each character is its own piece, characters that stay the same keep
 * still, and each one that changes slides a full line out while its
 * replacement slides a full line in, the two cross-fading; up for a smaller
 * number, down for a larger one. So are the numbers: 150ms (180 with the `#`),
 * a full line of travel (4pt with the `#`), and accelerate-decelerate easing.
 *
 * Telegram redraws every frame; here each character is a layer and the slide
 * and fade are layer animations, which the render server runs on its own. Once
 * a value is set, nothing on any app thread is involved until it lands.
 *
 * Props arrive one at a time; `applyProps` runs once they have all landed, so
 * a new size and a new value in the same render read as one change.
 */
final class XyneNumberTextView: ExpoView {
  /** One character: its layer, and how far it moves the next one along. */
  private struct Letter {
    let layer: GlyphLayer
    let advance: CGFloat
  }

  private var letters: [Letter] = []
  private var oldLetters: [Letter?] = []
  private var currentNumber = 1
  private var addNumber = false
  private var centered = false
  private var textWidth: CGFloat = 0
  private var oldTextWidth: CGFloat = 0
  /** The roll in flight: `-1` or `1` at its start, as Telegram's `progress`; `0` at rest. */
  private var direction: CGFloat = 0
  /** Bumped by every change, so a roll that was cut short does not tidy up after the next one. */
  private var generation = 0

  private var font = XyneNumberTextView.font(size: XyneNumberTextView.defaultFontSize, weight: XyneNumberTextView.defaultFontWeight)
  private var color = UIColor.black

  // Props as set, applied together in `applyProps`.
  private var pendingValue: Int?
  private var hasShownValue = false
  private var animatedProp = true
  private var fontSize = XyneNumberTextView.defaultFontSize
  private var fontWeight = XyneNumberTextView.defaultFontWeight
  private var hashPrefix = false
  private var maxValue: Int?
  private var typographyChanged = true

  static let defaultFontSize: CGFloat = 18
  /** Telegram's `AndroidUtilities.bold()` is medium, not bold. */
  static let defaultFontWeight = 500

  func setValue(_ value: Int) {
    pendingValue = value
  }

  func setAnimated(_ animated: Bool) {
    animatedProp = animated
  }

  func setFontSize(_ size: CGFloat) {
    guard size != fontSize else { return }
    fontSize = size
    typographyChanged = true
  }

  func setFontWeight(_ weight: Int) {
    guard weight != fontWeight else { return }
    fontWeight = weight
    typographyChanged = true
  }

  func setHashPrefix(_ enabled: Bool) {
    guard enabled != hashPrefix else { return }
    hashPrefix = enabled
    typographyChanged = true
  }

  /** Above `max` the number reads `max+`, as a badge caps at 99+. Not in Telegram's view. */
  func setMax(_ max: Int?) {
    guard max != maxValue else { return }
    maxValue = max
    typographyChanged = true
  }

  func setCenterAlign(_ center: Bool) {
    guard center != centered else { return }
    centered = center
    layoutLetters()
  }

  func setTextColor(_ color: UIColor) {
    self.color = color
    withoutActions {
      for letter in letters { letter.layer.foregroundColor = color.cgColor }
      for letter in oldLetters { letter?.layer.foregroundColor = color.cgColor }
    }
  }

  /**
   * After every batch of props. A change of type rebuilds the characters in
   * place, as Telegram's `setTextSize` and `setTypeface` do; then the value is
   * set, animated only once one has been shown — the first one simply appears,
   * as the count does when Telegram's selection header opens.
   */
  func applyProps() {
    if typographyChanged {
      typographyChanged = false
      font = Self.font(size: fontSize, weight: fontWeight)
      addNumber = hashPrefix
      finishRoll()
      for letter in letters { letter.layer.removeFromSuperlayer() }
      letters.removeAll()
      setNumber(currentNumber, animated: false)
    }
    guard let value = pendingValue else { return }
    setNumber(value, animated: animatedProp && hasShownValue)
    hasShownValue = true
  }

  private func setNumber(_ number: Int, animated: Bool) {
    // The text, not the number: two numbers past `max` read the same, and
    // neither rolls. Still the later one is the one compared against next.
    if format(currentNumber) == format(number) && animated {
      currentNumber = number
      return
    }
    // Telegram cancels the roll in flight: what was leaving goes at once, and
    // what was arriving is where it was headed, ready to leave in turn.
    finishRoll()
    oldLetters = letters.map { Optional($0) }
    letters.removeAll()
    let oldText = format(currentNumber)
    let text = format(number)
    let forwardAnimation = addNumber ? number < currentNumber : number > currentNumber
    var replace = false
    textWidth = measure(text)
    oldTextWidth = measure(oldText)
    if centered {
      if textWidth != oldTextWidth {
        replace = true
      }
    }

    currentNumber = number
    let characters = Array(text).map(String.init)
    let oldCharacters = Array(oldText).map(String.init)
    for (a, ch) in characters.enumerated() {
      let oldCh = !oldLetters.isEmpty && a < oldCharacters.count ? oldCharacters[a] : nil
      if !replace, let oldCh, oldCh == ch {
        letters.append(oldLetters[a]!)
        oldLetters[a] = nil
      } else {
        if replace && oldCh == nil {
          oldLetters.append(makeLetter(""))
        }
        letters.append(makeLetter(ch))
      }
    }

    if animated && !oldLetters.isEmpty {
      direction = forwardAnimation ? -1 : 1
      layoutLetters()
      startRoll(duration: addNumber ? 0.18 : 0.15)
    } else {
      removeOldLetters()
      layoutLetters()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    layoutLetters()
  }

  // MARK: - Layout

  /** Where Telegram's `onDraw` puts each character, at rest. The roll moves them from here. */
  private func layoutLetters() {
    guard !letters.isEmpty else { return }
    let height = lineHeight
    let scale = max(traitCollection.displayScale, 1)

    var x: CGFloat = 0
    var oldDx: CGFloat = 0
    if centered {
      x = (bounds.width - textWidth) / 2
      oldDx = (bounds.width - oldTextWidth) / 2 - x
    }
    let top = (bounds.height - height) / 2
    let count = max(letters.count, oldLetters.count)
    withoutActions {
      for a in 0..<count {
        let old = a < oldLetters.count ? oldLetters[a] : nil
        let letter = a < letters.count ? letters[a] : nil
        if let old {
          place(old.layer, x: x + oldDx, top: top, width: old.advance, height: height, scale: scale)
        }
        if let letter {
          place(letter.layer, x: x, top: top, width: letter.advance, height: height, scale: scale)
        }
        x += letter?.advance ?? (old!.advance + 1)
        if let letter, let old {
          oldDx += old.advance - letter.advance
        }
      }
    }
  }

  private func place(_ layer: CALayer, x: CGFloat, top: CGFloat, width: CGFloat, height: CGFloat, scale: CGFloat) {
    if layer.superlayer == nil { self.layer.addSublayer(layer) }
    // A letter made before the view had a window was drawn at 1x; redraw it sharp.
    if layer.contentsScale != scale {
      layer.contentsScale = scale
      layer.setNeedsDisplay()
    }
    layer.frame = CGRect(x: x, y: top, width: ceil(width), height: height)
  }

  // MARK: - The roll

  /**
   * Telegram's `onDraw` at the two ends of its `progress`, as layer
   * animations. Going up (`direction` -1): an old character falls a line and
   * fades out, and its replacement drops in from a line above — as does a
   * character that is new at the end, like the second digit of 10. Going down
   * (`direction` 1): an old character rises a line and fades out, and its
   * replacement comes up from a line below. A character that stays the same
   * does not move.
   */
  private func startRoll(duration: CFTimeInterval) {
    generation += 1
    let rollGeneration = generation
    let travel = addNumber ? 4 : lineHeight
    let rising = direction > 0
    let count = max(letters.count, oldLetters.count)

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    CATransaction.setCompletionBlock { [weak self] in
      guard let self, self.generation == rollGeneration else { return }
      self.direction = 0
      self.removeOldLetters()
    }
    for a in 0..<count {
      let old = a < oldLetters.count ? oldLetters[a] : nil
      let letter = a < letters.count ? letters[a] : nil
      if let old {
        slide(old.layer, fromY: 0, toY: rising ? -travel : travel, fromOpacity: 1, toOpacity: 0, duration: duration)
      }
      guard let letter else { continue }
      let arrives = rising ? old != nil : (a == count - 1 || old != nil)
      if arrives {
        slide(letter.layer, fromY: rising ? travel : -travel, toY: 0, fromOpacity: 0, toOpacity: 1, duration: duration)
      } else {
        letter.layer.opacity = 1
        letter.layer.transform = CATransform3DIdentity
      }
    }
    CATransaction.commit()
  }

  /** Leaves the layer where the slide ends, so it stays there once the animation is gone. */
  private func slide(_ layer: CALayer, fromY: CGFloat, toY: CGFloat, fromOpacity: Float, toOpacity: Float, duration: CFTimeInterval) {
    layer.transform = CATransform3DMakeTranslation(0, toY, 0)
    layer.opacity = toOpacity

    let move = CABasicAnimation(keyPath: "transform.translation.y")
    move.fromValue = fromY
    move.toValue = toY
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = fromOpacity
    fade.toValue = toOpacity
    for animation in [move, fade] {
      animation.duration = duration
      animation.timingFunction = Self.accelerateDecelerate
    }
    layer.add(move, forKey: "roll.move")
    layer.add(fade, forKey: "roll.fade")
  }

  /** Cuts the roll in flight short: everything lands where it was headed. */
  private func finishRoll() {
    generation += 1
    direction = 0
    removeOldLetters()
    withoutActions {
      for letter in letters {
        letter.layer.removeAllAnimations()
        letter.layer.transform = CATransform3DIdentity
        letter.layer.opacity = 1
      }
    }
  }

  private func removeOldLetters() {
    for letter in oldLetters {
      guard let letter else { continue }
      // A character that stayed is in `letters` too, and keeps its layer.
      if !letters.contains(where: { $0.layer === letter.layer }) {
        letter.layer.removeAllAnimations()
        letter.layer.removeFromSuperlayer()
      }
    }
    oldLetters.removeAll()
  }

  // MARK: - Text

  /** Telegram's `"%d"` or `"#%d"`, capped at `max`. */
  private func format(_ number: Int) -> String {
    let digits: String
    if let maxValue, number > maxValue {
      digits = "\(maxValue)+"
    } else {
      digits = "\(number)"
    }
    return addNumber ? "#\(digits)" : digits
  }

  private func makeLetter(_ text: String) -> Letter {
    let layer = GlyphLayer()
    layer.string = text
    layer.font = font
    layer.fontSize = font.pointSize
    layer.foregroundColor = color.cgColor
    layer.alignmentMode = .left
    layer.truncationMode = .none
    layer.isWrapped = false
    layer.contentsScale = max(traitCollection.displayScale, 1)
    return Letter(layer: layer, advance: measure(text))
  }

  private func measure(_ text: String) -> CGFloat {
    (text as NSString).size(withAttributes: [.font: font]).width
  }

  /** Ascent to descent, as an Android `StaticLayout` without its padding. */
  private var lineHeight: CGFloat {
    ceil(font.ascender - font.descender)
  }

  private func withoutActions(_ body: () -> Void) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    body()
    CATransaction.commit()
  }

  /**
   * Android's `AccelerateDecelerateInterpolator`, `(1 - cos(πt)) / 2`, as a
   * cubic: the curve CSS calls ease-in-out-sine, within a fraction of a
   * percent of it everywhere.
   */
  private static let accelerateDecelerate = CAMediaTimingFunction(controlPoints: 0.37, 0, 0.63, 1)

  static func font(size: CGFloat, weight: Int) -> UIFont {
    let uiWeight: UIFont.Weight
    switch weight {
    case ..<350: uiWeight = .light
    case ..<450: uiWeight = .regular
    case ..<550: uiWeight = .medium
    case ..<650: uiWeight = .semibold
    case ..<750: uiWeight = .bold
    default: uiWeight = .heavy
    }
    return UIFont.systemFont(ofSize: size, weight: uiWeight)
  }
}

/** A character's layer: placed and faded only on purpose, never by implicit animation. */
private final class GlyphLayer: CATextLayer {
  override func action(forKey event: String) -> CAAction? { nil }
}
