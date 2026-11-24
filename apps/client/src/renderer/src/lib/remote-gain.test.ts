import { describe, expect, it } from 'vitest';
import { remoteGain, type RemoteKind } from './remote-gain';

const gain = (
  kind: RemoteKind,
  {
    deafened = false,
    mutedShares = [] as string[],
    user = 100,
    share = 100,
    soundboard = 100,
  } = {},
) =>
  remoteGain(
    { identity: '7', kind },
    { deafened, mutedShares: new Set(mutedShares) },
    {
      userVolumes: { '7': user },
      shareVolumes: { '7': share },
      soundboardOthersVolume: soundboard,
    },
  );

describe('remoteGain', () => {
  it('is full volume by default', () => {
    for (const kind of ['voice', 'screen', 'soundboard'] as const) expect(gain(kind)).toBe(1);
  });

  it('follows the volume of the person for voice, and of the share for a share', () => {
    expect(gain('voice', { user: 150, share: 10 })).toBe(1.5);
    expect(gain('screen', { user: 10, share: 60 })).toBe(0.6);
  });

  it("scales a person's sounds by their volume and ours for everyone's sounds", () => {
    expect(gain('soundboard', { user: 50, soundboard: 40 })).toBe(0.2);
    expect(gain('soundboard', { soundboard: 0 })).toBe(0);
    expect(gain('soundboard', { user: 0 })).toBe(0);
  });

  it('does not touch voices with the sounds volume', () => {
    expect(gain('voice', { soundboard: 0 })).toBe(1);
  });

  it('silences voices and sounds when deafened, never a share', () => {
    expect(gain('voice', { deafened: true })).toBe(0);
    expect(gain('soundboard', { deafened: true })).toBe(0);
    expect(gain('screen', { deafened: true })).toBe(1);
  });

  it('mutes only the share that was muted', () => {
    expect(gain('screen', { mutedShares: ['7'] })).toBe(0);
    expect(gain('voice', { mutedShares: ['7'] })).toBe(1);
  });
});
