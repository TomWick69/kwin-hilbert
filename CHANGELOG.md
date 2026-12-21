# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-21

### Added
- **Rebranded & Forked as Hilbert** (`org.kde.kwin.hilbert`, `hilbert_animations`, `hilbert-osd`, `hilbert-tray`), originally forked from and inspired by [Alex-Bini/kwin-direktor](https://github.com/Alex-Bini/kwin-direktor) (v1.1.1), with major architectural, animation, and performance overhauls.
- **Dedicated `hilbert_animations` KWin 6 Scripted Effect**: Coordinates with zero-flash Wayland spawning (`WindowAddedGrabRole`) for smooth pop-in animations and snappy `OutExpo` geometry transitions.
- **Niri Viewport Scroll Shortcuts (`Meta+;` / `Meta+'`) & Symmetric Narrow Edge Peeking**: Halved left/right peeking slivers with automatic KWin `keepInArea(100px)` off-screen drift self-correction.
- **Custom Vim-Style Default Shortcuts**: `Meta+H/J/K/R` focus/move/resize bindings, `Meta+Y` split toggle, `Meta+P` pseudo-tile, and `Meta+Ctrl+Shift+R` config hot-reload.

### Changed
- **Deep Performance Optimization Across Entire Stack**:
  - Pooled cancellable QML timers & pre-compiled `ShortcutHandler` components (eliminates `Qt.createQmlObject` churn; live startup cut from ~715 ms to ~20 ms).
  - Pre-compiled `WindowRuleEngine` matchers, cached KWin window-list API accessor, single-pass `WindowFilter`, O(1) local Dwindle split updates, O(N) Niri `Map`-indexed lookups, and O(1) ring buffer logger.
  - Fast-guarded `frameGeometryChanged` handler (>136× faster during geometry event bursts) and 12.5× faster fullscreen exit re-tiling (`1500 ms → 120 ms`).
  - Direct `configparser` reads in `hilbert_gui.py` (replaces 48 sequential `kreadconfig6` spawns), debounced slider writes, and non-blocking async OSD notifications in `hilbert-osd`.

### Fixed
- Fixed multi-desktop bug where empty background desktops wiped the active desktop's Dwindle tree.
- Fixed Qt6 V4 `globalThis` module-scope timer wiring.
- Fixed Niri window overlaps caused by KWin's 100 px off-screen clamp (`Window::keepInArea`).
- Fixed Niri drag-move blowing up column `widthRatio` to `1.0`, maximize transitions fighting drift correction, and stale `maximizeMode = 3` flags.

---

### Upstream History (from `kwin-direktor`)

## [1.1.1] - 2026-08-11

### Added
- **Standalone PyInstaller Binaries**: Migrated the Python-based companion services (Tray Applet and OSD Daemon) to standalone, pre-compiled PyInstaller binaries for improved startup performance and cleaner installation.

### Changed
- **Tray Applet UX**: Replaced unreliable Radio Buttons with standard Dropdown ComboBoxes. Disabled the confusing "live auto-apply" behavior and added a persistent, dedicated "Apply Changes" button to the footer of the Applet to give stable, manual control over settings injection (Resolves Issue #4).
- **KWin System Settings UX**: Replaced buggy Radio Buttons with Dropdown ComboBoxes for Active Gap Tier, New Window Placement, and Window Sizing Mode. Restructured the "Columns (Niri)" tab layout for better intuitiveness.

### Fixed
- **Engine Stability**: Massively overhauled the core logic to prevent zombie listener race conditions and random KWin script unloads (Resolves crashes reported in Issue #1).
- **KWin Startup Crash**: Fixed a fatal crash on login caused by an experimental QML configuration file overriding the compositor's javascript bootstrapping process. The native `config.ui` legacy system has been restored safely.
- **Niri Layout Sizing Engine**: Fixed a core bug where the underlying layout algorithm ignored the "Window Sizing Mode" preference. It now correctly respects Fancy (100%/50%/40%), Baked (App Preferred), or Manual (Custom Slider) settings.
- **Floating Layout Drag & Drop**: Fixed critical bugs preventing windows from being manually resized or moved while in Floating Mode (Resolves Issue #3).

## [1.1.0] - 2026-08-08

### Added
- **Niri Scrollable Columns Layout**: Introduced an infinite-horizontal canvas layout with native vertical stacking, proportional resizing (`heightRatios`), and configurable default column widths (1, 2, and 3+ window percentages).
- **Niri Scroll Modes**: Added configuration options for standard Niri strictly-centered scrolling versus Karousel-style pair-centering.
- **Niri Edge Clamping**: Added a configuration toggle to restrict the viewport from scrolling past the boundaries of the grid.
- **Interactive Stack Management**: Added `Meta+[` and `Meta+]` shortcuts to intuitively consume (pull in) or expel windows from adjacent columns.
- **Secondary Monitor Fallbacks**: Newly connected monitors automatically default to the `floating` layout to prevent intrusive auto-tiling during presentations or docking.
- **Modular Architecture Engine**: Completely refactored the legacy layout algorithms into distinct `core/`, `layouts/`, and `utils/` components for future maintainability.
- **Liveness Watchdog**: Implemented a self-healing crash interceptor for KWin scripting failures.
- **Settings Dashboard UI**: Fully populated the Qt/QML Tray Applet with every single KWin script setting, slider, and logic toggle.

### Changed
- **CPU Optimization**: Extracted inline Regex evaluation inside the `WindowFilter` hotpath to a static class variable, significantly reducing CPU spikes and garbage collection delays during rapid window resizing.
- **Targeted Retiling**: Hilbert now explicitly retiles only the surface (monitor + virtual desktop) that received the window event, drastically lowering overhead compared to global retiles.
- **Dynamic Spawn Timeouts**: Swapped static 160ms wait timers for a dynamic geometry listener with exponential backoff (max 2000ms) to better support slow-loading Flatpak applications.

### Fixed
- **Community Issue Resolutions**: Resolved several user-reported GitHub issues related to window placement, ghost windows, and layout swapping edge cases.
- **Maximized State Persistance**: Fixed a bug where switching virtual desktops would strip the maximized state from natively maximized windows and force them into the tiling grid.
- **Ghost Windows (Zombie Race Condition)**: Fixed a race condition where closed windows were leaving invisible tiles behind, causing layout gaps.
- **Window Spawn Placement**: Fixed an issue where new windows did not respect insertion hierarchy; configurable placement (Left, Right, Start, End) is now fully enforced.
- **Vertical Sub-split Sorting**: Fixed a bug in the layout renderer where directional shortcuts (Up/Down) were failing to properly swap tiles in the active column.

### Known Issues
- **Dangling KWin Script Installations**: There is an open GitHub issue regarding unexpected behavior after installation/uninstallation. This appears to be a user-side Plasma caching issue; when upgrading or completely uninstalling KWin scripts, users must often log out and log back into their Wayland session to fully clear KWin's internal cache.
