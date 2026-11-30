import { jsonCodec, type CalcEngine, type FileCodec } from '@ysheet/core'
import { Clipboard, Formatting, Hidden, Merges, Names, Sizes, View, Workbook } from '@ysheet/model'
import { Charts } from '@ysheet/charts/model'
import { chartsFeature } from '@ysheet/charts/ui'
import { Comments } from '@ysheet/comments/model'
import { commentsFeature } from '@ysheet/comments/ui'
import { ConditionalFormats } from '@ysheet/condfmt/model'
import { condfmtFeature } from '@ysheet/condfmt/ui'
import { Filters } from '@ysheet/filter/model'
import { filterFeature } from '@ysheet/filter/ui'
import { Notes } from '@ysheet/notes/model'
import { Protection } from '@ysheet/protect/model'
import { protectFeature } from '@ysheet/protect/ui'
import { Validations } from '@ysheet/validation/model'
import { validationFeature } from '@ysheet/validation/ui'
import { notesFeature } from '@ysheet/notes/ui'
import { Pivots } from '@ysheet/pivot/model'
import { pivotFeature } from '@ysheet/pivot/ui'
import { filesFeature, gridFeatures, type UiFeature } from '@ysheet/react'
import { csvCodec, xlsxCodec } from '@ysheet/xlsx'
import type * as Y from 'yjs'

/**
 * The standard product, assembled. This is the only package that knows the
 * whole parts list; every part it names sits behind a contract and can be
 * replaced by passing something else:
 *
 *   engine     CalcEngine   (core)     TypeScript or Rust/WebAssembly, or yours
 *   codecs     FileCodec[]  (core)     file formats for import and export
 *   features   UiFeature[]  (react)    what the toolbar, menus and side panel offer
 *   modules    workbook.use(Module)    what is stored and computed per feature
 *
 * Sync and persistence are not here at all: the host passes in a Y.Doc that
 * some provider (Y-Sweet, or any other Yjs provider) keeps in step.
 */

const STANDARD_MODULES = [Formatting, Sizes, Hidden, View, Merges, Names, Clipboard, Pivots, Notes, Charts, Filters, ConditionalFormats, Validations, Comments, Protection]

/** A workbook with every standard module attached, so all of them see every edit from the start. */
export function createWorkbook(doc: Y.Doc, options: { engine: CalcEngine }): Workbook {
  const wb = new Workbook(doc, options)
  for (const Module of STANDARD_MODULES) wb.use(Module as new (wb: Workbook) => unknown)
  return wb
}

export const standardCodecs: FileCodec[] = [xlsxCodec, csvCodec, jsonCodec]

/** The standard feature list for `<Spreadsheet features={...}>`. */
export function standardFeatures(codecs: FileCodec[] = standardCodecs): UiFeature[] {
  return [...gridFeatures, notesFeature, commentsFeature, filterFeature, condfmtFeature, validationFeature, protectFeature, pivotFeature, chartsFeature, filesFeature(codecs)]
}

export { Spreadsheet } from '@ysheet/react'
export { Presence, initBlank, loadSnapshot, toSnapshot } from '@ysheet/model'
