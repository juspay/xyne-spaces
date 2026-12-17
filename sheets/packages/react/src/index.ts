import './styles.css'

// Shell
export { Spreadsheet, gridFeatures, type Shell, type SpreadsheetProps } from './Spreadsheet'
export { Grid, cellSelection, selectionRange, type GridHandle, type Selection, type EditState } from './Grid'
// Feature contract and the built-in features
export type { Command, FeatureContext, MenuItem, UiFeature } from './feature'
export { inMenu } from './feature'
export { Icon, type IconName } from './icons'
export { LIGHT } from './render'
export type { GridGeometry, PaneView, Theme } from './render'
export { BORDERS, FONT_SIZES, NUMBER_FORMATS, formattingFeature } from './features/formatting'
export { cleanupFeature, freezeFeature, hideFeature, mergeFeature, sortFeature, structureFeature } from './features/grid'
export { findFeature } from './features/find'
export { filesFeature } from './features/files'
