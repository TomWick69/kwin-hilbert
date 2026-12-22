<div align="center">
  <img src="Assets/banner.png" alt="Hilbert Banner" width="100%">

  <h1>Hilbert</h1>

  [![KDE Plasma 6](https://img.shields.io/badge/KDE_Plasma-6.0+-blue?logo=kde&style=flat-square)](#)
  [![Wayland First](https://img.shields.io/badge/Wayland-First-brightgreen?logo=wayland&style=flat-square)](#)
  [![Inspired by kwin-direktor](https://img.shields.io/badge/Inspired_by-kwin--direktor-38bdf8?logo=github&style=flat-square)](https://github.com/Alex-Bini/kwin-direktor)
  [![License: GPL-3.0](https://img.shields.io/badge/License-GPL_3.0-purple?style=flat-square)](LICENSE)

  **A high-performance, zero-flash, Wayland-first tiling window manager for KDE Plasma 6.**
  <br>
  <sub>Originally forked from and inspired by <a href="https://github.com/Alex-Bini/kwin-direktor">kwin-direktor</a> by Alex-Bini.</sub>
</div>

---

## Why Hilbert?

Traditional tiling scripts on KDE often fight the compositor, causing full-screen spawn flashes, sluggish retiling, geometry drift, and noisy popups on Wayland.

**Hilbert** pairs a deeply optimized KWin 6 tiling engine with a dedicated `hilbert_animations` KWin scripted effect and lightweight companion daemons (`hilbert-tray` and `hilbert-osd`):

- **Zero-Flash Wayland Spawning & Smooth Animations**: Coordinates KWin's `WindowAddedGrabRole` via `hilbert_animations` so newly spawned tiled windows pop in cleanly inside their final tile while existing windows glide into place with a snappy `OutExpo` curve.
- **Engineered for Low Latency**: Pre-compiled rule matchers, pooled cancellable QML timers, cached KWin C++ API accessors, O(1) Dwindle tree insertion splits, O(N) Niri grid lookups, single-pass window filtering, and instant virtual desktop switching.
- **Four Dynamic Layout Engines**:
  - **Dwindle (Hyprland)**: Persistent Fibonacci spiral binary tree with directional split toggling, border drag-resizing, and drag-to-reorder.
  - **Scrollable Columns (Niri)**: Infinite horizontal strip with Center Pairs / Strict Center / Lazy scrolling, symmetric narrow edge peeking, vertical column stacking (`consume`/`expel`), and automatic KWin off-screen drift self-correction.
  - **Master & Stack**: Classic master pane on the left with a vertical stack on the right and instant master promotion.
  - **All Floating**: Untiles windows with centered cascaded placement and full keyboard nudge, resize, and maximize support.
- **Silent, Keyboard-First Ergonomics**: Every tiling action—including native `Meta + F` maximize/restore—works purely from the keyboard with zero notification spam.
- **Dynamic 3-Tier Gap Engine**: Unified padding, simple inner/outer gaps, or independent directional gaps.
- **Native Tray Settings & Watchdog**: `hilbert-tray` provides a Kirigami Settings Dashboard (with fast direct KConfig reads and debounced writes), while `hilbert-osd` applies `rules.json` as you save it and provides rotating logs, crash alerts, and a liveness watchdog.

---

## Layout Demos & Videos

<sub>Recorded live on KDE Plasma 6 (Wayland) using 100% keyboard-driven tiling controls.</sub>

<div align="center">
  <img src="Assets/layouts/Layouts.gif" alt="Cycling Between All Hilbert Layouts" width="100%">
  <br>
  <sub>
    Full 60fps Showcase: <a href="Assets/layouts/Hilbert-Preview.mp4"><b>Hilbert-Preview.mp4</b></a>
    &nbsp;•&nbsp;
    Layout Cycling Video: <a href="Assets/layouts/Layouts.mp4"><b>Layouts.mp4</b></a>
  </sub>
</div>

<br>

| Dwindle (Hyprland) | Scrollable Columns (Niri) |
| :---: | :---: |
| <img src="Assets/layouts/Dwindle.gif" alt="Dwindle Layout Demo" width="100%"> | <img src="Assets/layouts/Columns.gif" alt="Scrollable Columns (Niri) Layout Demo" width="100%"> |
| Fibonacci spiral tree, split toggle (`Meta+Y`), neighbor swap, resize & maximize (`Meta+F`)<br>[60fps MP4](Assets/layouts/Dwindle.mp4) • [PNG](Assets/layouts/Dwindle.png) | Infinite horizontal strip, symmetric narrow edge peeks, consume/expel stacks<br>[60fps MP4](Assets/layouts/Columns.mp4) • [PNG](Assets/layouts/Columns.png) |

| Master & Stack | All Floating |
| :---: | :---: |
| <img src="Assets/layouts/MasterStack.gif" alt="Master & Stack Layout Demo" width="100%"> | <img src="Assets/layouts/Floating.gif" alt="All Floating Layout Demo" width="100%"> |
| Primary master pane + vertical stack, instant promote (`Meta+Return`) & resize<br>[60fps MP4](Assets/layouts/MasterStack.mp4) • [PNG](Assets/layouts/MasterStack.png) | Centered cascaded untiling, keyboard nudge/resize, maximize & return to tiled<br>[60fps MP4](Assets/layouts/Floating.mp4) • [PNG](Assets/layouts/Floating.png) |

---

## Architecture

| Component | Role |
| :--- | :--- |
| `org.kde.kwin.hilbert` | Core KWin 6 declarative tiling engine (`Dwindle`, `Niri`, `Master & Stack`, `Floating`) |
| `hilbert_animations` | Companion KWin 6 scripted effect for zero-flash tiled pop-in and `OutExpo` geometry glides |
| `hilbert-tray` | System tray applet & Kirigami Settings Dashboard (`~/.config/autostart/hilbert-tray.desktop`) |
| `hilbert-osd` | User systemd companion service (`hilbert-osd.service`) that loads `rules.json`, keeps rotating logs, shows crash alerts, and restarts Hilbert if KWin drops it |

---

## Installation

### Requirements
- KDE Plasma **6.0+** on **Wayland** (`kpackagetool6`, `qdbus6`, `kwriteconfig6`)
- Python 3 and PyQt6 (for the companions `hilbert-osd` and `hilbert-tray`)

On Arch Linux:
```bash
sudo pacman -S --needed python-pyqt6 qt6-tools
```

### From Source (Recommended)
1. **Clone the repository:**
```bash
git clone https://github.com/TomWick69/kwin-hilbert.git
cd kwin-hilbert
```
2. **Build, install, and live-reload into KWin 6:**
```bash
./package.sh --live-reload
```
This builds `hilbert.kwinscript`, installs/upgrades it via `kpackagetool6`, installs and enables the `hilbert_animations` KWin effect, installs the `hilbert-osd.service` user systemd unit and tray autostart entry, and live-reloads everything into your running KWin session without logging out. `./package.sh` without an option only builds the file.

### From a Release Archive
Extract the whole release ZIP and run:
```bash
./install.sh
```
Hilbert starts right away, without logging out.

---

## Default Shortcuts

All 26 shortcuts are registered under **System Settings → Keyboard → Shortcuts → KWin** and can be customized freely. The defaults avoid the keys that Plasma itself uses, such as `Meta + L` (lock screen), `Meta + P` (switch displays) and `Meta + R` (Spectacle). Keybind presses operate silently without sending notification popups.

### General & Window State
| Shortcut | Action |
| :--- | :--- |
| `Meta + Space` | Cycle layout on current monitor (`Dwindle` → `Columns (Niri)` → `Master & Stack` → `All Floating`) |
| `Meta + F` | Toggle maximize / restore focused window (exits fullscreen if fullscreen) |
| `Meta + Shift + F` | Toggle floating for focused window |
| `Meta + Shift + Space` | Toggle desktop isolation (per-desktop vs shared monitor layout) |
| `Meta + Shift + P` | Pause / resume tiling engine |
| `Meta + Ctrl + Shift + R` | Hot-reload Hilbert configuration & rules |

### Focus, Move & Resize
| Action | Left | Down | Up | Right |
| :--- | :---: | :---: | :---: | :---: |
| **Focus** | `Meta + H` | `Meta + J` | `Meta + K` | `Meta + N` |
| **Move / Swap** | `Meta + Shift + H` | `Meta + Shift + J` | `Meta + Shift + K` | `Meta + Shift + N` |
| **Resize** | `Meta + Ctrl + H` *(width -)* | `Meta + Ctrl + J` *(height -)* | `Meta + Ctrl + K` *(height +)* | `Meta + Ctrl + N` *(width +)* |

### Layout-Specific Controls
| Layout | Shortcut | Action |
| :--- | :--- | :--- |
| **Dwindle** | `Meta + Y` | Toggle split direction (horizontal ↔ vertical) |
| **Dwindle** | `Meta + Shift + Y` | Toggle pseudo-tiling mode |
| **Main Tile** | `Meta + Return` | Make the focused window the master, or in Dwindle swap it with the largest tile (press again to swap back) |
| **Columns (Niri)** | `Meta + ;` / `Meta + '` | Scroll columns left / right |
| **Columns (Niri)** | `Meta + [` / `Meta + ]` | Consume / expel window left / right |
| **Columns (Niri)** | `Meta + ,` | Consume window into column |

---

## Configuration & Diagnostics

- **GUI Settings**: Open the **Hilbert** system tray dashboard or **System Settings → Window Management → KWin Scripts → Hilbert**.
- **Custom Window Rules**: `~/.config/hilbert/rules.json`. Changes apply as soon as you save the file, as long as `hilbert-osd` is running. See [Documentation/Hilbert.md](Documentation/Hilbert.md#5-customization--configuration-pathways) for the format.
- **Documentation**: See [Documentation/Hilbert.md](Documentation/Hilbert.md) and [CHANGELOG.md](CHANGELOG.md).
- **Logs**:
  - KWin live log: `journalctl --user -u plasma-kwin_wayland | grep -i "Hilbert"`
  - Rotating file log: `~/.config/hilbert/hilbert.log`
  - Companion logs: `~/.config/hilbert/hilbert-osd.log` and `~/.config/hilbert/hilbert-tray.log`

---

## Uninstallation

```bash
./install.sh --uninstall
```
This stops and removes everything that Hilbert installed, including its shortcuts and settings. Your rules and logs stay in `~/.config/hilbert`; delete that folder if you no longer need them.

---

## Inspiration, Credits & License

### Primary Inspiration & Upstream Base
Huge credit and thanks to **[Alex-Bini](https://github.com/Alex-Bini)** and the contributors of **[kwin-direktor](https://github.com/Alex-Bini/kwin-direktor)**. Hilbert started as a fork of **Direktor** and builds directly upon its KWin 6 architecture, zero-flash animation concept, and multi-layout vision—expanded with deep engine optimizations, Niri symmetric narrow-peek drift correction, native maximize/restore handling, silent keyboard-first controls, and new branding.

### Additional Inspiration
- **[Krohnkite](https://github.com/esjeon/krohnkite)** / **[Plasma 6 Fork](https://github.com/anametologin/krohnkite)** — pioneering dynamic tiling for KWin
- **[Karousel](https://github.com/peterfajdiga/karousel)** — scrolling tiling ergonomics on KDE
- **[Hyprland](https://hyprland.org/)** & **[Niri](https://github.com/YaLTeR/niri)** — Dwindle Fibonacci spiral and scrollable column layout philosophies

### License
Hilbert is free software licensed under the **GNU General Public License v3.0 or later (GPL-3.0-or-later)** — see [LICENSE](LICENSE) and [LICENSE.md](LICENSE.md) for full terms and upstream copyright notices.
