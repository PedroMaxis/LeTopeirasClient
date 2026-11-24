import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, nativeImage, powerMonitor, session, shell } from 'electron';
import { APP_ID } from '@letopeiras/shared';
import windowIconIco from '../../resources/tray.ico?asset';
import windowIconPng from '../../resources/tray.png?asset';
import { IpcChannel, type AppInfo } from '../shared/ipc';
import { getLaunchAtLogin, setLaunchAtLogin } from './autostart';
import { attachContextMenu, registerSpellcheck } from './context-menu';
import { registerDiagnostics, startCrashReporter } from './diagnostics';
import { configurePermissions } from './permissions';
import { assertTrustedSender, rendererDevUrl, rendererFile } from './renderer';
import { registerImageSave } from './image-save';
import { registerMemoryTrim } from './memory-trim';
import { registerParsec } from './parsec';
import { registerPushToTalk } from './push-to-talk';
import { registerScreenCapture } from './screen-capture';
import { registerSessionStore } from './session-store';
import { registerSystemAudio } from './system-audio';
import { createTray, showWindow } from './tray';
import { registerVoiceControls } from './voice-controls';
import { registerUpdater } from './updater';
import { registerYouTubeReferer } from './youtube-referer';
import { registerVoiceResume } from './voice-resume';
import { restoreWindowState, trackWindowState } from './window-state';
import { attachZoom } from './zoom';

// Remote voices must play as soon as they arrive, without waiting for a click.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch(
  'disable-features',
  [
    // A page hidden for 5 min would run chained timers once a minute; in the tray that would
    // delay the gateway's reconnect. Plain background throttling (once a second) still applies.
    'IntensiveWakeUpThrottling',
    // The renderer crashes while sharing with the hardware H.265 encoder: a frame dropped by its
    // rate control is reported ahead of frames still being encoded, which loses their timestamps,
    // and the next dropped frame then dereferences an empty one (Chromium 152,
    // RTCVideoEncoder::Impl::BitstreamBufferReady). WebRTC still drops frames before encoding.
    'WebRTCHardwareVideoEncoderFrameDrop',
  ].join(','),
);

startCrashReporter();

/** Passed when the OS starts the app at login: stay in the tray instead of popping up. */
const HIDDEN_ARG = '--hidden';
const windowIconPath = process.platform === 'win32' ? windowIconIco : windowIconPng;
/** The taskbar badge the renderer draws: a small PNG, nothing else. */
const BADGE_URL = /^data:image\/png;base64,[A-Za-z0-9+/=]{1,40000}$/;
const startHidden = process.argv.includes(HIDDEN_ARG);

/** Set when the user picks "Sair" in the tray; otherwise closing only hides the window. */
let quitting = false;

function registerIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle(IpcChannel.GetAppInfo, (event): AppInfo => {
    assertTrustedSender(event);
    return {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    };
  });

  ipcMain.handle(IpcChannel.WindowMinimize, (event) => {
    assertTrustedSender(event);
    getWindow()?.minimize();
  });
  ipcMain.handle(IpcChannel.WindowToggleMaximize, (event) => {
    assertTrustedSender(event);
    const win = getWindow();
    if (win?.isMaximized()) win.unmaximize();
    else win?.maximize();
  });
  ipcMain.handle(IpcChannel.WindowClose, (event) => {
    assertTrustedSender(event);
    getWindow()?.hide();
  });
  ipcMain.handle(IpcChannel.WindowShow, (event) => {
    assertTrustedSender(event);
    const win = getWindow();
    if (win) showWindow(win);
  });

  ipcMain.handle(IpcChannel.WindowSetBadge, (event, rawUrl: unknown, rawDescription: unknown) => {
    assertTrustedSender(event);
    const win = getWindow();
    // The taskbar overlay is a Windows feature.
    if (!win || process.platform !== 'win32') return;
    const url = typeof rawUrl === 'string' && BADGE_URL.test(rawUrl) ? rawUrl : null;
    const description = typeof rawDescription === 'string' ? rawDescription.slice(0, 100) : '';
    win.setOverlayIcon(url ? nativeImage.createFromDataURL(url) : null, description);
  });
  ipcMain.handle(IpcChannel.WindowFlash, (event) => {
    assertTrustedSender(event);
    const win = getWindow();
    if (win && !win.isFocused()) win.flashFrame(true);
  });

  ipcMain.handle(IpcChannel.GetIdleSeconds, (event) => {
    assertTrustedSender(event);
    return powerMonitor.getSystemIdleTime();
  });

  ipcMain.handle(IpcChannel.GetLaunchAtLogin, (event) => {
    assertTrustedSender(event);
    return getLaunchAtLogin(HIDDEN_ARG);
  });
  ipcMain.handle(IpcChannel.SetLaunchAtLogin, (event, enabled: unknown) => {
    assertTrustedSender(event);
    setLaunchAtLogin(enabled === true, HIDDEN_ARG);
  });
}

const MIN_SIZE = { width: 940, height: 560 };

function createMainWindow(): BrowserWindow {
  const saved = restoreWindowState(MIN_SIZE);
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    ...saved.bounds,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    // The title bar is drawn by the renderer (see TitleBar.tsx).
    frame: false,
    backgroundColor: '#16100c',
    icon: windowIconPath,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // Turned off while in a voice room (voice-controls.ts, from the renderer's tray state).
      backgroundThrottling: true,
    },
  });

  win.once('ready-to-show', () => {
    // maximize() also shows the window, so a hidden start waits for the first show.
    if (startHidden) {
      if (saved.maximized) win.once('show', () => win.maximize());
      return;
    }
    if (saved.maximized) win.maximize();
    win.show();
  });
  attachZoom(win, saved.zoom, trackWindowState(win));
  attachContextMenu(win);
  // A mention flashed the taskbar button; looking at the window is enough.
  win.on('focus', () => win.flashFrame(false));
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });

  // External links open in the default browser; the app never spawns extra windows.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const allowed = rendererDevUrl ? url.startsWith(rendererDevUrl) : false;
    if (!allowed) event.preventDefault();
  });

  if (rendererDevUrl) {
    void win.loadURL(rendererDevUrl);
  } else {
    void win.loadFile(rendererFile);
  }

  return win;
}

// Windows caches the taskbar icon per AppUserModelID. In dev the process is electron.exe,
// so sharing the installed app's ID would make its taskbar button show Electron's icon.
app.setAppUserModelId(app.isPackaged ? APP_ID : `${APP_ID}.dev`);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let mainWindow: BrowserWindow | null = null;

  app.on('second-instance', () => {
    if (mainWindow) showWindow(mainWindow);
  });

  app.on('before-quit', () => {
    quitting = true;
  });

  void app.whenReady().then(() => {
    registerDiagnostics(() => mainWindow);
    configurePermissions(session.defaultSession);
    registerYouTubeReferer(session.defaultSession, __SERVER_URL__);
    registerScreenCapture(session.defaultSession);
    registerSessionStore();
    registerSystemAudio();
    registerPushToTalk();
    registerVoiceControls();
    registerVoiceResume();
    registerSpellcheck();
    registerImageSave();
    registerParsec();
    registerIpc(() => mainWindow);
    mainWindow = createMainWindow();
    registerMemoryTrim(mainWindow);
    createTray(mainWindow, () => app.quit());
    registerUpdater(() => mainWindow);
  });

  app.on('window-all-closed', () => app.quit());
}
