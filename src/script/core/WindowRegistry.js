// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Centralized Window Registry & State Manager
 * ============================================================================
 * Authoritative source of truth for all windows managed by Hilbert.
 * Tracks explicit state ("tiled", "floating", "ignored"), floating geometry,
 * and user overrides (such as Meta+Shift+F toggles).
 */

import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { TileNodeUtils } from "../utils/TileNodeUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";
import { Logger } from "./Logger.js";

export function WindowRegistry(engine) {
    this.engine = engine;
    this.windows = new Map();
    this.nextAbsoluteOrder = 1;
    this.lastActiveWindow = null;
    this.previousActiveWindow = null;
}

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

        if (state === "tiled") {
            try {
                if (this.engine && this.engine.configManager) {
                    const gen = typeof this.engine.configManager.getGeneralSettings === "function" ? this.engine.configManager.getGeneralSettings() : {};
                    const placement = typeof gen.windowSpawnPlacement === "number" ? gen.windowSpawnPlacement : 1;

                    if (placement === 0) { // 0 = Start
                        let minPos = Infinity;
                        for (const e of this.windows.values()) {
                            if (e && e.state === "tiled" && typeof e.layoutPosition === "number" && e.layoutPosition < minPos) {
                                minPos = e.layoutPosition;
                            }
                        }
                        layoutPos = (minPos === Infinity) ? 0 : (minPos - 10);
                    } else if (placement === 1) { // 1 = End
                        let maxPos = -Infinity;
                        for (const e of this.windows.values()) {
                            if (e && e.state === "tiled" && typeof e.layoutPosition === "number" && e.layoutPosition > maxPos) {
                                maxPos = e.layoutPosition;
                            }
                        }
                        layoutPos = (maxPos === -Infinity) ? (creationOrder * 10) : Math.max(creationOrder * 10, maxPos + 10);
                    } else if (typeof workspace !== "undefined" && (workspace.activeWindow || this.previousActiveWindow)) {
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
            id: window.internalId || (cls + "_" + creationOrder),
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
};

WindowRegistry.prototype.unregister = function(window) {
    if (!window) return;
    if (this.lastActiveWindow === window) {
        this.lastActiveWindow = this.previousActiveWindow || null;
        this.previousActiveWindow = null;
    } else if (this.previousActiveWindow === window) {
        this.previousActiveWindow = null;
    }
    this.windows.delete(window);
};

WindowRegistry.prototype.getState = function(window) {
    if (!window) return "ignored";
    const entry = this.windows.get(window);
    return entry ? entry.state : "ignored";
};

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
};

WindowRegistry.prototype.getEntry = function(window) {
    if (!window) return null;
    return this.windows.get(window) || null;
};

WindowRegistry.prototype.setState = function(window, newState, userOverridden = false) {
    let entry = this.windows.get(window);
    if (!entry) {
        entry = this.register(window, newState);
    } else {
        entry.state = newState;
    }
    if (newState !== "tiled" && window) {
        delete window._hilbertCellRect;
        delete window._hilbertPseudo;
        delete window._hilbertPseudoSize;
    }
    if (userOverridden && entry) {
        entry.userOverridden = true;
    }
};

WindowRegistry.prototype.toggleFloating = function(window) {
    if (!window || !window.normalWindow) return null;

    let entry = this.windows.get(window);
    if (!entry) {
        entry = this.register(window, "tiled");
    }

    const oldState = entry.state;
    const cls = entry.resourceClass || window.resourceClass || window.resourceName || "";
    const caption = entry.caption || window.caption || "";

    if (oldState === "tiled") {
        entry.state = "floating";
        entry.userOverridden = true;
        delete window._hilbertCellRect;
        delete window._hilbertPseudo;
        delete window._hilbertPseudoSize;
        print(`[Hilbert WindowRegistry] Toggling '${caption}' (class: ${cls}): TILED -> FLOATING`);
        if (typeof Logger !== "undefined") Logger.info("Registry", `Toggling '${caption}' (${cls}): TILED -> FLOATING`);

        TileNodeUtils.untileWindow(window);
        try {
            GeometryUtils.centerAndOptimizeFloatingWindow(window, entry.floatingGeometry);
        } catch (e) {}

        return { oldState: "tiled", newState: "floating", caption, cls };
    } else {
        entry.state = "tiled";
        entry.userOverridden = true;
        print(`[Hilbert WindowRegistry] Toggling '${caption}' (class: ${cls}): FLOATING -> TILED`);
        if (typeof Logger !== "undefined") Logger.info("Registry", `Toggling '${caption}' (${cls}): FLOATING -> TILED`);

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

        this.engine.tileWindow(window);
        return { oldState: oldState, newState: "tiled", caption, cls };
    }
};
