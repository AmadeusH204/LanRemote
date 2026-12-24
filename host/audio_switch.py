import ctypes
from ctypes import wintypes
import re
import threading

ole32 = ctypes.OleDLL('ole32')
ole32.CoInitializeEx.argtypes = [ctypes.c_void_p, wintypes.DWORD]
ole32.CoInitializeEx.restype = ctypes.HRESULT
ole32.CoCreateInstance.argtypes = [
    ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)
]
ole32.CoCreateInstance.restype = ctypes.HRESULT
ole32.CoTaskMemFree.argtypes = [ctypes.c_void_p]
ole32.CoTaskMemFree.restype = None

CLSCTX_ALL = 0x17
COINIT_APARTMENTTHREADED = 0x2
eRender = 0
DEVICE_STATE_ACTIVE = 0x00000001
STGM_READ = 0


class GUID(ctypes.Structure):
    _fields_ = [
        ('Data1', wintypes.DWORD),
        ('Data2', wintypes.WORD),
        ('Data3', wintypes.WORD),
        ('Data4', ctypes.c_ubyte * 8),
    ]

    @classmethod
    def from_str(cls, s: str):
        s = s.strip('{}')
        parts = s.split('-')
        d1 = int(parts[0], 16)
        d2 = int(parts[1], 16)
        d3 = int(parts[2], 16)
        b4 = bytes.fromhex(parts[3] + parts[4])
        return cls(d1, d2, d3, (ctypes.c_ubyte * 8)(*b4))


class PROPERTYKEY(ctypes.Structure):
    _fields_ = [('fmtid', GUID), ('pid', wintypes.DWORD)]


class PROPVARIANT(ctypes.Structure):
    _fields_ = [
        ('vt', wintypes.WORD),
        ('reserved1', wintypes.WORD),
        ('reserved2', wintypes.WORD),
        ('reserved3', wintypes.WORD),
        ('val', ctypes.c_void_p),
        ('pad', ctypes.c_void_p),
    ]


CLSID_MMDeviceEnumerator = GUID.from_str('{BCDE0395-E52F-467C-8E3D-C4579291692E}')
IID_IMMDeviceEnumerator = GUID.from_str('{A95664D2-9614-4F35-A746-DE8DB63617E6}')
CLSID_PolicyConfigClient = GUID.from_str('{870AF99C-171D-4F9E-AF0D-E63DF40C2BC9}')
IID_IPolicyConfig = GUID.from_str('{F8679F50-850A-41CF-9C72-430F290290C8}')
PKEY_Device_FriendlyName = PROPERTYKEY(GUID.from_str('{A45C254E-DF1C-4EFD-8020-67D146A850E0}'), 14)


def _vtable_fn(ptr, index, restype, *argtypes):
    vtable = ctypes.cast(ptr, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
    fn_type = ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)
    return fn_type(vtable[index])


def _release(ptr):
    if ptr:
        try:
            _vtable_fn(ptr, 2, wintypes.ULONG)(ptr)
        except Exception:
            pass


def _ensure_com():
    try:
        ole32.CoInitializeEx(None, COINIT_APARTMENTTHREADED)
    except Exception:
        pass


def _get_device_id(dev_ptr) -> str:
    lpwstr = ctypes.c_void_p()
    hr = _vtable_fn(dev_ptr, 5, ctypes.HRESULT, ctypes.POINTER(ctypes.c_void_p))(dev_ptr, ctypes.byref(lpwstr))
    if hr != 0 or not lpwstr.value:
        return ''
    try:
        return ctypes.wstring_at(lpwstr.value)
    finally:
        ole32.CoTaskMemFree(lpwstr)


def _get_device_name(dev_ptr) -> str:
    store = ctypes.c_void_p()
    hr = _vtable_fn(dev_ptr, 4, ctypes.HRESULT, wintypes.DWORD, ctypes.POINTER(ctypes.c_void_p))(
        dev_ptr, STGM_READ, ctypes.byref(store)
    )
    if hr != 0 or not store.value:
        return ''
    try:
        pv = PROPVARIANT()
        hr2 = _vtable_fn(store, 5, ctypes.HRESULT, ctypes.POINTER(PROPERTYKEY), ctypes.POINTER(PROPVARIANT))(
            store, ctypes.byref(PKEY_Device_FriendlyName), ctypes.byref(pv)
        )
        if hr2 == 0 and pv.vt == 31 and pv.val:  # VT_LPWSTR = 31
            name = ctypes.wstring_at(pv.val)
            ole32.CoTaskMemFree(ctypes.c_void_p(pv.val))
            return name
        return ''
    finally:
        _release(store)


def list_playback_devices():
    _ensure_com()
    enum_ptr = ctypes.c_void_p()
    hr = ole32.CoCreateInstance(
        ctypes.byref(CLSID_MMDeviceEnumerator), None, CLSCTX_ALL,
        ctypes.byref(IID_IMMDeviceEnumerator), ctypes.byref(enum_ptr)
    )
    if hr != 0 or not enum_ptr.value:
        return []
    devices = []
    coll = ctypes.c_void_p()
    try:
        hr = _vtable_fn(enum_ptr, 3, ctypes.HRESULT, wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(ctypes.c_void_p))(
            enum_ptr, eRender, DEVICE_STATE_ACTIVE, ctypes.byref(coll)
        )
        if hr != 0 or not coll.value:
            return []
        count = wintypes.UINT()
        _vtable_fn(coll, 3, ctypes.HRESULT, ctypes.POINTER(wintypes.UINT))(coll, ctypes.byref(count))
        for i in range(count.value):
            dev = ctypes.c_void_p()
            if _vtable_fn(coll, 4, ctypes.HRESULT, wintypes.UINT, ctypes.POINTER(ctypes.c_void_p))(
                coll, i, ctypes.byref(dev)
            ) == 0 and dev.value:
                try:
                    devices.append({'id': _get_device_id(dev), 'name': _get_device_name(dev)})
                finally:
                    _release(dev)
    finally:
        _release(coll)
        _release(enum_ptr)
    return devices


def get_default_playback_device():
    _ensure_com()
    enum_ptr = ctypes.c_void_p()
    hr = ole32.CoCreateInstance(
        ctypes.byref(CLSID_MMDeviceEnumerator), None, CLSCTX_ALL,
        ctypes.byref(IID_IMMDeviceEnumerator), ctypes.byref(enum_ptr)
    )
    if hr != 0 or not enum_ptr.value:
        return None
    dev = ctypes.c_void_p()
    try:
        hr = _vtable_fn(enum_ptr, 4, ctypes.HRESULT, wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(ctypes.c_void_p))(
            enum_ptr, eRender, 0, ctypes.byref(dev)
        )
        if hr != 0 or not dev.value:
            return None
        return {'id': _get_device_id(dev), 'name': _get_device_name(dev)}
    finally:
        _release(dev)
        _release(enum_ptr)


def set_default_playback_device(device_id: str) -> bool:
    if not device_id:
        return False
    _ensure_com()
    policy = ctypes.c_void_p()
    hr = ole32.CoCreateInstance(
        ctypes.byref(CLSID_PolicyConfigClient), None, CLSCTX_ALL,
        ctypes.byref(IID_IPolicyConfig), ctypes.byref(policy)
    )
    if hr != 0 or not policy.value:
        return False
    try:
        set_fn = _vtable_fn(policy, 13, ctypes.HRESULT, wintypes.LPCWSTR, wintypes.DWORD)
        ok = True
        for role in (0, 1, 2):  # eConsole, eMultimedia, eCommunications
            if set_fn(policy, device_id, role) != 0:
                ok = False
        return ok
    finally:
        _release(policy)


VIRTUAL_AUDIO_PATTERN = re.compile(
    r'虚拟音频|virtual\s*audio|vb-audio|cable\s*input|steam\s*streaming|voicemeeter',
    re.IGNORECASE,
)


def is_virtual_device(name: str) -> bool:
    return bool(name and VIRTUAL_AUDIO_PATTERN.search(name))


def find_virtual_playback_device():
    for d in list_playback_devices():
        if is_virtual_device(d['name']):
            return d
    return None


def pick_best_physical_device(preferred_id: str = ''):
    devices = [d for d in list_playback_devices() if not is_virtual_device(d['name'])]
    if not devices:
        return None
    if preferred_id:
        for d in devices:
            if d['id'] == preferred_id:
                return d
    # Prefer laptop internal / USB speakers over monitor HDMI if falling back blindly
    def _score(d):
        n = d['name'].lower()
        s = 0
        if '扬声器' in n or 'speaker' in n or 'headphone' in n or '耳机' in n:
            s += 20
        if 'senary' in n or 'realtek' in n or 'conexant' in n:
            s += 10
        if 'nvidia' in n or 'amd high definition' in n:
            s -= 5
        return s

    devices.sort(key=_score, reverse=True)
    return devices[0]


class HostAudioMuter:
    """Thread-safe controller that silences PC speakers by routing output to a virtual audio device,
    with persistent fallback recovery so Windows never gets stuck on a silent virtual endpoint."""

    def __init__(self, saved_speaker_id: str = '', on_save_speaker=None):
        self._lock = threading.Lock()
        self.muted = False
        self.original_device = None
        self.virtual_device = None
        self.saved_speaker_id = saved_speaker_id or ''
        self._on_save_speaker = on_save_speaker

        # On startup, inspect current endpoint: record it if physical, or recover if stuck on virtual!
        cur = get_default_playback_device()
        if cur:
            if not is_virtual_device(cur['name']):
                self._remember_physical(cur)
            else:
                self._restore_physical_locked()

    def _remember_physical(self, dev: dict):
        if dev and dev.get('id') and not is_virtual_device(dev.get('name', '')):
            self.original_device = dev
            if dev['id'] != self.saved_speaker_id:
                self.saved_speaker_id = dev['id']
                if self._on_save_speaker:
                    try:
                        self._on_save_speaker(dev['id'], dev['name'])
                    except Exception:
                        pass

    def _restore_physical_locked(self) -> dict:
        target = None
        active_ids = {d['id']: d for d in list_playback_devices() if not is_virtual_device(d['name'])}
        if self.original_device and self.original_device['id'] in active_ids:
            target = active_ids[self.original_device['id']]
        if not target:
            target = pick_best_physical_device(self.saved_speaker_id)
        if not target:
            self.muted = False
            return {'muted': False, 'available': False, 'error': '未找到可用的物理扬声器'}

        ok = set_default_playback_device(target['id'])
        self.muted = False
        if ok:
            self._remember_physical(target)
            print(f"[AudioMute] Restored PC physical speaker: {target['name']}")
            return {'muted': False, 'available': True, 'device': target['name']}
        return {'muted': False, 'available': True, 'error': '恢复物理扬声器失败'}

    def set_muted(self, enable: bool) -> dict:
        with self._lock:
            cur = get_default_playback_device()
            if cur and not is_virtual_device(cur['name']):
                self._remember_physical(cur)

            if enable:
                virt = find_virtual_playback_device()
                if not virt:
                    self.muted = False
                    return {'muted': False, 'available': False, 'error': '未检测到虚拟音频设备（如网易虚拟音频或 VB-Cable）'}
                if cur and cur['id'] == virt['id']:
                    self.virtual_device = virt
                    self.muted = True
                    return {'muted': True, 'available': True, 'device': virt['name']}
                if set_default_playback_device(virt['id']):
                    self.virtual_device = virt
                    self.muted = True
                    print(f"[AudioMute] Routed PC audio to virtual device: {virt['name']}")
                    return {'muted': True, 'available': True, 'device': virt['name']}
                return {'muted': False, 'available': True, 'error': '切换虚拟音频设备失败'}
            else:
                # Always ensure Windows default output is on a real physical speaker even if self.muted was out of sync!
                if not self.muted and cur and not is_virtual_device(cur['name']):
                    return {'muted': False, 'available': True, 'device': cur['name']}
                return self._restore_physical_locked()
