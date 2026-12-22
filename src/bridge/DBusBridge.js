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
        const engine = this.engine;
        const simple = {
            toggle_floating: () => engine.toggleFloating(),
            toggle_maximize: () => engine.toggleMaximize(),
            cycle_layout: () => engine.cycleLayout(),
            set_layout: (layoutId) => engine.setLayout(layoutId),
            toggle_desktop_isolation: () => engine.toggleDesktopIsolation(),
            promote_master: () => engine.promoteMaster(),
            togglesplit: () => engine.toggleSplitDirection(),
            pseudotile: () => engine.togglePseudoTile(),
            increase_width: () => engine.resizeActiveWindow("right"),
            decrease_width: () => engine.resizeActiveWindow("left"),
            increase_height: () => engine.resizeActiveWindow("down"),
            decrease_height: () => engine.resizeActiveWindow("up"),
            toggle_pause: () => engine.togglePause(),
            reload_config: () => engine.reloadConfiguration(),
            dump_logs: () => print("[Hilbert] Scripts cannot write files. Read the log with: journalctl --user -b | grep Hilbert")
        };
        Object.keys(simple).forEach((action) => this.registerAction(action, simple[action]));

        ["left", "right", "up", "down"].forEach((dir) => {
            this.registerAction("focus_" + dir, () => engine.directionalEngine.focusDirection(dir));
            this.registerAction("move_" + dir, () => engine.directionalEngine.moveDirection(dir));
        });

        // Actions that only some layouts know (Niri consume/expel and scroll)
        ["consume_left", "consume_right", "consume_into_column", "scroll_left", "scroll_right"].forEach((action) => {
            this.registerAction(action, () => {
                if (engine.isPaused) return;
                const window = workspace.activeWindow;
                const output = WorkspaceUtils.getWindowOutput(window);
                const layout = engine.layoutManager.getActiveLayout(WorkspaceUtils.getCurrentSurfaceId(output));
                if (layout.handleCustomAction(action, window, output)) engine.retileScreen(output);
            });
        });

        // Adjust gap padding live across all gap tiers (Unified, Simple, and Custom)
        this.registerAction("set_padding", (value) => {
            const padding = Math.round(Number(value));
            if (value === "" || !isFinite(padding) || padding < 0) {
                print(`[DBusBridge] set_padding needs a number of pixels, got '${value}'`);
                return;
            }
            engine.configManager.setPadding(padding);
            engine.retileAll();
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
