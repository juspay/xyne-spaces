import type { ReactNode } from 'react'
import type { RangePos } from '@xyne-sheets/core'
import type { Workbook } from '@xyne-sheets/model'
import type { Selection } from './Grid'
import type { IconName } from './icons'
import type { GridGeometry, PaneView } from './render'

/** What a UI feature can see and do. A fresh one is built for every render. */
export interface FeatureContext {
  wb: Workbook
  sheetId: string
  selection: Selection
  /** The selection as a rectangle. */
  range: RangePos
  active: { row: number; col: number }
  readOnly: boolean
  /** Who is using the sheet, as the host application knows them. Features that record an author use this. */
  user: { id: string; name: string }
  /** Name used for exported files. */
  title: string
  select(selection: Selection): void
  showSheet(sheetId: string): void
  focusGrid(): void
  /** Scroll a cell of the current sheet into view. */
  reveal(row: number, col: number): void
  /** Show (or with null, dismiss) an error banner. */
  report(message: string | null): void
  /**
   * A piece of this feature's own interface state that the shell keeps: whether its panel is open,
   * which of its objects is being edited. Not shared and not saved. Setting it redraws the shell,
   * which is what lets a toolbar button open a panel.
   */
  state<T>(key: string, initial: T): [value: T, set: (value: T) => void]
}

export interface MenuItem {
  label: string
  run(): void
}

/** An entry in the menu bar across the top. */
export interface Command extends MenuItem {
  /** The menu it is listed under: File, Edit, View, Insert, Format or Data. Any other name becomes a new menu. */
  menu: string
  disabled?: boolean
  /** A keyboard shortcut to show beside the label, such as "Ctrl+B". Display only. */
  hint?: string
  /** Shown with a tick: the command is a switch and it is on. */
  checked?: boolean
  /** The command's toolbar button, for a host that draws its own toolbar. */
  icon?: IconName
  /** A count to show on that button, such as open comments. */
  badge?: number
}

/** List right-click entries in the menu bar as well. */
export const inMenu = (menu: string, items: MenuItem[]): Command[] => items.map((item) => ({ ...item, menu }))

/**
 * A pluggable piece of the spreadsheet UI. The shell (grid, formula bar,
 * sheet tabs) knows nothing about any particular feature; it only renders
 * what the features in its list contribute. Adding, removing or replacing a
 * feature is editing that list.
 */
export interface UiFeature {
  id: string
  /** Controls for the toolbar, in list order. */
  toolbar?(ctx: FeatureContext): ReactNode
  /** Controls pinned to the right of the title row, above the toolbar. */
  toolbarEnd?(ctx: FeatureContext): ReactNode
  /** Entries for the menu bar. */
  commands?(ctx: FeatureContext): Command[]
  /** Entries for the grid's right-click menu. */
  menu?(ctx: FeatureContext): MenuItem[]
  /** A side panel; the first feature that returns one wins. */
  panel?(ctx: FeatureContext): ReactNode | null
  /** Ctrl/Cmd shortcuts (lower-case key). Return true when handled. */
  shortcut?(key: string, shift: boolean, ctx: FeatureContext): boolean
  /**
   * Draw on the grid's canvas: cell markers, data bars, icons. Called once per
   * visible pane after its cells are painted; draw only inside `view`.
   */
  paint?(g: CanvasRenderingContext2D, view: PaneView, ctx: FeatureContext): void
  /**
   * Elements floated over the cells and scrolling with them: charts, images,
   * popovers, in-cell dropdowns. Position them with `geo.rectOf(range)`.
   */
  layer?(ctx: FeatureContext, geo: GridGeometry): ReactNode
}
