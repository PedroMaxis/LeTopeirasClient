import type { LocalVideoTrack } from 'livekit-client';
import { BitrateMeter, readOutboundVideo } from './stats';

// Events for the local session log (main/diagnostics.ts), read when something breaks.
// Never log tokens, message text or window titles.

const SHARE_SAMPLE_MS = 10_000;
/** Encoder stats are logged on every change, and at least this often while sharing. */
const SHARE_HEARTBEAT_MS = 30_000;

export function logEvent(event: string, data?: Record<string, unknown>): void {
  void window.api.logEvent(event, data).catch(() => undefined);
}

function errorText(value: unknown): string {
  return value instanceof Error ? `${value.name}: ${value.message}` : String(value);
}

/** Uncaught errors. */
export function watchRendererEvents(): void {
  logEvent('renderer.start');
  window.addEventListener('error', (e) =>
    logEvent('renderer.error', { message: e.message, file: e.filename, line: e.lineno }),
  );
  window.addEventListener('unhandledrejection', (e) =>
    logEvent('renderer.rejection', { reason: errorText(e.reason) }),
  );
}

/**
 * Logs device changes (unplugging a headset, an app closing a virtual device) until the
 * returned function is called. Only while in a voice room: a `devicechange` listener makes
 * Chromium watch devices, which keeps its video capture process (~35 MB) alive.
 */
export function logDeviceChanges(): () => void {
  const onChange = () => logEvent('renderer.devices');
  navigator.mediaDevices.addEventListener('devicechange', onChange);
  return () => navigator.mediaDevices.removeEventListener('devicechange', onChange);
}

/**
 * Samples the screen share encoder while `isActive()` holds. Its implementation name tells
 * hardware from software, so a fallback (or a dying GPU encoder) shows up in the log.
 */
export function watchShareStats(track: LocalVideoTrack, isActive: () => boolean): void {
  const meter = new BitrateMeter();
  let lastSignature = '';
  let lastLoggedAt = 0;
  const timer = setInterval(() => {
    if (!isActive()) {
      clearInterval(timer);
      return;
    }
    void track
      .getRTCStatsReport()
      .then((report) => {
        if (!report || !isActive()) return;
        const { layers, connection } = readOutboundVideo(report, meter);
        // Resolution and limitation are in the signature so a drop is logged when it happens.
        const signature = layers
          .map((l) => `${l.rid}:${l.codec}:${l.encoder}:${l.height}:${l.qualityLimitation}`)
          .join('|');
        const now = Date.now();
        if (signature === lastSignature && now - lastLoggedAt < SHARE_HEARTBEAT_MS) return;
        lastSignature = signature;
        lastLoggedAt = now;
        const round = (n: number | undefined, digits = 1) =>
          n === undefined ? undefined : Math.round(n * 10 ** digits) / 10 ** digits;
        logEvent('share.stats', {
          layers: layers.map((l) => ({
            rid: l.rid,
            codec: l.codec,
            encoder: l.encoder,
            hardware: l.powerEfficient,
            size: `${l.width ?? '?'}x${l.height ?? '?'}`,
            fps: l.fps,
            kbps: l.bitrateKbps === undefined ? undefined : Math.round(l.bitrateKbps),
            limitation: l.qualityLimitation,
            // Cumulative since the share started: which limit has been biting, and for how long.
            cpuLimitedSec: l.cpuLimitedSec,
            bandwidthLimitedSec: l.bandwidthLimitedSec,
            nacks: l.nacks,
            plis: l.plis,
            firs: l.firs,
            retransmitted: l.retransmitted,
            encodeMs: round(l.encodeMs !== undefined ? l.encodeMs * 1000 : undefined),
            qp: round(l.avgQp),
          })),
          // The path to the server (udp/tcp/relay), RTT, the controller's uplink estimate and
          // what the SFU says it lost of our video.
          connection: {
            ...connection,
            remoteLoss: round(connection.remoteLoss, 3),
            rttMs: round(connection.rttMs, 0),
          },
        });
      })
      .catch((err: unknown) => logEvent('share.stats-error', { error: errorText(err) }));
  }, SHARE_SAMPLE_MS);
}
