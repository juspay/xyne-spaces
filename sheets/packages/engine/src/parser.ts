import { FormulaSyntaxError, tokenize, type ErrorCode, type RefPoint, type Token } from '@xyne-sheets/core'

/** Formula syntax tree. References are positional (zero-based). */
export type Node =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'bool'; v: boolean }
  | { t: 'err'; v: ErrorCode }
  | { t: 'ref'; sheet?: string; a: RefPoint; b?: RefPoint }
  | { t: 'name'; name: string }
  | { t: 'call'; fn: string; args: (Node | null)[] }
  | { t: 'unary'; op: '+' | '-' | '%'; x: Node }
  | { t: 'binary'; op: BinaryOp; l: Node; r: Node }
  | { t: 'array'; rows: Node[][] }

export type BinaryOp = '+' | '-' | '*' | '/' | '^' | '&' | '=' | '<>' | '<' | '>' | '<=' | '>='

/**
 * Binding powers, following Excel rather than mathematics: unary minus binds
 * tighter than "^" (so -2^2 is 4) and "^" is left-associative (2^3^2 is 64).
 */
const BINARY: Record<BinaryOp, number> = {
  '=': 1,
  '<>': 1,
  '<': 1,
  '>': 1,
  '<=': 1,
  '>=': 1,
  '&': 2,
  '+': 3,
  '-': 3,
  '*': 4,
  '/': 4,
  '^': 5,
}
const PERCENT_BP = 6
const UNARY_BP = 7

/** Pratt parser over the shared lexer. Throws FormulaSyntaxError. */
export function parseFormula(src: string): Node {
  const tokens = tokenize(src).filter((t) => t.type !== 'ws')
  let i = 0
  const peek = (): Token | undefined => tokens[i]
  const fail = (msg: string): never => {
    throw new FormulaSyntaxError(msg, tokens[i]?.start ?? src.length)
  }
  const isPunct = (t: Token | undefined, v: string) => t?.type === 'punct' && t.value === v
  const expectPunct = (v: string) => {
    if (!isPunct(peek(), v)) fail(`Expected "${v}"`)
    i++
  }

  function primary(): Node {
    const t = tokens[i++]
    if (!t) return fail('Unexpected end of formula')
    switch (t.type) {
      case 'number':
        return { t: 'num', v: t.value }
      case 'string':
        return { t: 'str', v: t.value }
      case 'bool':
        return { t: 'bool', v: t.value }
      case 'error':
        return { t: 'err', v: t.value }
      case 'ref':
        return { t: 'ref', a: t.a, ...(t.b ? { b: t.b } : {}), ...(t.sheet !== undefined ? { sheet: t.sheet } : {}) }
      case 'name':
        return { t: 'name', name: t.value }
      case 'func': {
        expectPunct('(')
        const args: (Node | null)[] = []
        if (isPunct(peek(), ')')) {
          i++
          return { t: 'call', fn: t.value, args }
        }
        for (;;) {
          // An empty slot ("IF(a,,b)") is a missing argument, not an error.
          if (isPunct(peek(), ',') || isPunct(peek(), ')')) args.push(null)
          else args.push(expr(0))
          if (isPunct(peek(), ',')) {
            i++
            continue
          }
          expectPunct(')')
          return { t: 'call', fn: t.value, args }
        }
      }
      case 'op':
        if (t.value === '-' || t.value === '+') return { t: 'unary', op: t.value, x: expr(UNARY_BP) }
        i--
        return fail(`Unexpected "${t.value}"`)
      case 'punct':
        if (t.value === '(') {
          const e = expr(0)
          expectPunct(')')
          return e
        }
        if (t.value === '{') {
          const rows: Node[][] = [[]]
          for (;;) {
            rows[rows.length - 1]!.push(expr(0))
            const sep = tokens[i++]
            if (isPunct(sep, ',')) continue
            if (isPunct(sep, ';')) rows.push([])
            else if (isPunct(sep, '}')) break
            else {
              i--
              fail('Expected "," ";" or "}" in array')
            }
          }
          return { t: 'array', rows }
        }
        i--
        return fail(`Unexpected "${t.value}"`)
      default:
        return fail('Unexpected token')
    }
  }

  function expr(minBp: number): Node {
    let left = primary()
    for (;;) {
      const t = peek()
      if (!t || t.type !== 'op') break
      if (t.value === '%') {
        if (PERCENT_BP < minBp) break
        i++
        left = { t: 'unary', op: '%', x: left }
        continue
      }
      const bp = BINARY[t.value]
      if (bp <= minBp) break
      i++
      left = { t: 'binary', op: t.value, l: left, r: expr(bp) }
    }
    return left
  }

  if (tokens.length === 0) throw new FormulaSyntaxError('Empty formula', 0)
  const root = expr(0)
  if (i < tokens.length) fail('Unexpected input after expression')
  return root
}
