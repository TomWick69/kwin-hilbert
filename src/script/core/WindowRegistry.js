// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Centralized Window Registry & State Manager
 * ============================================================================
 * Acts as the authoritative source of truth for all windows managed by Hilbert.
 * Tracks explicit state ("tiled", "floating", "ignored"), floating geometry,
 * and user overrides (such as Meta+Shift+F toggles).
 */

import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { TileNodeUtils } from "../utils/TileNodeUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";

export function WindowRegistry(engine) {
    this.engine = engine;
    this.windows = new Map();
    this.nextAbsoluteOrder = 1;
    this.lastActiveWindow = null;
}


    /**
     * Registers a newly observed window or updates its state.
     * @param {KWin.Window} window 
     * @param {"tiled" | "floating" | "ignored"} state 
     * @returns {Object} The registered WindowState entry
     */
WindowRegistry.prototype.register = function(window, state = "tiled") {
        if (!window) return null;

        let entry = this.windows.get(window);
        if (!entry) {
            const cls = window.resourceClass || window.resourceName || "";
            const caption = window.caption || "";
            let floatingGeometry = null;
            try {
                if (window.frameGeometry && window.frameGeometry.width > 0) {
                    floatingGeometry = {
                        x: window.frameGeometry.x,
                        y: window.frameGeometry.y,
                        width: window.frameGeometry.width,
                        height: window.frameGeometry.height
                    };
                }
            } catch (e) {}

            const creationOrder = this.nextAbsoluteOrder++;
            let layoutPos = creationOrder * 10;
            
            // Only apply tiled spawn placement ordering for tiled windows (never re-sort/renumber on ignored popups/tooltips)
            if (state === "tiled") {
                try {
                    if (this.engine && this.engine.configManager) {
                        const gen = typeof this.engine.configManager.getGeneralSettings === "function" ? this.engine.configManager.getGeneralSettings() : {};
                        const placement = typeof gen.windowSpawnPlacement === "number" ? gen.windowSpawnPlacement : 3;
                        
                        if (placement === 0) { // 0 = Start (O(N), zero array alloc/sort)
                            let minPos = Infinity;
                            for (const e of this.windows.values()) {
                                if (e && e.state === "tiled" && typeof e.layoutPosition === "number" && e.layoutPosition < minPos) {
                                    minPos = e.layoutPosition;
                                }
                            }
                            layoutPos = (minPos === Infinity) ? 0 : (minPos - 10);
                        } else if (placement === 1) { // 1 = End (O(N), always strictly after current max)
                            let maxPos = -Infinity;
                            for (const e of this.windows.values()) {
                                if (e && e.state === "tiled" && typeof e.layoutPosition === "number" && e.layoutPosition > maxPos) {
                                    maxPos = e.layoutPosition;
                                }
                            }
                            layoutPos = (maxPos === -Infinity) ? (creationOrder * 10) : Math.max(creationOrder * 10, maxPos + 10);
                        } else if (typeof workspace !== "undefined" && workspace.activeWindow) {
                            const tiledWins = [];
                            for (const [w, e] of this.windows.entries()) {
                                if (e && e.state === "tiled") tiledWins.push(w);
                            }
                            const sortedWindows = this.sortWindows(tiledWins);
                            let referenceWindow = workspace.activeWindow;
                            if (referenceWindow === window && this.previousActiveWindow) {
                                referenceWindow = this.previousActiveWindow;
                            }
                            const activeIndex = sortedWindows.indexOf(referenceWindow);
                            if (activeIndex !== -1) {
                                const insertIndex = (placement === 2) ? activeIndex : (activeIndex + 1);
                                sortedWindows.splice(insertIndex, 0, window);
                                for (let i = 0; i < sortedWindows.length; i++) {
                                    if (sortedWindows[i] === window) {
                                        layoutPos = i * 10;
                                    } else {
                                        const e = this.windows.get(sortedWindows[i]);
                                        if (e) e.layoutPosition = i * 10;
                                    }
                                }
                            }
                        }
                    }
                } catch (e) {
                    print("[Hilbert WindowRegistry] Error applying spawn placement: " + e);
                }
            }
            entry = {
                window: window,
                id: window.internalId || cls + "_" + Date.now(),
                resourceClass: cls,
                caption: caption,
                state: state,
                floatingGeometry: floatingGeometry,
                userOverridden: false,
                absoluteOrder: creationOrder,
                layoutPosition: layoutPos
            };
            this.windows.set(window, entry);

        } else if (!entry.userOverridden) {
            entry.state = state;
            if (window.resourceClass || window.resourceName) {
                entry.resourceClass = window.resourceClass || window.resourceName;
            }
            if (window.caption) {
                entry.caption = window.caption;
            }
        }
        return entry;
    }

    /**
     * Removes a closed or unmanaged window from the registry.
     * @param {KWin.Window} window 
     */
WindowRegistry.prototype.unregister = function(window) {
        if (!window) return;
        if (this.lastActiveWindow === window) {
            this.lastActiveWindow = this.previousActiveWindow || null;
            this.previousActiveWindow = null;
        } else if (this.previousActiveWindow === window) {
            this.previousActiveWindow = null;
        }
        this.windows.delete(window);
    }

    /**
     * Retrieves the authoritative state for a window.
     * @param {KWin.Window} window 
     * @returns {"tiled" | "floating" | "ignored"}
     */
WindowRegistry.prototype.getState = function(window) {
        if (!window) return "ignored";
        const entry = this.windows.get(window);
        return entry ? entry.state : "ignored";
    }

    /**
     * Sorts a list of KWin windows by secondary layout position or absolute creation order.
     * @param {KWin.Window[]} windows
     * @param {boolean} useLayoutPosition
     * @returns {KWin.Window[]}
     */
WindowRegistry.prototype.sortWindows = function(windows, useLayoutPosition = true) {
        if (!windows || windows.length <= 1) return windows;
        return windows.slice().sort((a, b) => {
            const entryA = this.getEntry(a);
            const entryB = this.getEntry(b);
            const orderA = entryA ? (useLayoutPosition && typeof entryA.layoutPosition === "number" ? entryA.layoutPosition : entryA.absoluteOrder) : 999999;
            const orderB = entryB ? (useLayoutPosition && typeof entryB.layoutPosition === "number" ? entryB.layoutPosition : entryB.absoluteOrder) : 999999;
            if (orderA !== orderB) return orderA - orderB;
            const absA = entryA && typeof entryA.absoluteOrder === "number" ? entryA.absoluteOrder : 999999;
            const absB = entryB && typeof entryB.absoluteOrder === "number" ? entryB.absoluteOrder : 999999;
            return absA - absB;
        });
    }

    /**
     * Retrieves the full entry object for a window.
     * @param {KWin.Window} window 
     * @returns {Object | null}
     */
WindowRegistry.prototype.getEntry = function(window) {
        if (!window) return null;
        return this.windows.get(window) || null;
    }

    /**
     * Updates the state of a registered window explicitly.
     * @param {KWin.Window} window 
     * @param {"tiled" | "floating" | "ignored"} newState 
     * @param {boolean} userOverridden 
     */
WindowRegistry.prototype.setState = function(window, newState, userOverridden = false) {
        let entry = this.windows.get(window);
        if (!entry) {
            entry = this.register(window, newState);
        } else {
            entry.state = newState;
        }
        if (userOverridden) {
            entry.userOverridden = true;
        }
    }

    /**
     * Toggles a window between "tiled" and "floating" state, restoring previous
     * free-floating geometry if available, and auto-syncing with Hilbert's ignore list.
     * @param {KWin.Window} window 
     * @returns {Object | null} Result summary of toggle operation
     */
WindowRegistry.prototype.toggleFloating = function(window) {
        if (!window || !window.normalWindow) return null;

        let entry = this.windows.get(window);
        if (!entry) {
            entry = this.register(window, "tiled");
        }

        const oldState = entry.state;
        const cls = entry.resourceClass || window.resourceClass || window.resourceName || "";
        const caption = entry.caption || window.caption || "";
        const rulesConfig = this.engine.configManager.config.rulesConfig;

        if (oldState === "tiled") {
            // Switch from Tiled -> Floating
            entry.state = "floating";
            entry.userOverridden = true;
            print(`[Hilbert WindowRegistry] Toggling '${caption}' (class: ${cls}): TILED -> FLOATING`);
            if (typeof Logger !== "undefined") Logger.info("Registry", `Toggling '${caption}' (${cls}): TILED -> FLOATING`);

            TileNodeUtils.untileWindow(window);
            try {
                GeometryUtils.centerAndOptimizeFloatingWindow(window, entry.floatingGeometry);
            } catch (e) {}

            return { oldState: "tiled", newState: "floating", caption, cls };
        } else {
            // Switch from Floating/Ignored -> Tiled
            entry.state = "tiled";
            entry.userOverridden = true;
            print(`[Hilbert WindowRegistry] Toggling '${caption}' (class: ${cls}): FLOATING -> TILED`);
            if (typeof Logger !== "undefined") Logger.info("Registry", `Toggling '${caption}' (${cls}): FLOATING -> TILED`);

            // Save current floating geometry before tiling so we can float back later
            try {
                if (window.frameGeometry && window.frameGeometry.width > 0) {
                    entry.floatingGeometry = {
                        x: window.frameGeometry.x,
                        y: window.frameGeometry.y,
                        width: window.frameGeometry.width,
                        height: window.frameGeometry.height
                    };
                }
            } catch (e) {}

            // Tile the window immediately
            this.engine.tileWindow(window);
            return { oldState: oldState, newState: "tiled", caption, cls };
        }
    }

WindowRegistry.prototype.saveIgnoreClassesToConfig = function(key, valueStr) {
        if (!key || (!valueStr && valueStr !== "")) return;
        print(`[Hilbert] Persisting ${key} directly to kwinrc ([Script-org.kde.kwin.hilbert]): ${valueStr}`);
        try {
            if (typeof options !== "undefined") options[key] = valueStr;
        } catch (e) {}

        // Update in-memory rulesConfig
        let rulesConfig = null;
        if (this.engine && this.engine.configManager && this.engine.configManager.config) {
            rulesConfig = this.engine.configManager.config.rulesConfig;
            if (rulesConfig) rulesConfig[key] = valueStr;
            if (typeof this.engine.configManager.configVersion === "number") {
                this.engine.configManager.configVersion++;
            }
            if (this.engine.ruleEngine && typeof this.engine.ruleEngine.invalidateCache === "function") {
                this.engine.ruleEngine.invalidateCache();
            }
        }

        try {
            if (typeof KWin !== "undefined" && typeof KWin.writeConfig === "function") {
                KWin.writeConfig(key, valueStr);
            }
        } catch (e) {
            print(`[Hilbert] Error updating config: ${e}`);
        }
    }
