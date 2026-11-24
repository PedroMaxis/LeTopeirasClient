import type { Settings } from './settings';

/** What a remote audio track carries. */
export type RemoteKind = 'voice' | 'screen' | 'soundboard';

export interface RemoteAudio {
  identity: string;
  kind: RemoteKind;
}

/** How loud someone's audio plays for us (1 = as sent). */
export function remoteGain(
  audio: RemoteAudio,
  state: { deafened: boolean; mutedShares: ReadonlySet<string> },
  s: Pick<Settings, 'userVolumes' | 'shareVolumes' | 'soundboardOthersVolume'>,
): number {
  // Deafen never silences a share, which has its own mute button and volume.
  if (audio.kind === 'screen') {
    return state.mutedShares.has(audio.identity)
      ? 0
      : (s.shareVolumes[audio.identity] ?? 100) / 100;
  }
  if (state.deafened) return 0;
  const person = (s.userVolumes[audio.identity] ?? 100) / 100;
  return audio.kind === 'voice' ? person : (person * s.soundboardOthersVolume) / 100;
}
