import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('orgPicker', {
  list: (): Promise<unknown> => ipcRenderer.invoke('org-picker:list'),
  select: (id: string): Promise<unknown> => ipcRenderer.invoke('org-picker:select', id),
});
