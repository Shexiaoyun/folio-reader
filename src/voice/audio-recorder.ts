export function pickAudioMimeType(): string {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
  ];
  for (const m of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) {
      return m;
    }
  }
  return '';
}

export class VoiceRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: BlobPart[] = [];
  private mimeType = '';

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.mimeType = pickAudioMimeType();
    this.chunks = [];
    this.recorder = this.mimeType
      ? new MediaRecorder(this.stream, { mimeType: this.mimeType })
      : new MediaRecorder(this.stream);
    this.recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
    };
    this.recorder.start();
  }

  async stop(): Promise<{ bytes: Uint8Array; mimeType: string }> {
    const rec = this.recorder;
    const stream = this.stream;
    this.recorder = null;
    this.stream = null;

    if (!rec) {
      return { bytes: new Uint8Array(0), mimeType: this.mimeType || 'audio/webm' };
    }

    const blob = await new Promise<Blob>((resolve) => {
      rec.onstop = () => {
        resolve(new Blob(this.chunks, { type: rec.mimeType || this.mimeType || 'audio/webm' }));
      };
      try {
        rec.stop();
      } catch {
        resolve(new Blob(this.chunks, { type: this.mimeType || 'audio/webm' }));
      }
    });

    stream?.getTracks().forEach((t) => t.stop());
    const buf = await blob.arrayBuffer();
    return {
      bytes: new Uint8Array(buf),
      mimeType: blob.type || this.mimeType || 'audio/webm',
    };
  }

  cancel(): void {
    try {
      this.recorder?.stop();
    } catch {
      // ignore
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.recorder = null;
    this.stream = null;
    this.chunks = [];
  }
}

export interface ContinuousVadCallbacks {
  onSpeechStart: () => void;
  onUtterance: (audio: { bytes: Uint8Array; mimeType: string }) => void;
  onLevel?: (rms: number) => void;
  onError?: (message: string) => void;
}

/**
 * Lightweight zero-dependency VAD loop for Stage 2 hands-free voice chat.
 * Detects speech energy via Web Audio AnalyserNode, triggers barge-in on speech start,
 * and emits recorded utterance clip after ~1.3s of trailing silence.
 */
export class ContinuousVadSession {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private rafId = 0;
  private active = false;
  private speaking = false;
  private speechStartAt = 0;
  private lastVoiceAt = 0;
  private recorder: MediaRecorder | null = null;
  private chunks: BlobPart[] = [];
  private mimeType = '';
  private callbacks: ContinuousVadCallbacks;
  private isPausedForProcessing = false;

  constructor(callbacks: ContinuousVadCallbacks) {
    this.callbacks = callbacks;
  }

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.audioCtx = new AudioContext();
    const source = this.audioCtx.createMediaStreamSource(this.stream);
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 1024;
    source.connect(this.analyser);
    this.mimeType = pickAudioMimeType();
    this.active = true;
    this.speaking = false;
    this.loop();
  }

  setPaused(paused: boolean): void {
    this.isPausedForProcessing = paused;
  }

  stop(): void {
    this.active = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // ignore
      }
    }
    this.recorder = null;
    this.chunks = [];
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.audioCtx?.close().catch(() => {});
    this.audioCtx = null;
    this.analyser = null;
  }

  private startClip(): void {
    if (!this.stream) return;
    this.chunks = [];
    this.recorder = this.mimeType
      ? new MediaRecorder(this.stream, { mimeType: this.mimeType })
      : new MediaRecorder(this.stream);
    this.recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
    };
    this.recorder.start();
  }

  private async finishClip(): Promise<void> {
    const rec = this.recorder;
    this.recorder = null;
    if (!rec || rec.state === 'inactive') return;

    const blob = await new Promise<Blob>((resolve) => {
      rec.onstop = () => {
        resolve(new Blob(this.chunks, { type: rec.mimeType || this.mimeType || 'audio/webm' }));
      };
      try {
        rec.stop();
      } catch {
        resolve(new Blob(this.chunks, { type: this.mimeType || 'audio/webm' }));
      }
    });

    if (blob.size < 1800) return;
    const buf = await blob.arrayBuffer();
    this.callbacks.onUtterance({
      bytes: new Uint8Array(buf),
      mimeType: blob.type || this.mimeType || 'audio/webm',
    });
  }

  private loop = (): void => {
    if (!this.active || !this.analyser) return;
    const data = new Uint8Array(this.analyser.fftSize);
    this.analyser.getByteTimeDomainData(data);

    let sumSq = 0;
    for (let i = 0; i < data.length; i++) {
      const normalized = (data[i] - 128) / 128;
      sumSq += normalized * normalized;
    }
    const rms = Math.sqrt(sumSq / data.length);
    this.callbacks.onLevel?.(rms);

    const now = performance.now();
    const threshold = 0.032;

    if (!this.isPausedForProcessing) {
      if (rms > threshold) {
        this.lastVoiceAt = now;
        if (!this.speaking) {
          this.speaking = true;
          this.speechStartAt = now;
          this.startClip();
          this.callbacks.onSpeechStart();
        }
      } else if (this.speaking) {
        const silenceMs = now - this.lastVoiceAt;
        const durationMs = now - this.speechStartAt;
        if (silenceMs > 1250 && durationMs > 450) {
          this.speaking = false;
          this.finishClip().catch((err) => {
            this.callbacks.onError?.(err instanceof Error ? err.message : String(err));
          });
        } else if (durationMs > 28000) {
          // Safety cap per turn
          this.speaking = false;
          this.finishClip().catch(() => {});
        }
      }
    }

    this.rafId = requestAnimationFrame(this.loop);
  };
}
