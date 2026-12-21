// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: D-Bus & IPC Action Bridge
 * ============================================================================
 * Provides an action dispatcher (`triggerAction`) invoked via KWin shortcuts,
 * QML overlays, or D-Bus hooks.
 */

import { WorkspaceUtils } from "../script/utils/WorkspaceUtils.js";
import { Logger } from "../script/core/Logger.js";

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
        const isPaused = () => !!(this.engine && this.engine.isPaused);

        // Toggle floating state of currently active window
        this.registerAction("toggle_floating", () => {
            if (isPaused()) return;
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
            if (isPaused()) return;
            if (this.engine && typeof this.engine.toggleMaximize === "function") {
                this.engine.toggleMaximize();
            }
        });

        // Cycle layout on current screen output
        this.registerAction("cycle_layout", () => {
            if (isPaused()) return;
            if (this.engine && typeof this.engine.cycleLayout === "function") {
                this.engine.cycleLayout();
            }
        });

        // Toggle Per-Desktop Isolation mode (migrating active layouts/trees/grids cleanly)
        this.registerAction("toggle_desktop_isolation", () => {
            if (isPaused()) return;
            if (this.engine && typeof this.engine.toggleDesktopIsolation === "function") {
                this.engine.toggleDesktopIsolation();
            } else {
                WorkspaceUtils.perDesktopIsolation = !WorkspaceUtils.perDesktopIsolation;
                if (this.engine && typeof this.engine.retileAll === "function") {
                    this.engine.retileAll();
                }
            }
        });

        // Promote active window to master position
        this.registerAction("promote_master", () => {
            if (isPaused()) return;
            if (this.engine && typeof this.engine.promoteMaster === "function") {
                this.engine.promoteMaster();
            }
        });

        // Directional Focus (strict monitor/desktop boundary enforcement and tie-breaking)
        this.registerAction("focus_left", () => { if (this.engine && this.engine.directionalEngine) this.engine.directionalEngine.focusDirection("left"); });
        this.registerAction("focus_right", () => { if (this.engine && this.engine.directionalEngine) this.engine.directionalEngine.focusDirection("right"); });
        this.registerAction("focus_up", () => { if (this.engine && this.engine.directionalEngine) this.engine.directionalEngine.focusDirection("up"); });
        this.registerAction("focus_down", () => { if (this.engine && this.engine.directionalEngine) this.engine.directionalEngine.focusDirection("down"); });

        // Layout Custom Actions Dispatcher (Niri Consume/Expel & Scroll)
        const dispatchCustom = (action) => {
            if (isPaused()) return;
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
        this.registerAction("move_left", () => { if (!isPaused() && this.engine && this.engine.directionalEngine) this.engine.directionalEngine.moveDirection("left"); });
        this.registerAction("move_right", () => { if (!isPaused() && this.engine && this.engine.directionalEngine) this.engine.directionalEngine.moveDirection("right"); });
        this.registerAction("move_up", () => { if (!isPaused() && this.engine && this.engine.directionalEngine) this.engine.directionalEngine.moveDirection("up"); });
        this.registerAction("move_down", () => { if (!isPaused() && this.engine && this.engine.directionalEngine) this.engine.directionalEngine.moveDirection("down"); });

        this.registerAction("togglesplit", () => { if (!isPaused() && this.engine && typeof this.engine.toggleSplitDirection === "function") this.engine.toggleSplitDirection(); });
        this.registerAction("pseudotile", () => { if (!isPaused() && this.engine && typeof this.engine.togglePseudoTile === "function") this.engine.togglePseudoTile(); });
        this.registerAction("increase_width", () => { if (!isPaused() && this.engine && typeof this.engine.resizeActiveWindow === "function") this.engine.resizeActiveWindow("right"); });
        this.registerAction("decrease_width", () => { if (!isPaused() && this.engine && typeof this.engine.resizeActiveWindow === "function") this.engine.resizeActiveWindow("left"); });
        this.registerAction("increase_height", () => { if (!isPaused() && this.engine && typeof this.engine.resizeActiveWindow === "function") this.engine.resizeActiveWindow("down"); });
        this.registerAction("decrease_height", () => { if (!isPaused() && this.engine && typeof this.engine.resizeActiveWindow === "function") this.engine.resizeActiveWindow("up"); });

        this.registerAction("toggle_pause", () => {
            if (this.engine) {
                this.engine.isPaused = !this.engine.isPaused;
                if (!this.engine.isPaused) {
                    if (typeof this.engine.forceRetileImmediate === "function") {
                        this.engine.forceRetileImmediate();
                    } else if (typeof this.engine.retileAllScreens === "function") {
                        this.engine.retileAllScreens();
                    }
                }
            }
        });

        // Explicitly set layout for current screen
        this.registerAction("set_layout", (layoutId) => {
            if (isPaused()) return;
            const activeWin = workspace.activeWindow;
            const output = (activeWin && activeWin.output) ? activeWin.output : (workspace.activeScreen || workspace.screens[0]);
            const currentDesktop = workspace.currentDesktop;
            if (!output || !layoutId) return;
            const surfaceId = WorkspaceUtils.computeSurfaceId(output, currentDesktop);
            this.engine.layoutManager.setActiveLayoutId(surfaceId, layoutId, output, currentDesktop);
            this.engine.retileSurface(output, currentDesktop);
        });

        // Adjust gap padding live across all gap tiers (Unified, Simple, and Custom)
        this.registerAction("set_padding", (paddingVal) => {
            if (isPaused()) return;
            const rawPad = Number(paddingVal);
            if (isNaN(rawPad) || !isFinite(rawPad)) return;
            const pad = Math.max(0, Math.round(rawPad));
            const gen = this.engine.configManager.config.general;
            gen.padding = pad;
            if (!gen.gaps) gen.gaps = {};
            gen.gaps.globalPadding = pad;
            gen.gaps.simpleOuterGap = pad;
            gen.gaps.simpleInnerGap = pad;
            gen.gaps.customOuterTop = pad;
            gen.gaps.customOuterBottom = pad;
            gen.gaps.customOuterLeft = pad;
            gen.gaps.customOuterRight = pad;
            gen.gaps.customInnerVert = pad;
            gen.gaps.customInnerHoriz = pad;
            if (typeof this.engine.configManager._rebuildGapsCache === "function") {
                this.engine.configManager._rebuildGapsCache();
            }
            this.engine.retileAllScreens();
        });

        // Reload configuration from disk/storage
        this.registerAction("reload_config", () => {
            print("[DBusBridge] Reloading configuration...");
            this.engine.reloadConfiguration(true);
        });

        // Dump in-memory ring buffer logs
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
     * Entry point invoked when an action is triggered via shortcut or IPC.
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
