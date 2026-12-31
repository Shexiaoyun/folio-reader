import type { VoiceSettings } from '../../shared/types';
import { uid } from '../utils';
import { cleanTextForSpeech } from './speech-text';

export type TtsStateListener = (speakingId: string | null) => void;

export interface TtsQueueOptions {
  allowSystemFallback?: boolean;
  onError?: (err: Error) => void;
  onPlaying?: (messageId: string) => void;
}

export class TtsPlaybackQueue {
  private queue: Array<{ text: string; messageId: string }> = [];
  private playing = false;
  private stopped = false;
  private activeMessageId: string | null = null;
  private currentAudio: HTMLAudioElement | null = null;
  private currentAudioUrl: string | null = null;
  private currentReqId: string | null = null;
  private onStateChange: TtsStateListener;
  private getVoiceSettings: () => VoiceSettings;
  private allowSystemFallback: boolean;
  private onError?: (err: Error) => void;
  private onPlaying?: (messageId: string) => void;

  constructor(
    getVoiceSettings: () => VoiceSettings,
    onStateChange: TtsStateListener,
    options?: TtsQueueOptions
  ) {
    this.getVoiceSettings = getVoiceSettings;
    this.onStateChange = onStateChange;
    this.allowSystemFallback = options?.allowSystemFallback ?? true;
    this.onError = options?.onError;
    this.onPlaying = options?.onPlaying;
  }

  enqueue(rawText: string, messageId: string): void {
    const cleaned = cleanTextForSpeech(rawText);
    if (!cleaned) return;
    this.stopped = false;
    this.queue.push({ text: cleaned, messageId });
    if (!this.playing) {
      this.drain().catch(() => {});
    }
  }

  speakImmediate(rawText: string, messageId: string): void {
    this.stop();
    this.enqueue(rawText, messageId);
  }

  stop(): void {
    this.stopped = true;
    this.queue = [];
    this.playing = false;

    if (this.currentReqId) {
      window.folioAPI.stopSpeech(this.currentReqId).catch(() => {});
      this.currentReqId = null;
    }

    if (this.currentAudio) {
      try {
        this.currentAudio.pause();
        this.currentAudio.src = '';
      } catch {
        // ignore
      }
      this.currentAudio = null;
    }

    if (this.currentAudioUrl) {
      URL.revokeObjectURL(this.currentAudioUrl);
      this.currentAudioUrl = null;
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }

    if (this.activeMessageId !== null) {
      this.activeMessageId = null;
      this.onStateChange(null);
    }
  }

  private async drain(): Promise<void> {
    this.playing = true;
    while (!this.stopped && this.queue.length > 0) {
      const next = this.queue.shift()!;
      if (this.activeMessageId !== next.messageId) {
        this.activeMessageId = next.messageId;
        this.onStateChange(next.messageId);
      }

      const settings = this.getVoiceSettings();
      try {
        if (settings.ttsEngine === 'api') {
          await this.playViaApi(next.text, next.messageId);
        } else {
          await this.playViaSystem(next.text, settings.ttsRate, settings.ttsSystemVoice, next.messageId);
        }
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        if (!this.stopped) {
          this.onError?.(error);
        }
        // Fallback gently to system TTS if allowed (never during explicit preview)
        if (!this.stopped && settings.ttsEngine === 'api' && this.allowSystemFallback) {
          try {
            await this.playViaSystem(next.text, settings.ttsRate, settings.ttsSystemVoice, next.messageId);
          } catch {
            // ignore
          }
        }
      }
    }

    this.playing = false;
    if (this.activeMessageId !== null) {
      this.activeMessageId = null;
      this.onStateChange(null);
    }
  }

  private playViaSystem(
    text: string,
    rate: number,
    preferredVoiceName?: string,
    messageId?: string
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        reject(new Error('当前环境不支持系统离线语音 (speechSynthesis)'));
        return;
      }
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'zh-CN';
      utter.rate = Math.max(0.6, Math.min(2.0, Number(rate) || 1.05));

      const voices = window.speechSynthesis.getVoices();
      const chosen = preferredVoiceName?.trim()
        ? voices.find((v) => v.name === preferredVoiceName.trim())
        : undefined;
      const zhVoice =
        chosen ??
        voices.find((v) => v.lang.toLowerCase().includes('zh-cn')) ??
        voices.find((v) => v.lang.toLowerCase().startsWith('zh'));
      if (zhVoice) {
        utter.voice = zhVoice;
        utter.lang = zhVoice.lang;
      }

      utter.onstart = () => {
        if (messageId && !this.stopped) this.onPlaying?.(messageId);
      };
      utter.onend = () => resolve();
      utter.onerror = (ev) => {
        if (this.stopped) resolve();
        else reject(new Error(`系统语音播放失败：${ev.error || 'unknown'}`));
      };
      window.speechSynthesis.speak(utter);
    });
  }

  private async playViaApi(text: string, messageId: string): Promise<void> {
    const reqId = uid();
    this.currentReqId = reqId;
    const result = await window.folioAPI.synthesizeSpeech({ requestId: reqId, text });
    if (this.stopped) return;
    this.currentReqId = null;

    const safeBytes = new Uint8Array(result.bytes.byteLength);
    safeBytes.set(result.bytes);
    const blob = new Blob([safeBytes], { type: result.mimeType || 'audio/mpeg' });
    const url = URL.createObjectURL(blob);
    this.currentAudioUrl = url;

    await new Promise<void>((resolve, reject) => {
      const audio = new Audio(url);
      this.currentAudio = audio;
      let settled = false;
      const cleanup = () => {
        if (this.currentAudio === audio) this.currentAudio = null;
        if (this.currentAudioUrl === url) {
          URL.revokeObjectURL(url);
          this.currentAudioUrl = null;
        }
      };
      const done = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (this.stopped) resolve();
        else reject(err);
      };
      audio.onplaying = () => {
        if (!this.stopped) this.onPlaying?.(messageId);
      };
      audio.onended = done;
      audio.onerror = () => fail(new Error('音频解码或播放失败'));
      audio.play().catch((err) =>
        fail(err instanceof Error ? err : new Error(`音频播放失败：${String(err)}`))
      );
    });
  }
}
