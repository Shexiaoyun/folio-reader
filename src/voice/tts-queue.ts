import type { VoiceSettings } from '../../shared/types';
import { uid } from '../utils';
import { splitTextForSpeech } from './speech-text';

export type TtsStateListener = (speakingId: string | null) => void;

export interface TtsQueueOptions {
  allowSystemFallback?: boolean;
  onError?: (err: Error) => void;
  onPlaying?: (messageId: string) => void;
}

interface QueueItem {
  id: string;
  text: string;
  messageId: string;
}

interface SynthResult {
  bytes: Uint8Array;
  mimeType: string;
}

export class TtsPlaybackQueue {
  private queue: QueueItem[] = [];
  private playing = false;
  private stopped = false;
  private activeMessageId: string | null = null;
  private currentAudio: HTMLAudioElement | null = null;
  private currentAudioUrl: string | null = null;
  private currentReqId: string | null = null;
  private prefetchReqId: string | null = null;
  private prefetched = new Map<string, Promise<SynthResult>>();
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
    const settings = this.getVoiceSettings();
    const maxLen = settings.ttsEngine === 'api' ? 65 : 220;
    const chunks = splitTextForSpeech(rawText, maxLen);
    if (chunks.length === 0) return;

    this.stopped = false;
    for (const chunk of chunks) {
      this.queue.push({ id: uid(), text: chunk, messageId });
    }
    if (!this.playing) {
      this.drain().catch(() => {});
    } else if (settings.ttsEngine === 'api' && !this.prefetchReqId && this.queue.length > 0) {
      this.prefetchItem(this.queue[0]);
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
    this.prefetched.clear();

    if (this.currentReqId) {
      window.folioAPI.stopSpeech(this.currentReqId).catch(() => {});
      this.currentReqId = null;
    }
    if (this.prefetchReqId) {
      window.folioAPI.stopSpeech(this.prefetchReqId).catch(() => {});
      this.prefetchReqId = null;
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

  private prefetchItem(item: QueueItem): void {
    if (this.stopped || this.prefetched.has(item.id)) return;
    const reqId = uid();
    this.prefetchReqId = reqId;
    const promise = window.folioAPI
      .synthesizeSpeech({ requestId: reqId, text: item.text })
      .finally(() => {
        if (this.prefetchReqId === reqId) this.prefetchReqId = null;
      });
    // Prevent unhandled rejection if stopped before awaiting
    promise.catch(() => {});
    this.prefetched.set(item.id, promise);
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
          await this.playViaApi(next);
        } else {
          await this.playViaSystem(
            next.text,
            settings.ttsRate,
            settings.ttsSystemVoice,
            next.messageId
          );
        }
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        if (!this.stopped) {
          this.onError?.(error);
        }
        // If explicit no-fallback mode, stop the remaining chunks so we don't spam errors
        if (!this.stopped && settings.ttsEngine === 'api') {
          if (this.allowSystemFallback) {
            try {
              await this.playViaSystem(
                next.text,
                settings.ttsRate,
                settings.ttsSystemVoice,
                next.messageId
              );
            } catch {
              // ignore
            }
          } else {
            this.stop();
            return;
          }
        }
      }
    }

    this.playing = false;
    this.prefetched.clear();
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

  private async playViaApi(item: QueueItem): Promise<void> {
    let result: SynthResult;
    const cachedPromise = this.prefetched.get(item.id);
    if (cachedPromise) {
      this.prefetched.delete(item.id);
      result = await cachedPromise;
    } else {
      const reqId = uid();
      this.currentReqId = reqId;
      try {
        result = await window.folioAPI.synthesizeSpeech({ requestId: reqId, text: item.text });
      } finally {
        if (this.currentReqId === reqId) this.currentReqId = null;
      }
    }
    if (this.stopped) return;

    // Lookahead prefetch the next sentence while current audio plays (hides local GPU latency!)
    if (this.queue.length > 0 && !this.prefetchReqId) {
      this.prefetchItem(this.queue[0]);
    }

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
        if (!this.stopped) this.onPlaying?.(item.messageId);
      };
      audio.onended = done;
      audio.onerror = () => fail(new Error('音频解码或播放失败'));
      audio.play().catch((err) =>
        fail(err instanceof Error ? err : new Error(`音频播放失败：${String(err)}`))
      );
    });
  }
}
