import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The architecture, as a test. Each package may import only what is listed
 * here; anything else fails the build. To change a boundary, change this
 * table - deliberately, in review - not an import.
 *
 * Entry points of a feature slice are listed separately ("pivot/model"),
 * because the point of a slice is that its model half never sees React.
 */
const ALLOWED: Record<string, string[]> = {
  // Contracts and shared vocabulary. Depends on nothing.
  core: [],
  // Replaceable layers: each sees only the contracts.
  engine: ['@ysheet/core'],
  'engine-wasm': ['@ysheet/core'],
  xlsx: ['@ysheet/core', 'fflate'],
  // The collaborative kernel and its modules. No engine, no file format, no DOM.
  model: ['@ysheet/core', 'yjs'],
  // The UI shell. No engine, no file format, no optional feature.
  react: ['@ysheet/core', '@ysheet/model', 'react'],
  // Feature slices: compute sees core, model sees the kernel, ui sees the shell.
  'pivot/compute': ['@ysheet/core'],
  'pivot/model': ['@ysheet/core', '@ysheet/model'],
  'pivot/ui': ['@ysheet/core', '@ysheet/model', '@ysheet/react', 'react'],
  'notes/model': ['@ysheet/model'],
  'notes/ui': ['@ysheet/react', 'react'],
  'filter/compute': ['@ysheet/core'],
  'filter/model': ['@ysheet/core', '@ysheet/model'],
  'filter/ui': ['@ysheet/core', '@ysheet/model', '@ysheet/react', 'react'],
  'condfmt/compute': ['@ysheet/core'],
  'condfmt/model': ['@ysheet/core', '@ysheet/model'],
  'condfmt/ui': ['@ysheet/core', '@ysheet/model', '@ysheet/react', 'react'],
  'validation/compute': ['@ysheet/core'],
  'validation/model': ['@ysheet/core', '@ysheet/model'],
  'validation/ui': ['@ysheet/core', '@ysheet/model', '@ysheet/react', 'react'],
  'comments/compute': [],
  'comments/model': ['@ysheet/model'],
  'comments/ui': ['@ysheet/core', '@ysheet/model', '@ysheet/react', 'react'],
  'protect/compute': [],
  'protect/model': ['@ysheet/core', '@ysheet/model'],
  'protect/ui': ['@ysheet/core', '@ysheet/react', 'react'],
  'charts/compute': ['@ysheet/core'],
  'charts/model': ['@ysheet/core', '@ysheet/model'],
  'charts/ui': ['@ysheet/core', '@ysheet/model', '@ysheet/react', 'react'],
  // The one place that knows the whole parts list.
  sheets: ['@ysheet/core', '@ysheet/model', '@ysheet/react', '@ysheet/xlsx', '@ysheet/pivot', '@ysheet/notes', '@ysheet/charts', '@ysheet/filter', '@ysheet/condfmt', '@ysheet/validation', '@ysheet/comments', '@ysheet/protect', 'yjs'],
}

/** Packages that are feature slices: `model.ts` and `ui.tsx` get separate rules, everything else is "compute". */
const SLICES = new Set(['pivot', 'notes', 'charts', 'filter', 'condfmt', 'validation', 'comments', 'protect'])

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? sources(path) : /\.tsx?$/.test(name) ? [path] : []
  })
}

function imports(file: string): string[] {
  const text = readFileSync(file, 'utf8')
  return [...text.matchAll(/(?:from|import)\s+'([^'.][^']*)'/g)].map((m) => m[1]!)
}

/** Which rule a source file falls under. */
function unit(pkg: string, file: string): string {
  if (!SLICES.has(pkg)) return pkg
  const base = file.split('/').pop()!.replace(/\.tsx?$/, '')
  return `${pkg}/${base === 'index' ? 'compute' : base}`
}

describe('layering', () => {
  const root = join(__dirname, '..', 'packages')
  for (const pkg of readdirSync(root)) {
    it(`${pkg} imports only what its layer allows`, () => {
      const violations: string[] = []
      for (const file of sources(join(root, pkg, 'src'))) {
        const rule = ALLOWED[unit(pkg, file)]
        if (!rule) {
          violations.push(`${file}: no layering rule for this file`)
          continue
        }
        for (const spec of imports(file)) {
          // "@ysheet/pivot/model" is governed by the package it reaches into.
          const target = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!
          if (!rule.includes(target)) violations.push(`${file.replace(root + '/', '')} imports ${spec}`)
        }
      }
      expect(violations).toEqual([])
    })
  }

  it('the kernel does not mention any feature by name', () => {
    const kernel = readFileSync(join(root, 'model/src/workbook.ts'), 'utf8').toLowerCase()
    for (const word of ['pivot', 'note', 'merge', 'frozen', 'clipboard', 'xlsx', 'react', 'chart', 'condition', 'dropdown', 'comment', 'thread']) {
      expect(kernel.includes(word), `workbook.ts mentions "${word}"`).toBe(false)
    }
  })
})
