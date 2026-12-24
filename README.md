# LanRemote（局域远控）

一款面向个人日常使用的**局域网低延迟远程控制软件**，让你用手机或 iPad（免安装 App，浏览器 / PWA 打开即用）流畅操控 Windows 电脑，体验接近 UU 远程 / Parsec。

---

## 核心特性

- **硬件级低延迟推流（60fps）**
  - 基于 **Windows DXGI (`ddagrab`) + NVIDIA NVENC (`h264_nvenc`)** 硬件编码，结合 `werift` WebRTC 直通转发与毫秒级突发包平滑（UDP Burst Pacing），局域网延迟约 **10~20ms**，待机无连接时 **0% 占用**。
  - 支持 **4 档画质/帧率实时无缝切换**（流畅 720p30 / 均衡 1080p60 / 超清 1080p60 / 原画 60fps）与多显示器切换；非 N 卡或特殊场景自动降级至 `GDI + NVENC` / `x264`。
- **WASAPI 系统音频同步 & 被控端静音（仅手机出声）**
  - 通过 Windows WASAPI Loopback（无阻塞异步回调，兼容 2 声道与 7.1 多声道耳机）+ Opus 20ms 低延迟编码回传系统声音。
  - 开启 **「🔕 电脑静音」** 后，自动将 Windows 默认输出路由至虚拟音频设备（电脑扬声器完全无声，手机/iPad 清晰听到电脑音乐/视频），断开或关闭时自动恢复物理扬声器并持久化防丢失。
- **被控端隐私黑屏**
  - 利用 Windows DWM `WDA_EXCLUDEFROMCAPTURE` + 鼠标穿透全屏黑幕，**电脑物理显示器全黑保护隐私**，手机端画面与操作完全不受影响；断开连接或退出程序自动解除。
- **手机 / iPad 深度手势与交互适配（PWA）**
  - **免安装、免苹果签名**：iPhone / iPad Safari 或安卓浏览器扫码即连，支持「添加到主屏幕」全屏运行。
  - **直触模式（默认）**：点哪儿鼠标直接瞬移到哪儿并点击，自带**双击防抖吸附**（轻松双击打开桌面图标/文件夹）、单指拖拽、长按右键、双指滚轮。
  - **触控板模式**：悬浮球一键切换，支持相对滑动、双击按住拖拽、双指轻点右键。
  - **双指捏合放大（1x ~ 4x）**：放大状态下直触点击依然像素级精准，右上角一键复位。
  - **仅观看模式（👁️）**：屏蔽所有误触操控，仅保留画面缩放与视野拖动。
  - **可拖拽悬浮球**：按住拖到屏幕任意角落，不遮挡任务栏。
  - **中文输入与快捷键**：支持手机输入法直接输入中文/Emoji 到电脑，内置 `Win` / `Alt+Tab` / `Ctrl+C/V/S/Z/F/W` / `此电脑` / `任务管理器` / 音量控制，方向键与退格键支持长按连发。
  - **剪贴板双向互通 & 远程电源管理**：支持手机与电脑文本互传，支持远程**锁屏 / 睡眠 / 重启 / 关机**（带二次防误触确认）。
- **Windows 系统托盘 & 一键启动**
  - 静默后台托盘运行、自动识别真实局域网 Wi-Fi/以太网 IP、弹出扫码直连窗口（含 6 位 PIN 码）、支持开机自启与单实例防重复启动。

---

## 技术架构

```text
Windows 被控端 (Host)
├── host/app.py              # 系统托盘 (pystray) + 二维码弹窗 (tkinter) + 单实例唤起 + 控制桥接
├── host/input_win.py        # Win32 SendInput (Per-Monitor DPI V2) 键鼠/中文 Unicode/剪贴板/电源控制
├── host/audio_capture.py    # WASAPI Loopback 无阻塞异步采集 -> FFmpeg Opus RTP
├── host/audio_switch.py     # COM IPolicyConfig 虚拟音频切换与物理扬声器持久化恢复
├── host/privacy_screen.py   # WDA_EXCLUDEFROMCAPTURE + WS_EX_LAYERED 防抓屏隐私黑幕
├── server/index.js          # Node.js Express + WebSocket 信令 + werift WebRTC 转发与无状态鉴权
├── server/streamer.js       # FFmpeg DXGI/NVENC 推流管理 + UDP Burst Pacing + 自动降级
└── public/                  # 零构建移动端 / iPad PWA (HTML/CSS/ES)
```

---

## 环境要求与安装

- **系统**：Windows 10 (2004+) / Windows 11
- **运行环境**：Node.js 18+、Python 3.10+、FFmpeg（建议含 `ddagrab` / `h264_nvenc` / `libopus` 的 essentials 构建，放入项目 `bin/ffmpeg.exe` 或加入系统 `PATH`）
- **可选（用于「电脑静音仅手机出声」）**：任意 Windows 虚拟音频设备（如网易虚拟音频设备、VB-Cable 等）

### 快速部署（新电脑）

1. 克隆或解压本项目后，运行 `setup.bat`（或手动执行）：
   ```powershell
   npm install
   python -m venv .venv
   .\.venv\Scripts\pip.exe install -r requirements.txt
   ```
2. 将 `ffmpeg.exe` 放到 `bin\ffmpeg.exe`（或确保 `ffmpeg` 已在系统 `PATH` 中）。
3. **放行局域网防火墙（首次必做）**：右键 `AllowFirewall.bat` → **以管理员身份运行**。

---

## 使用指南

1. **启动电脑端**：双击 `LanRemote.vbs`（或桌面快捷方式 `LanRemote 远程控制`），右下角托盘出现蓝色图标并自动弹出二维码窗口。
   - 如需查看控制台日志，可双击 `LanRemote.bat`。
2. **手机 / iPad 连接**：
   - 保持手机/iPad 与电脑处于**同一局域网（Wi-Fi）**。
   - 扫码自动填入 PIN 码并连接；连接后点击顶部 **「🔊 点击开启电脑声音」** 即可收听电脑音频。
   - **推荐**：在 Safari / Chrome 中将页面「添加到主屏幕」，获得全屏原生 App 体验。

---

## 常见问题

- **手机扫码打不开网页**：请以管理员身份运行一次 `AllowFirewall.bat`，并确认 Windows 网络配置文件为「专用网络」。
- **如何取消隐私黑屏 / 恢复扬声器**：手机端点击对应按钮、断开手机连接、或在电脑右下角托盘右键菜单点击「关闭隐私黑屏 / 恢复电脑扬声器」均可立即恢复。
- **「电脑静音」提示未检测到虚拟音频设备**：安装免费的 [VB-Cable](https://vb-audio.com/Cable/) 虚拟声卡驱动后即可使用。
