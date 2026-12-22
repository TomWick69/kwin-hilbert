// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * EngineInput: what the keyboard shortcuts do to the active window
 */
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";
import { TileNodeUtils } from "../utils/TileNodeUtils.js";
import { WindowFilter } from "../utils/WindowFilter.js";
import { Logger } from "./Logger.js";

export function applyEngineInput(HilbertEngine) {
    /**
     * True if the user sees this window floating: by its own state, because it is pinned with
     * Keep Above / Keep Below, or because its monitor uses the All Floating layout.
     */
    HilbertEngine.prototype.isWindowFloating = function(window) {
        const state = this.registry.getState(window);
        if (state !== "tiled") return state === "floating";
        const surfaceId = WorkspaceUtils.getCurrentSurfaceId(WorkspaceUtils.getWindowOutput(window));
        return WindowFilter.isSuspended(window) || this.layoutManager.getActiveLayoutId(surfaceId) === "floating";
    };

    HilbertEngine.prototype.toggleFloating = function() {
        const window = workspace.activeWindow;
        if (!this._canManage(window)) return;
        const wasTiled = this.registry.getState(window) === "tiled";
        this.registry.setState(window, wasTiled ? "floating" : "tiled", { byUser: true });
        Logger.info("Registry", `Toggled '${WorkspaceUtils.getAppName(window)}' to ${wasTiled ? "FLOATING" : "TILED"}`);
        if (wasTiled || WindowFilter.isSuspended(window)) this._retileWindowDesktops(window);
        else this.tileWindow(window);
    };

    /** Swaps two windows of the same surface in its layout. */
    HilbertEngine.prototype.swapWindows = function(winA, winB) {
        const output = WorkspaceUtils.getWindowOutput(winA);
        const surfaceId = WorkspaceUtils.getCurrentSurfaceId(output);
        const order = this.getWindowOrder(surfaceId);
        const a = order.indexOf(winA);
        const b = order.indexOf(winB);
        if (this.isPaused || a === -1 || b === -1 || a === b) return false;
        this.layoutManager.getActiveLayout(surfaceId).swapWindows(winA, winB, output);
        order[a] = winB;
        order[b] = winA;
        this.setWindowOrder(surfaceId, order);
        this.retileScreen(output);
        return true;
    };

    /** Gives the active window the main tile: the largest one in Dwindle, the first one elsewhere. */
    HilbertEngine.prototype.promoteMaster = function() {
        const window = workspace.activeWindow;
        if (!this._canManage(window)) return;
        const output = WorkspaceUtils.getWindowOutput(window);
        const surfaceId = WorkspaceUtils.getCurrentSurfaceId(output);
        const order = this.getWindowOrder(surfaceId);
        if (!order.includes(window)) return;
        const layout = this.layoutManager.getActiveLayout(surfaceId);
        const partner = typeof layout.getPromotionPartner === "function" ? layout.getPromotionPartner(window, output) : order[0];
        if (partner && this.swapWindows(window, partner)) {
            print(`[Hilbert] Swapped '${WorkspaceUtils.getAppName(window)}' with the main tile`);
        }
    };

    HilbertEngine.prototype.toggleSplitDirection = function() {
        const window = workspace.activeWindow;
        if (!this._canManage(window)) return;
        const output = WorkspaceUtils.getWindowOutput(window);
        const layout = this.layoutManager.getActiveLayout(WorkspaceUtils.getCurrentSurfaceId(output));
        if (typeof layout.toggleSplitDirection === "function" && layout.toggleSplitDirection(window, output)) {
            this.retileScreen(output);
        }
    };

    HilbertEngine.prototype.toggleMaximize = function() {
        const window = workspace.activeWindow;
        if (this.isPaused || !window || !window.normalWindow) return;
        this._cancelWindowTimer(window, "niri-drift");

        const isMaximized = WorkspaceUtils.isMaximized(window);
        if (!isMaximized && !window.fullScreen) {
            if (window.maximizable === false) return;
            window._hilbertSpawnUnmaxUntil = 0;
            TileNodeUtils.untileWindow(window, false);
            window.setMaximize(true, true);
            return;
        }

        window._hilbertSpawnUnmaxUntil = 0;
        if (window.fullScreen) {
            window._hilbertRejoinAtOnce = true;
            window.fullScreen = false;
        }
        if (isMaximized) window.setMaximize(false, false);
    };

    HilbertEngine.prototype.togglePseudoTile = function() {
        const window = workspace.activeWindow;
        if (!this._canManage(window) || this.registry.getState(window) !== "tiled" || this.isWindowFloating(window)) return;

        if (window._hilbertPseudo) {
            delete window._hilbertPseudo;
            delete window._hilbertPseudoSize;
        } else {
            const cell = window._hilbertCellRect || window.frameGeometry;
            const saved = this.registry.getEntry(window).floatingGeometry;
            const usable = saved && saved.width >= 120 && saved.height >= 120 &&
                saved.width < cell.width - 20 && saved.height < cell.height - 20;
            window._hilbertPseudo = true;
            window._hilbertPseudoSize = usable
                ? { width: Math.round(saved.width), height: Math.round(saved.height) }
                : { width: Math.max(200, Math.round(cell.width * 0.75)), height: Math.max(150, Math.round(cell.height * 0.75)) };
        }
        this._retileWindowDesktops(window);
    };

    /** @param {"left"|"right"|"up"|"down"} dir "right" and "down" grow the window, "left" and "up" shrink it */
    HilbertEngine.prototype.resizeActiveWindow = function(dir) {
        const window = workspace.activeWindow;
        if (!this._canManage(window) || window.fullScreen || WorkspaceUtils.isMaximized(window)) return;
        if (this.registry.getState(window) === "ignored") return;
        const step = this.configManager.getGeneralSettings().resizeStep;
        const output = WorkspaceUtils.getWindowOutput(window);

        if (this.isWindowFloating(window)) {
            const fg = window.frameGeometry;
            const growth = (dir === "right" || dir === "down") ? step : -step;
            const horizontal = (dir === "left" || dir === "right");
            GeometryUtils.placeFloatingWindow(window, {
                x: fg.x,
                y: fg.y,
                width: horizontal ? Math.max(100, fg.width + growth) : fg.width,
                height: horizontal ? fg.height : Math.max(100, fg.height + growth)
            });
            return;
        }

        const layout = this.layoutManager.getActiveLayout(WorkspaceUtils.getCurrentSurfaceId(output));
        if (layout.resizeWindow(window, dir, step, output)) this.retileScreen(output);
    };
}
