# Hilbert: Complete Architectural & User Documentation

**Hilbert** is a native, Wayland-first, high-performance tiling window manager and layout controller for KDE Plasma 6 (`KWin`). It is forked from and inspired by **[kwin-direktor](https://github.com/Alex-Bini/kwin-direktor)** by Alex-Bini and the Direktor contributors, expanded with a dedicated `hilbert_animations` KWin effect, zero-flash Wayland spawning, narrow-peek Niri columns, and extensive performance optimizations.

Unlike legacy X11 scripts that force absolute pixel coordinates (`window.geometry = {x,y,w,h}`), Hilbert acts as the **Director** while KWin acts as the **Animator**: it computes exact grid cells and assigns windows to them (`GeometryUtils.assignWindowRect`), and KWin's effects animate the move.

---

## 1. Core Features & Recent Additions

### A. Supercharged Differential Hot-Reload
* **Zero Session Restart:** Settings from `kwinrc` and rules from `rules.json` are loaded without restarting KWin (which would log you out of Wayland).
* **When it happens:** On **Apply** in System Settings or the tray, when you save `rules.json` while `hilbert-osd` is running, and on `Meta+Ctrl+Shift+R`. If the shortcut finds nothing new, Hilbert says so on screen.
* **Differential Lifecycle Evaluation:** Re-evaluates every open window against the updated rules. If a rule changes a window from `tile` to `float` or `ignore` (or vice versa), Hilbert untiles or tiles the affected windows immediately.

### B. Floating Window Placement (`GeometryUtils.centerAndOptimizeFloatingWindow`)
* When a window goes from tiled to floating (`Meta+Shift+F`, or a rule that starts to apply):
  * **Remembered Place:** If you had it floating before, it returns to where you left it.
  * **Own Size:** Otherwise it is centered on its monitor at the size it had before it was tiled.
  * **Comfortable Size:** If that size is unknown, tiny or nearly the whole screen, it gets about 62% × 65% of the usable area.
  * **App Preferences:** The application's `minSize` and `maxSize` are respected.

### C. Three Gap Tiers
Choose the active tier in **System Settings > Window Management > KWin Scripts > Hilbert > Configure > Gaps**, or in the tray. It applies to every layout:
* **Unified:** One size for everything (`globalPadding`).
* **Simple:** One size around the edge (`simpleOuterGap`), one between windows (`simpleInnerGap`).
* **User Defined:** Top, bottom, left and right edge, plus vertical and horizontal inner gaps, each on its own.

### D. Logs
KWin scripts cannot write files, so Hilbert writes to KWin's log in the systemd journal. Window titles are never logged.
* **Live:** `journalctl --user -u plasma-kwin_wayland -f | grep Hilbert`
* **File:** `hilbert-osd` copies these lines to `~/.config/hilbert/hilbert.log`, which only you can read. A new file is started at 5 MB, and one old file is kept.
* **Tray:** The settings window shows the last lines of that file.

### E. Notifications
Tiling actions, layout changes and shortcuts are silent. You only see a message when something needs your attention: a mistake in `rules.json`, a reload that found nothing new, a script error, or a restart by the watchdog. **Notification Style** (tab **Hilbert-OSD**) decides whether `hilbert-osd` shows them as Plasma's on-screen display, as a notification, or both.

### F. Watchdog
`hilbert-osd` checks every 15 seconds that KWin still runs Hilbert, and loads it again if not. After 3 restarts within 10 minutes it gives up and tells you. It stops by itself when you turn Hilbert off in System Settings.

---

## 2. Event-Driven Tiling Lifecycle (No Polling)

Hilbert is **100% event-driven** and does **not** poll or run on a continuous `setInterval` timer. It calculates and retiles window positions exactly when needed:
1. **Window Add / Remove / Minimize / Unminimize:** Triggered instantly via `workspace.windowAdded`, `workspace.windowRemoved`, or `window.minimizedChanged`.
2. **Active Window Focus Change:** Triggered via `workspace.windowActivated` to update directional focus constraints, active Niri scrollable column centering, and promotion checks.
3. **Interactive User Drag & Resize:** While a window is being dragged or resized (`isInteractiveMoveResize`), Hilbert pauses automatic retiling. Once the mouse is released (`interactiveMoveResizeFinished`), Hilbert moves exactly the border that you dragged and retiles the monitor once.
4. **Layout or Split Direction Toggling:** Triggered on demand via shortcuts (`Meta+Space`, `Meta+Y`).
5. **Monitor Hotplug / Virtual Desktop or Activity Switch:** Triggered when `workspace.screensChanged`, `workspace.currentDesktopChanged` or `workspace.currentActivityChanged` fires. After a hotplug, windows return to the monitor they were on.
6. **Hot-Reload:** Triggered when `Meta+Ctrl+Shift+R` is pressed or KWin's settings change (`options.configChanged`).

---

## 3. Shortcuts & Actions

### A. Actions

| Action | Description | Default Shortcut |
| :--- | :--- | :--- |
| `focus_left` / `_down` / `_up` / `_right` | Focus the next window in that direction | `Meta+H` / `J` / `K` / `N` |
| `move_left` / `_down` / `_up` / `_right` | Swap with the neighbor in that direction; moves a floating window | `Meta+Shift+H` / `J` / `K` / `N` |
| `decrease_width` / `decrease_height` / `increase_height` / `increase_width` | Resize the active window | `Meta+Ctrl+H` / `J` / `K` / `N` |
| `cycle_layout` | Next layout on the current monitor | `Meta+Space` |
| `toggle_floating` | Tiled ↔ floating | `Meta+Shift+F` |
| `toggle_maximize` | Maximized ↔ restored; leaves fullscreen | `Meta+F` |
| `promote_master` | Make the active window the master, or in Dwindle swap it with the largest tile and back | `Meta+Return` |
| `togglesplit` | Dwindle: switch the split direction | `Meta+Y` |
| `pseudotile` | Dwindle: keep the window's own size inside its tile | `Meta+Shift+Y` |
| `scroll_left` / `scroll_right` | Columns: scroll the view | `Meta+;` / `Meta+'` |
| `consume_left` / `consume_right` | Columns: move the window into or out of the column on that side | `Meta+[` / `Meta+]` |
| `consume_into_column` | Columns: pull a window into this column | `Meta+,` |
| `toggle_desktop_isolation` | One layout per virtual desktop ↔ one shared by all | `Meta+Shift+Space` |
| `toggle_pause` | Pause or resume tiling | `Meta+Shift+P` |
| `reload_config` | Hot-reload settings and rules | `Meta+Ctrl+Shift+R` |
| `set_layout <id>` | Switch to `dwindle`, `niri-scrollable`, `master-stack` or `floating` | Custom shortcut |
| `set_padding <px>` | Set all gaps until the next reload | Custom shortcut |

### B. Change the Keys
Open **System Settings > Keyboard > Shortcuts > KWin** and look for the entries that start with `Hilbert:`. If a key is already used by something else, Plasma does not give it to Hilbert, so check there first when a shortcut does nothing.

### C. Add Custom Shortcuts
1. In **System Settings > Window Management > KWin Scripts > Hilbert > Configure > Advanced**, or in the tray, add one line per shortcut:
   ```text
   # bind = Name, action [argument]
   bind = Dwindle Layout, set_layout dwindle
   bind = Big Gaps, set_padding 24
   ```
2. Apply, then give `Hilbert: Dwindle Layout` a key in **System Settings > Keyboard > Shortcuts > KWin**. The key belongs to the name, so keep the name when you change the action.

### D. Run an Action from a Terminal or Script
KWin 6 scripts cannot offer their own D-Bus interface, but every shortcut can be triggered through KDE's shortcut service, even if it has no key:
```bash
qdbus6 org.kde.kglobalaccel /component/kwin invokeShortcut hilbert_toggle_floating
```
Built-in actions are called `hilbert_<action>`. Custom ones are called `hilbert_custom_<name>`, in lower case and with `_` for spaces, such as `hilbert_custom_dwindle_layout`.

---

## 4. Limitations, Quirks & Sandboxing Notes

1. **KWin JavaScript Sandboxing (No filesystem access):**
   * KWin scripts cannot read or write files.
   * *Our Workaround:* `hilbert-osd` checks `rules.json` once per second and copies it into Hilbert's settings when it changes. The tray's **Apply** button does the same. Without either of them, changes to `rules.json` do not reach Hilbert.
2. **Wayland Coordinate Isolation vs. X11:**
   * In Wayland, windows do not know their absolute global screen coordinates. Moving or resizing windows across multiple monitors must respect exact monitor boundaries (`clientArea(0, screen, desktop)`).
   * *Our Workaround:* `GeometryUtils.assignWindowRect` enforces strict geometry clipping so windows never spill over borders or overlap improperly on multi-monitor setups.
3. **Session Restarts Logout Wayland Sessions:**
   * Restarting KWin (`kwin_wayland`) terminates the user session and closes all applications.
   * *Our Workaround:* We built the **Supercharged Differential Hot-Reload (`Meta+Ctrl+Shift+R`)** to update, untile, and retile open windows dynamically inside the running process without ever restarting KWin.
4. **Terminal / Ghostty Minimum Character Size Constraints:**
   * Some terminals (`like Ghostty`) enforce a hard minimum grid size (e.g., cannot shrink smaller than 10x10 characters). If you open 20 terminal instances on a single small screen, KWin may allow slight overlap because the app refuses to shrink below its minimum size hint.
   * *Our Workaround:* Hilbert caps grid generation constraints and gracefully allows vertical stacking (like in our Niri Column logic) to prevent KWin from violently rejecting window geometry assignments.

### C. Recent KWin Discoveries & Workarounds
1. **The "Baby Window" / Zombie Listener Race Condition:**
   * *The Quirk:* When KWin creates a notification or OSD (like volume changes), it briefly spawns a completely blank Wayland window in memory before assigning it the `plasmashell` or notification identity.
   * *The Problem:* Tiling scripts might mistakenly identify this blank millisecond-old window as a normal application and attach event listeners to it. When the notification fades out and dies, KWin clears the text, waking up those zombie listeners and causing massive infinite retile loops.
   * *Our Workaround:* Hilbert strictly tracks the lifecycle of every window inside an internal `registry`. Event listeners verify a window's registry existence before processing any changes, instantly killing zombie events for dying windows.
2. **Wayland App Launch Geometry Negotiation:**
   * *The Quirk:* Apps (especially Flatpaks, GTK4, and Zen Browser) aggressively negotiate their initial launch size with the Wayland compositor. If a script forcefully snaps them into a tile at millisecond zero, the app will panic and override the tiling size, rendering the window at the wrong dimensions.
   * *Our Workaround:* Hilbert tiles a new window at once and checks afterwards whether the app kept that size, trying again if it did not (**Geometry Watchdog** settings). If an app still opens at the wrong size, set a **Morphing Launch Delay**, which gives it time to finish its negotiation first.
3. **No Hardware Animations in JavaScript:**
   * *The Quirk:* KWin Plasma 6 completely isolates JavaScript scripts from the hardware-accelerated VSync animation pipeline. We cannot write smooth JS window morphing algorithms without causing tearing and desyncs.
   * *Our Workaround:* Hilbert comes with its own KWin effect, `hilbert_animations`, which animates new windows and moves on KWin's side. If you use the *Geometry Change* effect from the KDE Store, the installer turns it off, because both would animate the same moves.
   * *Changing the speed:* Plasma's own animation speed applies. To change only Hilbert's animations, set the milliseconds yourself (the defaults are 120 and 100):
     ```bash
     kwriteconfig6 --file kwinrc --group Effect-hilbert_animations --key MoveDuration 155
     kwriteconfig6 --file kwinrc --group Effect-hilbert_animations --key PopInDuration 135
     qdbus6 org.kde.KWin /Effects org.kde.kwin.Effects.reconfigureEffect hilbert_animations
     ```
     `PopInScale` (0.89) is the size at which a new window starts to grow, and `ExcludedWindowClasses` lists apps that are not animated.

---

## 5. Customization & Configuration Pathways

Hilbert offers three tiers of customization depending on user workflow:

1. **GUI Configuration (System Settings > Window Management > KWin Scripts > Hilbert > Configure, or the tray):**
   * **General:** Default layout, layouts in the rotation, delays, keyboard steps, drag action and geometry watchdog.
   * **Columns (Niri):** Scrolling, new window placement and column widths.
   * **Floating Layout:** Cascade offset.
   * **Exclusion List:** Window classes and titles that Hilbert leaves alone.
   * **Gaps:** The three gap tiers.
   * **Hilbert-OSD:** Log file, alerts, watchdog and notification style.
   * **Advanced:** Custom shortcuts and where to find the logs.
2. **External JSON Rules (`~/.config/hilbert/rules.json`):**
   ```json
   {
     "version": "1.0",
     "general": { "defaultLayout": "dwindle", "padding": 8 },
     "monitors": { "DP-1": { "layout": "niri-scrollable" } },
     "rules": [
       { "match": { "resourceClass": "^firefox$", "caption": "Picture-in-Picture" }, "action": "float" },
       { "match": { "resourceClass": "org.kde.kcalc" }, "action": "float" },
       { "match": { "dialog": true }, "action": "float" }
     ]
   }
   ```
   * Changes apply when you save the file, as long as `hilbert-osd` is running. If it is not, press **Apply** in the tray.
   * **`general`** takes the setting names from `kwinrc` and wins over them. `defaultLayout` takes a layout ID, and `padding` is the unified gap.
   * **`monitors`** sets the layout that a monitor starts with. `kscreen-doctor -o` lists the monitor names.
   * **`rules`:** The first rule that matches decides, and `action` is `tile`, `float` or `ignore`. All conditions of a rule must match. `resourceClass` and `caption` are case-insensitive regular expressions that may match any part of the text; `dialog` is `true` or `false`. Your rules win over the exclusion lists. A rule with a mistake is skipped, and the log says why.
   * **`rulesConfig`:** `extraIgnoreClasses` and `extraIgnoreTitles` are comma-separated and add to the exclusion lists.

---

## 6. Future Development Roadmap (Phase 3 & Beyond)

As Hilbert stabilizes, development is shifting towards advanced isolation, efficiency, and aesthetics:

1. **Native KDE Plasmoid Widget:**
   * Development of a dedicated Plasma Widget (Panel Icon / System Tray).
   * Will provide a beautiful visual GUI for selecting layouts, tweaking padding, toggling windows, and viewing health stats without ever touching a JSON file or shortcut.
2. **True Per-Desktop & Per-Monitor Isolation (done):**
   * Every virtual desktop on every monitor keeps its own layout state (`MonitorName` + desktop ID).
   * `Meta+Shift+Space` switches to one layout state shared by all desktops of a monitor.
3. **True Niri Column Panning (done):**
   * `niri-scrollable` is an infinite horizontal canvas. Columns outside the screen are out of view, and `Meta+;` / `Meta+'` scroll left and right.
4. **Targeted Retiling Optimization (done):**
   * Only the monitor and virtual desktop where something changed is retiled.
5. **Delayed Morphing Launch:**
   * The **Morphing Launch Delay** setting exists. What is missing is a default that fits the `hilbert_animations` effect, so that opening apps morph into the grid.