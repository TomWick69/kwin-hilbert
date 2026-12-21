// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: D-Bus & IPC Action Bridge
 * ============================================================================
 * Solves Plasma 6 KWin sandbox limitations by providing an action dispatcher
 * (`triggerAction`) that can be invoked via D-Bus (`org.kde.kwin.hilbert`),
 * QML overlays, or `workspace.registerShortcut()`.
 */

import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { TileNodeUtils } from "../utils/TileNodeUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";

export class DBusBridge {
    /**
     * @param {Object} hilbertEngine Reference to main Hilbert engine instance
     */
    constructor(hilbertEngine) {
        this.engine = hilbertEngine;
        this.actionHandlers = new Map();
        this.registerDefaultActions();
    }

    registerDefaultActions() {
        // Toggle floating state of currently active window and update ignore list via WindowRegistry
        this.registerAction("toggle_floating", () => {
            const activeWin = workspace.activeWindow;
            if (!activeWin || !activeWin.normalWindow) return;
            const res = this.engine.registry && typeof this.engine.registry.toggleFloating === "function" ?
                this.engine.registry.toggleFloating(activeWin) : null;
            if (res) {
                const output = activeWin.output || workspace.activeScreen || workspace.screens[0];
                if (output && typeof this.engine.retileScreen === "function") {
                    this.engine.retileScreen(output);
                }
            }
        });

        // Toggle maximize / restore on currently focused window
        this.registerAction("toggle_maximize", () => {
            if (this.engine && typeof this.engine.toggleMaximize === "function") {
                this.engine.toggleMaximize();
            }
        });

        // Cycle layout on current screen output
        this.registerAction("cycle_layout", () => {
            if (this.engine && typeof this.engine.cycleLayout === "function") {
                this.engine.cycleLayout();
            }
        });

        // Toggle Per-Desktop Isolation mode
        this.registerAction("toggle_desktop_isolation", () => {
            WorkspaceUtils.perDesktopIsolation = !WorkspaceUtils.perDesktopIsolation;
            if (this.engine && typeof this.engine.retileAll === "function") {
                this.engine.retileAll();
            }
        });

        // Promote active window to master position
        this.registerAction("promote_master", () => {
            if (this.engine && typeof this.engine.promoteMaster === "function") {
                this.engine.promoteMaster();
            }
        });

        // Directional Focus (with strict monitor/desktop boundary enforcement and tie-breaking)
        this.registerAction("focus_left", () => { if (this.engine && this.engine.directionalEngine) this.engine.directionalEngine.focusDirection("left"); });
        this.registerAction("focus_right", () => { if (this.engine && this.engine.directionalEngine) this.engine.directionalEngine.focusDirection("right"); });
        this.registerAction("focus_up", () => { if (this.engine && this.engine.directionalEngine) this.engine.directionalEngine.focusDirection("up"); });
        this.registerAction("focus_down", () => { if (this.engine && this.engine.directionalEngine) this.engine.directionalEngine.focusDirection("down"); });

        // Layout Custom Actions Dispatcher (For Niri Consume/Expel)
        const dispatchCustom = (action) => {
            const activeWin = workspace.activeWindow;
            const output = activeWin ? (activeWin.output || workspace.activeScreen || workspace.screens[0]) : (workspace.activeScreen || workspace.screens[0]);
            if (this.engine && this.engine.layoutManager && typeof WorkspaceUtils !== "undefined") {
                const surfaceId = WorkspaceUtils.computeSurfaceId(output, workspace.currentDesktop);
                const activeLayout = this.engine.layoutManager.getActiveLayout(surfaceId);
                if (activeLayout && typeof activeLayout.handleCustomAction === "function") {
                    if (activeLayout.handleCustomAction(action, activeWin, output)) {
                        if (typeof this.engine.retileScreen === "function") this.engine.retileScreen(output);
                    }
                }
            }
        };
        this.registerAction("consume_left", () => dispatchCustom("consume_left"));
        this.registerAction("consume_right", () => dispatchCustom("consume_right"));
        this.registerAction("consume_into_column", () => dispatchCustom("consume_into_column"));
        this.registerAction("scroll_left", () => dispatchCustom("scroll_left"));
        this.registerAction("scroll_right", () => dispatchCustom("scroll_right"));

        // Directional Move / Swap
        this.registerAction("move_left", () => { if (this.engine && this.engine.directionalEngine) this.engine.directionalEngine.moveDirection("left"); });
        this.registerAction("move_right", () => { if (this.engine && this.engine.directionalEngine) this.engine.directionalEngine.moveDirection("right"); });
        this.registerAction("move_up", () => { if (this.engine && this.engine.directionalEngine) this.engine.directionalEngine.moveDirection("up"); });
        this.registerAction("move_down", () => { if (this.engine && this.engine.directionalEngine) this.engine.directionalEngine.moveDirection("down"); });

        this.registerAction("togglesplit", () => { if (this.engine && typeof this.engine.toggleSplitDirection === "function") this.engine.toggleSplitDirection(); });
        this.registerAction("pseudotile", () => { if (this.engine && typeof this.engine.togglePseudoTile === "function") this.engine.togglePseudoTile(); });
        this.registerAction("increase_width", () => { if (this.engine && typeof this.engine.resizeActiveWindow === "function") this.engine.resizeActiveWindow("right"); });
        this.registerAction("decrease_width", () => { if (this.engine && typeof this.engine.resizeActiveWindow === "function") this.engine.resizeActiveWindow("left"); });
        this.registerAction("increase_height", () => { if (this.engine && typeof this.engine.resizeActiveWindow === "function") this.engine.resizeActiveWindow("down"); });
        this.registerAction("decrease_height", () => { if (this.engine && typeof this.engine.resizeActiveWindow === "function") this.engine.resizeActiveWindow("up"); });

        this.registerAction("toggle_pause", () => {
            if (this.engine) {
                this.engine.isPaused = !this.engine.isPaused;
                if (!this.engine.isPaused && typeof this.engine.retileAllScreens === "function") {
                    this.engine.retileAllScreens();
                }
            }
        });

        // Explicitly set layout for current screen
        this.registerAction("set_layout", (layoutId) => {
            const activeWin = workspace.activeWindow;
            const output = activeWin ? activeWin.output : workspace.screens[0];
            const currentDesktop = workspace.currentDesktop;
            if (!output || !layoutId) return;
            const surfaceId = WorkspaceUtils.computeSurfaceId(output, currentDesktop);
            this.engine.layoutManager.setActiveLayoutId(surfaceId, layoutId);
            this.engine.retileSurface(output, currentDesktop);
        });

        // Adjust gap padding live
        this.registerAction("set_padding", (paddingVal) => {
            const pad = Number(paddingVal);
            if (isNaN(pad)) return;
            this.engine.configManager.config.general.padding = pad;
            if (this.engine.configManager.config.general.gaps) {
                this.engine.configManager.config.general.gaps.globalPadding = pad;
            }
            if (typeof this.engine.configManager._rebuildGapsCache === "function") {
                this.engine.configManager._rebuildGapsCache();
            }
            this.engine.retileAllScreens();
        });

        // Reload configuration from disk/storage
        this.registerAction("reload_config", () => {
            print("[DBusBridge] Reloading JSON configuration...");
            this.engine.reloadConfiguration();
        });

        // Dump in-memory ring buffer logs to ~/.config/hilbert/log.txt
        this.registerAction("dump_logs", () => {
            if (typeof Logger !== "undefined") {
                Logger.dumpToFile();
            }
        });
    }

    registerAction(actionName, handler) {
        this.actionHandlers.set(actionName, handler);
    }

    /**
     * Entry point invoked when a D-Bus method call `triggerAction(actionName, arg)` is received.
     * @param {string} actionName
     * @param {string} [arg]
     */
    triggerAction(actionName, arg) {
        const handler = this.actionHandlers.get(actionName);
        if (handler) {
            try {
                return handler(arg);
            } catch (err) {
                print(`[DBusBridge] Error executing action '${actionName}': ${err}`);
            }
        } else {
            print(`[DBusBridge] Unknown action requested: '${actionName}'`);
        }
    }
}
