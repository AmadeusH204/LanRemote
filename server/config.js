import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const LOCAL_FFMPEG = path.join(ROOT_DIR, 'bin', 'ffmpeg.exe');

export const PORT = parseInt(process.env.LAN_REMOTE_PORT || '8080', 10);
export const VIDEO_RTP_PORT = parseInt(process.env.LAN_REMOTE_VIDEO_PORT || '5004', 10);
export const AUDIO_RTP_PORT = parseInt(process.env.LAN_REMOTE_AUDIO_PORT || '5006', 10);

export const QUALITY_PRESETS = {
  smooth: {
    id: 'smooth',
    label: '流畅 (720p 30fps)',
    maxWidth: 1280,
    maxHeight: 720,
    fps: 30,
    bitrate: '1800k',
    maxrate: '2000k',
    bufsize: '350k',
  },
  balanced: {
    id: 'balanced',
    label: '均衡 (1080p 60fps)',
    maxWidth: 1920,
    maxHeight: 1080,
    fps: 60,
    bitrate: '3500k',
    maxrate: '4000k',
    bufsize: '500k',
  },
  hd: {
    id: 'hd',
    label: '超清 (1080p 60fps 高码率)',
    maxWidth: 1920,
    maxHeight: 1080,
    fps: 60,
    bitrate: '5500k',
    maxrate: '6200k',
    bufsize: '750k',
  },
  native: {
    id: 'native',
    label: '原画 (原始分辨率 60fps)',
    maxWidth: 0,
    maxHeight: 0,
    fps: 60,
    bitrate: '7500k',
    maxrate: '8500k',
    bufsize: '950k',
  },
};

export function generatePin() {
  if (process.env.LAN_REMOTE_PIN && /^\d{4,8}$/.test(process.env.LAN_REMOTE_PIN)) {
    return process.env.LAN_REMOTE_PIN;
  }
  return String(crypto.randomInt(100000, 999999));
}

export function getLanAddresses() {
  const nets = os.networkInterfaces();
  const candidates = [];

  for (const [name, list] of Object.entries(nets)) {
    if (!list) continue;
    const lowerName = name.toLowerCase();
    const isVirtual =
      lowerName.includes('wsl') ||
      lowerName.includes('vethernet') ||
      lowerName.includes('hyper-v') ||
      lowerName.includes('vmware') ||
      lowerName.includes('virtualbox') ||
      lowerName.includes('vbox') ||
      lowerName.includes('docker') ||
      lowerName.includes('tailscale') ||
      lowerName.includes('zerotier') ||
      lowerName.includes('loopback');

    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        let priority = 0;
        if (net.address.startsWith('192.168.')) priority += 30;
        else if (net.address.startsWith('10.')) priority += 20;
        else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(net.address)) priority += 10;
        if (!isVirtual) priority += 50;
        if (lowerName.includes('wi-fi') || lowerName.includes('wlan') || lowerName.includes('ethernet') || lowerName.includes('以太网')) {
          priority += 20;
        }
        candidates.push({ name, address: net.address, priority, isVirtual });
      }
    }
  }

  candidates.sort((a, b) => b.priority - a.priority);
  return candidates;
}

export function getPrimaryLanIp() {
  const list = getLanAddresses();
  return list.length > 0 ? list[0].address : '127.0.0.1';
}
