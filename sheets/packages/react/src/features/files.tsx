import { useRef } from 'react'
import type { FileCodec } from '@xyne-sheets/core'
import { Icon } from '../icons'
import { loadSnapshot, toSnapshot } from '@xyne-sheets/model'
import type { FeatureContext, UiFeature } from '../feature'

/**
 * Import and export. The feature knows nothing about any file format: it is
 * given codecs (see `FileCodec` in core) and picks one by file extension.
 * The first codec that can write is the export format.
 */
export function filesFeature(codecs: FileCodec[]): UiFeature {
  const writer = codecs.find((c) => c.write)
  // The file picker is an element the buttons own; the menu bar reaches it through this.
  let pick: (() => void) | undefined
  return {
    id: 'files',
    toolbarEnd: (ctx) => <FileButtons ctx={ctx} codecs={codecs} picker={(open) => (pick = open)} />,
    commands: (ctx) => [
      { menu: 'File', label: 'Import', disabled: ctx.readOnly, run: () => pick?.() },
      ...(writer ? [{ menu: 'File', label: `Download (${writer.extensions[0]})`, run: () => download(ctx, writer) }] : []),
    ],
  }
}

function download(ctx: FeatureContext, writer: FileCodec) {
  if (!writer.write) return
  const bytes = writer.write(toSnapshot(ctx.wb))
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: writer.mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = ctx.title + writer.extensions[0]
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function FileButtons({ ctx, codecs, picker }: { ctx: FeatureContext; codecs: FileCodec[]; picker(open: () => void): void }) {
  const input = useRef<HTMLInputElement>(null)
  const writer = codecs.find((c) => c.write)
  picker(() => input.current?.click())
  const extOf = (name: string) => name.slice(name.lastIndexOf('.')).toLowerCase()

  const onImport = async (file: File) => {
    try {
      const codec = codecs.find((c) => c.read && c.extensions.includes(extOf(file.name)))
      if (!codec?.read) throw new Error('unsupported file type')
      loadSnapshot(ctx.wb, codec.read(new Uint8Array(await file.arrayBuffer()), file.name))
      ctx.report(null)
    } catch (e) {
      ctx.report(`Could not open ${file.name}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        data-xyne-sheets="file-input"
        accept={codecs.filter((c) => c.read).flatMap((c) => c.extensions).join(',')}
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) void onImport(file)
          e.target.value = ''
        }}
      />
      <button className="ys-pill" disabled={ctx.readOnly} onClick={() => input.current?.click()} title="Replace this workbook with a file">
        <Icon name="upload" size={16} />
        Import
      </button>
      {writer && (
        <button className="ys-pill ys-pill-primary" onClick={() => download(ctx, writer)} title={`Download as ${writer.extensions[0]}`}>
          <Icon name="download" size={16} />
          Export
        </button>
      )}
    </>
  )
}
