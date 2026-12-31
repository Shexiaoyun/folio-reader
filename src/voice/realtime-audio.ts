/**
 * Stage 3: PCM16 (24kHz mono) capture & playback helpers for OpenAI Realtime API.
 */

function floatToPcm16Base64(input: Float32Array, inputSampleRate: number): string {
  const targetRate = 24000;
  let samples: Float32Array;
  if (inputSampleRate === targetRate) {
    samples = input;
  } else {
    const ratio = inputSampleRate / targetRate;
    const newLen = Math.floor(input.length / ratio);
    samples = new Float32Array(newLen);
    for (let i = 0; i < newLen; i++) {
      samples[i] = input[Math.floor(i * ratio)];
    }
  }

  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function pcm16Base64ToFloat32(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const count = Math.floor(len / 2);
  const out = new Float32Array(new ArrayBuffer(count * 4));
  for (let i = 0; i < count; i++) {
    out[i] = view.getInt16(i * 2, true) / 0x8000;
  }
  return out;
}

export class RealtimeAudioBridge {
  private micStream: MediaStream | null = null;
  private captureCtx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private playCtx: AudioContext | null = null;
  private nextPlayTime = 0;
  private activeSources: AudioBufferSourceNode[] = [];

  async startCapture(onPcmChunk: (base64: string) => void): Promise<void> {
    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.captureCtx = new AudioContext();
    const source = this.captureCtx.createMediaStreamSource(this.micStream);
    this.processor = this.captureCtx.createScriptProcessor(4096, 1, 1);
    const sampleRate = this.captureCtx.sampleRate;

    this.processor.onaudioprocess = (ev) => {
      const channel = ev.inputBuffer.getChannelData(0);
      const b64 = floatToPcm16Base64(channel, sampleRate);
      onPcmChunk(b64);
    };

    source.connect(this.processor);
    this.processor.connect(this.captureCtx.destination);
    this.playCtx = new AudioContext({ sampleRate: 24000 });
    this.nextPlayTime = this.playCtx.currentTime;
  }

  playPcmDelta(base64: string): void {
    if (!this.playCtx) {
      this.playCtx = new AudioContext({ sampleRate: 24000 });
      this.nextPlayTime = this.playCtx.currentTime;
    }
    const floats = pcm16Base64ToFloat32(base64);
    if (floats.length === 0) return;

    const buffer = this.playCtx.createBuffer(1, floats.length, 24000);
    buffer.copyToChannel(floats, 0);

    const src = this.playCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.playCtx.destination);
    const startAt = Math.max(this.playCtx.currentTime, this.nextPlayTime);
    src.start(startAt);
    this.nextPlayTime = startAt + buffer.duration;
    this.activeSources.push(src);
    src.onended = () => {
      this.activeSources = this.activeSources.filter((s) => s !== src);
    };
  }

  interruptPlayback(): void {
    for (const s of this.activeSources) {
      try {
        s.stop();
      } catch {
        // ignore
      }
    }
    this.activeSources = [];
    if (this.playCtx) {
      this.nextPlayTime = this.playCtx.currentTime;
    }
  }

  stop(): void {
    this.interruptPlayback();
    try {
      this.processor?.disconnect();
    } catch {
      // ignore
    }
    this.processor = null;
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micStream = null;
    this.captureCtx?.close().catch(() => {});
    this.captureCtx = null;
    this.playCtx?.close().catch(() => {});
    this.playCtx = null;
  }
}
