// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Centralized Window Registry & State Manager
 * ============================================================================
 * Authoritative source of truth for all windows managed by Hilbert: their state,
 * their floating geometry, and the one window order shared by all layouts.
 *
 * Entry: {
 *   state:            "tiled", "floating" or "ignored". A tiled window can be out of the grid
 *                     for a while (see WindowFilter), and then gets its old place back.
 *   ruleAction:       last result of the window rules: "tile", "float" or "ignore"
 *   userOverridden:   true once the user floated or tiled the window by hand
 *   floatingGeometry: { x, y, width, height, placed }, where placed means that the window
 *                     really was floating there, rather than only having opened there
 *   homeOutput:       name of the monitor the window belongs to
 * }
 */

import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { TileNodeUtils } from "../utils/TileNodeUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";

const STATE_FOR_ACTION = { tile: "tiled", float: "floating", ignore: "ignored" };

export function WindowRegistry(engine) {
    this.engine = engine;
    this.windows = new Map(); // window -> entry
    this.order = []; // Every registered window, in layout order
    this.focusHistory = []; // Windows that had the focus, the latest first
}

/**
 * Starts tracking a window.
 * @param {KWin.Window} window
 * @param {"tile"|"float"|"ignore"} action Result of the window rules
 */
WindowRegistry.prototype.register = function(window, action) {
    let entry = this.windows.get(window);
    if (entry) return entry;

    const fg = window.frameGeometry;
    entry = {
        state: STATE_FOR_ACTION[action],
        ruleAction: action,
        userOverridden: false,
        floatingGeometry: fg ? { x: fg.x, y: fg.y, width: fg.width, height: fg.height, placed: false } : null,
        homeOutput: window.output ? window.output.name : ""
    };
    this.order.splice(entry.state === "tiled" ? this._getSpawnIndex(window) : this.order.length, 0, window);
    this.windows.set(window, entry);
    return entry;
};

/** Index in the window order for a new window, following the "New Window Placement" setting. */
WindowRegistry.prototype._getSpawnIndex = function(window) {
    const end = this.order.length;
    if (this.engine._isInitializing) return end;
    const placement = this.engine.configManager.getGeneralSettings().windowSpawnPlacement;
    if (placement === 0) return 0; // Start
    if (placement === 1) return end; // End

    // 2 = left of active, 3 = right of active
    const active = this.findLastFocused((candidate) => candidate !== window && this.getState(candidate) === "tiled");
    return active ? this.order.indexOf(active) + (placement === 3 ? 1 : 0) : end;
};

WindowRegistry.prototype.unregister = function(window) {
    const focusIndex = this.focusHistory.indexOf(window);
    if (focusIndex !== -1) this.focusHistory.splice(focusIndex, 1);
    const index = this.order.indexOf(window);
    if (index !== -1) this.order.splice(index, 1);
    this.windows.delete(window);
};

WindowRegistry.prototype.getEntry = function(window) {
    return (window && this.windows.get(window)) || null;
};

WindowRegistry.prototype.getState = function(window) {
    const entry = this.getEntry(window);
    return entry ? entry.state : "ignored";
};

WindowRegistry.prototype.noteActivated = function(window) {
    const history = this.focusHistory;
    if (!window || history[0] === window) return;
    const index = history.indexOf(window);
    if (index !== -1) history.splice(index, 1);
    history.unshift(window);
};

/**
 * The matching window that had the focus last. KWin gives a new window the focus before it announces it,
 * and a launcher may have had it before that, so the active window alone is not enough.
 * @param {function(KWin.Window): boolean} matches
 * @returns {KWin.Window|null}
 */
WindowRegistry.prototype.findLastFocused = function(matches) {
    return this.focusHistory.find(matches) || null;
};

// --- Window order ---

/** Returns the given windows in layout order. */
WindowRegistry.prototype.sortWindows = function(windows) {
    if (windows.length < 2) return windows;
    const wanted = new Set(windows);
    return this.order.filter((window) => wanted.has(window));
};

/** Puts these windows in the given order among themselves. All other windows keep their position. */
WindowRegistry.prototype.applyOrder = function(windows) {
    const wanted = new Set(windows);
    let next = 0;
    this.order = this.order.map((window) => (wanted.has(window) ? windows[next++] : window));
};

// --- State ---

/** Stores where a window is floating, so that floating it again puts it back there. */
WindowRegistry.prototype.rememberFloatingGeometry = function(window) {
    const entry = this.getEntry(window);
    const fg = window.frameGeometry;
    if (!entry || !fg || window.fullScreen || WorkspaceUtils.isMaximized(window)) return;
    entry.floatingGeometry = { x: fg.x, y: fg.y, width: fg.width, height: fg.height, placed: true };
};

/** Takes a window out of its tile and gives it a floating size and position. Does nothing if it is in no tile. */
WindowRegistry.prototype.releaseFromGrid = function(window, keepGeometry = false) {
    const layoutId = window._lastHilbertLayout;
    delete window._lastHilbertLayout;
    delete window._hilbertCellRect;
    delete window._hilbertPseudo;
    delete window._hilbertPseudoSize;
    if (!layoutId || layoutId === "floating" || window.fullScreen) return;
    const output = WorkspaceUtils.getWindowOutput(window); // KWin may restore a snapped window on another monitor
    TileNodeUtils.untileWindow(window, true);
    if (!keepGeometry) GeometryUtils.centerAndOptimizeFloatingWindow(window, this.getEntry(window).floatingGeometry, output);
};

/**
 * Changes the state of a window, and moves it out of its tile if it leaves the grid.
 * The caller retiles.
 * @param {KWin.Window} window
 * @param {"tiled"|"floating"|"ignored"} newState
 * @param {{byUser: boolean, keepGeometry: boolean}} [options] keepGeometry: leave the window where it is
 * @returns {boolean} True if the window joined or left the grid
 */
WindowRegistry.prototype.setState = function(window, newState, options = null) {
    const entry = this.getEntry(window);
    if (!entry) return false;
    entry.userOverridden = !!(options && options.byUser);
    const oldState = entry.state;
    if (oldState === newState) return false;

    if (newState === "tiled") this.rememberFloatingGeometry(window);
    entry.state = newState;
    if (oldState === "tiled") this.releaseFromGrid(window, !!(options && options.keepGeometry));
    return oldState === "tiled" || newState === "tiled";
};
