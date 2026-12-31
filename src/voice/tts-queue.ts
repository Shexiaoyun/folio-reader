import type { VoiceSettings } from '../../shared/types';
import { uid } from '../utils';
import { cleanTextForSpeech } from './speech-text';

export type TtsStateListener = (speakingId: string | null) => void;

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

  constructor(getVoiceSettings: () => VoiceSettings, onStateChange: TtsStateListener) {
    this.getVoiceSettings = getVoiceSettings;
    this.onStateChange = onStateChange;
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
          await this.playViaApi(next.text);
        } else {
          await this.playViaSystem(next.text, settings.ttsRate, settings.ttsSystemVoice);
        }
      } catch {
        // Fallback gently to system TTS if API TTS failed mid-queue (unless stopped)
        if (!this.stopped && settings.ttsEngine === 'api') {
          try {
            await this.playViaSystem(next.text, settings.ttsRate, settings.ttsSystemVoice);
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

  private playViaSystem(text: string, rate: number, preferredVoiceName?: string): Promise<void> {
    return new Promise((resolve) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        resolve();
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

      utter.onend = () => resolve();
      utter.onerror = () => resolve();
      window.speechSynthesis.speak(utter);
    });
  }

  private async playViaApi(text: string): Promise<void> {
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

    await new Promise<void>((resolve) => {
      const audio = new Audio(url);
      this.currentAudio = audio;
      const done = () => {
        if (this.currentAudio === audio) this.currentAudio = null;
        if (this.currentAudioUrl === url) {
          URL.revokeObjectURL(url);
          this.currentAudioUrl = null;
        }
        resolve();
      };
      audio.onended = done;
      audio.onerror = done;
      audio.play().catch(done);
    });
  }
}
