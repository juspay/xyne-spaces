/**
 * A small SAX-style XML tokenizer, sufficient for OOXML parts.
 *
 * It is a tokenizer, not a validator: it assumes well-formed input and never
 * resolves DTDs or external entities (so there is no entity-expansion attack
 * surface). Element names are reported without their namespace prefix, since
 * producers are free to choose any prefix; attribute names are kept verbatim.
 */

export type Attrs = Record<string, string>

export interface XmlHandler {
  open?(name: string, attrs: Attrs): void
  close?(name: string): void
  text?(text: string): void
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    }
    return ENTITIES[body] ?? whole
  })
}

const localName = (name: string): string => {
  const i = name.indexOf(':')
  return i < 0 ? name : name.slice(i + 1)
}

const ATTR_RE = /([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

export function parseXml(src: string, h: XmlHandler): void {
  const n = src.length
  let i = 0
  while (i < n) {
    const lt = src.indexOf('<', i)
    if (lt < 0) {
      h.text?.(decodeEntities(src.slice(i)))
      break
    }
    if (lt > i) h.text?.(decodeEntities(src.slice(i, lt)))
    const next = src.charCodeAt(lt + 1)
    if (next === 33 /* ! */) {
      if (src.startsWith('<!--', lt)) {
        const end = src.indexOf('-->', lt + 4)
        i = end < 0 ? n : end + 3
      } else if (src.startsWith('<![CDATA[', lt)) {
        const end = src.indexOf(']]>', lt + 9)
        h.text?.(src.slice(lt + 9, end < 0 ? n : end))
        i = end < 0 ? n : end + 3
      } else {
        // DOCTYPE, possibly with an internal subset in brackets.
        let depth = 0
        let j = lt + 2
        for (; j < n; j++) {
          const ch = src[j]
          if (ch === '[') depth++
          else if (ch === ']') depth--
          else if (ch === '>' && depth <= 0) break
        }
        i = j + 1
      }
      continue
    }
    if (next === 63 /* ? */) {
      const end = src.indexOf('?>', lt + 2)
      i = end < 0 ? n : end + 2
      continue
    }
    if (next === 47 /* / */) {
      const end = src.indexOf('>', lt + 2)
      if (end < 0) break
      h.close?.(localName(src.slice(lt + 2, end).trim()))
      i = end + 1
      continue
    }
    // Start tag: find its end, skipping any ">" inside quoted attribute values.
    let end = lt + 1
    let quote = 0
    for (; end < n; end++) {
      const c = src.charCodeAt(end)
      if (quote) {
        if (c === quote) quote = 0
      } else if (c === 34 || c === 39) quote = c
      else if (c === 62) break
    }
    if (end >= n) break
    const selfClosing = src.charCodeAt(end - 1) === 47
    const body = src.slice(lt + 1, selfClosing ? end - 1 : end)
    let nameEnd = 0
    while (nameEnd < body.length && body.charCodeAt(nameEnd) > 32) nameEnd++
    const name = localName(body.slice(0, nameEnd))
    const attrs: Attrs = {}
    if (nameEnd < body.length) {
      ATTR_RE.lastIndex = nameEnd
      let m: RegExpExecArray | null
      while ((m = ATTR_RE.exec(body))) attrs[m[1]!] = decodeEntities(m[2] ?? m[3] ?? '')
    }
    h.open?.(name, attrs)
    if (selfClosing) h.close?.(name)
    i = end + 1
  }
}

/** Characters XML 1.0 cannot carry at all, even escaped. */
const ILLEGAL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F￾￿]/g

export function escapeXml(s: string): string {
  return s
    .replace(ILLEGAL_RE, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** XML Schema booleans: "1"/"true" are true; an absent attribute takes `dflt`. */
export function xmlBool(v: string | undefined, dflt = false): boolean {
  if (v === undefined) return dflt
  return v === '1' || v === 'true' || v === 'on'
}

/** OOXML string escapes: "_x000D_" stands for U+000D, and "_x005F_" escapes the underscore itself. */
export function decodeOoxmlEscapes(s: string): string {
  if (!s.includes('_x')) return s
  return s.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
}

export function encodeOoxmlEscapes(s: string): string {
  return s.replace(/_x(?=[0-9A-Fa-f]{4}_)/g, '_x005F_x').replace(/\r/g, '_x000D_')
}
