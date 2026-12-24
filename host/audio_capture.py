import subprocess
import threading
import time

try:
    import pyaudiowpatch as pyaudio
except ImportError:
    pyaudio = None


class WasapiAudioStreamer:
    """Non-blocking WASAPI loopback -> Opus RTP streamer.
    Never deadlocks on silent endpoints and guarantees at most one FFmpeg encoder process at all times."""

    def __init__(self, ffmpeg_bin: str, rtp_port: int = 5006):
        self.ffmpeg_bin = ffmpeg_bin
        self.rtp_port = rtp_port
        self._lifecycle_lock = threading.Lock()
        self._stop_event = threading.Event()
        self._reopen_event = threading.Event()
        self._thread = None

    def start(self):
        with self._lifecycle_lock:
            if self._thread and self._thread.is_alive():
                return
            if pyaudio is None:
                print('[Audio] PyAudioWPatch not installed; skipping audio capture.')
                return
            self._stop_event.clear()
            self._reopen_event.clear()
            self._thread = threading.Thread(target=self._worker, name='WasapiAudio', daemon=True)
            self._thread.start()

    def switch_device(self):
        """Triggers a fast (<150ms) loopback device re-bind without spawning duplicate threads."""
        with self._lifecycle_lock:
            if self._thread and self._thread.is_alive() and not self._stop_event.is_set():
                self._reopen_event.set()

    def stop(self):
        with self._lifecycle_lock:
            self._stop_event.set()
            self._reopen_event.set()
            t = self._thread
            self._thread = None
        if t and t.is_alive() and threading.current_thread() is not t:
            t.join(timeout=1.5)

    def _worker(self):
        while not self._stop_event.is_set():
            self._reopen_event.clear()
            p = None
            stream = None
            proc = None
            try:
                p = pyaudio.PyAudio()
                loopback = p.get_default_wasapi_loopback()
                sample_rate = int(loopback['defaultSampleRate'])
                # Open with native channel count so 7.1 headsets (e.g. 8ch MCHOSE X9) work without -9998 error
                channels = max(1, int(loopback['maxInputChannels']))
                chunk_frames = max(256, int(sample_rate * 0.02))  # 20ms frame
                bytes_per_frame = channels * 2  # paInt16
                silence_chunk = b'\x00' * (chunk_frames * bytes_per_frame)

                cmd = [
                    self.ffmpeg_bin,
                    '-hide_banner',
                    '-loglevel', 'error',
                    '-f', 's16le',
                    '-ar', str(sample_rate),
                    '-ac', str(channels),
                    '-i', 'pipe:0',
                    '-c:a', 'libopus',
                    '-application', 'lowdelay',
                    '-frame_duration', '20',
                    '-ar', '48000',
                    '-ac', '2',
                    '-b:a', '128k',
                    '-f', 'rtp',
                    '-payload_type', '111',
                    f'rtp://127.0.0.1:{self.rtp_port}',
                ]
                creationflags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
                proc = subprocess.Popen(
                    cmd,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=creationflags,
                )

                # Use PyAudio callback mode so silent WASAPI endpoints NEVER block thread shutdown or device switch!
                audio_buf = []
                buf_lock = threading.Lock()

                def _on_audio(in_data, frame_count, time_info, status_flags):
                    if in_data:
                        with buf_lock:
                            if len(audio_buf) < 25:  # cap at ~500ms to prevent latency buildup
                                audio_buf.append(in_data)
                    return (None, pyaudio.paContinue)

                stream = p.open(
                    format=pyaudio.paInt16,
                    channels=channels,
                    rate=sample_rate,
                    frames_per_buffer=chunk_frames,
                    input=True,
                    input_device_index=loopback['index'],
                    stream_callback=_on_audio,
                )
                stream.start_stream()

                print(f"[Audio] Streaming WASAPI loopback: {loopback['name']} ({sample_rate}Hz, {channels}ch)")

                last_data_time = time.monotonic()
                while not self._stop_event.is_set() and not self._reopen_event.is_set():
                    if proc.poll() is not None:
                        break
                    chunks = None
                    with buf_lock:
                        if audio_buf:
                            chunks = audio_buf[:]
                            audio_buf.clear()
                    if chunks:
                        last_data_time = time.monotonic()
                        for c in chunks:
                            proc.stdin.write(c)
                        proc.stdin.flush()
                    else:
                        # Feed gentle keepalive silence every 20ms when PC is completely silent
                        now = time.monotonic()
                        if now - last_data_time >= 0.02:
                            last_data_time = now
                            proc.stdin.write(silence_chunk)
                            proc.stdin.flush()
                        time.sleep(0.008)

                if self._reopen_event.is_set() and not self._stop_event.is_set():
                    # Brief settle delay so Windows finishes switching default endpoint
                    time.sleep(0.12)
            except Exception as exc:
                if not self._stop_event.is_set():
                    print(f'[Audio] Loopback error: {exc}')
                    time.sleep(1.0)
            finally:
                if stream:
                    try:
                        stream.stop_stream()
                        stream.close()
                    except Exception:
                        pass
                if p:
                    try:
                        p.terminate()
                    except Exception:
                        pass
                if proc:
                    try:
                        if proc.stdin:
                            proc.stdin.close()
                    except Exception:
                        pass
                    try:
                        proc.terminate()
                        proc.wait(timeout=0.8)
                    except Exception:
                        try:
                            proc.kill()
                        except Exception:
                            pass
