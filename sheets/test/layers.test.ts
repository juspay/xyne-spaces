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
  engine: ['@xyne-sheets/core'],
  'engine-wasm': ['@xyne-sheets/core'],
  xlsx: ['@xyne-sheets/core', 'fflate'],
  // The collaborative kernel and its modules. No engine, no file format, no DOM.
  model: ['@xyne-sheets/core', 'yjs'],
  // The UI shell. No engine, no file format, no optional feature.
  react: ['@xyne-sheets/core', '@xyne-sheets/model', 'react'],
  // Feature slices: compute sees core, model sees the kernel, ui sees the shell.
  'pivot/compute': ['@xyne-sheets/core'],
  'pivot/model': ['@xyne-sheets/core', '@xyne-sheets/model'],
  'pivot/ui': ['@xyne-sheets/core', '@xyne-sheets/model', '@xyne-sheets/react', 'react'],
  'notes/model': ['@xyne-sheets/model'],
  'notes/ui': ['@xyne-sheets/react', 'react'],
  'filter/compute': ['@xyne-sheets/core'],
  'filter/model': ['@xyne-sheets/core', '@xyne-sheets/model'],
  'filter/ui': ['@xyne-sheets/core', '@xyne-sheets/model', '@xyne-sheets/react', 'react'],
  'condfmt/compute': ['@xyne-sheets/core'],
  'condfmt/model': ['@xyne-sheets/core', '@xyne-sheets/model'],
  'condfmt/ui': ['@xyne-sheets/core', '@xyne-sheets/model', '@xyne-sheets/react', 'react'],
  'validation/compute': ['@xyne-sheets/core'],
  'validation/model': ['@xyne-sheets/core', '@xyne-sheets/model'],
  'validation/ui': ['@xyne-sheets/core', '@xyne-sheets/model', '@xyne-sheets/react', 'react'],
  'comments/compute': [],
  'comments/model': ['@xyne-sheets/model'],
  'comments/ui': ['@xyne-sheets/core', '@xyne-sheets/model', '@xyne-sheets/react', 'react'],
  'protect/compute': [],
  'protect/model': ['@xyne-sheets/core', '@xyne-sheets/model'],
  'protect/ui': ['@xyne-sheets/core', '@xyne-sheets/react', 'react'],
  'charts/compute': ['@xyne-sheets/core'],
  'charts/model': ['@xyne-sheets/core', '@xyne-sheets/model'],
  'charts/ui': ['@xyne-sheets/core', '@xyne-sheets/model', '@xyne-sheets/react', 'react'],
  // The one place that knows the whole parts list.
  sheets: ['@xyne-sheets/core', '@xyne-sheets/model', '@xyne-sheets/react', '@xyne-sheets/xlsx', '@xyne-sheets/pivot', '@xyne-sheets/notes', '@xyne-sheets/charts', '@xyne-sheets/filter', '@xyne-sheets/condfmt', '@xyne-sheets/validation', '@xyne-sheets/comments', '@xyne-sheets/protect', 'yjs'],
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
          // "@xyne-sheets/pivot/model" is governed by the package it reaches into.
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
