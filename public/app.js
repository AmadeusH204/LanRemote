(() => {
  const $ = (id) => document.getElementById(id);

  const state = {
    token: null,
    ws: null,
    pc: null,
    dc: null,
    manualDisconnect: false,
    reconnectTimer: null,
    controlMode: localStorage.getItem('lr_mode_v2') || 'direct', // 'direct' | 'touchpad'
    viewOnly: false,
    sensitivity: parseFloat(localStorage.getItem('lr_sens') || '1.5'),
    audioEnabled: false,
    privacyScreen: false,
    hostMuted: false,
    mutePending: false,
    privacyPending: false,
    showStats: true,
    rttMs: null,
    pingTimer: null,
    presets: [],
    monitors: [],
    presetId: 'balanced',
    monitorIndex: 0,
    encoder: '',
    zoomScale: 1,
    zoomX: 0,
    zoomY: 0,
  };

  // Elements
  const loginScreen = $('loginScreen');
  const remoteScreen = $('remoteScreen');
  const loginForm = $('loginForm');
  const pinInput = $('pinInput');
  const loginError = $('loginError');
  const remoteVideo = $('remoteVideo');
  const remoteAudio = $('remoteAudio');
  const touchLayer = $('touchLayer');
  const touchRipple = $('touchRipple');
  const statusBanner = $('statusBanner');
  const unmuteBanner = $('unmuteBanner');
  const statsChip = $('statsChip');
  const statsText = $('statsText');
  const zoomResetChip = $('zoomResetChip');
  const zoomText = $('zoomText');
  const viewOnlyBadge = $('viewOnlyBadge');

  const hudDock = $('hudDock');
  const hudToggle = $('hudToggle');
  const hudMenu = $('hudMenu');
  const btnMode = $('btnMode');
  const modeLabel = $('modeLabel');
  const btnViewOnly = $('btnViewOnly');
  const btnPrivacy = $('btnPrivacy');
  const btnHostMute = $('btnHostMute');
  const btnKeyboard = $('btnKeyboard');
  const btnRightClick = $('btnRightClick');
  const btnClipboard = $('btnClipboard');
  const btnAudio = $('btnAudio');
  const audioIcon = $('audioIcon');
  const btnPower = $('btnPower');
  const btnSettings = $('btnSettings');
  const btnFullscreen = $('btnFullscreen');
  const btnDisconnect = $('btnDisconnect');

  const keyboardDrawer = $('keyboardDrawer');
  const imeInput = $('imeInput');
  const clipboardModal = $('clipboardModal');
  const clipboardText = $('clipboardText');
  const clipStatus = $('clipStatus');
  const powerModal = $('powerModal');
  const settingsModal = $('settingsModal');
  const qualitySelect = $('qualitySelect');
  const monitorSelect = $('monitorSelect');
  const sensitivityRange = $('sensitivityRange');
  const sensitivityVal = $('sensitivityVal');
  const showStatsToggle = $('showStatsToggle');
  const encoderInfo = $('encoderInfo');

  // --- Utilities ---
  function showScreen(name) {
    loginScreen.classList.toggle('active', name === 'login');
    remoteScreen.classList.toggle('active', name === 'remote');
  }

  let bannerTimer = null;
  function showBanner(text, autoHideMs = 0) {
    clearTimeout(bannerTimer);
    if (!text) {
      statusBanner.classList.add('hidden');
      return;
    }
    statusBanner.textContent = text;
    statusBanner.classList.remove('hidden');
    if (autoHideMs > 0) {
      bannerTimer = setTimeout(() => statusBanner.classList.add('hidden'), autoHideMs);
    }
  }

  function triggerRipple(x, y) {
    touchRipple.style.left = `${x}px`;
    touchRipple.style.top = `${y}px`;
    touchRipple.classList.add('show');
    clearTimeout(triggerRipple._t);
    triggerRipple._t = setTimeout(() => touchRipple.classList.remove('show'), 220);
  }

  function sendControl(msg) {
    const payload = JSON.stringify(msg);
    if (state.dc && state.dc.readyState === 'open') {
      try {
        state.dc.send(payload);
        return;
      } catch {}
    }
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      try {
        state.ws.send(payload);
      } catch {}
    }
  }

  function applyZoomTransform() {
    if (state.zoomScale <= 1.01) {
      state.zoomScale = 1;
      state.zoomX = 0;
      state.zoomY = 0;
      remoteVideo.style.transform = '';
      zoomResetChip.classList.add('hidden');
    } else {
      const maxPanX = (window.innerWidth * (state.zoomScale - 1)) / 2;
      const maxPanY = (window.innerHeight * (state.zoomScale - 1)) / 2;
      state.zoomX = Math.max(-maxPanX, Math.min(maxPanX, state.zoomX));
      state.zoomY = Math.max(-maxPanY, Math.min(maxPanY, state.zoomY));
      remoteVideo.style.transform = `translate(${state.zoomX}px, ${state.zoomY}px) scale(${state.zoomScale})`;
      zoomText.textContent = `${state.zoomScale.toFixed(1)}x`;
      zoomResetChip.classList.remove('hidden');
    }
  }

  zoomResetChip.addEventListener('click', () => {
    state.zoomScale = 1;
    state.zoomX = 0;
    state.zoomY = 0;
    applyZoomTransform();
  });

  function updateModeUI() {
    modeLabel.textContent = state.controlMode === 'direct' ? '直触' : '触控板';
    btnMode.classList.toggle('active', state.controlMode === 'direct' && !state.viewOnly);
    btnViewOnly.classList.toggle('active', state.viewOnly);
    viewOnlyBadge.classList.toggle('hidden', !state.viewOnly);
  }

  function setViewOnly(enabled) {
    state.viewOnly = Boolean(enabled);
    if (state.viewOnly) {
      resetGestureAndRelease();
      sendControl({ type: 'release_all' });
    }
    updateModeUI();
  }

  function updateHostStateUI() {
    btnPrivacy.classList.toggle('active', state.privacyScreen);
    btnPrivacy.classList.toggle('pending', state.privacyPending);
    btnHostMute.classList.toggle('active', state.hostMuted);
    btnHostMute.classList.toggle('pending', state.mutePending);
  }

  function updateAudioUI() {
    remoteVideo.muted = true;
    remoteAudio.muted = !state.audioEnabled;
    audioIcon.textContent = state.audioEnabled ? '🔊' : '🔇';
    btnAudio.classList.toggle('active', state.audioEnabled);
    if (state.audioEnabled) {
      unmuteBanner.classList.add('hidden');
      remoteAudio.play().catch(() => {});
    }
  }

  function populateSelects() {
    qualitySelect.innerHTML = '';
    for (const p of state.presets) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.label;
      if (p.id === state.presetId) opt.selected = true;
      qualitySelect.appendChild(opt);
    }

    monitorSelect.innerHTML = '';
    for (const m of state.monitors) {
      const opt = document.createElement('option');
      opt.value = String(m.index);
      opt.textContent = `${m.name} (${m.width}x${m.height})`;
      if (m.index === state.monitorIndex) opt.selected = true;
      monitorSelect.appendChild(opt);
    }

    encoderInfo.textContent = state.encoder ? `当前编码通道：${state.encoder}` : '';
  }

  // --- Authentication & Connection ---
  async function authenticate(pin) {
    loginError.textContent = '';
    const resp = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      throw new Error(data.error || '认证失败');
    }
    localStorage.setItem('lr_pin', pin);
    state.token = data.token;
  }

  function scheduleAutoReconnect() {
    if (state.manualDisconnect || state.reconnectTimer) return;
    state.reconnectTimer = setTimeout(async () => {
      state.reconnectTimer = null;
      if (state.manualDisconnect || !remoteScreen.classList.contains('active')) return;
      try {
        if (!state.token) {
          const savedPin = localStorage.getItem('lr_pin');
          if (savedPin) await authenticate(savedPin);
        }
        await startSession();
      } catch {
        scheduleAutoReconnect();
      }
    }, 2200);
  }

  async function startSession() {
    state.manualDisconnect = false;
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    cleanupConnection();
    showScreen('remote');
    showBanner('正在连接电脑...');

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws?token=${encodeURIComponent(state.token)}`);
    state.ws = ws;

    ws.onopen = () => {
      initPeerConnection();
      state.pingTimer = setInterval(async () => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
          if (state.pc) {
            try {
              const stats = await state.pc.getStats();
              let rxBytes = 0, framesRecv = 0, framesDec = 0, lost = 0, nack = 0;
              stats.forEach((r) => {
                if (r.type === 'inbound-rtp' && r.kind === 'video') {
                  rxBytes = r.bytesReceived || 0;
                  framesRecv = r.framesReceived || 0;
                  framesDec = r.framesDecoded || 0;
                  lost = r.packetsLost || 0;
                  nack = r.nackCount || 0;
                }
              });
              const rxKB = Math.round(rxBytes / 1024);
              const ice = state.pc.iceConnectionState;
              ws.send(JSON.stringify({
                type: 'client_stats',
                ice,
                rxKB,
                lost,
                nack,
                framesRecv,
                framesDec,
                width: remoteVideo.videoWidth || 0,
                height: remoteVideo.videoHeight || 0,
                paused: remoteVideo.paused,
                readyState: remoteVideo.readyState,
              }));
              if (state.showStats) {
                statsChip.classList.remove('hidden');
                const info = remoteVideo.videoWidth
                  ? `${remoteVideo.videoWidth}x${remoteVideo.videoHeight}`
                  : `ICE:${ice}`;
                statsText.textContent = `${state.rttMs ?? '--'}ms · ${info}`;
              }
            } catch {}
          }
        }
      }, 2000);
    };

    ws.onmessage = async (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }

      if (msg.type === 'welcome') {
        state.presets = msg.presets || [];
        state.monitors = msg.monitors || [];
        state.presetId = msg.presetId || 'balanced';
        state.monitorIndex = msg.monitorIndex || 0;
        state.encoder = msg.encoder || '';
        if (msg.hostState) {
          state.privacyScreen = Boolean(msg.hostState.privacyScreen);
          state.hostMuted = Boolean(msg.hostState.hostMuted);
          state.privacyPending = false;
          state.mutePending = false;
          updateHostStateUI();
        }
        populateSelects();
      } else if (msg.type === 'host_state') {
        state.privacyScreen = Boolean(msg.privacyScreen);
        state.hostMuted = Boolean(msg.hostMuted);
        state.privacyPending = false;
        state.mutePending = false;
        updateHostStateUI();
        if (msg.error) {
          showBanner(msg.error, 3000);
        }
      } else if (msg.type === 'monitors') {
        state.monitors = msg.monitors || [];
        populateSelects();
      } else if (msg.type === 'stream_config') {
        state.presetId = msg.presetId || state.presetId;
        state.monitorIndex = msg.monitorIndex ?? state.monitorIndex;
        state.encoder = msg.encoder || state.encoder;
        populateSelects();
      } else if (msg.type === 'clipboard_value') {
        clipboardText.value = msg.text || '';
        clipStatus.textContent = '已拉取电脑剪贴板内容';
      } else if (msg.type === 'offer' && state.pc) {
        await state.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        const answer = await state.pc.createAnswer();
        await state.pc.setLocalDescription(answer);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'answer', sdp: state.pc.localDescription }));
        }
      } else if (msg.type === 'ice' && state.pc && msg.candidate) {
        try {
          await state.pc.addIceCandidate(msg.candidate);
        } catch {}
      } else if (msg.type === 'pong') {
        state.rttMs = Math.max(1, Date.now() - msg.ts);
        if (state.showStats) {
          statsChip.classList.remove('hidden');
          const ice = state.pc ? state.pc.iceConnectionState : 'none';
          const res = remoteVideo.videoWidth ? `${remoteVideo.videoWidth}x${remoteVideo.videoHeight}` : `ICE:${ice}`;
          statsText.textContent = `${state.rttMs}ms · ${res}`;
        }
      }
    };

    ws.onclose = () => {
      if (!state.manualDisconnect && remoteScreen.classList.contains('active')) {
        showBanner('连接已断开，正在自动重连...');
        scheduleAutoReconnect();
      }
    };
  }

  function initPeerConnection() {
    const pc = new RTCPeerConnection({ iceServers: [] });
    state.pc = pc;

    pc.ontrack = (ev) => {
      if (ev.track.kind === 'video') {
        remoteVideo.muted = true;
        remoteVideo.srcObject = new MediaStream([ev.track]);
        remoteVideo.play().catch(() => {});
        showBanner('');
        if (!state.audioEnabled) {
          unmuteBanner.classList.remove('hidden');
        }
      } else if (ev.track.kind === 'audio') {
        remoteAudio.muted = !state.audioEnabled;
        remoteAudio.srcObject = new MediaStream([ev.track]);
        if (state.audioEnabled) {
          remoteAudio.play().catch(() => {});
        }
      }
    };

    pc.ondatachannel = (ev) => {
      state.dc = ev.channel;
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate && state.ws && state.ws.readyState === WebSocket.OPEN) {
        state.ws.send(JSON.stringify({ type: 'ice', candidate: ev.candidate }));
      }
    };

    pc.oniceconnectionstatechange = () => {
      const s = pc.iceConnectionState;
      if (s === 'connected' || s === 'completed') {
        showBanner('');
      } else if (s === 'failed') {
        showBanner('视频通道受阻：请检查同局域网或管理员运行 AllowFirewall.bat');
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        showBanner('');
      } else if (pc.connectionState === 'failed' && !state.manualDisconnect) {
        scheduleAutoReconnect();
      }
    };
  }

  function cleanupConnection() {
    clearInterval(state.pingTimer);
    state.pingTimer = null;
    if (state.dc) {
      try { state.dc.close(); } catch {}
      state.dc = null;
    }
    if (state.pc) {
      try { state.pc.close(); } catch {}
      state.pc = null;
    }
    if (state.ws) {
      const oldWs = state.ws;
      state.ws = null;
      oldWs.onclose = null;
      try { oldWs.close(); } catch {}
    }
    remoteVideo.srcObject = null;
    remoteAudio.srcObject = null;
  }

  // --- Coordinate Mapping for Direct Touch (works accurately even under CSS pinch-zoom!) ---
  function getNormalizedVideoPos(clientX, clientY) {
    const rect = remoteVideo.getBoundingClientRect();
    const vw = remoteVideo.videoWidth || 16;
    const vh = remoteVideo.videoHeight || 9;
    const videoRatio = vw / vh;
    const elemRatio = rect.width / rect.height;

    let renderW = rect.width;
    let renderH = rect.height;
    let offsetX = 0;
    let offsetY = 0;

    if (elemRatio > videoRatio) {
      renderW = rect.height * videoRatio;
      offsetX = (rect.width - renderW) / 2;
    } else {
      renderH = rect.width / videoRatio;
      offsetY = (rect.height - renderH) / 2;
    }

    const nx = (clientX - rect.left - offsetX) / renderW;
    const ny = (clientY - rect.top - offsetY) / renderH;
    return {
      x: Math.max(0, Math.min(1, nx)),
      y: Math.max(0, Math.min(1, ny)),
    };
  }

  // --- Touch Gesture Engine (Direct Touch + Touchpad + Pinch-Zoom + Double-Tap Snap) ---
  let activeTouches = new Map();
  let lastDirectTap = { time: 0, clientX: 0, clientY: 0, normX: 0, normY: 0 };
  let gesture = {
    mode: 'none', // 'single' | 'direct' | 'direct_drag' | 'drag' | 'two_finger' | 'pinch'
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    moved: false,
    startTime: 0,
    lastTapTime: 0,
    longPressTimer: null,
    longPressed: false,
    twoFingerStartTime: 0,
    twoFingerMoved: false,
    pinchStartDist: 0,
    pinchStartScale: 1,
    accumX: 0,
    accumY: 0,
  };

  function clearLongPress() {
    if (gesture.longPressTimer) {
      clearTimeout(gesture.longPressTimer);
      gesture.longPressTimer = null;
    }
  }

  function resetGestureAndRelease() {
    clearLongPress();
    if (gesture.mode === 'drag' || gesture.mode === 'direct_drag') {
      sendControl({ type: 'mouse_btn', button: 'left', action: 'up' });
    }
    activeTouches.clear();
    gesture.mode = 'none';
    gesture.moved = false;
    gesture.longPressed = false;
  }

  touchLayer.addEventListener('touchstart', (e) => {
    e.preventDefault();
    hudMenu.classList.add('hidden');
    if (remoteVideo.paused && remoteVideo.srcObject) {
      remoteVideo.play().catch(() => {});
    }
    if (state.audioEnabled && remoteAudio.paused && remoteAudio.srcObject) {
      remoteAudio.play().catch(() => {});
    }

    for (const t of e.changedTouches) {
      activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
    }

    if (activeTouches.size === 1) {
      const t = e.touches[0];
      const now = Date.now();
      gesture.startX = t.clientX;
      gesture.startY = t.clientY;
      gesture.lastX = t.clientX;
      gesture.lastY = t.clientY;
      gesture.moved = false;
      gesture.longPressed = false;
      gesture.startTime = now;
      gesture.accumX = 0;
      gesture.accumY = 0;

      if (state.viewOnly) {
        gesture.mode = 'view_pan';
        return;
      }

      if (state.controlMode === 'direct') {
        // Snap nearby rapid double-tap to exact same pixel so Windows reliably opens desktop icons/folders!
        let pos;
        if (now - lastDirectTap.time < 340 && Math.hypot(t.clientX - lastDirectTap.clientX, t.clientY - lastDirectTap.clientY) < 26) {
          pos = { x: lastDirectTap.normX, y: lastDirectTap.normY };
        } else {
          pos = getNormalizedVideoPos(t.clientX, t.clientY);
        }
        gesture.directTargetPos = pos;
        sendControl({ type: 'mouse_abs', x: pos.x, y: pos.y });
        gesture.mode = 'direct';
      } else {
        if (now - gesture.lastTapTime < 260) {
          gesture.mode = 'drag';
          sendControl({ type: 'mouse_btn', button: 'left', action: 'down' });
        } else {
          gesture.mode = 'single';
        }
      }

      clearLongPress();
      gesture.longPressTimer = setTimeout(() => {
        if (!gesture.moved && activeTouches.size === 1) {
          gesture.longPressed = true;
          if (state.viewOnly) {
        gesture.mode = 'none';
        return;
      }
      if (gesture.mode === 'drag' || gesture.mode === 'direct_drag') {
            sendControl({ type: 'mouse_btn', button: 'left', action: 'up' });
          }
          sendControl({ type: 'mouse_btn', button: 'right', action: 'click' });
          triggerRipple(gesture.lastX, gesture.lastY);
        }
      }, 480);
    } else if (activeTouches.size === 2) {
      clearLongPress();
      if (state.viewOnly) {
        gesture.mode = 'none';
        return;
      }
      if (gesture.mode === 'drag' || gesture.mode === 'direct_drag') {
        sendControl({ type: 'mouse_btn', button: 'left', action: 'up' });
      }
      const pts = [...activeTouches.values()];
      gesture.mode = 'two_finger';
      gesture.twoFingerStartTime = Date.now();
      gesture.twoFingerMoved = false;
      gesture.lastX = (pts[0].x + pts[1].x) / 2;
      gesture.lastY = (pts[0].y + pts[1].y) / 2;
      gesture.pinchStartDist = Math.max(10, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
      gesture.pinchStartScale = state.zoomScale;
    }
  }, { passive: false });

  touchLayer.addEventListener('touchmove', (e) => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (activeTouches.has(t.identifier)) {
        activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
      }
    }

    if ((gesture.mode === 'two_finger' || gesture.mode === 'pinch') && activeTouches.size >= 2) {
      const pts = [...activeTouches.values()];
      const cx = (pts[0].x + pts[1].x) / 2;
      const cy = (pts[0].y + pts[1].y) / 2;
      const dist = Math.max(10, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
      const dx = cx - gesture.lastX;
      const dy = cy - gesture.lastY;
      gesture.lastX = cx;
      gesture.lastY = cy;

      if (Math.hypot(dx, dy) > 2 || Math.abs(dist - gesture.pinchStartDist) > 6) {
        gesture.twoFingerMoved = true;
      }

      // Enter pinch-zoom/pan mode if finger distance changes > 22px OR screen is already zoomed in
      if (gesture.mode === 'pinch' || Math.abs(dist - gesture.pinchStartDist) > 22) {
        gesture.mode = 'pinch';
        const newScale = Math.max(1, Math.min(4, gesture.pinchStartScale * (dist / gesture.pinchStartDist)));
        state.zoomScale = newScale;
        state.zoomX += dx;
        state.zoomY += dy;
        applyZoomTransform();
        return;
      }

      // If already zoomed in, 2-finger slide pans the zoomed viewport smoothly
      if (state.zoomScale > 1.05) {
        state.zoomX += dx;
        state.zoomY += dy;
        applyZoomTransform();
        return;
      }

      // Otherwise 2-finger parallel slide scrolls mouse wheel (disabled in view-only mode)
      if (state.viewOnly) return;
      const wheelY = Math.round(dy * 3.2);
      const wheelX = Math.round(-dx * 2.5);
      if (wheelY !== 0 || wheelX !== 0) {
        sendControl({ type: 'mouse_wheel', dx: wheelX, dy: wheelY });
      }
      return;
    }

    if (activeTouches.size === 1 && !gesture.longPressed) {
      const t = e.touches[0];
      const dx = t.clientX - gesture.lastX;
      const dy = t.clientY - gesture.lastY;
      gesture.lastX = t.clientX;
      gesture.lastY = t.clientY;

      if (state.viewOnly) {
        if (state.zoomScale > 1.05) {
          state.zoomX += dx;
          state.zoomY += dy;
          applyZoomTransform();
        }
        return;
      }

      if (Math.hypot(t.clientX - gesture.startX, t.clientY - gesture.startY) > 9) {
        gesture.moved = true;
        clearLongPress();
      }

      if (state.viewOnly) {
        gesture.mode = 'view_pan';
        return;
      }

      if (state.controlMode === 'direct') {
        if (!gesture.moved) return;
        const pos = getNormalizedVideoPos(t.clientX, t.clientY);
        if (gesture.mode === 'direct') {
          gesture.mode = 'direct_drag';
          sendControl({ type: 'mouse_btn', button: 'left', action: 'down' });
        }
        sendControl({ type: 'mouse_abs', x: pos.x, y: pos.y });
      } else {
        const speed = Math.hypot(dx, dy);
        const accel = speed > 12 ? 1.35 : 1.0;
        gesture.accumX += dx * state.sensitivity * accel;
        gesture.accumY += dy * state.sensitivity * accel;
        const sendX = Math.trunc(gesture.accumX);
        const sendY = Math.trunc(gesture.accumY);
        if (sendX !== 0 || sendY !== 0) {
          gesture.accumX -= sendX;
          gesture.accumY -= sendY;
          sendControl({ type: 'mouse_move', dx: sendX, dy: sendY });
        }
      }
    }
  }, { passive: false });

  touchLayer.addEventListener('touchend', (e) => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      activeTouches.delete(t.identifier);
    }
    clearLongPress();

    if (activeTouches.size === 0) {
      const now = Date.now();
      const dt = now - gesture.startTime;
      if (state.viewOnly) {
        gesture.mode = 'none';
        return;
      }
      if (gesture.mode === 'drag' || gesture.mode === 'direct_drag') {
        sendControl({ type: 'mouse_btn', button: 'left', action: 'up' });
        if (!gesture.moved && dt < 240) {
          sendControl({ type: 'mouse_btn', button: 'left', action: 'click' });
        }
      } else if (gesture.mode === 'two_finger') {
        if (!gesture.twoFingerMoved && now - gesture.twoFingerStartTime < 280) {
          sendControl({ type: 'mouse_btn', button: 'right', action: 'click' });
          triggerRipple(gesture.lastX, gesture.lastY);
        }
      } else if (!gesture.moved && !gesture.longPressed && dt < 300 && gesture.mode !== 'pinch') {
        if (state.viewOnly) {
        gesture.mode = 'view_pan';
        return;
      }

      if (state.controlMode === 'direct') {
          const pos = gesture.directTargetPos || getNormalizedVideoPos(gesture.lastX, gesture.lastY);
          sendControl({ type: 'mouse_abs', x: pos.x, y: pos.y });
          lastDirectTap = {
            time: now,
            clientX: gesture.lastX,
            clientY: gesture.lastY,
            normX: pos.x,
            normY: pos.y,
          };
        }
        sendControl({ type: 'mouse_btn', button: 'left', action: 'click' });
        triggerRipple(gesture.lastX, gesture.lastY);
        gesture.lastTapTime = now;
      }
      gesture.mode = 'none';
    }
  }, { passive: false });

  touchLayer.addEventListener('touchcancel', (e) => {
    e.preventDefault();
    resetGestureAndRelease();
    sendControl({ type: 'release_all' });
  }, { passive: false });

  window.addEventListener('blur', () => {
    resetGestureAndRelease();
    sendControl({ type: 'release_all' });
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      resetGestureAndRelease();
      sendControl({ type: 'release_all' });
    }
  });

  // --- Desktop / iPad External Mouse & Keyboard Support ---
  let mouseDown = false;
  touchLayer.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || state.viewOnly) return;
    e.preventDefault();
    mouseDown = true;
    const pos = getNormalizedVideoPos(e.clientX, e.clientY);
    sendControl({ type: 'mouse_abs', x: pos.x, y: pos.y });
    const btn = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    sendControl({ type: 'mouse_btn', button: btn, action: 'down' });
  });

  touchLayer.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || state.viewOnly) return;
    const pos = getNormalizedVideoPos(e.clientX, e.clientY);
    sendControl({ type: 'mouse_abs', x: pos.x, y: pos.y });
  });

  touchLayer.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'mouse' || !mouseDown) return;
    mouseDown = false;
    const btn = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    sendControl({ type: 'mouse_btn', button: btn, action: 'up' });
  });

  touchLayer.addEventListener('contextmenu', (e) => e.preventDefault());

  touchLayer.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (state.viewOnly) return;
    const dy = e.deltaY > 0 ? -120 : e.deltaY < 0 ? 120 : 0;
    const dx = e.deltaX > 0 ? 120 : e.deltaX < 0 ? -120 : 0;
    if (dx || dy) sendControl({ type: 'mouse_wheel', dx, dy });
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (!remoteScreen.classList.contains('active') || state.viewOnly) return;
    if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
      return;
    }
    e.preventDefault();
    sendControl({ type: 'key', code: e.code, action: 'down' });
  });

  window.addEventListener('keyup', (e) => {
    if (!remoteScreen.classList.contains('active') || state.viewOnly) return;
    if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
      return;
    }
    e.preventDefault();
    sendControl({ type: 'key', code: e.code, action: 'up' });
  });

  // --- Draggable Floating HUD Pill ---
  let fabDrag = { active: false, moved: false, startX: 0, startY: 0, origRight: 14, origBottom: 22 };
  hudToggle.addEventListener('pointerdown', (e) => {
    fabDrag.active = true;
    fabDrag.moved = false;
    fabDrag.startX = e.clientX;
    fabDrag.startY = e.clientY;
    const rect = hudDock.getBoundingClientRect();
    fabDrag.origRight = window.innerWidth - rect.right;
    fabDrag.origBottom = window.innerHeight - rect.bottom;
    hudToggle.setPointerCapture?.(e.pointerId);
  });

  hudToggle.addEventListener('pointermove', (e) => {
    if (!fabDrag.active) return;
    const dx = e.clientX - fabDrag.startX;
    const dy = e.clientY - fabDrag.startY;
    if (Math.hypot(dx, dy) > 8) {
      fabDrag.moved = true;
      hudMenu.classList.add('hidden');
      const newRight = Math.max(8, Math.min(window.innerWidth - 56, fabDrag.origRight - dx));
      const newBottom = Math.max(8, Math.min(window.innerHeight - 56, fabDrag.origBottom - dy));
      hudDock.style.right = `${newRight}px`;
      hudDock.style.bottom = `${newBottom}px`;
    }
  });

  hudToggle.addEventListener('pointerup', (e) => {
    if (!fabDrag.active) return;
    fabDrag.active = false;
    hudToggle.releasePointerCapture?.(e.pointerId);
    if (!fabDrag.moved) {
      resetGestureAndRelease();
      hudMenu.classList.toggle('hidden');
    }
  });

  hudToggle.addEventListener('pointercancel', () => {
    fabDrag.active = false;
  });

  // --- HUD Actions ---
  unmuteBanner.addEventListener('click', () => {
    state.audioEnabled = true;
    updateAudioUI();
  });

  btnMode.addEventListener('click', () => {
    if (state.viewOnly) setViewOnly(false);
    state.controlMode = state.controlMode === 'direct' ? 'touchpad' : 'direct';
    localStorage.setItem('lr_mode_v2', state.controlMode);
    updateModeUI();
    showBanner(state.controlMode === 'direct' ? '已切换为：直触点击模式' : '已切换为：触控板滑动模式', 1200);
  });

  btnViewOnly.addEventListener('click', () => {
    setViewOnly(!state.viewOnly);
    hudMenu.classList.add('hidden');
    showBanner(state.viewOnly ? '已开启仅观看模式（防误触，仍支持双指缩放）' : '已恢复远程操控', 1600);
  });

  viewOnlyBadge.addEventListener('click', () => {
    setViewOnly(false);
    showBanner('已恢复远程操控', 1200);
  });

  btnPower.addEventListener('click', () => {
    hudMenu.classList.add('hidden');
    powerModal.classList.remove('hidden');
  });

  document.querySelectorAll('.power-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.getAttribute('data-power');
      const labels = { lock: '锁定电脑', sleep: '让电脑进入睡眠', restart: '重启电脑', shutdown: '关闭电脑' };
      if (action === 'restart' || action === 'shutdown' || action === 'sleep') {
        if (!window.confirm(`确定要${labels[action]}吗？`)) return;
      }
      powerModal.classList.add('hidden');
      sendControl({ type: 'power_action', action });
      if (action === 'restart') showBanner('已发送重启指令，电脑将在 3 秒后重启', 3500);
      else if (action === 'shutdown') showBanner('已发送关机指令，电脑将在 3 秒后关机', 3500);
      else if (action === 'sleep') showBanner('已发送睡眠指令', 2500);
      else if (action === 'lock') showBanner('已锁定电脑屏幕', 2000);
    });
  });

  btnPrivacy.addEventListener('click', () => {
    if (state.privacyPending) return;
    state.privacyPending = true;
    updateHostStateUI();
    sendControl({ type: 'set_privacy_screen', enabled: !state.privacyScreen });
    setTimeout(() => {
      if (state.privacyPending) {
        state.privacyPending = false;
        updateHostStateUI();
      }
    }, 1200);
  });

  btnHostMute.addEventListener('click', () => {
    if (state.mutePending) return;
    state.mutePending = true;
    const targetMute = !state.hostMuted;
    updateHostStateUI();
    sendControl({ type: 'set_host_mute', enabled: targetMute });
    if (targetMute && !state.audioEnabled) {
      state.audioEnabled = true;
      updateAudioUI();
    }
    setTimeout(() => {
      if (state.mutePending) {
        state.mutePending = false;
        updateHostStateUI();
      }
    }, 1500);
  });

  btnRightClick.addEventListener('click', () => {
    sendControl({ type: 'mouse_btn', button: 'right', action: 'click' });
    hudMenu.classList.add('hidden');
  });

  btnAudio.addEventListener('click', () => {
    state.audioEnabled = !state.audioEnabled;
    updateAudioUI();
  });

  btnKeyboard.addEventListener('click', () => {
    hudMenu.classList.add('hidden');
    keyboardDrawer.classList.remove('hidden');
    setTimeout(() => imeInput.focus(), 80);
  });

  btnClipboard.addEventListener('click', () => {
    hudMenu.classList.add('hidden');
    clipStatus.textContent = '';
    clipboardModal.classList.remove('hidden');
    sendControl({ type: 'clipboard_get' });
  });

  btnSettings.addEventListener('click', () => {
    hudMenu.classList.add('hidden');
    settingsModal.classList.remove('hidden');
  });

  btnFullscreen.addEventListener('click', () => {
    hudMenu.classList.add('hidden');
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  });

  btnDisconnect.addEventListener('click', () => {
    state.manualDisconnect = true;
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    hudMenu.classList.add('hidden');
    cleanupConnection();
    showScreen('login');
  });

  document.querySelectorAll('.drawer-close').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-close');
      if (target) $(target).classList.add('hidden');
    });
  });

  // IME text input
  function sendImeText() {
    const val = imeInput.value;
    if (!val) return;
    sendControl({ type: 'text', text: val });
    imeInput.value = '';
  }

  $('btnSendText').addEventListener('click', sendImeText);
  $('btnSendEnter').addEventListener('click', () => {
    sendImeText();
    sendControl({ type: 'key', code: 'Enter', action: 'press' });
  });
  imeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      sendImeText();
      sendControl({ type: 'key', code: 'Enter', action: 'press' });
    }
  });

  // Key buttons with press-and-hold repeat for navigation/backspace
  const REPEATABLE_KEYS = new Set(['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'AudioVolumeUp', 'AudioVolumeDown']);
  document.querySelectorAll('.key-btn').forEach((btn) => {
    let repeatTimer = null;
    let repeatInterval = null;
    const stopRepeat = () => {
      clearTimeout(repeatTimer);
      clearInterval(repeatInterval);
      repeatTimer = null;
      repeatInterval = null;
    };
    const fire = () => {
      const key = btn.getAttribute('data-key');
      const shortcut = btn.getAttribute('data-shortcut');
      if (key) {
        sendControl({ type: 'key', code: key, action: 'press' });
      } else if (shortcut) {
        sendControl({ type: 'shortcut', keys: shortcut.split(',') });
      }
    };

    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      fire();
      const key = btn.getAttribute('data-key');
      if (key && REPEATABLE_KEYS.has(key)) {
        repeatTimer = setTimeout(() => {
          repeatInterval = setInterval(fire, 75);
        }, 380);
      }
    });
    btn.addEventListener('pointerup', stopRepeat);
    btn.addEventListener('pointercancel', stopRepeat);
    btn.addEventListener('pointerleave', stopRepeat);
  });

  // Clipboard actions
  $('btnPullClip').addEventListener('click', () => {
    clipStatus.textContent = '正在拉取...';
    sendControl({ type: 'clipboard_get' });
  });

  $('btnPushClip').addEventListener('click', () => {
    sendControl({ type: 'clipboard_set', text: clipboardText.value });
    clipStatus.textContent = '已发送到电脑剪贴板（可在电脑端 Ctrl+V 粘贴）';
  });

  $('btnCopyLocal').addEventListener('click', async () => {
    clipboardText.select();
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(clipboardText.value);
      } else {
        document.execCommand('copy');
      }
      clipStatus.textContent = '已复制到本机剪贴板';
    } catch {
      document.execCommand('copy');
      clipStatus.textContent = '已尝试复制到本机剪贴板';
    }
  });

  // Settings actions
  qualitySelect.addEventListener('change', () => {
    resetGestureAndRelease();
    sendControl({ type: 'set_quality', presetId: qualitySelect.value });
  });

  monitorSelect.addEventListener('change', () => {
    resetGestureAndRelease();
    sendControl({ type: 'set_quality', monitorIndex: parseInt(monitorSelect.value, 10) });
  });

  sensitivityRange.value = String(state.sensitivity);
  sensitivityVal.textContent = `${state.sensitivity.toFixed(1)}x`;
  sensitivityRange.addEventListener('input', () => {
    state.sensitivity = parseFloat(sensitivityRange.value);
    sensitivityVal.textContent = `${state.sensitivity.toFixed(1)}x`;
    localStorage.setItem('lr_sens', String(state.sensitivity));
  });

  showStatsToggle.addEventListener('change', () => {
    state.showStats = showStatsToggle.checked;
    statsChip.classList.toggle('hidden', !state.showStats);
  });

  $('btnWakeScreen').addEventListener('click', () => {
    sendControl({ type: 'wake_screen' });
  });

  $('btnReconnect').addEventListener('click', () => {
    settingsModal.classList.add('hidden');
    startSession();
  });

  // --- Init ---
  updateModeUI();
  updateAudioUI();

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = pinInput.value.trim();
    if (!pin) return;
    $('connectBtn').disabled = true;
    try {
      await authenticate(pin);
      await startSession();
    } catch (err) {
      loginError.textContent = err.message || '连接失败';
    } finally {
      $('connectBtn').disabled = false;
    }
  });

  // Auto-fill PIN from QR URL (?pin=123456) or saved PIN
  const params = new URLSearchParams(location.search);
  const urlPin = params.get('pin');
  const savedPin = localStorage.getItem('lr_pin');
  if (urlPin) {
    pinInput.value = urlPin;
    history.replaceState({}, '', '/');
    authenticate(urlPin)
      .then(() => startSession())
      .catch((err) => {
        loginError.textContent = err.message;
      });
  } else if (savedPin) {
    pinInput.value = savedPin;
  }
})();
