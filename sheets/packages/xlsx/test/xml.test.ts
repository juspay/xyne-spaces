import { describe, expect, it } from 'vitest'
import { decodeOoxmlEscapes, encodeOoxmlEscapes, escapeXml, parseXml } from '../src/xml'

function events(src: string): string[] {
  const out: string[] = []
  parseXml(src, {
    open: (n, a) => out.push(`<${n}${Object.entries(a).map(([k, v]) => ` ${k}=${v}`).join('')}>`),
    close: (n) => out.push(`</${n}>`),
    text: (t) => out.push(`"${t}"`),
  })
  return out
}

describe('xml tokenizer', () => {
  it('reports elements, attributes and text', () => {
    expect(events('<?xml version="1.0"?><a x="1" y=\'two\'><b/>hi</a>')).toEqual(['<a x=1 y=two>', '<b>', '</b>', '"hi"', '</a>'])
  })
  it('strips namespace prefixes from element names only', () => {
    expect(events('<x:sheet r:id="rId1" xml:space="preserve"></x:sheet>')).toEqual(['<sheet r:id=rId1 xml:space=preserve>', '</sheet>'])
  })
  it('decodes entities and character references', () => {
    expect(events('<a t="&lt;&amp;&quot;&#65;&#x42;">&gt;&apos;&#x1F600;&unknown;</a>')).toEqual(['<a t=<&"AB>', '">\'😀&unknown;"', '</a>'])
  })
  it('handles CDATA, comments, doctype and ">" inside attributes', () => {
    expect(events('<!DOCTYPE a [<!ENTITY x "y">]><a f="1>0"><!-- <b> --><![CDATA[<raw&>]]></a>')).toEqual(['<a f=1>0>', '"<raw&>"', '</a>'])
  })
  it('survives truncated input', () => {
    expect(() => events('<a><b x="1')).not.toThrow()
    expect(() => events('<a></')).not.toThrow()
  })
  it('escapes for output and drops illegal characters', () => {
    expect(escapeXml('a<b>&"c\u0001\u000b')).toBe('a&lt;b&gt;&amp;&quot;c')
  })
  it('round-trips OOXML _xHHHH_ escapes', () => {
    expect(decodeOoxmlEscapes('a_x000D__x000A_b')).toBe('a\r\nb')
    for (const s of ['line\r\nbreak', 'literal _x0041_ text', '_x005F_']) expect(decodeOoxmlEscapes(encodeOoxmlEscapes(s))).toBe(s)
  })
})
