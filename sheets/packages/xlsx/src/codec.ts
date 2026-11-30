import type { FileCodec } from '@xyne-sheets/core'
import { readCsv, writeCsv } from './csv'
import { readXlsx } from './read'
import { writeXlsx } from './write'

const baseName = (file: string) => file.replace(/\.[^.]+$/, '').slice(0, 31) || 'Sheet1'

/** Excel workbooks. */
export const xlsxCodec: FileCodec = {
  extensions: ['.xlsx', '.xlsm'],
  mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  read: (bytes) => readXlsx(bytes),
  write: (snapshot) => writeXlsx(snapshot),
}

/** Delimited text. Exports the first sheet. */
export const csvCodec: FileCodec = {
  extensions: ['.csv', '.tsv', '.txt'],
  mime: 'text/csv',
  read: (bytes, name) => readCsv(new TextDecoder().decode(bytes), baseName(name)),
  write: (snapshot) => new TextEncoder().encode(snapshot.sheets[0] ? writeCsv(snapshot.sheets[0], snapshot) : ''),
}
