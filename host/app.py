import argparse
import asyncio
import json
import os
import random
import subprocess
import sys
import threading
import time
import urllib.request
import winreg
from pathlib import Path

from PIL import Image, ImageDraw, ImageTk
import pystray
import qrcode
import tkinter as tk
from tkinter import messagebox
import websockets

import input_win
from audio_capture import WasapiAudioStreamer
from audio_switch import HostAudioMuter
from privacy_screen import PrivacyScreenOverlay

ROOT_DIR = Path(__file__).resolve().parent.parent
CONFIG_FILE = ROOT_DIR / 'lan_remote_config.json'
FFMPEG_BIN = str(ROOT_DIR / 'bin' / 'ffmpeg.exe') if (ROOT_DIR / 'bin' / 'ffmpeg.exe').exists() else 'ffmpeg'
AUTOSTART_REG_KEY = r'Software\Microsoft\Windows\CurrentVersion\Run'
AUTOSTART_NAME = 'LanRemoteHost'


def load_or_init_config():
    cfg = {'port': 8080, 'pin': str(random.randint(100000, 999999)), 'preferred_speaker_id': '', 'preferred_speaker_name': ''}
    if CONFIG_FILE.exists():
        try:
            saved = json.loads(CONFIG_FILE.read_text(encoding='utf-8'))
            if isinstance(saved.get('port'), int):
                cfg['port'] = saved['port']
            if isinstance(saved.get('pin'), str) and saved['pin'].isdigit() and 4 <= len(saved['pin']) <= 8:
                cfg['pin'] = saved['pin']
            if isinstance(saved.get('preferred_speaker_id'), str):
                cfg['preferred_speaker_id'] = saved['preferred_speaker_id']
            if isinstance(saved.get('preferred_speaker_name'), str):
                cfg['preferred_speaker_name'] = saved['preferred_speaker_name']
        except Exception:
            pass
    save_config(cfg)
    return cfg


def save_config(cfg):
    try:
        CONFIG_FILE.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding='utf-8')
    except Exception:
        pass


def is_autostart_enabled() -> bool:
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, AUTOSTART_REG_KEY, 0, winreg.KEY_READ) as key:
            winreg.QueryValueEx(key, AUTOSTART_NAME)
            return True
    except FileNotFoundError:
        return False
    except Exception:
        return False


def set_autostart(enabled: bool):
    vbs_path = ROOT_DIR / 'LanRemote.vbs'
    cmd = f'wscript.exe "{vbs_path}"'
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, AUTOSTART_REG_KEY, 0, winreg.KEY_SET_VALUE) as key:
            if enabled:
                winreg.SetValueEx(key, AUTOSTART_NAME, 0, winreg.REG_SZ, cmd)
            else:
                try:
                    winreg.DeleteValue(key, AUTOSTART_NAME)
                except FileNotFoundError:
                    pass
    except Exception as exc:
        print(f'[Autostart] Error: {exc}')


def create_tray_icon_image() -> Image.Image:
    size = 64
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    # Rounded blue-indigo badge
    draw.rounded_rectangle([4, 4, 60, 60], radius=14, fill=(37, 99, 235, 255))
    # Monitor silhouette
    draw.rounded_rectangle([12, 14, 52, 40], radius=4, outline=(255, 255, 255, 255), width=3)
    draw.rectangle([26, 40, 38, 46], fill=(255, 255, 255, 255))
    draw.rounded_rectangle([20, 46, 44, 50], radius=2, fill=(255, 255, 255, 255))
    # Signal dot
    draw.ellipse([42, 10, 54, 22], fill=(52, 211, 153, 255))
    return img


class LanRemoteHost:
    def __init__(self, headless: bool = False):
        self.headless = headless
        self.cfg = load_or_init_config()
        self.node_proc = None
        self.audio = WasapiAudioStreamer(FFMPEG_BIN, rtp_port=5006)
        self.audio_muter = HostAudioMuter(
            saved_speaker_id=self.cfg.get('preferred_speaker_id', ''),
            on_save_speaker=self._save_preferred_speaker,
        )
        self.privacy_overlay = None
        self.privacy_enabled = False
        self.stop_event = threading.Event()
        self.status = {
            'ip': '127.0.0.1',
            'port': self.cfg['port'],
            'pin': self.cfg['pin'],
            'url': f"http://127.0.0.1:{self.cfg['port']}/?pin={self.cfg['pin']}",
            'clients': 0,
            'streaming': False,
            'encoder': '',
        }
        self.tray_icon = None
        self.qr_window = None
        self._tk_root = None

    def _save_preferred_speaker(self, dev_id: str, dev_name: str):
        self.cfg['preferred_speaker_id'] = dev_id
        self.cfg['preferred_speaker_name'] = dev_name
        save_config(self.cfg)

    def start_node_server(self):
        self.stop_node_server()
        env = os.environ.copy()
        env['LAN_REMOTE_PORT'] = str(self.cfg['port'])
        env['LAN_REMOTE_PIN'] = str(self.cfg['pin'])

        log_path = ROOT_DIR / 'server.log'
        try:
            if log_path.exists() and log_path.stat().st_size > 512 * 1024:
                log_path.write_text('', encoding='utf-8')
        except Exception:
            pass

        creationflags = getattr(subprocess, 'CREATE_NO_WINDOW', 0) if not self.headless else 0
        self._node_log = open(log_path, 'a', encoding='utf-8', buffering=1)
        self.node_proc = subprocess.Popen(
            ['node', str(ROOT_DIR / 'server' / 'index.js')],
            cwd=str(ROOT_DIR),
            env=env,
            stdout=self._node_log,
            stderr=subprocess.STDOUT,
            creationflags=creationflags,
        )
        # Wait briefly for HTTP server to come up and fetch LAN IP info
        for _ in range(30):
            if self._fetch_local_status():
                break
            time.sleep(0.2)

    def stop_node_server(self):
        self.audio.stop()
        if self.node_proc:
            proc = self.node_proc
            self.node_proc = None
            try:
                proc.terminate()
                proc.wait(timeout=3)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    def _fetch_local_status(self) -> bool:
        try:
            url = f"http://127.0.0.1:{self.cfg['port']}/api/local-status"
            with urllib.request.urlopen(url, timeout=1.5) as resp:
                data = json.loads(resp.read().decode('utf-8'))
                self.status.update(data)
                return True
        except Exception:
            return False

    def start_bridge_thread(self):
        t = threading.Thread(target=self._bridge_thread_main, name='BridgeWS', daemon=True)
        t.start()

    def _bridge_thread_main(self):
        asyncio.run(self._bridge_loop())

    async def _bridge_loop(self):
        uri = f"ws://127.0.0.1:{self.cfg['port']}/bridge"
        while not self.stop_event.is_set():
            try:
                async with websockets.connect(uri, ping_interval=20, ping_timeout=10) as ws:
                    await ws.send(json.dumps({'type': 'monitors', 'monitors': input_win.enum_monitors()}))
                    async for raw in ws:
                        if self.stop_event.is_set():
                            break
                        try:
                            msg = json.loads(raw)
                        except Exception:
                            continue
                        await self._handle_bridge_msg(ws, msg)
            except Exception:
                if not self.stop_event.is_set():
                    await asyncio.sleep(1.0)

    async def _handle_bridge_msg(self, ws, msg: dict):
        mtype = msg.get('type')
        if mtype == 'mouse_move':
            input_win.mouse_move_rel(msg.get('dx', 0), msg.get('dy', 0))
        elif mtype == 'mouse_abs':
            input_win.mouse_move_abs(msg.get('x', 0), msg.get('y', 0), int(msg.get('monitorIndex', 0)))
        elif mtype == 'mouse_btn':
            input_win.mouse_button(msg.get('button', 'left'), msg.get('action', 'click'))
        elif mtype == 'mouse_wheel':
            input_win.mouse_wheel(msg.get('dx', 0), msg.get('dy', 0))
        elif mtype == 'key':
            input_win.send_key(msg.get('code', ''), msg.get('action', 'press'))
        elif mtype == 'text':
            input_win.send_unicode_text(msg.get('text', ''))
        elif mtype == 'shortcut':
            input_win.send_shortcut(msg.get('keys', []))
        elif mtype == 'wake_screen':
            input_win.wake_screen()
        elif mtype == 'release_all':
            input_win.release_all_buttons()
        elif mtype == 'show_qr':
            self.show_qr_window()
        elif mtype == 'power_action':
            action = msg.get('action', '')
            await asyncio.to_thread(self._execute_power_action, action)
        elif mtype == 'clipboard_set':
            input_win.set_clipboard(msg.get('text', ''))
        elif mtype == 'clipboard_get':
            text = input_win.get_clipboard()
            await ws.send(json.dumps({'type': 'clipboard_value', 'peerId': msg.get('peerId'), 'text': text}))
        elif mtype == 'get_monitors':
            await ws.send(json.dumps({'type': 'monitors', 'monitors': input_win.enum_monitors()}))
        elif mtype == 'audio_control':
            if msg.get('active'):
                self.audio.start()
            else:
                self.audio.stop()
        elif mtype == 'set_privacy_screen':
            self._set_privacy_screen(bool(msg.get('enabled')))
            await ws.send(json.dumps({
                'type': 'host_state',
                'privacyScreen': self.privacy_enabled,
                'hostMuted': self.audio_muter.muted,
            }))
        elif mtype == 'set_host_mute':
            res = await asyncio.to_thread(self._set_host_mute, bool(msg.get('enabled')))
            await ws.send(json.dumps({
                'type': 'host_state',
                'privacyScreen': self.privacy_enabled,
                'hostMuted': self.audio_muter.muted,
                'device': res.get('device', ''),
                'error': res.get('error', ''),
            }))
        elif mtype == 'client_count':
            count = msg.get('count', 0)
            self.status['clients'] = count
            self.status['streaming'] = bool(msg.get('streaming'))
            if msg.get('encoder'):
                self.status['encoder'] = msg.get('encoder')
            # Auto-restore privacy screen & PC speakers when all clients disconnect
            if count == 0:
                input_win.release_all_buttons()
                if self.privacy_enabled:
                    self._set_privacy_screen(False)
                if self.audio_muter.muted:
                    await asyncio.to_thread(self._set_host_mute, False)
                await ws.send(json.dumps({
                    'type': 'host_state',
                    'privacyScreen': self.privacy_enabled,
                    'hostMuted': self.audio_muter.muted,
                }))
            self._update_tray_tooltip()

    def _execute_power_action(self, action: str):
        input_win.release_all_buttons()
        if action == 'lock':
            print('[Power] Locking workstation...')
            input_win.lock_workstation()
        elif action == 'sleep':
            print('[Power] Putting PC to sleep...')
            self._set_privacy_screen(False)
            self.audio_muter.set_muted(False)
            input_win.sleep_pc()
        elif action == 'restart':
            print('[Power] Restarting PC in 3s...')
            self._set_privacy_screen(False)
            self.audio_muter.set_muted(False)
            subprocess.Popen(['shutdown', '/r', '/t', '3', '/c', 'LanRemote 远程重启'], creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        elif action == 'shutdown':
            print('[Power] Shutting down PC in 3s...')
            self._set_privacy_screen(False)
            self.audio_muter.set_muted(False)
            subprocess.Popen(['shutdown', '/s', '/t', '3', '/c', 'LanRemote 远程关机'], creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))

    def _set_privacy_screen(self, enable: bool):
        self.privacy_enabled = bool(enable)
        if self.privacy_overlay:
            self.privacy_overlay.set_enabled(self.privacy_enabled)

    def _set_host_mute(self, enable: bool) -> dict:
        res = self.audio_muter.set_muted(bool(enable))
        if self.status.get('streaming'):
            self.audio.switch_device()
        return res

    def _update_tray_tooltip(self):
        if self.tray_icon:
            c = self.status.get('clients', 0)
            self.tray_icon.title = f"LanRemote - {self.status['ip']}:{self.status['port']} (已连接 {c})"

    def refresh_pin(self):
        self.cfg['pin'] = str(random.randint(100000, 999999))
        save_config(self.cfg)
        self.start_node_server()
        self._update_tray_tooltip()

    def show_qr_window(self):
        if self._tk_root:
            self._tk_root.after(0, self._open_or_focus_qr)

    def _open_or_focus_qr(self):
        self._fetch_local_status()
        if self.qr_window and self.qr_window.winfo_exists():
            self._refresh_qr_ui()
            self.qr_window.deiconify()
            self.qr_window.lift()
            self.qr_window.attributes('-topmost', True)
            self.qr_window.after(600, lambda: self.qr_window.attributes('-topmost', False))
            self.qr_window.focus_force()
            return

        win = tk.Toplevel(self._tk_root)
        self.qr_window = win
        win.title('LanRemote - 局域网远程操控')
        win.geometry('380x560')
        win.resizable(False, False)
        win.configure(bg='#0f172a')
        win.protocol('WM_DELETE_WINDOW', win.withdraw)

        tk.Label(win, text='LanRemote 局域网远程控制', font=('Microsoft YaHei UI', 14, 'bold'), bg='#0f172a', fg='#f8fafc').pack(pady=(18, 4))
        tk.Label(win, text='手机 / iPad 连接同一 Wi-Fi 后扫码即连', font=('Microsoft YaHei UI', 9), bg='#0f172a', fg='#94a3b8').pack(pady=(0, 12))

        self._qr_label = tk.Label(win, bg='#ffffff', bd=8, relief='flat')
        self._qr_label.pack(pady=6)

        info_frame = tk.Frame(win, bg='#1e293b', padx=14, pady=10)
        info_frame.pack(fill='x', padx=24, pady=12)

        self._url_var = tk.StringVar()
        self._pin_var = tk.StringVar()
        self._stat_var = tk.StringVar()

        tk.Label(info_frame, textvariable=self._url_var, font=('Consolas', 10), bg='#1e293b', fg='#38bdf8', anchor='w').pack(fill='x')
        tk.Label(info_frame, textvariable=self._pin_var, font=('Microsoft YaHei UI', 12, 'bold'), bg='#1e293b', fg='#f8fafc', anchor='w').pack(fill='x', pady=(4, 2))
        tk.Label(info_frame, textvariable=self._stat_var, font=('Microsoft YaHei UI', 9), bg='#1e293b', fg='#34d399', anchor='w').pack(fill='x')

        btn_row = tk.Frame(win, bg='#0f172a')
        btn_row.pack(fill='x', padx=24, pady=(4, 8))

        tk.Button(
            btn_row, text='复制连接地址', command=self._copy_url,
            bg='#2563eb', fg='#ffffff', activebackground='#1d4ed8', activeforeground='#ffffff',
            relief='flat', font=('Microsoft YaHei UI', 9, 'bold'), padx=12, pady=6, cursor='hand2'
        ).pack(side='left', expand=True, fill='x', padx=(0, 6))

        tk.Button(
            btn_row, text='刷新 PIN 码', command=self._on_refresh_pin,
            bg='#334155', fg='#f8fafc', activebackground='#475569', activeforeground='#ffffff',
            relief='flat', font=('Microsoft YaHei UI', 9), padx=12, pady=6, cursor='hand2'
        ).pack(side='left', expand=True, fill='x', padx=(6, 0))

        self._autostart_var = tk.BooleanVar(value=is_autostart_enabled())
        tk.Checkbutton(
            win, text='开机自动启动（后台托盘运行）', variable=self._autostart_var,
            command=lambda: set_autostart(self._autostart_var.get()),
            bg='#0f172a', fg='#cbd5e1', selectcolor='#1e293b',
            activebackground='#0f172a', activeforeground='#ffffff',
            font=('Microsoft YaHei UI', 9)
        ).pack(pady=(6, 4))

        tk.Label(
            win, text='提示：关闭此窗口会最小化到右下角系统托盘',
            font=('Microsoft YaHei UI', 8), bg='#0f172a', fg='#64748b'
        ).pack(side='bottom', pady=(0, 12))

        self._refresh_qr_ui()
        self._schedule_status_poll()
        win.lift()
        win.attributes('-topmost', True)
        win.after(600, lambda: win.attributes('-topmost', False))
        win.focus_force()

    def _refresh_qr_ui(self):
        if not (self.qr_window and self.qr_window.winfo_exists()):
            return
        url = self.status.get('url', '')
        qr = qrcode.QRCode(border=2, box_size=6)
        qr.add_data(url)
        qr.make(fit=True)
        pil_img = qr.make_image(fill_color='#0f172a', back_color='#ffffff').convert('RGB').resize((210, 210))
        self._qr_photo = ImageTk.PhotoImage(pil_img)
        self._qr_label.configure(image=self._qr_photo)

        self._url_var.set(f"http://{self.status['ip']}:{self.status['port']}")
        self._pin_var.set(f"PIN 码：{self.status['pin']}")
        enc = self.status.get('encoder') or '待机中 (0% 占用)'
        self._stat_var.set(f"已连接设备：{self.status.get('clients', 0)}  |  {enc}")

    def _schedule_status_poll(self):
        if self.qr_window and self.qr_window.winfo_exists():
            self._fetch_local_status()
            enc = self.status.get('encoder') if self.status.get('streaming') else '待机中 (0% 占用)'
            self._stat_var.set(f"已连接设备：{self.status.get('clients', 0)}  |  {enc}")
            self.qr_window.after(2000, self._schedule_status_poll)

    def _copy_url(self):
        input_win.set_clipboard(self.status.get('url', ''))
        messagebox.showinfo('已复制', f"已复制连接地址到剪贴板：\n{self.status.get('url', '')}", parent=self.qr_window)

    def _on_refresh_pin(self):
        self.refresh_pin()
        self._refresh_qr_ui()

    def run(self):
        self.start_node_server()
        self.start_bridge_thread()

        if self.headless:
            print(f"[Host] Running headless. Open: {self.status['url']}")
            try:
                while not self.stop_event.is_set():
                    time.sleep(0.5)
            except KeyboardInterrupt:
                pass
            finally:
                self.shutdown()
            return

        self._tk_root = tk.Tk()
        self._tk_root.withdraw()
        self.privacy_overlay = PrivacyScreenOverlay(self._tk_root)

        menu = pystray.Menu(
            pystray.MenuItem('显示连接二维码', lambda: self.show_qr_window(), default=True),
            pystray.MenuItem('复制连接地址', lambda: input_win.set_clipboard(self.status.get('url', ''))),
            pystray.MenuItem('关闭隐私黑屏', lambda: self._set_privacy_screen(False)),
            pystray.MenuItem('恢复电脑扬声器', lambda: self._set_host_mute(False)),
            pystray.MenuItem('重启推流服务', lambda: self.start_node_server()),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem('退出 LanRemote', lambda: self.shutdown()),
        )
        self.tray_icon = pystray.Icon('LanRemote', create_tray_icon_image(), 'LanRemote', menu)
        self._update_tray_tooltip()

        tray_thread = threading.Thread(target=self.tray_icon.run, daemon=True)
        tray_thread.start()

        # Open QR window on first launch so user can scan immediately
        self._tk_root.after(200, self._open_or_focus_qr)
        try:
            self._tk_root.mainloop()
        finally:
            self.shutdown()

    def shutdown(self):
        if self.stop_event.is_set():
            return
        self.stop_event.set()
        input_win.release_all_buttons()
        self._set_privacy_screen(False)
        self._set_host_mute(False)
        self.stop_node_server()
        if self.tray_icon:
            try:
                self.tray_icon.stop()
            except Exception:
                pass
        if self._tk_root:
            try:
                self._tk_root.after(0, self._tk_root.quit)
            except Exception:
                pass


def _try_activate_existing_instance(port: int) -> bool:
    try:
        req = urllib.request.Request(f'http://127.0.0.1:{port}/api/show-qr', data=b'{}', method='POST')
        with urllib.request.urlopen(req, timeout=1.0) as resp:
            return resp.status == 200
    except Exception:
        return False


def main():
    if sys.stdout is None or sys.stderr is None:
        log_fp = open(ROOT_DIR / 'lan_remote.log', 'a', encoding='utf-8', buffering=1)
        if sys.stdout is None:
            sys.stdout = log_fp
        if sys.stderr is None:
            sys.stderr = log_fp
    parser = argparse.ArgumentParser(description='LanRemote Windows Host')
    parser.add_argument('--headless', action='store_true', help='Run without system tray/GUI')
    args = parser.parse_args()
    cfg = load_or_init_config()
    if not args.headless and _try_activate_existing_instance(cfg['port']):
        return
    app = LanRemoteHost(headless=args.headless)
    app.run()


if __name__ == '__main__':
    main()
