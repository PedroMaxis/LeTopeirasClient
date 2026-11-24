// Extracts the numbers shown in the debug panel from WebRTC stats reports.

type RawStat = Record<string, unknown> & { id: string; type: string; timestamp: number };

const num = (stat: RawStat | undefined, key: string): number | undefined => {
  const value = stat?.[key];
  return typeof value === 'number' ? value : undefined;
};
const str = (stat: RawStat | undefined, key: string): string | undefined => {
  const value = stat?.[key];
  return typeof value === 'string' ? value : undefined;
};
const bool = (stat: RawStat | undefined, key: string): boolean | undefined => {
  const value = stat?.[key];
  return typeof value === 'boolean' ? value : undefined;
};

export interface OutboundLayerStats {
  rid: string;
  width: number | undefined;
  height: number | undefined;
  fps: number | undefined;
  bitrateKbps: number | undefined;
  codec: string | undefined;
  encoder: string | undefined;
  powerEfficient: boolean | undefined;
  qualityLimitation: string | undefined;
  /** Cumulative seconds the encoder spent limited by CPU / bandwidth since the track started. */
  cpuLimitedSec: number | undefined;
  bandwidthLimitedSec: number | undefined;
  /** Cumulative counters: the receiver asking for resends / new keyframes means loss. */
  nacks: number | undefined;
  plis: number | undefined;
  firs: number | undefined;
  retransmitted: number | undefined;
  /** Average encode time per frame and average quantizer (higher = blurrier / blockier). */
  encodeMs: number | undefined;
  avgQp: number | undefined;
}

/** The ICE pair carrying the media, plus what the receiving side reports about it. */
export interface ConnectionStats {
  /** `host`, `srflx`, `prflx` or `relay` for each end. */
  localType: string | undefined;
  remoteType: string | undefined;
  /** `udp` or `tcp`. */
  protocol: string | undefined;
  /** For a relay: the transport to the TURN server (`udp`, `tcp` or `tls`). */
  relayProtocol: string | undefined;
  rttMs: number | undefined;
  /** The congestion controller's estimate of what the uplink can carry. */
  availableKbps: number | undefined;
  /** Fraction lost (0–1) the receiver reports for our video, and its jitter. */
  remoteLoss: number | undefined;
  remoteJitterMs: number | undefined;
}

export interface OutboundVideoStats {
  layers: OutboundLayerStats[];
  rttMs: number | undefined;
  connection: ConnectionStats;
}

export interface InboundVideoStats {
  width: number | undefined;
  height: number | undefined;
  fps: number | undefined;
  bitrateKbps: number | undefined;
  codec: string | undefined;
  decoder: string | undefined;
  powerEfficient: boolean | undefined;
  framesDropped: number | undefined;
  packetsLost: number | undefined;
  jitterMs: number | undefined;
}

/** Turns cumulative byte counters into kbps between two consecutive samples. */
export class BitrateMeter {
  private readonly previous = new Map<string, { bytes: number; timestamp: number }>();

  kbps(id: string, bytes: number | undefined, timestamp: number): number | undefined {
    if (bytes === undefined) return undefined;
    const prev = this.previous.get(id);
    this.previous.set(id, { bytes, timestamp });
    if (!prev || timestamp <= prev.timestamp) return undefined;
    return ((bytes - prev.bytes) * 8) / (timestamp - prev.timestamp);
  }
}

function statsOf(report: RTCStatsReport): RawStat[] {
  return Array.from(report.values()) as RawStat[];
}

function codecName(report: RTCStatsReport, stat: RawStat): string | undefined {
  const codecId = str(stat, 'codecId');
  const codec = codecId ? (report.get(codecId) as RawStat | undefined) : undefined;
  return str(codec, 'mimeType')?.replace(/^video\//, '');
}

function roundTripMs(stats: RawStat[]): number | undefined {
  const pair = stats.find(
    (s) => s.type === 'candidate-pair' && (s['nominated'] === true || s['state'] === 'succeeded'),
  );
  const rtt = num(pair, 'currentRoundTripTime');
  return rtt === undefined ? undefined : rtt * 1000;
}

function limitedSeconds(stat: RawStat, reason: 'cpu' | 'bandwidth'): number | undefined {
  const durations = stat['qualityLimitationDurations'];
  if (typeof durations !== 'object' || durations === null) return undefined;
  const value = (durations as Record<string, unknown>)[reason];
  return typeof value === 'number' ? Math.round(value * 10) / 10 : undefined;
}

function ratio(total: number | undefined, count: number | undefined): number | undefined {
  return total === undefined || !count ? undefined : total / count;
}

/** Which candidate pair the media uses, and how healthy the path is. */
export function readConnection(report: RTCStatsReport): ConnectionStats {
  const stats = statsOf(report);
  const byId = (id: string | undefined) => stats.find((s) => s.id === id);
  const transport = stats.find((s) => s.type === 'transport' && str(s, 'selectedCandidatePairId'));
  const pair =
    byId(str(transport, 'selectedCandidatePairId')) ??
    stats.find((s) => s.type === 'candidate-pair' && s['nominated'] === true);
  const local = byId(str(pair, 'localCandidateId'));
  const remote = byId(str(pair, 'remoteCandidateId'));
  const remoteInbound = stats.find((s) => s.type === 'remote-inbound-rtp' && s['kind'] === 'video');
  const available = num(pair, 'availableOutgoingBitrate');
  const jitter = num(remoteInbound, 'jitter');
  return {
    localType: str(local, 'candidateType'),
    remoteType: str(remote, 'candidateType'),
    protocol: str(local, 'protocol'),
    relayProtocol: str(local, 'relayProtocol'),
    rttMs: roundTripMs(stats),
    availableKbps: available === undefined ? undefined : Math.round(available / 1000),
    remoteLoss: num(remoteInbound, 'fractionLost'),
    remoteJitterMs: jitter === undefined ? undefined : Math.round(jitter * 1000),
  };
}

export function readOutboundVideo(report: RTCStatsReport, meter: BitrateMeter): OutboundVideoStats {
  const stats = statsOf(report);
  const layers = stats
    .filter((s) => s.type === 'outbound-rtp' && s['kind'] === 'video')
    .map((s): OutboundLayerStats => ({
      cpuLimitedSec: limitedSeconds(s, 'cpu'),
      bandwidthLimitedSec: limitedSeconds(s, 'bandwidth'),
      nacks: num(s, 'nackCount'),
      plis: num(s, 'pliCount'),
      firs: num(s, 'firCount'),
      retransmitted: num(s, 'retransmittedPacketsSent'),
      encodeMs: ratio(num(s, 'totalEncodeTime'), num(s, 'framesEncoded')),
      avgQp: ratio(num(s, 'qpSum'), num(s, 'framesEncoded')),
      rid: str(s, 'rid') ?? '-',
      width: num(s, 'frameWidth'),
      height: num(s, 'frameHeight'),
      fps: num(s, 'framesPerSecond'),
      bitrateKbps: meter.kbps(s.id, num(s, 'bytesSent'), s.timestamp),
      codec: codecName(report, s),
      encoder: str(s, 'encoderImplementation'),
      powerEfficient: bool(s, 'powerEfficientEncoder'),
      qualityLimitation: str(s, 'qualityLimitationReason'),
    }))
    .sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
  return { layers, rttMs: roundTripMs(stats), connection: readConnection(report) };
}

export function readInboundVideo(
  report: RTCStatsReport,
  meter: BitrateMeter,
): InboundVideoStats | undefined {
  const s = statsOf(report).find((stat) => stat.type === 'inbound-rtp' && stat['kind'] === 'video');
  if (!s) return undefined;
  const jitter = num(s, 'jitter');
  return {
    width: num(s, 'frameWidth'),
    height: num(s, 'frameHeight'),
    fps: num(s, 'framesPerSecond'),
    bitrateKbps: meter.kbps(s.id, num(s, 'bytesReceived'), s.timestamp),
    codec: codecName(report, s),
    decoder: str(s, 'decoderImplementation'),
    powerEfficient: bool(s, 'powerEfficientDecoder'),
    framesDropped: num(s, 'framesDropped'),
    packetsLost: num(s, 'packetsLost'),
    jitterMs: jitter === undefined ? undefined : jitter * 1000,
  };
}
