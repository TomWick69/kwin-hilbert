// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

export const TileNodeUtils = {};

/** True if KWin itself holds the window in a tile, e.g. after snapping it with Meta+Left. */
TileNodeUtils.isSnapped = function(window) {
    return !!window.tile || !!window.quickTileMode;
};

/**
 * Detaches a window from any KWin tile, so it can be placed freely.
 * @param {KWin.Window} window
 * @param {boolean} [unmaximize] Also end a maximized state
 */
TileNodeUtils.untileWindow = function(window, unmaximize = true) {
    if (!window) return;
    if (unmaximize && window.maximizeMode && typeof window.setMaximize === "function") {
        try { window.setMaximize(false, false); } catch (e) {}
    }
    if (window.tile) window.tile = null;
    if (window.quickTileMode) window.quickTileMode = 0; // Only a property in KWin before 6.0
};
