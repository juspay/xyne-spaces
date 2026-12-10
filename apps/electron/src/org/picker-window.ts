import { BrowserWindow } from 'electron';
import path from 'path';

let pickerWindow: BrowserWindow | null = null;

export function getOrgPickerWindow(): BrowserWindow | null {
  return pickerWindow && !pickerWindow.isDestroyed() ? pickerWindow : null;
}

/** Opens the window where an organization is searched for and chosen. */
export function showOrgPicker(): void {
  const existing = getOrgPickerWindow();
  if (existing) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return;
  }

  pickerWindow = new BrowserWindow({
    width: 480,
    height: 620,
    minWidth: 380,
    minHeight: 420,
    show: false,
    title: 'Choose your organization',
    icon: path.join(__dirname, '..', '..', 'assets', 'images', 'xyne.ico'),
    fullscreenable: false,
    maximizable: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'picker-preload.js'),
    },
  });
  pickerWindow.setMenuBarVisibility(false);
  pickerWindow.once('ready-to-show', () => pickerWindow?.show());
  pickerWindow.on('closed', () => {
    pickerWindow = null;
  });
  // The picker is a local page and goes nowhere else.
  pickerWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  pickerWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  void pickerWindow.loadFile(path.join(__dirname, '..', '..', 'assets', 'org-picker.html'));
}

export function closeOrgPicker(): void {
  getOrgPickerWindow()?.destroy();
  pickerWindow = null;
}
