import { app, type BrowserWindow } from 'electron';
import { logEvent } from './diagnostics';
import { loadNativeAddon } from './native';

/** A quick trip to the tray and back shouldn't page anything out. */
const TRIM_DELAY_MS = 15_000;
/** Chat traffic pulls pages back in while the window stays in the tray. */
const RETRIM_MS = 15 * 60_000;

let window: BrowserWindow | null = null;
let inVoice = false;
let timer: ReturnType<typeof setTimeout> | undefined;

/**
 * While the window is in the tray and we're not in a voice room, hands every process's
 * working set back to Windows (what Task Manager shows as memory). The pages stay
 * committed and come back when touched, so never during a call, where a page fault could
 * glitch the audio.
 */
export function registerMemoryTrim(win: BrowserWindow): void {
  window = win;
  win.on('hide', schedule);
  win.on('show', cancel);
  win.on('closed', () => {
    cancel();
    window = null;
  });
  // A crashed page was maybe in a call; the reloaded one reports its own state.
  win.webContents.on('render-process-gone', () => {
    inVoice = false;
    win.webContents.setBackgroundThrottling(true);
  });
}

/** From the renderer's voice state (voice-controls.ts). */
export function setMemoryTrimInVoice(value: boolean): void {
  inVoice = value;
  if (value) cancel();
  else schedule();
}

function idleInTray(): boolean {
  return window !== null && !window.isDestroyed() && !window.isVisible() && !inVoice;
}

function schedule(): void {
  cancel();
  if (process.platform !== 'win32' || !idleInTray()) return;
  timer = setTimeout(trim, TRIM_DELAY_MS);
}

function cancel(): void {
  clearTimeout(timer);
  timer = undefined;
}

function trim(): void {
  timer = undefined;
  if (!idleInTray()) return;
  const loaded = loadNativeAddon();
  const trimWorkingSet = 'addon' in loaded ? loaded.addon.trimWorkingSet : undefined;
  if (!trimWorkingSet) return;
  const metrics = app.getAppMetrics();
  let trimmed = 0;
  for (const { pid } of metrics) if (trimWorkingSet(pid)) trimmed++;
  const beforeMb = Math.round(metrics.reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024);
  logEvent('memory.trim', { processes: metrics.length, trimmed, beforeMb });
  timer = setTimeout(trim, RETRIM_MS);
}
