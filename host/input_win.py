import ctypes
from ctypes import wintypes
import time

user32 = ctypes.WinDLL('user32', use_last_error=True)
kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)

# Enable Per-Monitor DPI Awareness V2 so coordinates match physical screen pixels
try:
    user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
except Exception:
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        pass

INPUT_MOUSE = 0
INPUT_KEYBOARD = 1

MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_MIDDLEDOWN = 0x0020
MOUSEEVENTF_MIDDLEUP = 0x0040
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_HWHEEL = 0x1000
MOUSEEVENTF_VIRTUALDESK = 0x4000
MOUSEEVENTF_ABSOLUTE = 0x8000

KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004

SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79

ES_SYSTEM_REQUIRED = 0x00000001
ES_DISPLAY_REQUIRED = 0x00000002

CF_UNICODETEXT = 13
GMEM_MOVEABLE = 0x0002

ULONG_PTR = ctypes.c_uint64 if ctypes.sizeof(ctypes.c_void_p) == 8 else ctypes.c_uint32


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ('dx', wintypes.LONG),
        ('dy', wintypes.LONG),
        ('mouseData', wintypes.DWORD),
        ('dwFlags', wintypes.DWORD),
        ('time', wintypes.DWORD),
        ('dwExtraInfo', ULONG_PTR),
    ]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ('wVk', wintypes.WORD),
        ('wScan', wintypes.WORD),
        ('dwFlags', wintypes.DWORD),
        ('time', wintypes.DWORD),
        ('dwExtraInfo', ULONG_PTR),
    ]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ('uMsg', wintypes.DWORD),
        ('wParamL', wintypes.WORD),
        ('wParamH', wintypes.WORD),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [('mi', MOUSEINPUT), ('ki', KEYBDINPUT), ('hi', HARDWAREINPUT)]


class INPUT(ctypes.Structure):
    _anonymous_ = ('u',)
    _fields_ = [('type', wintypes.DWORD), ('u', _INPUT_UNION)]


user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int]
user32.SendInput.restype = wintypes.UINT


class MONITORINFOEXW(ctypes.Structure):
    _fields_ = [
        ('cbSize', wintypes.DWORD),
        ('rcMonitor', wintypes.RECT),
        ('rcWork', wintypes.RECT),
        ('dwFlags', wintypes.DWORD),
        ('szDevice', wintypes.WCHAR * 32),
    ]


MONITORENUMPROC = ctypes.WINFUNCTYPE(
    wintypes.BOOL, wintypes.HMONITOR, wintypes.HDC, ctypes.POINTER(wintypes.RECT), wintypes.LPARAM
)


def _send_inputs(inputs):
    if not inputs:
        return
    arr = (INPUT * len(inputs))(*inputs)
    user32.SendInput(len(inputs), arr, ctypes.sizeof(INPUT))


def enum_monitors():
    monitors = []

    def _cb(hmon, hdc, lprect, lparam):
        info = MONITORINFOEXW()
        info.cbSize = ctypes.sizeof(MONITORINFOEXW)
        if user32.GetMonitorInfoW(hmon, ctypes.byref(info)):
            r = info.rcMonitor
            primary = bool(info.dwFlags & 1)
            idx = len(monitors)
            monitors.append({
                'index': idx,
                'left': r.left,
                'top': r.top,
                'width': r.right - r.left,
                'height': r.bottom - r.top,
                'primary': primary,
                'name': f'显示器 {idx + 1}' + (' (主屏)' if primary else ''),
            })
        return True

    user32.EnumDisplayMonitors(0, 0, MONITORENUMPROC(_cb), 0)
    if not monitors:
        w = user32.GetSystemMetrics(0)
        h = user32.GetSystemMetrics(1)
        monitors.append({
            'index': 0, 'left': 0, 'top': 0, 'width': w, 'height': h,
            'primary': True, 'name': '主显示器'
        })
    # Sort so primary monitor is index 0 (matches ddagrab output_idx=0 in most setups)
    monitors.sort(key=lambda m: (not m['primary'], m['left'], m['top']))
    for i, m in enumerate(monitors):
        m['index'] = i
        m['name'] = f'显示器 {i + 1}' + (' (主屏)' if m['primary'] else '')
    return monitors


def mouse_move_rel(dx: float, dy: float):
    ix = int(round(dx))
    iy = int(round(dy))
    if ix == 0 and iy == 0:
        return
    inp = INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(dx=ix, dy=iy, dwFlags=MOUSEEVENTF_MOVE))
    _send_inputs([inp])


def mouse_move_abs(nx: float, ny: float, monitor_index: int = 0):
    nx = max(0.0, min(1.0, float(nx)))
    ny = max(0.0, min(1.0, float(ny)))

    monitors = enum_monitors()
    mon = monitors[monitor_index] if 0 <= monitor_index < len(monitors) else monitors[0]

    vx = user32.GetSystemMetrics(SM_XVIRTUALSCREEN)
    vy = user32.GetSystemMetrics(SM_YVIRTUALSCREEN)
    vw = max(1, user32.GetSystemMetrics(SM_CXVIRTUALSCREEN))
    vh = max(1, user32.GetSystemMetrics(SM_CYVIRTUALSCREEN))

    px = mon['left'] + nx * mon['width']
    py = mon['top'] + ny * mon['height']

    abs_x = int(round(((px - vx) * 65535.0) / max(1, vw - 1)))
    abs_y = int(round(((py - vy) * 65535.0) / max(1, vh - 1)))
    abs_x = max(0, min(65535, abs_x))
    abs_y = max(0, min(65535, abs_y))

    inp = INPUT(
        type=INPUT_MOUSE,
        mi=MOUSEINPUT(
            dx=abs_x,
            dy=abs_y,
            dwFlags=MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        ),
    )
    _send_inputs([inp])


def mouse_button(button: str, action: str):
    down_map = {
        'left': MOUSEEVENTF_LEFTDOWN,
        'right': MOUSEEVENTF_RIGHTDOWN,
        'middle': MOUSEEVENTF_MIDDLEDOWN,
    }
    up_map = {
        'left': MOUSEEVENTF_LEFTUP,
        'right': MOUSEEVENTF_RIGHTUP,
        'middle': MOUSEEVENTF_MIDDLEUP,
    }
    btn = button if button in down_map else 'left'
    if action == 'down':
        _send_inputs([INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(dwFlags=down_map[btn]))])
    elif action == 'up':
        _send_inputs([INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(dwFlags=up_map[btn]))])
    elif action == 'click':
        _send_inputs([
            INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(dwFlags=down_map[btn])),
            INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(dwFlags=up_map[btn])),
        ])
    elif action == 'dblclick':
        _send_inputs([
            INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(dwFlags=down_map[btn])),
            INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(dwFlags=up_map[btn])),
        ])
        time.sleep(0.04)
        _send_inputs([
            INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(dwFlags=down_map[btn])),
            INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(dwFlags=up_map[btn])),
        ])


def mouse_wheel(dx: float = 0, dy: float = 0):
    inputs = []
    if dy:
        delta = int(round(dy))
        inputs.append(
            INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(mouseData=wintypes.DWORD(delta & 0xFFFFFFFF), dwFlags=MOUSEEVENTF_WHEEL))
        )
    if dx:
        delta = int(round(dx))
        inputs.append(
            INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(mouseData=wintypes.DWORD(delta & 0xFFFFFFFF), dwFlags=MOUSEEVENTF_HWHEEL))
        )
    _send_inputs(inputs)


# Mapping from Web KeyboardEvent.code (and common names) -> (VK code, is_extended)
VK_MAP = {
    'Backspace': (0x08, False),
    'Tab': (0x09, False),
    'Enter': (0x0D, False),
    'NumpadEnter': (0x0D, True),
    'ShiftLeft': (0xA0, False),
    'ShiftRight': (0xA1, False),
    'Shift': (0x10, False),
    'ControlLeft': (0xA2, False),
    'ControlRight': (0xA3, True),
    'Control': (0x11, False),
    'AltLeft': (0xA4, False),
    'AltRight': (0xA5, True),
    'Alt': (0x12, False),
    'Pause': (0x13, False),
    'CapsLock': (0x14, False),
    'Escape': (0x1B, False),
    'Space': (0x20, False),
    'PageUp': (0x21, True),
    'PageDown': (0x22, True),
    'End': (0x23, True),
    'Home': (0x24, True),
    'ArrowLeft': (0x25, True),
    'ArrowUp': (0x26, True),
    'ArrowRight': (0x27, True),
    'ArrowDown': (0x28, True),
    'PrintScreen': (0x2C, True),
    'Insert': (0x2D, True),
    'Delete': (0x2E, True),
    'MetaLeft': (0x5B, True),
    'MetaRight': (0x5C, True),
    'Meta': (0x5B, True),
    'ContextMenu': (0x5D, True),
    'Semicolon': (0xBA, False),
    'Equal': (0xBB, False),
    'Comma': (0xBC, False),
    'Minus': (0xBD, False),
    'Period': (0xBE, False),
    'Slash': (0xBF, False),
    'Backquote': (0xC0, False),
    'BracketLeft': (0xDB, False),
    'Backslash': (0xDC, False),
    'BracketRight': (0xDD, False),
    'Quote': (0xDE, False),
    'AudioVolumeMute': (0xAD, True),
    'AudioVolumeDown': (0xAE, True),
    'AudioVolumeUp': (0xAF, True),
    'MediaPlayPause': (0xB3, True),
}

for _i in range(26):
    _ch = chr(ord('A') + _i)
    VK_MAP[f'Key{_ch}'] = (ord(_ch), False)
for _i in range(10):
    VK_MAP[f'Digit{_i}'] = (ord('0') + _i, False)
for _i in range(1, 13):
    VK_MAP[f'F{_i}'] = (0x6F + _i, False)


def _key_input(vk: int, extended: bool, is_up: bool):
    flags = 0
    if extended:
        flags |= KEYEVENTF_EXTENDEDKEY
    if is_up:
        flags |= KEYEVENTF_KEYUP
    return INPUT(type=INPUT_KEYBOARD, ki=KEYBDINPUT(wVk=vk, dwFlags=flags))


def send_key(code: str, action: str = 'press'):
    entry = VK_MAP.get(code)
    if not entry:
        return
    vk, ext = entry
    if action == 'down':
        _send_inputs([_key_input(vk, ext, False)])
    elif action == 'up':
        _send_inputs([_key_input(vk, ext, True)])
    else:
        _send_inputs([_key_input(vk, ext, False), _key_input(vk, ext, True)])


def send_shortcut(keys: list):
    resolved = [VK_MAP[k] for k in keys if k in VK_MAP]
    if not resolved:
        return
    down_inputs = [_key_input(vk, ext, False) for vk, ext in resolved]
    up_inputs = [_key_input(vk, ext, True) for vk, ext in reversed(resolved)]
    _send_inputs(down_inputs)
    time.sleep(0.03)
    _send_inputs(up_inputs)


def send_unicode_text(text: str):
    if not text:
        return
    inputs = []
    # Encode as UTF-16LE code units so surrogate pairs (emoji) also work cleanly
    raw = text.encode('utf-16-le')
    for i in range(0, len(raw), 2):
        code_unit = int.from_bytes(raw[i:i + 2], 'little')
        if code_unit == 0x000A:  # newline -> Enter
            inputs.append(_key_input(0x0D, False, False))
            inputs.append(_key_input(0x0D, False, True))
        elif code_unit == 0x000D:
            continue
        else:
            inputs.append(INPUT(type=INPUT_KEYBOARD, ki=KEYBDINPUT(wVk=0, wScan=code_unit, dwFlags=KEYEVENTF_UNICODE)))
            inputs.append(
                INPUT(type=INPUT_KEYBOARD, ki=KEYBDINPUT(wVk=0, wScan=code_unit, dwFlags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP))
            )
    _send_inputs(inputs)


def release_all_buttons():
    """Safety net to release any potentially stuck mouse buttons or modifier keys."""
    inputs = [
        INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(dwFlags=MOUSEEVENTF_LEFTUP)),
        INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(dwFlags=MOUSEEVENTF_RIGHTUP)),
        INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(dwFlags=MOUSEEVENTF_MIDDLEUP)),
    ]
    for code in ('ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft'):
        vk, ext = VK_MAP[code]
        inputs.append(_key_input(vk, ext, True))
    _send_inputs(inputs)


def wake_screen():
    try:
        kernel32.SetThreadExecutionState(ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED)
        _send_inputs([
            INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(dx=1, dy=0, dwFlags=MOUSEEVENTF_MOVE)),
            INPUT(type=INPUT_MOUSE, mi=MOUSEINPUT(dx=-1, dy=0, dwFlags=MOUSEEVENTF_MOVE)),
        ])
    except Exception:
        pass


def lock_workstation():
    try:
        user32.LockWorkStation()
        return True
    except Exception:
        return False


def sleep_pc():
    try:
        powrprof = ctypes.WinDLL('powrprof', use_last_error=True)
        powrprof.SetSuspendState(False, False, False)
        return True
    except Exception:
        return False


def get_clipboard() -> str:
    for _ in range(5):
        if user32.OpenClipboard(0):
            try:
                handle = user32.GetClipboardData(CF_UNICODETEXT)
                if not handle:
                    return ''
                ptr = kernel32.GlobalLock(handle)
                if not ptr:
                    return ''
                try:
                    return ctypes.wstring_at(ptr)
                finally:
                    kernel32.GlobalUnlock(handle)
            finally:
                user32.CloseClipboard()
        time.sleep(0.03)
    return ''


def set_clipboard(text: str) -> bool:
    data = (text + '\0').encode('utf-16-le')
    for _ in range(5):
        if user32.OpenClipboard(0):
            try:
                user32.EmptyClipboard()
                hmem = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(data))
                if not hmem:
                    return False
                ptr = kernel32.GlobalLock(hmem)
                if not ptr:
                    kernel32.GlobalFree(hmem)
                    return False
                ctypes.memmove(ptr, data, len(data))
                kernel32.GlobalUnlock(hmem)
                user32.SetClipboardData(CF_UNICODETEXT, hmem)
                return True
            finally:
                user32.CloseClipboard()
        time.sleep(0.03)
    return False
