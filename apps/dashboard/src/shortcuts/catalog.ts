import type { ShortcutScope } from './shortcutsRegistry';

export interface ShortcutDefinition {
  keys: string | string[];
  displayKeys?: string[];
  electronOnly?: boolean;
  scope?: ShortcutScope;
  priority?: number;
  allowInInputs?: boolean;
  preventDefault?: boolean;
  useKey?: boolean;
  description?: string;
  category?: string;
  when?: (event: KeyboardEvent) => boolean;
}

export const shortcuts = {
  // ===== GLOBAL NAVIGATION =====
  'global.search': {
    keys: ['mod+k', 'mod+g'],
    scope: 'global',
    allowInInputs: true,
    priority: 100,
    description: 'Global search',
    category: 'Navigation',
  },
  'global.findInChannel': {
    keys: 'mod+f',
    scope: 'global',
    allowInInputs: true,
    priority: 50,
    description: 'Search in current',
    category: 'Navigation',
    preventDefault: true,
  },
  'global.openCommandMode': {
    keys: 'mod+/',
    scope: 'global',
    allowInInputs: true,
    priority: 100,
    description: 'Open command mode',
    category: 'Navigation',
    useKey: true,
  },
  'global.openCanvasTab': {
    keys: ['mod+shift+n'],
    // Browsers reserve this for a new incognito/private window.
    electronOnly: true,
    scope: 'channel',
    description: 'Open canvas tab',
    category: 'Navigation',
    priority: 50,
    allowInInputs: true,
  },
  'global.goBack': {
    keys: ['mod+['],
    scope: 'global',
    description: 'Go back in navigation history',
    category: 'Navigation',
    priority: 50,
    allowInInputs: true,
    useKey: true,
  },
  'global.goForward': {
    keys: ['mod+]'],
    scope: 'global',
    description: 'Go forward in navigation history',
    category: 'Navigation',
    priority: 50,
    allowInInputs: true,
    useKey: true,
  },
  'global.goToRailItem': {
    keys: ['mod+1', 'mod+2', 'mod+3', 'mod+4', 'mod+5', 'mod+6', 'mod+7', 'mod+8', 'mod+9'],
    displayKeys: ['mod+1', 'mod+9'],
    // In a browser these keys switch tabs, so the rail only claims them in Electron.
    electronOnly: true,
    scope: 'global',
    allowInInputs: true,
    priority: 50,
    description: 'Jump to sidebar item 1-9',
    category: 'Navigation',
  },
  'global.openActivity': {
    keys: 'mod+shift+a',
    scope: 'global',
    description: 'Open the Activity tab',
    category: 'Navigation',
    priority: 50,
    allowInInputs: true,
  },
  'global.openThreads': {
    keys: 'mod+shift+t',
    // Browsers reserve this for "reopen closed tab".
    electronOnly: true,
    scope: 'global',
    description: 'Open the Threads view',
    category: 'Navigation',
    priority: 50,
    allowInInputs: true,
  },
  'global.openShortcutsHelp': {
    keys: 'mod+shift+/',
    scope: 'global',
    description: 'Show keyboard shortcuts help',
    category: 'Navigation',
    priority: 100,
    allowInInputs: true,
    useKey: true,
  },
  'global.toggleRightSidebar': {
    keys: 'mod+.',
    scope: 'global',
    description: 'Close thread panel',
    category: 'Navigation',
    priority: 50,
    allowInInputs: true,
    useKey: true,
  },
  'global.composeMessage': {
    keys: 'mod+n',
    // Browsers reserve this for a new window.
    electronOnly: true,
    scope: 'global',
    description: 'Compose a new message',
    category: 'Navigation',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    useKey: true,
  },
  'recording.start': {
    keys: 'mod+alt+x',
    // Bound by the Electron main process (RECORDING_SHORTCUT), never by the
    // renderer — so the combo does not exist in a browser tab.
    electronOnly: true,
    scope: 'global',
    description: 'Start or stop recording',
    category: 'Recording',
    priority: 50,
    preventDefault: true,
  },

  'global.openPreferences': {
    keys: 'mod+comma',
    scope: 'global',
    description: 'Open preferences',
    category: 'Navigation',
    priority: 50,
    allowInInputs: true,
    preventDefault: true,
  },
  'global.setStatus': {
    keys: 'mod+shift+y',
    scope: 'global',
    description: 'Set a status',
    category: 'Navigation',
    priority: 50,
    allowInInputs: true,
    preventDefault: true,
  },
  'global.toggleOverlays': {
    keys: 'mod+shift+o',
    scope: 'global',
    description: 'Hide or show the overlay',
    category: 'Navigation',
    priority: 50,
    allowInInputs: true,
    preventDefault: true,
  },

  'composer.voiceInput': {
    keys: 'mod+shift+m',
    scope: 'global',
    allowInInputs: true,
    priority: 100,
    description: 'Toggle voice input in composer',
    category: 'Composer',
    preventDefault: true,
  },
  'global.toggleBrowser': {
    keys: 'mod+shift+b',
    scope: 'global',
    description: 'Show or hide the browser, docked on the right',
    category: 'Navigation',
    priority: 50,
    allowInInputs: true,
    useKey: true,
  },
  'global.toggleBrowserDock': {
    keys: 'mod+shift+f',
    scope: 'global',
    description: 'Dock or undock the browser: on the right, or full screen',
    category: 'Navigation',
    priority: 50,
    allowInInputs: true,
    preventDefault: true,
  },
  // ===== SDLC HUB =====
  'sdlc.toggleSidebarDock': {
    keys: 'mod+\\',
    scope: 'global',
    description: 'Dock or undock the hub sidebar',
    category: 'SDLC',
    preventDefault: true,
  },
  'sdlc.switchHub': {
    keys: 'mod+j',
    scope: 'global',
    description: 'Switch hub',
    category: 'SDLC',
    preventDefault: true,
  },
  'sdlc.focusSidebar': {
    keys: 'mod+shift+s',
    scope: 'global',
    description: 'Focus the hub sidebar',
    category: 'SDLC',
    preventDefault: true,
  },
  'sdlc.sidebarDown': {
    keys: ['down', 'j'],
    scope: 'sdlc-sidebar',
    description: 'Next item in the sidebar',
    category: 'SDLC',
    preventDefault: true,
  },
  'sdlc.sidebarUp': {
    keys: ['up', 'k'],
    scope: 'sdlc-sidebar',
    description: 'Previous item in the sidebar',
    category: 'SDLC',
    preventDefault: true,
  },
  'sdlc.toggleConversations': {
    keys: 'mod+shift+d',
    scope: 'global',
    description: 'Show or hide discussions',
    category: 'SDLC',
    preventDefault: true,
  },
  'sdlc.focusTickets': {
    keys: 'mod+shift+k',
    scope: 'global',
    description: "Open the track's tickets",
    category: 'SDLC',
    preventDefault: true,
  },
  'sdlc.focusFiles': {
    keys: 'mod+shift+e',
    scope: 'global',
    description: 'Focus the file list',
    category: 'SDLC',
    preventDefault: true,
  },
  'files.down': {
    keys: ['down', 'j'],
    scope: 'sdlc-files',
    description: 'Next item',
    category: 'SDLC',
    preventDefault: true,
  },
  'files.up': {
    keys: ['up', 'k'],
    scope: 'sdlc-files',
    description: 'Previous item',
    category: 'SDLC',
    preventDefault: true,
  },
  'files.into': {
    keys: ['right', 'l'],
    scope: 'sdlc-files',
    description: 'Go into folder',
    category: 'SDLC',
    preventDefault: true,
  },
  'files.out': {
    keys: ['left', 'h'],
    scope: 'sdlc-files',
    description: 'Up to the parent folder',
    category: 'SDLC',
    preventDefault: true,
  },
  'files.open': {
    keys: 'enter',
    scope: 'sdlc-files',
    description: 'Open',
    category: 'SDLC',
    preventDefault: true,
  },
  'files.rename': {
    keys: 'r',
    scope: 'sdlc-files',
    description: 'Rename',
    category: 'SDLC',
    preventDefault: true,
  },
  'files.preview': {
    keys: 'shift+enter',
    scope: 'sdlc-files',
    description: 'Preview artifact',
    category: 'SDLC',
    preventDefault: true,
  },
  'files.closePreview': {
    keys: 'escape',
    scope: 'global',
    description: 'Close the artifact preview',
    category: 'SDLC',
    preventDefault: true,
  },
  'skills.closeCreate': {
    keys: 'escape',
    scope: 'global',
    allowInInputs: true,
    description: 'Close the empty Create skill page',
    category: 'SDLC',
  },
  'files.openInWindow': {
    keys: 'mod+enter',
    scope: 'sdlc-files',
    description: 'Open in a new tab or window',
    category: 'SDLC',
    preventDefault: true,
  },
  'explorer.down': {
    keys: ['down', 'j'],
    scope: 'sdlc-explorer',
    description: 'Next item',
    category: 'SDLC',
    preventDefault: true,
  },
  'explorer.up': {
    keys: ['up', 'k'],
    scope: 'sdlc-explorer',
    description: 'Previous item',
    category: 'SDLC',
    preventDefault: true,
  },
  'explorer.expand': {
    keys: ['right', 'l'],
    scope: 'sdlc-explorer',
    description: 'Expand folder',
    category: 'SDLC',
    preventDefault: true,
  },
  'explorer.collapse': {
    keys: ['left', 'h'],
    scope: 'sdlc-explorer',
    description: 'Collapse folder',
    category: 'SDLC',
    preventDefault: true,
  },
  'explorer.open': {
    keys: 'enter',
    scope: 'sdlc-explorer',
    description: 'Open in a tab',
    category: 'SDLC',
    preventDefault: true,
  },
  // The folder's browser: while a page is open, mod+f finds in it and mod+l takes
  // its address, ahead of finding in the channel.
  'browser.find': {
    keys: 'mod+f',
    scope: 'sdlc-browser',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Find in the page',
    category: 'SDLC',
  },
  'browser.focusAddress': {
    keys: 'mod+l',
    scope: 'sdlc-browser',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Go to the address bar',
    category: 'SDLC',
  },
  'folder.newBrowsingTab': {
    keys: 'mod+t',
    scope: 'global',
    allowInInputs: true,
    preventDefault: true,
    description: 'New browsing tab',
    category: 'SDLC',
  },
  'folder.tabs': {
    keys: 'mod+p',
    scope: 'global',
    description: 'Every tab open in this folder: switch, save or close',
    category: 'SDLC',
    preventDefault: true,
    allowInInputs: true,
  },
  // The browser panel, while it has the keyboard: a browser's own keys. ⌘F and ⌘L
  // are browser.find and browser.focusAddress, in this scope.
  'browser.newTab': {
    keys: 'mod+t',
    scope: 'in-app-browser',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'New tab',
    category: 'Browser',
  },
  'browser.tabs': {
    keys: 'mod+p',
    scope: 'in-app-browser',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'All open tabs',
    category: 'Browser',
  },
  'browser.reload': {
    keys: 'mod+r',
    scope: 'in-app-browser',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Reload the page',
    category: 'Browser',
  },
  'browser.back': {
    keys: 'mod+[',
    scope: 'in-app-browser',
    priority: 200,
    preventDefault: true,
    description: 'Back',
    category: 'Browser',
  },
  'browser.forward': {
    keys: 'mod+]',
    scope: 'in-app-browser',
    priority: 200,
    preventDefault: true,
    description: 'Forward',
    category: 'Browser',
  },
  'browser.nextTab': {
    keys: ['ctrl+tab', 'mod+shift+]'],
    scope: 'in-app-browser',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Next tab',
    category: 'Browser',
  },
  'browser.reopenTab': {
    keys: 'mod+shift+t',
    scope: 'in-app-browser',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Reopen the tab closed last',
    category: 'Browser',
  },
  'browser.zoomIn': {
    keys: ['mod+equal', 'mod+shift+equal', 'mod+add'],
    scope: 'in-app-browser',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Zoom in on the page',
    category: 'Browser',
  },
  'browser.zoomOut': {
    keys: ['mod+minus', 'mod+subtract'],
    scope: 'in-app-browser',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Zoom out of the page',
    category: 'Browser',
  },
  'browser.zoomReset': {
    keys: 'mod+0',
    scope: 'in-app-browser',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Page back to 100%',
    category: 'Browser',
  },
  'browser.previousTab': {
    keys: ['ctrl+shift+tab', 'mod+shift+['],
    scope: 'in-app-browser',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Previous tab',
    category: 'Browser',
  },
  'explorer.rename': {
    keys: ['r', 'f2'],
    scope: 'sdlc-explorer',
    description: 'Rename',
    category: 'SDLC',
    preventDefault: true,
  },
  'explorer.cut': {
    keys: 'mod+x',
    scope: 'sdlc-explorer',
    description: 'Cut, to paste into another folder',
    category: 'SDLC',
    preventDefault: true,
  },
  'explorer.paste': {
    keys: 'mod+v',
    scope: 'sdlc-explorer',
    description: 'Paste what was cut into this folder',
    category: 'SDLC',
    preventDefault: true,
  },
  'explorer.cancelCut': {
    keys: 'esc',
    scope: 'sdlc-explorer',
    description: 'Let go of what was cut',
    category: 'SDLC',
  },
  'files.newFolder': {
    keys: 'n',
    scope: 'sdlc-files',
    description: 'New folder here',
    category: 'SDLC',
  },
  'files.newArtifact': {
    keys: 'shift+n',
    scope: 'sdlc-files',
    description: 'New artifact here',
    category: 'SDLC',
  },
  'files.discuss': {
    keys: 'd',
    scope: 'sdlc-files',
    description: "Open the item's discussions",
    category: 'SDLC',
  },
  'files.trackDiscuss': {
    keys: 'shift+d',
    scope: 'sdlc-files',
    description: "Open the track's discussions",
    category: 'SDLC',
  },
  'files.select': {
    keys: 'x',
    scope: 'sdlc-files',
    description: 'Select or deselect the item',
    category: 'SDLC',
  },
  'files.selectAll': {
    keys: 'mod+a',
    scope: 'sdlc-files',
    description: 'Select everything in the folder',
    category: 'SDLC',
    preventDefault: true,
  },
  'files.clearSelection': {
    keys: 'escape',
    scope: 'sdlc-files',
    description: 'Clear the selection',
    category: 'SDLC',
    preventDefault: true,
  },
  'files.cut': {
    keys: 'mod+x',
    scope: 'sdlc-files',
    description: 'Cut, to paste in another folder',
    category: 'SDLC',
    preventDefault: true,
  },
  'files.paste': {
    keys: 'mod+v',
    scope: 'sdlc-files',
    description: 'Paste what was cut into this folder',
    category: 'SDLC',
    preventDefault: true,
  },
  // ===== SIDEBAR NAVIGATION =====
  'sidebar.resizeLeft': {
    keys: '[',
    scope: 'global',
    description: 'Resize left sidebar (shrink)',
    category: 'Sidebar',
    allowInInputs: false,
    priority: 10,
    useKey: true,
  },
  'sidebar.resizeRight': {
    keys: ']',
    scope: 'global',
    description: 'Resize left sidebar (expand)',
    category: 'Sidebar',
    allowInInputs: false,
    priority: 10,
    useKey: true,
  },

  'sidebar.nextConversation': {
    keys: 'alt+down',
    scope: 'global',
    description: 'Go to next conversation in the sidebar',
    category: 'Sidebar',
    allowInInputs: true,
    priority: 20,
    preventDefault: true,
  },
  'sidebar.prevConversation': {
    keys: 'alt+up',
    scope: 'global',
    description: 'Go to previous conversation in the sidebar',
    category: 'Sidebar',
    allowInInputs: true,
    priority: 20,
    preventDefault: true,
  },
  'sidebar.nextUnreadConversation': {
    keys: 'alt+shift+down',
    scope: 'global',
    description: 'Go to next unread conversation in the sidebar',
    category: 'Sidebar',
    allowInInputs: true,
    priority: 20,
    preventDefault: true,
  },
  'sidebar.prevUnreadConversation': {
    keys: 'alt+shift+up',
    scope: 'global',
    description: 'Go to previous unread conversation in the sidebar',
    category: 'Sidebar',
    allowInInputs: true,
    priority: 20,
    preventDefault: true,
  },

  // ===== MESSAGE NAVIGATION =====
  'message.selectPrevious': {
    keys: 'up',
    scope: 'channel',
    description: 'Select previous message',
    category: 'Messages',
    allowInInputs: false,
    priority: 30,
  },
  'message.selectNext': {
    keys: 'down',
    scope: 'channel',
    description: 'Select next message',
    category: 'Messages',
    allowInInputs: false,
    priority: 30,
  },

  // ===== MESSAGE ACTIONS =====
  'message.edit': {
    keys: 'e',
    scope: 'channel',
    description: 'Edit message',
    category: 'Messages',
    allowInInputs: false,
    priority: 30,
  },
  'message.delete': {
    keys: ['delete', 'backspace'],
    scope: 'channel',
    description: 'Delete message',
    category: 'Messages',
    allowInInputs: false,
    priority: 30,
  },
  'message.pin': {
    keys: 'p',
    scope: 'channel',
    description: 'Pin message',
    category: 'Messages',
    allowInInputs: false,
    priority: 30,
  },
  'message.bookmark': {
    keys: ['b', 'a'],
    scope: 'channel',
    description: 'Bookmark message',
    category: 'Messages',
    allowInInputs: false,
    priority: 30,
  },
  'message.copyLink': {
    keys: 'l',
    scope: 'channel',
    description: 'Copy message link',
    category: 'Messages',
    allowInInputs: false,
    priority: 30,
  },
  'message.copyContent': {
    keys: 'mod+shift+c',
    scope: 'channel',
    description: 'Copy message content',
    category: 'Messages',
    allowInInputs: false,
    priority: 30,
  },

  // ===== COMPOSER SHORTCUTS =====
  'composer.attach': {
    // Not mod+u: that is TipTap's underline binding inside the composer.
    keys: 'mod+o',
    scope: 'composer',
    allowInInputs: true,
    description: 'Attach files',
    category: 'Composer',
  },
  'composer.cancelEdit': {
    keys: 'esc',
    scope: 'composer',
    priority: 40,
    allowInInputs: true,
    description: 'Cancel editing',
    category: 'Composer',
  },
  'composer.editLastMessage': {
    keys: 'mod+up',
    scope: 'composer',
    priority: 60,
    allowInInputs: true,
    description: 'Edit your last message',
    category: 'Composer',
  },
  'composer.discussionTitle': {
    keys: 'mod+alt+t',
    scope: 'global',
    allowInInputs: true,
    priority: 100,
    preventDefault: true,
    description: 'Add or remove a discussion title',
    category: 'Composer',
  },

  // ===== HUDDLE SHORTCUTS =====
  'huddle.toggle': {
    keys: 'mod+shift+h',
    scope: 'global',
    description: 'Start, join, leave or end a huddle',
    category: 'Huddle',
    priority: 50,
  },
  'huddle.pushToTalk': {
    keys: 'space',
    scope: 'global',
    description: 'Push-to-talk (hold spacebar to temporarily unmute)',
    category: 'Huddle',
    priority: 200,
    allowInInputs: false,
  },
  'huddle.toggleMute': {
    keys: 'mod+d',
    scope: 'global',
    description: 'Toggle mute',
    category: 'Huddle',
    priority: 100,
    allowInInputs: true,
    preventDefault: true,
  },
  'huddle.toggleVideo': {
    keys: 'mod+e',
    scope: 'global',
    description: 'Toggle video',
    category: 'Huddle',
    priority: 100,
    allowInInputs: true,
    preventDefault: true,
  },

  // ===== CANVAS SHORTCUTS =====
  'canvas.save': {
    keys: 'mod+s',
    scope: 'canvas',
    allowInInputs: true,
    description: 'Save canvas',
    category: 'Canvas',
    priority: 100,
  },
  'canvas.search': {
    keys: 'mod+f',
    scope: 'canvas',
    allowInInputs: true,
    description: 'Search in canvas',
    category: 'Canvas',
    priority: 100,
  },

  // ===== VIEWER SHORTCUTS =====
  'viewer.video': {
    keys: ['space', 'm', 'f', 'left', 'right', 'up', 'down'],
    scope: 'viewer',
    description: 'Video viewer controls',
    category: 'Viewer',
  },
  'viewer.image.controls': {
    keys: ['mod+shift+equal', 'mod+add', 'mod+minus', 'mod+subtract', 'mod+0', 'mod+r'],
    scope: 'viewer',
    preventDefault: false,
    description: 'Image zoom and rotate',
    category: 'Viewer',
  },
  'viewer.image.pan': {
    keys: ['up', 'down', 'left', 'right'],
    scope: 'viewer',
    preventDefault: false,
  },
  // 'global.findInChannel' also binds mod+f, but the viewer pushes the 'viewer'
  // scope while open and resolveShortcut ranks scope above priority — so this
  // wins whenever a file preview is on screen, and channel find is untouched
  // otherwise. allowInInputs keeps mod+f working while the find input is focused
  // (it refocuses/selects), and preventDefault suppresses the browser's own find.
  'viewer.find': {
    keys: 'mod+f',
    scope: 'viewer',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Find in file',
    category: 'Viewer',
  },
  'viewer.findNext': {
    keys: 'mod+g',
    scope: 'viewer',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Find next match',
    category: 'Viewer',
  },
  'viewer.findPrevious': {
    keys: 'mod+shift+g',
    scope: 'viewer',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Find previous match',
    category: 'Viewer',
  },

  // A file previewed in a tab — the SDLC folder page's — pushes `file-preview` while
  // one with something to search is on screen, so mod+f finds in the file rather
  // than in the channel; it lets go when the file is an image or video.
  'preview.find': {
    keys: 'mod+f',
    scope: 'file-preview',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Find in file',
    category: 'Viewer',
  },
  'preview.findNext': {
    keys: 'mod+g',
    scope: 'file-preview',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Find next match',
    category: 'Viewer',
  },
  'preview.findPrevious': {
    keys: 'mod+shift+g',
    scope: 'file-preview',
    priority: 200,
    allowInInputs: true,
    preventDefault: true,
    description: 'Find previous match',
    category: 'Viewer',
  },

  // ===== MODAL SHORTCUTS =====
  'modal.close': {
    keys: 'esc',
    scope: 'modal',
    priority: 100,
    allowInInputs: true,
    description: 'Close modal',
    category: 'Navigation',
  },

  // ===== COMMAND MENU =====
  'command.close': {
    keys: 'esc',
    scope: 'command',
    priority: 100,
    allowInInputs: true,
    description: 'Close command menu',
    category: 'Navigation',
  },
  'workspacePanel.changes': {
    keys: 'mod+alt+1',
    scope: 'global',
    priority: 50,
    description: 'Show changes in the workspace panel',
    category: 'Workspace panel',
  },
  'workspacePanel.browser': {
    keys: 'mod+alt+2',
    scope: 'global',
    priority: 50,
    description: 'Open a browser tab in the workspace panel',
    category: 'Workspace panel',
  },
  'workspacePanel.previews': {
    keys: 'mod+alt+3',
    scope: 'global',
    priority: 50,
    description: 'Show previews in the workspace panel',
    category: 'Workspace panel',
  },
  'workspacePanel.artifacts': {
    keys: 'mod+alt+4',
    scope: 'global',
    priority: 50,
    description: 'Show artifacts in the workspace panel',
    category: 'Workspace panel',
  },
  'workspacePanel.files': {
    keys: 'mod+alt+5',
    scope: 'global',
    priority: 50,
    description: 'Show files in the workspace panel',
    category: 'Workspace panel',
  },
  'workspacePanel.links': {
    keys: 'mod+alt+6',
    scope: 'global',
    priority: 50,
    description: 'Show links in the workspace panel',
    category: 'Workspace panel',
  },
} as const satisfies Record<string, ShortcutDefinition>;

export type ShortcutId = keyof typeof shortcuts;

/**
 * Get all shortcuts grouped by category
 */
export const getShortcutsByCategory = (): Record<
  string,
  Array<ShortcutDefinition & { id: ShortcutId }>
> => {
  const grouped: Record<string, Array<ShortcutDefinition & { id: ShortcutId }>> = {};

  (Object.entries(shortcuts) as Array<[ShortcutId, ShortcutDefinition]>).forEach(
    ([id, definition]) => {
      const category = definition.category || 'Other';
      if (!grouped[category]) {
        grouped[category] = [];
      }
      grouped[category].push({ id, ...definition });
    },
  );

  return grouped;
};

/**
 * Get shortcut definition by ID
 */
export const getShortcut = (id: ShortcutId): ShortcutDefinition | undefined => {
  return shortcuts[id];
};

/**
 * Find conflicting shortcuts (same keys in same scope)
 */
export const findConflicts = (): Array<{ key: string; scope: string; ids: ShortcutId[] }> => {
  const conflicts: Array<{ key: string; scope: string; ids: ShortcutId[] }> = [];
  const registry = new Map<string, Map<string, ShortcutId[]>>();

  (Object.entries(shortcuts) as Array<[ShortcutId, ShortcutDefinition]>).forEach(
    ([id, definition]) => {
      const keys = Array.isArray(definition.keys) ? definition.keys : [definition.keys];
      const scope = definition.scope || 'global';

      keys.forEach(key => {
        if (!registry.has(key)) {
          registry.set(key, new Map());
        }
        const scopeMap = registry.get(key)!;
        if (!scopeMap.has(scope)) {
          scopeMap.set(scope, []);
        }
        scopeMap.get(scope)!.push(id);
      });
    },
  );

  registry.forEach((scopeMap, key) => {
    scopeMap.forEach((ids, scope) => {
      if (ids.length > 1) {
        conflicts.push({ key, scope, ids });
      }
    });
  });

  return conflicts;
};
