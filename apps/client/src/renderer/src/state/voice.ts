import {
  ConnectionState,
  createLocalVideoTrack,
  DisconnectReason,
  LocalAudioTrack,
  Room,
  RoomEvent,
  Track,
  TrackEvent,
  type LocalTrack,
  type LocalVideoTrack,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
} from 'livekit-client';
import type { KeybindBinding } from '../../../shared/ipc';
import { errorMessage, type Api } from '../lib/api';
import { levelFromDb, MicProcessor, rms, startMicMeter, toDb, type MicOptions } from '../lib/audio';
import { duckTarget } from '../lib/ducking';
import { logDeviceChanges, logEvent, watchShareStats } from '../lib/diagnostics';
import { NOISE_SAMPLE_RATE } from '../lib/noise';
import {
  applyShareMode,
  audioCaptureOptions,
  cameraCaptureOptions,
  cameraPublishOptions,
  roomOptions,
  screenAudioPublishOptions,
  screenCaptureOptions,
  screenPublishOptions,
  SOUNDBOARD_TRACK,
  type ShareMode,
  type ShareQuality,
} from '../lib/media';
import { AudioMixer } from '../lib/mixer';
import { remoteGain, type RemoteAudio, type RemoteKind } from '../lib/remote-gain';
import { settings, updateSettings, type Settings } from '../lib/settings';
import { SoundboardTrack } from '../lib/soundboard-track';
import { playSound } from '../lib/sounds';
import { Store } from '../lib/store';
import { startSystemAudio, type SystemAudio } from '../lib/system-audio';
import { showToast } from '../lib/toast';

export type VoiceStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting';

export interface VoiceState {
  channelId: number | null;
  status: VoiceStatus;
  room: Room | null;
  muted: boolean;
  deafened: boolean;
  screenTrack: LocalVideoTrack | null;
  /** Our webcam, while it is on. */
  cameraTrack: LocalVideoTrack | null;
  shareMode: ShareMode;
  shareQuality: ShareQuality;
  /** Whether to send PC audio with the next screen share (picker toggle). */
  shareAudio: boolean;
  /** Our own share is sending audio. */
  sharingAudio: boolean;
  /** Identities whose screen share audio we muted locally. */
  mutedShares: ReadonlySet<string>;
  /**
   * Explicit watch/stop choices per identity, until that share ends. Without one, see
   * `isWatching`: our own preview shows, others' shares follow `autoWatchShares`.
   */
  shareWatch: ReadonlyMap<string, boolean>;
  /**
   * Identities talking right now, measured here from audio levels (our processed mic, the
   * others' decoded voices) instead of LiveKit's server-side speaker updates, which arrive
   * about half a second late.
   */
  speaking: ReadonlySet<string>;
  /** Share audio and music are lowered because someone is speaking (settings.ducking). */
  ducked: boolean;
  /** We're muted but the mic hears speech: shows "Você está mutado" for a few seconds. */
  mutedSpeaking: boolean;
  /** Round trip to the LiveKit server, for the "Voz conectada" panel. */
  pingMs: number | null;
  /** Bumped on every LiveKit event that can change what the UI shows. */
  version: number;
}

const RERENDER_EVENTS = [
  RoomEvent.ParticipantConnected,
  RoomEvent.ParticipantDisconnected,
  RoomEvent.TrackPublished,
  RoomEvent.TrackUnpublished,
  RoomEvent.TrackSubscribed,
  RoomEvent.TrackUnsubscribed,
  RoomEvent.TrackMuted,
  RoomEvent.TrackUnmuted,
  RoomEvent.LocalTrackPublished,
  RoomEvent.LocalTrackUnpublished,
  RoomEvent.ParticipantNameChanged,
] as const;

const MAX_REJOIN_ATTEMPTS = 3;

/** Speaking indicator: above this level, and kept on this long after the last loud block. */
const SPEAKING_DB = -48;
const SPEAKING_HOLD_MS = 250;
const SPEAKING_POLL_MS = 50;

/** "Você está mutado": speech above about -40 dBFS for this long, at most every cooldown. */
const MUTED_SPEECH_LEVEL = levelFromDb(-40);
const MUTED_SPEECH_MS = 300;
const MUTED_WARNING_MS = 3000;
const MUTED_WARNING_COOLDOWN_MS = 15_000;

/** Both shortcuts at once, to tell whether they changed. */
const keybindsKey = (s: Settings) => `${JSON.stringify(s.muteKey)}|${JSON.stringify(s.deafenKey)}`;

const isShareSource = (source: Track.Source) =>
  source === Track.Source.ScreenShare || source === Track.Source.ScreenShareAudio;

const kindOf = (publication: RemoteTrackPublication): RemoteKind =>
  publication.source === Track.Source.ScreenShareAudio
    ? 'screen'
    : publication.source === Track.Source.Unknown && publication.trackName === SOUNDBOARD_TRACK
      ? 'soundboard'
      : 'voice';

/** Whether we watch someone's screen share (pure, so the UI can use it with store slices). */
export function isWatching(
  shareWatch: ReadonlyMap<string, boolean>,
  identity: string,
  isLocal: boolean,
  autoWatch: boolean,
): boolean {
  return shareWatch.get(identity) ?? (isLocal || autoWatch);
}

/** Owns the LiveKit room of the voice channel we are in (at most one). */
export class VoiceClient {
  readonly store = new Store<VoiceState>({
    channelId: null,
    status: 'idle',
    room: null,
    muted: false,
    deafened: false,
    screenTrack: null,
    cameraTrack: null,
    shareMode: settings.get().defaultShareMode,
    shareQuality: settings.get().defaultShareQuality,
    shareAudio: true,
    sharingAudio: false,
    mutedShares: new Set(),
    shareWatch: new Map(),
    speaking: new Set(),
    ducked: false,
    mutedSpeaking: false,
    pingMs: null,
    version: 0,
  });

  private readonly audioContainer = document.createElement('div');
  private readonly mixer = new AudioMixer();
  /** Remote audio in the mixer, tagged so volumes apply per participant and per source. */
  private readonly audioSources = new Map<string, RemoteAudio>();
  /** Our soundboard track in `room`; null inside when the server doesn't allow it. */
  private soundboard: { room: Room; track: Promise<SoundboardTrack | null> } | null = null;
  /** Until when a sound of ours plays, so the ring shows who it came from. */
  private soundUntil = 0;
  /** Someone is talking (sounds don't count), for ducking. */
  private voiceActive = false;
  private systemAudio: { capture: SystemAudio; track: LocalTrack } | null = null;
  private micProcessor: MicProcessor | null = null;
  /** A camera is being opened: a second toggle meanwhile must not open another one. */
  private cameraBusy = false;
  private audioContext: AudioContext | null = null;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private unsubscribeSettings: () => void;
  private unsubscribePushToTalk: () => void;
  private unsubscribeVoiceAction: () => void;
  private unsubscribeTray: () => void;
  private unsubscribeResume: () => void;
  private unsubscribeReport: () => void;
  private speakingTimer: ReturnType<typeof setInterval> | undefined;
  /** Last time each identity was above the speaking level, and the last time anyone's voice was. */
  private readonly lastLoud = new Map<string, number>();
  private lastVoice = 0;
  private localLevel: {
    context: AudioContext;
    track: MediaStreamTrack;
    source: MediaStreamAudioSourceNode;
    analyser: AnalyserNode;
    samples: Float32Array<ArrayBuffer>;
  } | null = null;
  /** Stops the meter that listens for speech while muted; set while it runs. */
  private stopMutedMeter: (() => void) | null = null;
  private mutedMeterOn = false;
  private mutedMeterSeq = 0;
  private lastMutedWarning = 0;
  private mutedWarningTimer: ReturnType<typeof setTimeout> | undefined;
  /** Push-to-talk key state from main; kept here so a new mic processor starts in sync. */
  private pttDown = false;
  private joinSeq = 0;
  private stopDeviceLog: (() => void) | null = null;

  constructor(
    private readonly api: Api,
    private readonly reportState: (muted: boolean, deafened: boolean, watching: number[]) => void,
  ) {
    this.audioContainer.hidden = true;
    document.body.appendChild(this.audioContainer);
    let previous = settings.get();
    this.unsubscribeSettings = settings.subscribe(() => {
      const next = settings.get();
      if (keybindsKey(previous) !== keybindsKey(next)) void this.syncKeybinds(next);
      void this.applySettings(previous, next);
      previous = next;
    });
    this.unsubscribePushToTalk = window.api.onPushToTalk((down) => {
      this.pttDown = down;
      this.micProcessor?.setPushToTalkDown(down);
    });

    // Global shortcuts and the tray menu.
    void this.syncKeybinds(previous);
    this.unsubscribeVoiceAction = window.api.onVoiceAction((action) => {
      if (action === 'toggleMute') void this.toggleMute();
      else if (action === 'toggleDeafen') void this.toggleDeafen();
      else void this.leave();
    });
    let tray = '';
    const syncTray = () => {
      const { channelId, muted, deafened } = this.state;
      const state = { inVoice: channelId !== null, muted, deafened };
      const key = JSON.stringify(state);
      if (key === tray) return;
      tray = key;
      void window.api.setTrayVoiceState(state);
    };
    syncTray();
    this.unsubscribeTray = this.store.subscribe(syncTray);
    // Main keeps the room so it can be rejoined if this page crashes.
    let resume = '';
    const syncResume = () => {
      const { channelId, muted, deafened, screenTrack, cameraTrack } = this.state;
      const sharing = screenTrack !== null || cameraTrack !== null;
      const state = channelId === null ? null : { channelId, muted, deafened, sharing };
      const key = JSON.stringify(state);
      if (key === resume) return;
      resume = key;
      void window.api.setVoiceResume(state);
    };
    syncResume();
    this.unsubscribeResume = this.store.subscribe(syncResume);
    this.unsubscribeReport = this.store.subscribe(() => this.report());
  }

  /** Ids whose screen share we watch right now (what the others see as "assistindo"). */
  private watchingIds(): number[] {
    const { room, shareWatch } = this.state;
    if (!room) return [];
    const autoWatch = settings.get().autoWatchShares;
    return [...room.remoteParticipants.values()]
      .filter((p) => p.getTrackPublication(Track.Source.ScreenShare))
      .filter((p) => isWatching(shareWatch, p.identity, false, autoWatch))
      .map((p) => Number(p.identity))
      .sort((a, b) => a - b)
      .slice(0, 50); // the voice.update schema rejects more
  }

  private lastReport = '';
  /** Sends mute/deafen/watching when any of them changed. */
  private report(): void {
    if (!this.state.room) {
      this.lastReport = '';
      return;
    }
    const { muted, deafened } = this.state;
    const watching = this.watchingIds();
    const key = JSON.stringify([muted, deafened, watching]);
    if (key === this.lastReport) return;
    this.lastReport = key;
    this.reportState(muted, deafened, watching);
  }

  /** Sends the state again even if unchanged (the server may have forgotten it). */
  forceReport(): void {
    this.lastReport = '';
    this.report();
  }

  get state(): VoiceState {
    return this.store.get();
  }

  async join(channelId: number, attempt = 0): Promise<void> {
    if (this.state.channelId === channelId && this.state.status !== 'idle' && attempt === 0) return;
    await this.leave();
    const seq = ++this.joinSeq;
    this.store.set({ channelId, status: attempt ? 'reconnecting' : 'connecting' });
    this.stopDeviceLog ??= logDeviceChanges();

    const room = new Room(roomOptions(settings.get()));
    try {
      const { url, token } = await this.api.voiceToken(channelId);
      if (seq !== this.joinSeq) return;
      this.bindRoom(room, channelId, attempt);
      await room.connect(url, token);
    } catch (err) {
      await room.disconnect();
      if (seq !== this.joinSeq) return;
      this.reset();
      showToast(`Não foi possível entrar no canal de voz: ${errorMessage(err)}`);
      return;
    }
    if (seq !== this.joinSeq) {
      await room.disconnect();
      return;
    }

    this.store.set({ room, status: 'connected' });
    this.speakingTimer = setInterval(() => this.updateSpeaking(), SPEAKING_POLL_MS);
    for (const participant of room.remoteParticipants.values()) {
      for (const publication of participant.trackPublications.values()) {
        this.enforceWatch(publication, participant);
      }
    }
    void this.syncMutedMeter(settings.get());
    if (attempt === 0) playSound('join');
    // No room.startAudio(): Electron doesn't block autoplay, and startAudio unmutes every
    // attached element, which would play voices a second time outside the mixer.
    await this.mixer.setSinkId(settings.get().outputDeviceId);
    await this.syncMicrophone();
    await this.syncPushToTalk(settings.get());
    this.applyOutput();
    this.report();
    this.pingTimer = setInterval(() => {
      const rtt = room.engine.client.rtt;
      this.store.set({ pingMs: rtt > 0 ? Math.round(rtt) : null });
    }, 2000);
  }

  /** Joins with the given mute/deafen, as after a crash: no sounds for toggling them. */
  async rejoin(channelId: number, muted: boolean, deafened: boolean): Promise<boolean> {
    // Mute and deafen survive leaving a room, so they apply to the join below.
    this.store.set({ muted, deafened });
    await this.join(channelId);
    return this.state.channelId === channelId && this.state.status === 'connected';
  }

  async leave(): Promise<void> {
    this.joinSeq++;
    const { room } = this.state;
    if (room) playSound('leave');
    this.reset();
    await room?.disconnect();
  }

  async toggleMute(): Promise<void> {
    // Unmuting while deafened also undeafens, like Discord.
    const muted = !this.state.muted;
    this.store.set(muted ? { muted } : { muted, deafened: false });
    playSound(muted ? 'mute' : 'unmute');
    await this.afterSelfChange();
  }

  async toggleDeafen(): Promise<void> {
    const deafened = !this.state.deafened;
    this.store.set({ deafened });
    playSound(deafened ? 'deafen' : 'undeafen');
    await this.afterSelfChange();
  }

  /** Someone's voice volume for us, 0–200 %. Saved per user. */
  setUserVolume(userId: number, volume: number): void {
    updateSettings({ userVolumes: { ...settings.get().userVolumes, [userId]: volume } });
  }

  async startScreenShare(
    sourceId: string,
    mode: ShareMode,
    quality: ShareQuality,
    withAudio: boolean,
  ): Promise<void> {
    const { room } = this.state;
    if (!room) return;
    await this.stopScreenShare();
    this.store.set({ shareMode: mode, shareQuality: quality, shareAudio: withAudio });
    try {
      await window.api.selectScreenSource(sourceId);
      const tracks = await room.localParticipant.createScreenTracks(
        screenCaptureOptions(mode, quality),
      );
      const video = tracks.find((t) => t.kind === Track.Kind.Video) as LocalVideoTrack | undefined;
      if (!video) throw new Error('nenhuma trilha de vídeo foi capturada');
      // Sharing can also end outside the app (window closed, display unplugged).
      video.once(TrackEvent.Ended, () => {
        logEvent('share.ended');
        void this.stopScreenShare();
      });
      const options = screenPublishOptions(mode, quality, settings.get().preferH264);
      await room.localParticipant.publishTrack(video, options);
      this.store.set({ screenTrack: video });
      playSound('streamStart');
      logEvent('share.start', {
        kind: sourceId.split(':')[0],
        mode,
        quality,
        codec: options.videoCodec,
        simulcast: options.simulcast,
        audio: withAudio,
      });
      watchShareStats(video, () => this.state.screenTrack === video);
    } catch (err) {
      logEvent('share.error', { error: errorMessage(err) });
      showToast(`Não foi possível compartilhar a tela: ${errorMessage(err)}`);
      return;
    }
    if (withAudio) await this.startShareAudio(room, sourceId);
  }

  async stopScreenShare(): Promise<void> {
    const { room, screenTrack } = this.state;
    await this.stopShareAudio();
    if (!screenTrack) return;
    this.store.set({ screenTrack: null });
    playSound('streamStop');
    logEvent('share.stop');
    await room?.localParticipant.unpublishTrack(screenTrack, true);
  }

  /** Turns our webcam on or off. The camera can also end outside the app (unplugged). */
  async toggleCamera(): Promise<void> {
    const { room, cameraTrack } = this.state;
    if (!room) return;
    if (cameraTrack) {
      this.store.set({ cameraTrack: null });
      logEvent('camera.stop');
      await room.localParticipant.unpublishTrack(cameraTrack, true);
      return;
    }
    if (this.cameraBusy) return;
    this.cameraBusy = true;
    let track: LocalVideoTrack | undefined;
    try {
      track = await createLocalVideoTrack(cameraCaptureOptions(settings.get()));
      const opened = track;
      opened.once(TrackEvent.Ended, () => {
        if (this.state.cameraTrack === opened) void this.toggleCamera();
      });
      await room.localParticipant.publishTrack(opened, cameraPublishOptions);
      if (this.state.room !== room) {
        opened.stop();
        return;
      }
      this.store.set({ cameraTrack: opened });
      logEvent('camera.start', { codec: cameraPublishOptions.videoCodec, simulcast: true });
    } catch (err) {
      // Stopping it also turns the camera light off when publishing failed.
      track?.stop();
      logEvent('camera.error', { error: errorMessage(err) });
      showToast(`Não foi possível ligar a câmera: ${errorMessage(err)}`);
    } finally {
      this.cameraBusy = false;
    }
  }

  /** Someone's screen share audio volume for us, 0–200 %. Saved per user. */
  setShareVolume(userId: number, volume: number): void {
    updateSettings({ shareVolumes: { ...settings.get().shareVolumes, [userId]: volume } });
  }

  /**
   * Starts or stops watching someone's screen share. A remote share is (un)subscribed, video
   * and audio, so one we don't watch costs no bandwidth; our own only shows or hides the
   * preview.
   */
  setWatching(identity: string, watching: boolean): void {
    this.store.set((s) => ({ shareWatch: new Map(s.shareWatch).set(identity, watching) }));
    const participant = this.state.room?.remoteParticipants.get(identity);
    for (const source of [Track.Source.ScreenShare, Track.Source.ScreenShareAudio]) {
      participant?.getTrackPublication(source)?.setSubscribed(watching);
    }
  }

  /** Mutes or unmutes, for us only, the audio of someone's screen share. */
  toggleShareAudio(identity: string): void {
    this.store.set((s) => {
      const mutedShares = new Set(s.mutedShares);
      if (!mutedShares.delete(identity)) mutedShares.add(identity);
      return { mutedShares };
    });
    this.applyOutput();
  }

  // Failing here keeps the video share going; only the audio is missing.
  private async startShareAudio(room: Room, sourceId: string): Promise<void> {
    let capture: SystemAudio;
    try {
      capture = await startSystemAudio(sourceId);
    } catch (err) {
      logEvent('share.audio-error', { error: errorMessage(err) });
      showToast(`Transmitindo sem áudio: ${errorMessage(err)}`, 'info');
      return;
    }
    try {
      const publication = await room.localParticipant.publishTrack(
        capture.track,
        screenAudioPublishOptions,
      );
      if (!publication.track) throw new Error('a trilha não foi publicada');
      this.systemAudio = { capture, track: publication.track };
      this.store.set({ sharingAudio: true });
    } catch (err) {
      logEvent('share.audio-error', { error: errorMessage(err) });
      capture.stop();
      showToast(`Transmitindo sem áudio: ${errorMessage(err)}`, 'info');
    }
  }

  private async stopShareAudio(): Promise<void> {
    const systemAudio = this.systemAudio;
    if (!systemAudio) return;
    this.systemAudio = null;
    this.store.set({ sharingAudio: false });
    systemAudio.capture.stop();
    await this.state.room?.localParticipant.unpublishTrack(systemAudio.track, true);
  }

  async setShareMode(mode: ShareMode): Promise<void> {
    this.store.set({ shareMode: mode });
    const { screenTrack } = this.state;
    if (screenTrack) await applyShareMode(screenTrack, mode);
  }

  dispose(): void {
    this.unsubscribeSettings();
    this.unsubscribePushToTalk();
    this.unsubscribeVoiceAction();
    this.unsubscribeTray();
    this.unsubscribeResume();
    this.unsubscribeReport();
    void window.api.setKeybinds([]);
    void window.api.setTrayVoiceState({ inVoice: false, muted: false, deafened: false });
    void window.api.setVoiceResume(null);
    void this.leave();
    this.mixer.close();
    this.audioContainer.remove();
  }

  // -------------------------------------------------------------------------

  private bindRoom(room: Room, channelId: number, attempt: number): void {
    const bump = () => this.store.set((s) => ({ version: s.version + 1 }));
    for (const event of RERENDER_EVENTS) room.on(event, bump);

    room.on(
      RoomEvent.TrackSubscribed,
      (track: RemoteTrack, publication: RemoteTrackPublication, participant: RemoteParticipant) => {
        // A share subscribed before we could say no (e.g. right after joining).
        this.enforceWatch(publication, participant);
        if (!publication.isDesired || track.kind !== Track.Kind.Audio) return;
        const audio: RemoteAudio = { identity: participant.identity, kind: kindOf(publication) };
        const keeper = track.attach();
        this.audioContainer.appendChild(keeper);
        this.audioSources.set(publication.trackSid, audio);
        this.mixer.add(
          publication.trackSid,
          track.mediaStreamTrack,
          keeper,
          this.gainFor(audio),
          audio.kind === 'screen',
        );
      },
    );
    room.on(
      RoomEvent.TrackUnsubscribed,
      (track: RemoteTrack, publication: RemoteTrackPublication) => {
        if (track.kind !== Track.Kind.Audio) return;
        track.detach();
        this.audioSources.delete(publication.trackSid);
        this.mixer.remove(publication.trackSid);
      },
    );
    room.on(RoomEvent.ParticipantConnected, () => playSound('userJoin'));
    room.on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
      playSound('userLeave');
      this.forgetWatch(participant.identity);
    });
    room.on(
      RoomEvent.TrackPublished,
      (publication: RemoteTrackPublication, participant: RemoteParticipant) => {
        if (publication.source === Track.Source.ScreenShare) playSound('streamStart');
        this.enforceWatch(publication, participant);
      },
    );
    room.on(
      RoomEvent.TrackUnpublished,
      (publication: RemoteTrackPublication, participant: RemoteParticipant) => {
        if (publication.source !== Track.Source.ScreenShare) return;
        playSound('streamStop');
        // Their next share starts from the default again.
        this.forgetWatch(participant.identity);
      },
    );

    room.on(RoomEvent.ConnectionStateChanged, (state) => {
      if (this.state.room !== room) return;
      if (state === ConnectionState.Reconnecting || state === ConnectionState.SignalReconnecting) {
        this.store.set({ status: 'reconnecting' });
      } else if (state === ConnectionState.Connected) {
        this.store.set({ status: 'connected' });
      }
    });

    room.on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
      if (this.state.room !== room) return;
      logEvent('voice.disconnected', { reason, attempt });
      if (reason === undefined || reason === DisconnectReason.CLIENT_INITIATED) return;
      if (reason === DisconnectReason.DUPLICATE_IDENTITY) {
        this.reset();
        showToast('Você entrou nesse canal de voz em outro lugar.', 'info');
        return;
      }
      if (reason === DisconnectReason.PARTICIPANT_REMOVED) {
        // The server removes people who lost access to a private channel.
        this.reset();
        playSound('leave');
        showToast('Você foi removido do canal de voz.', 'info');
        return;
      }
      if (reason === DisconnectReason.ROOM_DELETED || attempt >= MAX_REJOIN_ATTEMPTS) {
        this.reset();
        playSound('disconnect');
        showToast('A conexão de voz caiu.');
        return;
      }
      // LiveKit gave up on resuming; start over with a fresh token.
      setTimeout(() => void this.join(channelId, attempt + 1), 1000 * (attempt + 1));
    });
  }

  private reset(): void {
    this.stopDeviceLog?.();
    this.stopDeviceLog = null;
    clearInterval(this.speakingTimer);
    this.lastLoud.clear();
    this.lastVoice = 0;
    this.voiceActive = false;
    this.closeSoundboard();
    this.closeLocalLevel();
    this.systemAudio?.capture.stop();
    this.systemAudio = null;
    clearInterval(this.pingTimer);
    for (const id of this.audioSources.keys()) this.mixer.remove(id);
    this.audioSources.clear();
    this.micProcessor = null;
    void this.audioContext?.close();
    this.audioContext = null;
    this.store.set({
      channelId: null,
      status: 'idle',
      room: null,
      screenTrack: null,
      cameraTrack: null,
      sharingAudio: false,
      shareWatch: new Map(),
      speaking: new Set(),
      ducked: false,
      pingMs: null,
    });
    this.applyDuck();
    void this.syncMutedMeter(settings.get());
    void this.syncPushToTalk(settings.get());
  }

  private async afterSelfChange(): Promise<void> {
    if (this.state.muted || this.state.deafened) {
      this.soundUntil = 0;
      void this.soundboard?.track.then((track) => track?.stop());
    }
    void this.syncMutedMeter(settings.get());
    this.applyOutput();
    await this.syncMicrophone();
    this.report();
  }

  /** Mic is on unless muted or deafened; applies the input gain processor. */
  private async syncMicrophone(): Promise<void> {
    const { room, muted, deafened } = this.state;
    if (!room) return;
    const s = settings.get();
    try {
      await room.localParticipant.setMicrophoneEnabled(!muted && !deafened, audioCaptureOptions(s));
    } catch (err) {
      showToast(`Microfone indisponível: ${errorMessage(err)}`);
      this.store.set({ muted: true });
      return;
    }
    await this.applyMicProcessing(s);
  }

  /**
   * Publishes our soundboard track ahead of the first sound (when the soundboard opens), so it
   * isn't cut while the others subscribe. Resolves to null when the server doesn't allow it.
   */
  prepareSoundboard(): Promise<SoundboardTrack | null> {
    const { room, status } = this.state;
    if (!room || status !== 'connected') return Promise.resolve(null);
    if (this.soundboard?.room !== room) {
      const track = SoundboardTrack.publish(room).then(
        (published) => {
          // We left while it was being published.
          if (this.soundboard?.room === room) return published;
          published.close();
          return null;
        },
        (err: unknown) => {
          logEvent('soundboard.error', { error: errorMessage(err) });
          return null;
        },
      );
      this.soundboard = { room, track };
    }
    return this.soundboard.track;
  }

  private closeSoundboard(): void {
    const soundboard = this.soundboard;
    this.soundboard = null;
    this.soundUntil = 0;
    void soundboard?.track.then((track) => track?.close());
  }

  /**
   * Plays a soundboard sound to the room and for us. False when it can't: not connected, or
   * muted or deafened (silent means silent, sounds included).
   */
  async playSoundboard(buffer: AudioBuffer): Promise<boolean> {
    const canPlay = () => {
      const { status, muted, deafened } = this.state;
      return status === 'connected' && !muted && !deafened && this.micProcessor !== null;
    };
    if (!canPlay()) return false;
    const track = await this.prepareSoundboard();
    if (!canPlay()) return false;
    const volume = settings.get().soundboardVolume / 100;
    if (track) {
      track.play(buffer, volume);
      this.soundUntil = Date.now() + buffer.duration * 1000;
    } else {
      // Mixed into the mic, as before it had its own track.
      this.micProcessor?.playBuffer(buffer, volume);
    }
    this.mixer.playLocal(buffer, volume);
    return true;
  }

  private micTrack(): LocalAudioTrack | undefined {
    const track = this.state.room?.localParticipant.getTrackPublication(
      Track.Source.Microphone,
    )?.track;
    return track instanceof LocalAudioTrack ? track : undefined;
  }

  private updateSpeaking(): void {
    const { room, muted, deafened } = this.state;
    if (!room) return;
    const now = Date.now();
    const loud = (identity: string, db: number, voice = true) => {
      if (db < SPEAKING_DB) return;
      this.lastLoud.set(identity, now);
      if (voice) this.lastVoice = now;
    };
    // The processed track: after input volume, voice gate and push-to-talk.
    const me = room.localParticipant.identity;
    if (!muted && !deafened) loud(me, this.localMicLevel());
    if (now < this.soundUntil) loud(me, 0, false);
    for (const [id, { identity, kind }] of this.audioSources) {
      if (kind !== 'screen') loud(identity, this.mixer.level(id), kind === 'voice');
    }
    const voiceActive = now - this.lastVoice <= SPEAKING_HOLD_MS;
    if (voiceActive !== this.voiceActive) {
      this.voiceActive = voiceActive;
      this.applyDuck();
    }
    const speaking = new Set<string>();
    for (const [identity, at] of this.lastLoud) {
      if (now - at <= SPEAKING_HOLD_MS) speaking.add(identity);
      else this.lastLoud.delete(identity);
    }
    const current = this.state.speaking;
    if (speaking.size !== current.size || [...speaking].some((id) => !current.has(id))) {
      this.store.set({ speaking });
    }
  }

  /** Lowers share audio (here) and the music (`MusicClient` reads `ducked`) while anyone speaks. */
  private applyDuck(): void {
    const s = settings.get();
    const ducked = duckTarget(s.ducking, this.voiceActive, s.duckingAmount) < 1;
    this.mixer.setShareDuck(duckTarget(s.ducking, ducked, s.duckingAmount));
    if (ducked !== this.state.ducked) this.store.set({ ducked });
  }

  /** Level of our mic as sent (dBFS); follows the track when LiveKit or a processor swaps it. */
  private localMicLevel(): number {
    const track = this.micTrack()?.mediaStreamTrack;
    if (!track || track.readyState === 'ended') return -100;
    if (this.localLevel?.track !== track) {
      this.closeLocalLevel();
      const context = new AudioContext();
      const source = context.createMediaStreamSource(new MediaStream([track]));
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      // Created outside a click; a suspended context would only ever read silence.
      if (context.state === 'suspended') void context.resume();
      this.localLevel = {
        context,
        track,
        source,
        analyser,
        samples: new Float32Array(analyser.fftSize),
      };
    }
    const { analyser, samples } = this.localLevel;
    analyser.getFloatTimeDomainData(samples);
    return toDb(rms(samples));
  }

  private closeLocalLevel(): void {
    if (!this.localLevel) return;
    this.localLevel.source.disconnect();
    void this.localLevel.context.close();
    this.localLevel = null;
  }

  /**
   * While muted (not deafened, not on push-to-talk) in a room, a separate meter listens to the
   * mic: the LiveKit track is disabled then, so it can't tell us anything.
   */
  private async syncMutedMeter(s: Settings, restart = false): Promise<void> {
    const { room, muted, deafened } = this.state;
    const want = room !== null && muted && !deafened && !s.pushToTalk;
    if (want === this.mutedMeterOn && !restart) return;
    this.mutedMeterOn = want;
    const seq = ++this.mutedMeterSeq;
    this.stopMutedMeter?.();
    this.stopMutedMeter = null;
    this.hideMutedWarning();
    if (!want) return;
    let speechSince: number | null = null;
    try {
      const stop = await startMicMeter(
        {
          deviceId: s.inputDeviceId,
          gain: s.inputVolume / 100,
          constraints: audioCaptureOptions(s),
          // Typing and clicks shouldn't count as talking.
          rnnoise: true,
        },
        (level) => {
          const now = Date.now();
          if (level < MUTED_SPEECH_LEVEL) {
            speechSince = null;
            return;
          }
          speechSince ??= now;
          if (now - speechSince >= MUTED_SPEECH_MS) this.showMutedWarning(now);
        },
      );
      if (seq === this.mutedMeterSeq) this.stopMutedMeter = stop;
      else stop();
    } catch {
      // No mic access: nothing to warn about.
    }
  }

  private showMutedWarning(now: number): void {
    if (now - this.lastMutedWarning < MUTED_WARNING_COOLDOWN_MS) return;
    this.lastMutedWarning = now;
    this.store.set({ mutedSpeaking: true });
    clearTimeout(this.mutedWarningTimer);
    this.mutedWarningTimer = setTimeout(() => this.hideMutedWarning(), MUTED_WARNING_MS);
  }

  private hideMutedWarning(): void {
    clearTimeout(this.mutedWarningTimer);
    if (this.state.mutedSpeaking) this.store.set({ mutedSpeaking: false });
  }

  private async syncKeybinds(s: Settings): Promise<void> {
    const binds: KeybindBinding[] = [];
    if (s.muteKey) binds.push({ action: 'toggleMute', vk: s.muteKey.vk, mods: s.muteKey.mods });
    if (s.deafenKey) {
      binds.push({ action: 'toggleDeafen', vk: s.deafenKey.vk, mods: s.deafenKey.mods });
    }
    await window.api.setKeybinds(binds);
  }

  /** Watches the push-to-talk key only while in a room with push-to-talk on. */
  private async syncPushToTalk(s: Settings): Promise<void> {
    if (this.state.room && s.pushToTalk && s.pttKey) {
      await window.api.startPushToTalk(s.pttKey.vk);
      return;
    }
    await window.api.stopPushToTalk();
    this.pttDown = false;
    this.micProcessor?.setPushToTalkDown(false);
  }

  /** Input volume, voice gate and push-to-talk; the processor is only inserted when needed. */
  private async applyMicProcessing(s: Settings): Promise<void> {
    const track = this.micTrack();
    if (!track) return;
    const options: MicOptions = {
      gain: s.inputVolume / 100,
      gateDb: s.voiceGate && !s.pushToTalk ? s.voiceGateThreshold : null,
      // Without a key yet the mic stays closed, which is what "push to talk" promises.
      pushToTalk: s.pushToTalk,
      rnnoise: s.noiseSuppression === 'rnnoise',
    };
    if (this.micProcessor && track.getProcessor() === this.micProcessor) {
      this.micProcessor.setOptions(options);
      return;
    }
    // Always inserted in a room: without its own track the soundboard mixes into its output.
    this.audioContext ??= new AudioContext({ sampleRate: NOISE_SAMPLE_RATE });
    track.setAudioContext(this.audioContext);
    this.micProcessor = new MicProcessor(options);
    this.micProcessor.setPushToTalkDown(this.pttDown);
    await track.setProcessor(this.micProcessor);
  }

  /**
   * The room auto-subscribes to everything; a share we don't watch is unsubscribed as soon as
   * it shows up (published, subscribed, or already there when we join).
   */
  private enforceWatch(publication: RemoteTrackPublication, participant: RemoteParticipant): void {
    if (!isShareSource(publication.source)) return;
    const watching = isWatching(
      this.state.shareWatch,
      participant.identity,
      false,
      settings.get().autoWatchShares,
    );
    if (!watching && publication.isDesired) publication.setSubscribed(false);
  }

  private forgetWatch(identity: string): void {
    if (!this.state.shareWatch.has(identity)) return;
    this.store.set((s) => {
      const shareWatch = new Map(s.shareWatch);
      shareWatch.delete(identity);
      return { shareWatch };
    });
  }

  private gainFor(audio: RemoteAudio): number {
    return remoteGain(audio, this.state, settings.get());
  }

  private applyOutput(): void {
    this.mixer.setMasterGain(settings.get().outputVolume / 100);
    for (const [id, audio] of this.audioSources) this.mixer.setGain(id, this.gainFor(audio));
  }

  private async applySettings(prev: Settings, next: Settings): Promise<void> {
    const { room } = this.state;
    if (!room) return;
    if (prev.autoWatchShares !== next.autoWatchShares) this.report();
    if (prev.ducking !== next.ducking || prev.duckingAmount !== next.duckingAmount) {
      this.applyDuck();
    }
    if (
      prev.outputVolume !== next.outputVolume ||
      prev.userVolumes !== next.userVolumes ||
      prev.shareVolumes !== next.shareVolumes ||
      prev.soundboardOthersVolume !== next.soundboardOthersVolume
    ) {
      this.applyOutput();
    }
    if (
      prev.inputVolume !== next.inputVolume ||
      prev.voiceGate !== next.voiceGate ||
      prev.voiceGateThreshold !== next.voiceGateThreshold ||
      prev.pushToTalk !== next.pushToTalk ||
      prev.noiseSuppression !== next.noiseSuppression
    ) {
      await this.applyMicProcessing(next);
    }
    if (prev.pushToTalk !== next.pushToTalk || prev.pttKey !== next.pttKey) {
      await this.syncPushToTalk(next);
    }
    if (
      prev.pushToTalk !== next.pushToTalk ||
      prev.inputDeviceId !== next.inputDeviceId ||
      prev.inputVolume !== next.inputVolume
    ) {
      void this.syncMutedMeter(next, true);
    }
    if (prev.outputDeviceId !== next.outputDeviceId) {
      await this.mixer.setSinkId(next.outputDeviceId);
    }
    const { cameraTrack } = this.state;
    if (cameraTrack && prev.videoDeviceId !== next.videoDeviceId) {
      try {
        await cameraTrack.restartTrack(cameraCaptureOptions(next));
      } catch (err) {
        // The old camera may already be closed: turn it off rather than leave a frozen image.
        logEvent('camera.error', { error: errorMessage(err) });
        showToast(`Não foi possível trocar de câmera: ${errorMessage(err)}`);
        if (this.state.cameraTrack === cameraTrack) await this.toggleCamera();
      }
    }
    const captureChanged =
      prev.inputDeviceId !== next.inputDeviceId ||
      prev.echoCancellation !== next.echoCancellation ||
      prev.noiseSuppression !== next.noiseSuppression ||
      prev.autoGainControl !== next.autoGainControl;
    if (captureChanged) await this.micTrack()?.restartTrack(audioCaptureOptions(next));
  }
}
