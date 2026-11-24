import type { Room } from 'livekit-client';
import { soundboardPublishOptions } from './media';

/**
 * The soundboard's own audio track in a room, apart from the mic, so whoever listens can have a
 * volume for it. It stays published (silent) until we leave.
 */
export class SoundboardTrack {
  private readonly context = new AudioContext({ sampleRate: 48_000 });
  private readonly output = this.context.createMediaStreamDestination();
  private sound: AudioBufferSourceNode | null = null;

  private constructor() {}

  /** Throws when the server doesn't allow the track (one from before this feature). */
  static async publish(room: Room): Promise<SoundboardTrack> {
    const soundboard = new SoundboardTrack();
    try {
      const [track] = soundboard.output.stream.getAudioTracks();
      if (!track) throw new Error('sem trilha de áudio');
      await room.localParticipant.publishTrack(track, soundboardPublishOptions);
      return soundboard;
    } catch (err) {
      soundboard.close();
      throw err;
    }
  }

  /** One sound at a time: a new one cuts the previous. */
  play(buffer: AudioBuffer, volume: number): void {
    this.stop();
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    const gain = this.context.createGain();
    gain.gain.value = volume;
    source.connect(gain).connect(this.output);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
    };
    if (this.context.state === 'suspended') void this.context.resume();
    source.start();
    this.sound = source;
  }

  stop(): void {
    try {
      this.sound?.stop();
    } catch {
      // Already finished.
    }
    this.sound = null;
  }

  close(): void {
    this.stop();
    this.output.stream.getTracks().forEach((t) => t.stop());
    void this.context.close();
  }
}
