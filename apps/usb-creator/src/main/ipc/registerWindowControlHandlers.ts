import { BrowserWindow, ipcMain } from 'electron';

const operationState = new WeakMap<BrowserWindow, boolean>();

function getSenderWindow(event: Electron.IpcMainEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender);
}

function sendMaximizedState(window: BrowserWindow): void {
  if (!window.isDestroyed()) window.webContents.send('window-controls:maximized-changed', window.isMaximized());
}

export function isWindowOperationActive(window: BrowserWindow): boolean {
  return operationState.get(window) === true;
}

export function registerWindowControlHandlers(): void {
  ipcMain.on('window-controls:minimize', (event) => getSenderWindow(event)?.minimize());
  ipcMain.on('window-controls:toggle-maximize', (event) => {
    const window = getSenderWindow(event);
    if (window === null) return;
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
  });
  ipcMain.on('window-controls:close', (event) => getSenderWindow(event)?.close());
  ipcMain.on('window-controls:set-operation-active', (event, active: unknown) => {
    const window = getSenderWindow(event);
    if (window !== null) operationState.set(window, active === true);
  });
}

export function attachWindowStateEvents(window: BrowserWindow): void {
  operationState.set(window, false);
  window.on('maximize', () => { sendMaximizedState(window); });
  window.on('unmaximize', () => { sendMaximizedState(window); });
  window.on('enter-full-screen', () => { sendMaximizedState(window); });
  window.on('leave-full-screen', () => { sendMaximizedState(window); });
  window.on('closed', () => operationState.delete(window));
}
