/** The Filters menu's on/off filters. Each one narrows the list to those canvases. */
export interface ChannelCanvasListFilters {
  starred: boolean;
  systemGenerated: boolean;
  recording: boolean;
  archived: boolean;
}

export const NO_CHANNEL_CANVAS_FILTERS: ChannelCanvasListFilters = {
  starred: false,
  systemGenerated: false,
  recording: false,
  archived: false,
};

/** The channel's canvases that are in no folder. */
export const OTHER_CANVASES_LABEL = 'Other canvases';
