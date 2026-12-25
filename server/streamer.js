import dgram from 'dgram';
import fs from 'fs';
import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import { LOCAL_FFMPEG, VIDEO_RTP_PORT, AUDIO_RTP_PORT, QUALITY_PRESETS } from './config.js';

export class StreamManager extends EventEmitter {
  constructor() {
    super();
    this.videoProc = null;
    this.videoSocket = null;
    this.audioSocket = null;
    this.active = false;
    this.presetId = 'balanced';
    this.monitorIndex = 0;
    this.pipelineIndex = 0;
    this.restartTimer = null;
    this.videoPacketCount = 0;
    this.audioPacketCount = 0;
    this.streamEpoch = 0;
    this._pacingQueue = [];
    this._pacingTimer = null;
    this._burstSent = 0;
    this.lastEncoderLabel = '';
    this.ffmpegBin = fs.existsSync(LOCAL_FFMPEG) ? LOCAL_FFMPEG : 'ffmpeg';

    this._initUdpReceivers();
  }

  _initUdpReceivers() {
    this.videoSocket = dgram.createSocket('udp4');
    this.videoSocket.on('message', (msg) => {
      this.videoPacketCount++;
      this._enqueueVideoRtp(Buffer.from(msg), this.streamEpoch);
    });
    this.videoSocket.on('error', (err) => {
      console.error('[Streamer] Video UDP error:', err.message);
    });
    this.videoSocket.bind(VIDEO_RTP_PORT, '127.0.0.1');

    this.audioSocket = dgram.createSocket('udp4');
    this.audioSocket.on('message', (msg) => {
      this.audioPacketCount++;
      this.emit('audioRtp', msg);
    });
    this.audioSocket.on('error', (err) => {
      console.error('[Streamer] Audio UDP error:', err.message);
    });
    this.audioSocket.bind(AUDIO_RTP_PORT, '127.0.0.1');
  }

  _enqueueVideoRtp(buf, epoch) {
    // Allow up to 8 packets immediately (0ms latency for normal P-frames),
    // and pace larger IDR keyframe bursts at 8 pkts/ms to prevent Wi-Fi drops.
    if (this._pacingQueue.length === 0 && this._burstSent < 8) {
      this._burstSent++;
      this.emit('videoRtp', buf, epoch);
      if (!this._pacingTimer) {
        this._pacingTimer = setInterval(() => this._drainPacingQueue(), 1);
      }
      return;
    }
    this._pacingQueue.push({ buf, epoch });
    if (this._pacingQueue.length > 250) {
      this._pacingQueue.splice(0, this._pacingQueue.length - 120);
    }
    if (!this._pacingTimer) {
      this._pacingTimer = setInterval(() => this._drainPacingQueue(), 1);
    }
  }

  _drainPacingQueue() {
    this._burstSent = 0;
    const batch = 8;
    for (let i = 0; i < batch && this._pacingQueue.length > 0; i++) {
      const item = this._pacingQueue.shift();
      this._burstSent++;
      this.emit('videoRtp', item.buf, item.epoch);
    }
    if (this._pacingQueue.length === 0 && this._pacingTimer) {
      clearInterval(this._pacingTimer);
      this._pacingTimer = null;
      this._burstSent = 0;
    }
  }

  getPreset() {
    return QUALITY_PRESETS[this.presetId] || QUALITY_PRESETS.balanced;
  }

  setConfig({ presetId, monitorIndex }) {
    let changed = false;
    if (presetId && QUALITY_PRESETS[presetId] && presetId !== this.presetId) {
      this.presetId = presetId;
      changed = true;
    }
    if (typeof monitorIndex === 'number' && monitorIndex >= 0 && monitorIndex !== this.monitorIndex) {
      this.monitorIndex = monitorIndex;
      changed = true;
    }
    if (changed && this.active) {
      this.pipelineIndex = 0;
      this._restartVideo();
    }
    return {
      presetId: this.presetId,
      monitorIndex: this.monitorIndex,
      encoder: this.lastEncoderLabel,
    };
  }

  start() {
    if (this.active) return;
    this.active = true;
    this.pipelineIndex = 0;
    this._spawnVideo();
    this.emit('stateChange', { active: true });
  }

  stop() {
    this.active = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this._killVideo();
    this.emit('stateChange', { active: false });
  }

  _restartVideo() {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this._killVideo();
    if (this.active) {
      this._spawnVideo();
    }
  }

  _killVideo() {
    if (this.videoProc) {
      const p = this.videoProc;
      this.videoProc = null;
      try {
        p.removeAllListeners('exit');
        p.kill('SIGTERM');
        setTimeout(() => {
          if (!p.killed) {
            try { p.kill('SIGKILL'); } catch {}
          }
        }, 1200);
      } catch {}
    }
  }

  _buildPipelines() {
    const preset = this.getPreset();
    const scaleFilter =
      preset.maxWidth > 0
        ? `,scale='min(${preset.maxWidth},iw)':'min(${preset.maxHeight},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:in_range=pc:out_range=tv:out_color_matrix=bt709`
        : `,scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=pc:out_range=tv:out_color_matrix=bt709`;

    const colorTags = [
      '-color_range', 'tv',
      '-colorspace', 'bt709',
      '-color_primaries', 'bt709',
      '-color_trc', 'bt709',
    ];

    const rtpTarget = `rtp://127.0.0.1:${VIDEO_RTP_PORT}?pkt_size=1000`;

    const nvencArgs = [
      '-c:v', 'h264_nvenc',
      '-preset', 'p1',
      '-tune', 'ull',
      '-zerolatency', '1',
      '-bf', '0',
      '-profile:v', 'baseline',
      ...colorTags,
      '-rc', 'cbr',
      '-b:v', preset.bitrate,
      '-maxrate', preset.maxrate,
      '-bufsize', preset.bufsize,
      '-g', String(preset.fps),
      '-forced-idr', '1',
      '-bsf:v', 'dump_extra=freq=keyframe',
      '-f', 'rtp',
      '-payload_type', '96',
      rtpTarget,
    ];

    const x264Args = [
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-tune', 'zerolatency',
      '-profile:v', 'baseline',
      '-bf', '0',
      ...colorTags,
      '-b:v', preset.bitrate,
      '-maxrate', preset.maxrate,
      '-bufsize', preset.bufsize,
      '-g', String(preset.fps),
      '-bsf:v', 'dump_extra=freq=keyframe',
      '-f', 'rtp',
      '-payload_type', '96',
      rtpTarget,
    ];

    return [
      {
        label: 'DXGI + NVENC',
        args: [
          '-hide_banner',
          '-loglevel', 'warning',
          '-filter_complex',
          `ddagrab=output_idx=${this.monitorIndex}:framerate=${preset.fps}:draw_mouse=1,hwdownload,format=bgra${scaleFilter},format=yuv420p`,
          ...nvencArgs,
        ],
      },
      {
        label: 'GDI + NVENC',
        args: [
          '-hide_banner',
          '-loglevel', 'warning',
          '-f', 'gdigrab',
          '-framerate', String(preset.fps),
          '-draw_mouse', '1',
          '-i', 'desktop',
          '-vf', `format=bgra${scaleFilter},format=yuv420p`,
          ...nvencArgs,
        ],
      },
      {
        label: 'GDI + x264 (CPU)',
        args: [
          '-hide_banner',
          '-loglevel', 'warning',
          '-f', 'gdigrab',
          '-framerate', String(preset.fps),
          '-draw_mouse', '1',
          '-i', 'desktop',
          '-vf', `format=bgra${scaleFilter},format=yuv420p`,
          ...x264Args,
        ],
      },
    ];
  }

  _spawnVideo() {
    if (!this.active) return;
    this.streamEpoch++;
    this._pacingQueue = [];
    const pipelines = this._buildPipelines();
    const pipeline = pipelines[this.pipelineIndex % pipelines.length];
    this.lastEncoderLabel = pipeline.label;
    const startTime = Date.now();

    console.log(`[Streamer] Starting FFmpeg (${pipeline.label}, preset=${this.presetId}, monitor=${this.monitorIndex})`);
    const proc = spawn(this.ffmpegBin, pipeline.args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    this.videoProc = proc;

    let stderrBuf = '';
    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderrBuf += text;
      if (stderrBuf.length > 2000) stderrBuf = stderrBuf.slice(-2000);
    });

    proc.on('error', (err) => {
      console.error(`[Streamer] Failed to spawn ffmpeg (${pipeline.label}):`, err.message);
    });

    proc.on('exit', (code, signal) => {
      if (this.videoProc !== proc) return;
      this.videoProc = null;
      const elapsed = Date.now() - startTime;
      console.warn(`[Streamer] FFmpeg (${pipeline.label}) exited (code=${code}, signal=${signal}, ran=${elapsed}ms)`);
      if (stderrBuf.trim()) {
        console.warn('[Streamer] FFmpeg stderr:', stderrBuf.trim().split('\n').slice(-4).join(' | '));
      }

      if (!this.active) return;

      // If it failed quickly (< 4s), fall back to next pipeline (e.g. DXGI -> GDI -> x264)
      if (elapsed < 4000) {
        this.pipelineIndex = (this.pipelineIndex + 1) % pipelines.length;
      }

      this.restartTimer = setTimeout(() => {
        this._spawnVideo();
      }, 1000);
    });
  }

  close() {
    this.stop();
    try { this.videoSocket?.close(); } catch {}
    try { this.audioSocket?.close(); } catch {}
  }
}
