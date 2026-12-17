/**
 * Toolbar icons, drawn here so the package ships no icon font or image. Each is a 20×20 outline in
 * the current text colour. A feature in another package uses them through `<Icon name="…" />`.
 */
const PATHS = {
  undo: 'M7.5 4.5 4 8l3.5 3.5M4.3 8H12a4 4 0 0 1 0 8H9',
  redo: 'M12.5 4.5 16 8l-3.5 3.5M15.7 8H8a4 4 0 0 0 0 8h3',
  search: 'M8.75 13.5a4.75 4.75 0 1 0 0-9.5 4.75 4.75 0 0 0 0 9.5ZM12.2 12.2 16.5 16.5',
  comment: 'M3.5 4.5h13v9.5H9.5l-3.5 3v-3H3.5z',
  filter: 'M3.5 4.5h13L11.5 10.5v5l-3 1.5v-6.5z',
  rules: 'M3.5 3.5h13v13h-13zM3.5 16.5l13-13',
  validation: 'M3.5 3.5h13v13h-13zM6.5 10.2l2.6 2.6 4.6-5.4',
  lock: 'M5 9h10v8H5zM7.25 9V6.75a2.75 2.75 0 0 1 5.5 0V9',
  pivot: 'M3.5 3.5h13v13h-13zM3.5 8h13M8 3.5v13',
  chart: 'M3.5 16.5h13M6 16.5V10M10 16.5V5M14 16.5V8',
  merge: 'M3.5 4.5h13v11h-13zM5.5 10h4M14.5 10h-4M8 8l2 2-2 2M12 8l-2 2 2 2',
  borders: 'M3.5 3.5h13v13h-13zM3.5 10h13M10 3.5v13',
  wrap: 'M3.5 5h13M3.5 10h10.25a2.5 2.5 0 0 1 0 5H10M11.5 13.2 9.7 15l1.8 1.8M3.5 15H7',
  clear: 'M5 4.5h10M10 4.5v5M7.5 16.5h5M13 11l4 4M17 11l-4 4',
  upload: 'M10 13V4M6.5 7.5 10 4l3.5 3.5M4 13v3.5h12V13',
  download: 'M10 4v9M6.5 9.5 10 13l3.5-3.5M4 13v3.5h12V13',
  note: 'M4.5 3.5h11v8l-5 5h-6zM15.5 11.5h-5v5',
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  )
}
