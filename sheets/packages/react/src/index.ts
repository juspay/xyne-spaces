import './styles.css'

// Shell
export { Spreadsheet, gridFeatures, type SpreadsheetProps } from './Spreadsheet'
export { Grid, cellSelection, selectionRange, type GridHandle, type Selection, type EditState } from './Grid'
// Feature contract and the built-in features
export type { Command, FeatureContext, MenuItem, UiFeature } from './feature'
export { inMenu } from './feature'
export { Icon, type IconName } from './icons'
export type { GridGeometry, PaneView } from './render'
export { formattingFeature } from './features/formatting'
export { cleanupFeature, freezeFeature, hideFeature, mergeFeature, sortFeature, structureFeature } from './features/grid'
export { findFeature } from './features/find'
export { filesFeature } from './features/files'
