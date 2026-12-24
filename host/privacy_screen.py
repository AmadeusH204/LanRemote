import ctypes
import tkinter as tk

user32 = ctypes.WinDLL('user32', use_last_error=True)

GWL_EXSTYLE = -20
WS_EX_TRANSPARENT = 0x00000020
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_TOPMOST = 0x00000008
WS_EX_LAYERED = 0x00080000
WS_EX_NOACTIVATE = 0x08000000
LWA_ALPHA = 0x00000002
SWP_NOMOVE = 0x0002
SWP_NOSIZE = 0x0001
SWP_NOACTIVATE = 0x0010
SWP_FRAMECHANGED = 0x0020

# Windows 10 2004+ / Windows 11: hides this window from DXGI / Screen Capture while keeping it visible on physical monitor!
WDA_EXCLUDEFROMCAPTURE = 0x00000011

SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79


class PrivacyScreenOverlay:
    """Covers physical PC monitors with a click-through black curtain excluded from DXGI capture."""

    def __init__(self, tk_root: tk.Tk):
        self._root = tk_root
        self._win = None
        self.enabled = False

    def set_enabled(self, enable: bool):
        if not self._root:
            return
        self._root.after(0, lambda: self._apply(bool(enable)))

    def _apply(self, enable: bool):
        if enable:
            if self._win and self._win.winfo_exists():
                self._win.deiconify()
                self._win.lift()
                self.enabled = True
                return
            vx = user32.GetSystemMetrics(SM_XVIRTUALSCREEN)
            vy = user32.GetSystemMetrics(SM_YVIRTUALSCREEN)
            vw = user32.GetSystemMetrics(SM_CXVIRTUALSCREEN)
            vh = user32.GetSystemMetrics(SM_CYVIRTUALSCREEN)

            win = tk.Toplevel(self._root)
            win.overrideredirect(True)
            win.configure(bg='#000000')
            win.geometry(f'{vw}x{vh}+{vx}+{vy}')
            win.attributes('-topmost', True)

            # Subtle dark watermark so the user at the PC knows why the screen is black
            tk.Label(
                win,
                text='LanRemote 隐私黑屏保护中\n可在手机端关闭，或断开连接后自动恢复',
                font=('Microsoft YaHei UI', 12),
                bg='#000000',
                fg='#1f2937',
                justify='center',
            ).place(relx=0.5, rely=0.5, anchor='center')

            win.update_idletasks()
            hwnd = user32.GetParent(win.winfo_id()) or win.winfo_id()

            # Make overlay truly click-through (requires WS_EX_LAYERED + WS_EX_TRANSPARENT on Windows)
            ex_style = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
            user32.SetWindowLongW(
                hwnd,
                GWL_EXSTYLE,
                ex_style | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE,
            )
            user32.SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA)
            user32.SetWindowPos(hwnd, -1, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED)
            # Exclude this black curtain from DXGI screen capture so phone still sees full live desktop
            ok = user32.SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)
            if not ok:
                print('[PrivacyScreen] Warning: SetWindowDisplayAffinity failed; hiding overlay to avoid black stream.')
                win.destroy()
                self.enabled = False
                return

            self._win = win
            self.enabled = True
            print('[PrivacyScreen] Enabled (excluded from DXGI capture)')
        else:
            self.enabled = False
            if self._win and self._win.winfo_exists():
                try:
                    self._win.destroy()
                except Exception:
                    pass
            self._win = None
            print('[PrivacyScreen] Disabled')
