import CoreGraphics
import Foundation

/**
 * SVG path data (`d`) to a `CGPath`, for the toast's vector icons.
 *
 * Every command of the spec, absolute and relative, including the compact
 * forms icon sets ship with: numbers run together (`.5.5`), signs as
 * separators (`1-2`), and arc flags packed without spaces (`a1 1 0 011 1`).
 * Android parses the same strings with the platform's `PathParser`.
 */
enum ToastPath {
  static func parse(_ data: String) -> CGPath {
    var scanner = Scanner(Array(data.utf8))
    let path = CGMutablePath()
    var current = CGPoint.zero
    var subpathStart = CGPoint.zero
    var lastControl: CGPoint?
    var lastCommand: UInt8 = 0

    while let command = scanner.nextCommand(previous: lastCommand) {
      let relative = command >= 97 // lowercase
      let base = relative ? current : .zero
      let upper = relative ? command - 32 : command

      func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
        CGPoint(x: base.x + x, y: base.y + y)
      }

      switch upper {
      case UInt8(ascii: "M"):
        guard let x = scanner.number(), let y = scanner.number() else { return path }
        current = point(x, y)
        subpathStart = current
        path.move(to: current)
        lastControl = nil
        // Further pairs after a move are implicit line-tos.
        lastCommand = relative ? UInt8(ascii: "l") : UInt8(ascii: "L")
        continue

      case UInt8(ascii: "L"):
        guard let x = scanner.number(), let y = scanner.number() else { return path }
        current = point(x, y)
        path.addLine(to: current)
        lastControl = nil

      case UInt8(ascii: "H"):
        guard let x = scanner.number() else { return path }
        current = CGPoint(x: (relative ? current.x : 0) + x, y: current.y)
        path.addLine(to: current)
        lastControl = nil

      case UInt8(ascii: "V"):
        guard let y = scanner.number() else { return path }
        current = CGPoint(x: current.x, y: (relative ? current.y : 0) + y)
        path.addLine(to: current)
        lastControl = nil

      case UInt8(ascii: "C"):
        guard let x1 = scanner.number(), let y1 = scanner.number(),
              let x2 = scanner.number(), let y2 = scanner.number(),
              let x = scanner.number(), let y = scanner.number() else { return path }
        let c2 = point(x2, y2)
        current = point(x, y)
        path.addCurve(to: current, control1: point(x1, y1), control2: c2)
        lastControl = c2

      case UInt8(ascii: "S"):
        guard let x2 = scanner.number(), let y2 = scanner.number(),
              let x = scanner.number(), let y = scanner.number() else { return path }
        let c1 = isCubic(lastCommand) ? reflect(lastControl, about: current) : current
        let c2 = point(x2, y2)
        current = point(x, y)
        path.addCurve(to: current, control1: c1, control2: c2)
        lastControl = c2

      case UInt8(ascii: "Q"):
        guard let x1 = scanner.number(), let y1 = scanner.number(),
              let x = scanner.number(), let y = scanner.number() else { return path }
        let c = point(x1, y1)
        current = point(x, y)
        path.addQuadCurve(to: current, control: c)
        lastControl = c

      case UInt8(ascii: "T"):
        guard let x = scanner.number(), let y = scanner.number() else { return path }
        let c = isQuadratic(lastCommand) ? reflect(lastControl, about: current) : current
        current = point(x, y)
        path.addQuadCurve(to: current, control: c)
        lastControl = c

      case UInt8(ascii: "A"):
        guard let rx = scanner.number(), let ry = scanner.number(),
              let rotation = scanner.number(),
              let largeArc = scanner.flag(), let sweep = scanner.flag(),
              let x = scanner.number(), let y = scanner.number() else { return path }
        let end = point(x, y)
        addArc(to: path, from: current, to: end, rx: rx, ry: ry, rotation: rotation, largeArc: largeArc, sweep: sweep)
        current = end
        lastControl = nil

      case UInt8(ascii: "Z"):
        path.closeSubpath()
        current = subpathStart
        lastControl = nil

      default:
        return path
      }
      lastCommand = command
    }
    return path
  }

  private static func isCubic(_ command: UInt8) -> Bool {
    [UInt8(ascii: "C"), UInt8(ascii: "c"), UInt8(ascii: "S"), UInt8(ascii: "s")].contains(command)
  }

  private static func isQuadratic(_ command: UInt8) -> Bool {
    [UInt8(ascii: "Q"), UInt8(ascii: "q"), UInt8(ascii: "T"), UInt8(ascii: "t")].contains(command)
  }

  private static func reflect(_ point: CGPoint?, about center: CGPoint) -> CGPoint {
    guard let point else { return center }
    return CGPoint(x: 2 * center.x - point.x, y: 2 * center.y - point.y)
  }

  /**
   * An elliptical arc as cubic Béziers: the endpoint form converted to the
   * centre form (SVG spec, appendix F.6), then split into quarter turns.
   */
  private static func addArc(
    to path: CGMutablePath,
    from p0: CGPoint,
    to p1: CGPoint,
    rx rxIn: CGFloat,
    ry ryIn: CGFloat,
    rotation degrees: CGFloat,
    largeArc: Bool,
    sweep: Bool
  ) {
    var rx = abs(rxIn)
    var ry = abs(ryIn)
    if p0 == p1 { return }
    if rx == 0 || ry == 0 {
      path.addLine(to: p1)
      return
    }

    let phi = degrees * .pi / 180
    let cosPhi = cos(phi)
    let sinPhi = sin(phi)

    let dx = (p0.x - p1.x) / 2
    let dy = (p0.y - p1.y) / 2
    let x1p = cosPhi * dx + sinPhi * dy
    let y1p = -sinPhi * dx + cosPhi * dy

    // Radii too small to reach the endpoint are scaled up until they do.
    let lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
    if lambda > 1 {
      let scale = sqrt(lambda)
      rx *= scale
      ry *= scale
    }

    let numerator = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
    let denominator = rx * rx * y1p * y1p + ry * ry * x1p * x1p
    var coefficient = denominator == 0 ? 0 : sqrt(max(0, numerator / denominator))
    if largeArc == sweep { coefficient = -coefficient }

    let cxp = coefficient * rx * y1p / ry
    let cyp = -coefficient * ry * x1p / rx
    let cx = cosPhi * cxp - sinPhi * cyp + (p0.x + p1.x) / 2
    let cy = sinPhi * cxp + cosPhi * cyp + (p0.y + p1.y) / 2

    func angle(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat {
      let sign: CGFloat = ux * vy - uy * vx < 0 ? -1 : 1
      let dot = ux * vx + uy * vy
      let length = sqrt(ux * ux + uy * uy) * sqrt(vx * vx + vy * vy)
      return sign * acos(max(-1, min(1, dot / length)))
    }

    let theta1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry)
    var delta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry)
    if !sweep && delta > 0 { delta -= 2 * .pi }
    if sweep && delta < 0 { delta += 2 * .pi }

    let segments = max(1, Int(ceil(abs(delta) / (.pi / 2))))
    let step = delta / CGFloat(segments)
    let handle = 4.0 / 3.0 * tan(step / 4)

    func pointOnEllipse(_ theta: CGFloat) -> CGPoint {
      let x = rx * cos(theta)
      let y = ry * sin(theta)
      return CGPoint(x: cx + cosPhi * x - sinPhi * y, y: cy + sinPhi * x + cosPhi * y)
    }

    func derivative(_ theta: CGFloat) -> CGPoint {
      let x = -rx * sin(theta)
      let y = ry * cos(theta)
      return CGPoint(x: cosPhi * x - sinPhi * y, y: sinPhi * x + cosPhi * y)
    }

    var theta = theta1
    for _ in 0 ..< segments {
      let next = theta + step
      let start = pointOnEllipse(theta)
      let end = pointOnEllipse(next)
      let d1 = derivative(theta)
      let d2 = derivative(next)
      path.addCurve(
        to: end,
        control1: CGPoint(x: start.x + handle * d1.x, y: start.y + handle * d1.y),
        control2: CGPoint(x: end.x - handle * d2.x, y: end.y - handle * d2.y)
      )
      theta = next
    }
  }
}

/** Reads commands and numbers from path data, tolerant of every legal compaction. */
private struct Scanner {
  private let bytes: [UInt8]
  private var index = 0

  init(_ bytes: [UInt8]) {
    self.bytes = bytes
  }

  private static func isCommand(_ byte: UInt8) -> Bool {
    "MmLlHhVvCcSsQqTtAaZz".utf8.contains(byte)
  }

  private mutating func skipSeparators() {
    while index < bytes.count {
      let byte = bytes[index]
      if byte == 32 || byte == 9 || byte == 10 || byte == 13 || byte == 44 {
        index += 1
      } else {
        break
      }
    }
  }

  /**
   * The next command letter, or the previous command repeated when the data
   * goes on with numbers alone, as `l1 2 3 4` means two line-tos.
   */
  mutating func nextCommand(previous: UInt8) -> UInt8? {
    skipSeparators()
    guard index < bytes.count else { return nil }
    let byte = bytes[index]
    if Scanner.isCommand(byte) {
      index += 1
      return byte
    }
    let isNumberStart = (byte >= 48 && byte <= 57) || byte == 45 || byte == 43 || byte == 46
    if isNumberStart && previous != 0 && previous != UInt8(ascii: "Z") && previous != UInt8(ascii: "z") {
      return previous
    }
    return nil
  }

  mutating func number() -> CGFloat? {
    skipSeparators()
    let start = index
    if index < bytes.count && (bytes[index] == 45 || bytes[index] == 43) { index += 1 }
    var sawDigit = false
    var sawDot = false
    while index < bytes.count {
      let byte = bytes[index]
      if byte >= 48 && byte <= 57 {
        sawDigit = true
        index += 1
      } else if byte == 46 && !sawDot {
        sawDot = true
        index += 1
      } else {
        break
      }
    }
    if index < bytes.count && (bytes[index] == 101 || bytes[index] == 69) && sawDigit {
      var lookahead = index + 1
      if lookahead < bytes.count && (bytes[lookahead] == 45 || bytes[lookahead] == 43) { lookahead += 1 }
      if lookahead < bytes.count && bytes[lookahead] >= 48 && bytes[lookahead] <= 57 {
        index = lookahead
        while index < bytes.count && bytes[index] >= 48 && bytes[index] <= 57 { index += 1 }
      }
    }
    guard sawDigit, let text = String(bytes: bytes[start ..< index], encoding: .ascii), let value = Double(text) else {
      index = start
      return nil
    }
    return CGFloat(value)
  }

  /** An arc flag: a single `0` or `1`, which may be packed against what follows. */
  mutating func flag() -> Bool? {
    skipSeparators()
    guard index < bytes.count else { return nil }
    let byte = bytes[index]
    guard byte == 48 || byte == 49 else { return nil }
    index += 1
    return byte == 49
  }
}
