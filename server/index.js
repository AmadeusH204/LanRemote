import http from 'http';
import crypto from 'crypto';
import express from 'express';
import { WebSocketServer } from 'ws';
import {
  RTCPeerConnection,
  MediaStreamTrack,
  RTCRtpCodecParameters,
  RtpPacket,
} from 'werift';
import {
  PORT,
  PUBLIC_DIR,
  QUALITY_PRESETS,
  generatePin,
  getLanAddresses,
  getPrimaryLanIp,
} from './config.js';
import { StreamManager } from './streamer.js';

const PIN = generatePin();
const VALID_TOKENS = new Set();

function makeStatelessToken(pin) {
  return crypto.createHmac('sha256', 'lan-remote-v1-key').update(String(pin)).digest('hex');
}

function isValidToken(token) {
  if (!token) return false;
  return VALID_TOKENS.has(token) || token === makeStatelessToken(PIN);
}

const app = express();
app.use(express.json());
app.use(express.static(PUBLIC_DIR, {
  etag: false,
  setHeaders: (res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  },
}));

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const bridgeWss = new WebSocketServer({ noServer: true });

const streamer = new StreamManager();
const peers = new Map(); // peerId -> { pc, videoTrack, audioTrack, ws, dc }
let bridgeSocket = null;
let cachedMonitors = [{ index: 0, width: 1920, height: 1080, left: 0, top: 0, primary: true, name: '主显示器' }];
let hostState = { privacyScreen: false, hostMuted: false };

function sendToBridge(msg) {
  if (bridgeSocket && bridgeSocket.readyState === 1) {
    try {
      bridgeSocket.send(JSON.stringify(msg));
      return true;
    } catch {}
  }
  return false;
}

function notifyBridgeClientCount() {
  sendToBridge({
    type: 'client_count',
    count: peers.size,
    streaming: streamer.active,
    encoder: streamer.lastEncoderLabel,
  });
}

// Forward RTP packets from FFmpeg / WASAPI audio directly into all active WebRTC peer tracks
streamer.on('videoRtp', (rawBuf, epoch) => {
  if (peers.size === 0) return;
  let parsedHeader = null;
  for (const peer of peers.values()) {
    if (peer.videoTrack && !peer.videoTrack.stopped) {
      try {
        if (!parsedHeader) {
          parsedHeader = RtpPacket.deSerialize(rawBuf).header;
        }
        if (
          (peer.lastVideoEpoch !== undefined && peer.lastVideoEpoch !== epoch) ||
          (peer.lastVideoSsrc !== undefined && peer.lastVideoSsrc !== parsedHeader.ssrc)
        ) {
          peer.videoTrack.onSourceChanged.execute({
            sequenceNumber: parsedHeader.sequenceNumber,
            timestamp: parsedHeader.timestamp,
          });
        }
        peer.lastVideoEpoch = epoch;
        peer.lastVideoSsrc = parsedHeader.ssrc;
        peer.videoTrack.writeRtp(Buffer.from(rawBuf));
      } catch {}
    }
  }
});

streamer.on('audioRtp', (rawBuf) => {
  if (peers.size === 0) return;
  let parsedHeader = null;
  for (const peer of peers.values()) {
    if (peer.audioTrack && !peer.audioTrack.stopped) {
      try {
        if (!parsedHeader) {
          parsedHeader = RtpPacket.deSerialize(rawBuf).header;
        }
        if (peer.lastAudioSsrc !== undefined && peer.lastAudioSsrc !== parsedHeader.ssrc) {
          peer.audioTrack.onSourceChanged.execute({
            sequenceNumber: parsedHeader.sequenceNumber,
            timestamp: parsedHeader.timestamp,
          });
        }
        peer.lastAudioSsrc = parsedHeader.ssrc;
        peer.audioTrack.writeRtp(Buffer.from(rawBuf));
      } catch {}
    }
  }
});

streamer.on('stateChange', ({ active }) => {
  sendToBridge({ type: 'audio_control', active });
  notifyBridgeClientCount();
});

// REST API
app.get('/api/info', (req, res) => {
  res.json({
    name: 'LanRemote',
    presets: Object.values(QUALITY_PRESETS),
    currentPreset: streamer.presetId,
    monitorIndex: streamer.monitorIndex,
    monitors: cachedMonitors,
    encoder: streamer.lastEncoderLabel,
    clients: peers.size,
  });
});

app.post('/api/auth', (req, res) => {
  const { pin } = req.body || {};
  if (String(pin || '').trim() !== PIN) {
    return res.status(401).json({ ok: false, error: 'PIN 码不正确' });
  }
  const token = makeStatelessToken(PIN);
  VALID_TOKENS.add(token);
  res.json({ ok: true, token });
});

app.post('/api/show-qr', (req, res) => {
  const remote = req.socket.remoteAddress || '';
  if (!remote.includes('127.0.0.1') && !remote.includes('::1')) {
    return res.status(403).json({ error: 'Local only' });
  }
  sendToBridge({ type: 'show_qr' });
  res.json({ ok: true });
});

app.get('/api/local-status', (req, res) => {
  const remote = req.socket.remoteAddress || '';
  if (!remote.includes('127.0.0.1') && !remote.includes('::1')) {
    return res.status(403).json({ error: 'Local only' });
  }
  const ip = getPrimaryLanIp();
  res.json({
    ip,
    port: PORT,
    pin: PIN,
    url: `http://${ip}:${PORT}/?pin=${PIN}`,
    addresses: getLanAddresses(),
    clients: peers.size,
    streaming: streamer.active,
    encoder: streamer.lastEncoderLabel,
    videoPackets: streamer.videoPacketCount,
    audioPackets: streamer.audioPacketCount,
  });
});

// Upgrade routing
server.on('upgrade', (request, socket, head) => {
  const urlObj = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  if (urlObj.pathname === '/ws') {
    const token = urlObj.searchParams.get('token');
    const pin = urlObj.searchParams.get('pin');
    const authorized = isValidToken(token) || (pin && pin === PIN);
    if (!authorized) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  } else if (urlObj.pathname === '/bridge') {
    const remote = request.socket.remoteAddress || '';
    if (!remote.includes('127.0.0.1') && !remote.includes('::1')) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    bridgeWss.handleUpgrade(request, socket, head, (ws) => {
      bridgeWss.emit('connection', ws, request);
    });
  } else {
    socket.destroy();
  }
});

// Local Python native bridge WebSocket
bridgeWss.on('connection', (ws) => {
  console.log('[Bridge] Windows native helper connected');
  bridgeSocket = ws;
  sendToBridge({ type: 'get_monitors' });
  sendToBridge({ type: 'audio_control', active: streamer.active });
  notifyBridgeClientCount();

  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (msg.type === 'monitors' && Array.isArray(msg.monitors) && msg.monitors.length > 0) {
      cachedMonitors = msg.monitors;
      broadcastToClients({ type: 'monitors', monitors: cachedMonitors });
    } else if (msg.type === 'host_state') {
      hostState = {
        privacyScreen: Boolean(msg.privacyScreen),
        hostMuted: Boolean(msg.hostMuted),
      };
      broadcastToClients({ type: 'host_state', ...hostState, error: msg.error || '' });
    } else if (msg.type === 'clipboard_value') {
      const target = peers.get(msg.peerId);
      if (target && target.ws.readyState === 1) {
        target.ws.send(JSON.stringify({ type: 'clipboard_value', text: msg.text || '' }));
      }
    }
  });

  ws.on('close', () => {
    if (bridgeSocket === ws) {
      bridgeSocket = null;
      console.log('[Bridge] Windows native helper disconnected');
    }
  });
});

function broadcastToClients(payload) {
  const str = JSON.stringify(payload);
  for (const peer of peers.values()) {
    if (peer.ws.readyState === 1) {
      try { peer.ws.send(str); } catch {}
    }
  }
}

function handleControlMessage(peerId, msg) {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'mouse_move':
    case 'mouse_abs':
    case 'mouse_btn':
    case 'mouse_wheel':
    case 'key':
    case 'text':
    case 'shortcut':
    case 'wake_screen':
    case 'release_all':
    case 'clipboard_set':
    case 'set_privacy_screen':
    case 'set_host_mute':
    case 'power_action':
      sendToBridge({ ...msg, monitorIndex: streamer.monitorIndex });
      break;
    case 'clipboard_get':
      sendToBridge({ type: 'clipboard_get', peerId });
      break;
    case 'set_quality': {
      sendToBridge({ type: 'release_all' });
      const updated = streamer.setConfig({
        presetId: msg.presetId,
        monitorIndex: msg.monitorIndex,
      });
      broadcastToClients({ type: 'stream_config', ...updated });
      break;
    }
    default:
      break;
  }
}

// Client WebSocket (Signaling + Control Fallback)
wss.on('connection', async (ws) => {
  const peerId = crypto.randomUUID();
  console.log(`[Client] Connected: ${peerId}`);

  const pc = new RTCPeerConnection({
    iceServers: [],
    iceUseIpv4: true,
    iceUseIpv6: false,
    codecs: {
      video: [
        new RTCRtpCodecParameters({
          mimeType: 'video/H264',
          clockRate: 90000,
          payloadType: 96,
          parameters: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
          rtcpFeedback: [
            { type: 'nack' },
            { type: 'nack', parameter: 'pli' },
            { type: 'ccm', parameter: 'fir' },
          ],
        }),
      ],
      audio: [
        new RTCRtpCodecParameters({
          mimeType: 'audio/opus',
          clockRate: 48000,
          channels: 2,
          payloadType: 111,
        }),
      ],
    },
  });

  const videoTrack = new MediaStreamTrack({ kind: 'video' });
  const audioTrack = new MediaStreamTrack({ kind: 'audio' });
  pc.addTransceiver(videoTrack, { direction: 'sendonly' });
  pc.addTransceiver(audioTrack, { direction: 'sendonly' });

  const dc = pc.createDataChannel('control', { ordered: true });
  const peer = { pc, videoTrack, audioTrack, ws, dc };
  peers.set(peerId, peer);

  dc.onMessage.subscribe((raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      handleControlMessage(peerId, msg);
    } catch {}
  });

  // Start capturing immediately when first client connects
  if (peers.size === 1) {
    streamer.start();
  }
  notifyBridgeClientCount();

  // Wake screen gently on new connection
  sendToBridge({ type: 'wake_screen' });

  // Send initial metadata
  ws.send(
    JSON.stringify({
      type: 'welcome',
      peerId,
      presets: Object.values(QUALITY_PRESETS),
      presetId: streamer.presetId,
      monitorIndex: streamer.monitorIndex,
      monitors: cachedMonitors,
      encoder: streamer.lastEncoderLabel,
      hostState,
    })
  );

  pc.onIceCandidate.subscribe((candidate) => {
    if (candidate && ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'ice', candidate }));
    }
  });

  pc.iceConnectionStateChange.subscribe((state) => {
    console.log(`[WebRTC] ${peerId.slice(0, 8)} ICE state: ${state} (videoPkts=${streamer.videoPacketCount})`);
  });

  pc.connectionStateChange.subscribe((state) => {
    console.log(`[WebRTC] ${peerId.slice(0, 8)} conn state: ${state}`);
    if (state === 'failed' || state === 'closed') {
      cleanupPeer(peerId);
    }
  });

  // Server creates Offer so transceivers & H.264/Opus codecs bind cleanly
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'offer', sdp: pc.localDescription }));
    }
  } catch (err) {
    console.error('[WebRTC] CreateOffer error:', err.message);
  }

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'answer') {
      try {
        await pc.setRemoteDescription(msg.sdp);
        console.log(`[WebRTC] ${peerId.slice(0, 8)} setRemoteDescription(answer) OK`);
      } catch (err) {
        console.error('[WebRTC] SetAnswer error:', err.message);
      }
    } else if (msg.type === 'ice' && msg.candidate) {
      try {
        await pc.addIceCandidate(msg.candidate);
      } catch {}
    } else if (msg.type === 'client_stats') {
      peer.statsCount = (peer.statsCount || 0) + 1;
      const resStr = `${msg.width}x${msg.height}`;
      if (peer.statsCount <= 3 || peer.statsCount % 15 === 0 || peer.lastRes !== resStr) {
        peer.lastRes = resStr;
        console.log(`[ClientStats] ${peerId.slice(0, 8)} ice=${msg.ice} rxKB=${msg.rxKB} lost=${msg.lost} nack=${msg.nack} frames=${msg.framesRecv}/${msg.framesDec} video=${resStr}`);
      }
    } else if (msg.type === 'ping') {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({
          type: 'pong',
          ts: msg.ts,
          videoPackets: streamer.videoPacketCount,
          encoder: streamer.lastEncoderLabel,
        }));
      }
    } else {
      handleControlMessage(peerId, msg);
    }
  });

  ws.on('close', () => cleanupPeer(peerId));
  ws.on('error', () => cleanupPeer(peerId));
});

function cleanupPeer(peerId) {
  const peer = peers.get(peerId);
  if (!peer) return;
  peers.delete(peerId);
  console.log(`[Client] Disconnected: ${peerId} (remaining=${peers.size})`);
  try { peer.videoTrack?.stop(); } catch {}
  try { peer.audioTrack?.stop(); } catch {}
  try { peer.pc?.close(); } catch {}
  if (peers.size === 0) {
    streamer.stop();
  } else {
    notifyBridgeClientCount();
  }
}

server.listen(PORT, '0.0.0.0', () => {
  const ip = getPrimaryLanIp();
  console.log('===============================================');
  console.log(`  LanRemote Server Ready`);
  console.log(`  URL : http://${ip}:${PORT}/?pin=${PIN}`);
  console.log(`  PIN : ${PIN}`);
  console.log('===============================================');
});

function shutdown() {
  console.log('[Server] Shutting down...');
  for (const peerId of [...peers.keys()]) {
    cleanupPeer(peerId);
  }
  streamer.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
