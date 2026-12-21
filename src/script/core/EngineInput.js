// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * EngineInput
 */
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";

export function applyEngineInput(HilbertEngine) {
    HilbertEngine.prototype._syncSwappedOrder = function(winA, winB) {
        if (!winA || !winB || winA === winB) return;
        if (this.windowOrderMap) {
            for (const list of this.windowOrderMap.values()) {
                const idxA = list.indexOf(winA);
                const idxB = list.indexOf(winB);
                if (idxA !== -1 && idxB !== -1) {
                    list[idxA] = winB;
                    list[idxB] = winA;
                    break;
                }
            }
        }
        const entryA = this.registry ? this.registry.getEntry(winA) : null;
        const entryB = this.registry ? this.registry.getEntry(winB) : null;
        if (entryA && entryB && typeof entryA.layoutPosition === "number" && typeof entryB.layoutPosition === "number") {
            const temp = entryA.layoutPosition;
            entryA.layoutPosition = entryB.layoutPosition;
            entryB.layoutPosition = temp;
        }
    };

    HilbertEngine.prototype.swapWindowsInOrder = function(winA, winB) {
        if (!winA || !winB || winA === winB || this.isPaused) return;
        const output = winA.output || workspace.activeScreen || (workspace.screens && workspace.screens[0]);
        const currentDesktop = workspace.currentDesktop;
        if (output && this.layoutManager && typeof WorkspaceUtils !== "undefined") {
            const surfaceId = WorkspaceUtils.computeSurfaceId(output, currentDesktop);
            this.layoutManager.swapWindows(winA, winB, surfaceId, output);
        }
        this._syncSwappedOrder(winA, winB);
    };

    HilbertEngine.prototype.promoteMaster = function(win = null) {
        if (this.isPaused) return;
        const target = win || workspace.activeWindow;
        if (!target || !target.normalWindow) return;
        const output = target.output || workspace.activeScreen || (workspace.screens && workspace.screens[0]);
        if (!output) return;
        const currentDesktop = workspace.currentDesktop;
        const surfaceId = WorkspaceUtils.computeSurfaceId(output, currentDesktop);
        let list = this.windowOrderMap.get(surfaceId);
        if (!list || list.length === 0) {
            for (const l of this.windowOrderMap.values()) {
                if (l.indexOf(target) !== -1) {
                    list = l;
                    break;
                }
            }
        }
        if (list && list.length > 1) {
            const idx = list.indexOf(target);
            if (idx > 0) {
                const oldMaster = list[0];
                if (this.layoutManager) {
                    this.layoutManager.swapWindows(target, oldMaster, surfaceId, output);
                }
                list[0] = target;
                list[idx] = oldMaster;
                const entryTarget = this.registry.getEntry(target);
                const entryOld = this.registry.getEntry(oldMaster);
                if (entryTarget && entryOld && typeof entryTarget.layoutPosition === "number" && typeof entryOld.layoutPosition === "number") {
                    const temp = entryTarget.layoutPosition;
                    entryTarget.layoutPosition = entryOld.layoutPosition;
                    entryOld.layoutPosition = temp;
                }
                print(`[Hilbert] Promoted '${target.caption}' to master position (swapped with '${oldMaster.caption}')`);
                this._retileWindowDesktops(target);
            }
        }
    };

    HilbertEngine.prototype.toggleSplitDirection = function() {
        if (this.isPaused) return;
        const basis = workspace.activeWindow;
        if (!basis || !basis.normalWindow) return;
        const output = basis.output || workspace.activeScreen || (workspace.screens && workspace.screens[0]);
        const currentDesktop = workspace.currentDesktop;
        if (!output || !this.layoutManager) return;
        const surfaceId = WorkspaceUtils.computeSurfaceId(output, currentDesktop);
        const layoutId = this.layoutManager.getActiveLayoutId(surfaceId);
        const layoutEngine = this.layoutManager.getLayout(layoutId);
        if (layoutEngine && typeof layoutEngine.toggleSplitDirection === "function") {
            if (layoutEngine.toggleSplitDirection(basis, output)) {
                this._retileWindowDesktops(basis);
            }
        }
    };

    HilbertEngine.prototype.toggleMaximize = function(win = null) {
        if (this.isPaused) return;
        const target = win || workspace.activeWindow;
        if (!target || !target.normalWindow) return;

        if (target._niriDriftTimer) {
            this._untrackWindowTimer(target, target._niriDriftTimer);
            this.kwinClearTimeout(target._niriDriftTimer);
            target._niriDriftTimer = null;
        }

        const maxMode = target.maximizeMode;
        const isMaximized = (typeof maxMode === "number" && maxMode !== 0);
        const isFullScreen = !!target.fullScreen;

        if (isMaximized || isFullScreen) {
            target._hilbertMaxChangingUntil = Date.now() + 300;
            target._hilbertSpawnUnmaxUntil = 0;
            target._hilbertWasMaximized = true;

            if (isFullScreen) {
                target._hilbertImmediateExitFullScreen = true;
                if (target._hilbertGraceTimer) {
                    this._untrackWindowTimer(target, target._hilbertGraceTimer);
                    this.kwinClearTimeout(target._hilbertGraceTimer);
                    target._hilbertGraceTimer = null;
                }
                try { target.fullScreen = false; } catch (e) {}
            }
            if (isMaximized && typeof target.setMaximize === "function") {
                try { target.setMaximize(false, false); } catch (e) {}
            }

            // Immediately restore tiled state (0ms gap) when exiting fullscreen/maximize synchronously
            const nowMax = (typeof target.maximizeMode === "number" && target.maximizeMode !== 0);
            if (!nowMax && !target.fullScreen) {
                target._hilbertWasMaximized = false;
                target._hilbertMaxChangingUntil = 0;
                target._hilbertImmediateExitFullScreen = false;
                const entry = this.registry ? this.registry.getEntry(target) : null;
                if (entry && entry.ignoredDueToFullScreen) {
                    entry.ignoredDueToFullScreen = false;
                    this.registry.setState(target, "tiled");
                }
                if (entry && entry.state === "tiled") {
                    this._retileWindowDesktops(target);
                }
            }
        } else {
            if (target.maximizable === false) return;
            target._hilbertMaxChangingUntil = Date.now() + 300;
            target._hilbertSpawnUnmaxUntil = 0;
            if (target.tile !== null) {
                try { target.tile = null; } catch (e) {}
            }
            const qtm = target.quickTileMode;
            if (typeof qtm !== "undefined" && qtm !== 0) {
                try { target.quickTileMode = 0; } catch (e) {}
            }
            if (typeof target.setMaximize === "function") {
                try { target.setMaximize(true, true); } catch (e) {}
            }
            target._hilbertWasMaximized = true;
        }
    };

    HilbertEngine.prototype.togglePseudoTile = function() {
        if (this.isPaused) return;
        const basis = workspace.activeWindow;
        if (!basis || !basis.normalWindow) return;
        const output = basis.output || workspace.activeScreen || (workspace.screens && workspace.screens[0]);
        if (!output) return;

        const entry = this.registry ? this.registry.getEntry(basis) : null;
        if (entry && entry.state !== "tiled") return;
        const surfaceId = WorkspaceUtils.computeSurfaceId(output, workspace.currentDesktop);
        if (this.layoutManager && this.layoutManager.getActiveLayoutId(surfaceId) === "floating") return;

        if (basis._hilbertPseudo) {
            basis._hilbertPseudo = false;
            delete basis._hilbertPseudoSize;
        } else {
            basis._hilbertPseudo = true;
            const cell = basis._hilbertCellRect || basis.frameGeometry || { width: 800, height: 600 };
            const area = WorkspaceUtils.getUsableArea(output, basis);
            const saved = entry && entry.floatingGeometry ? entry.floatingGeometry : null;
            const savedUsable = saved && saved.width >= 120 && saved.height >= 120 &&
                saved.width < cell.width - 20 && saved.height < cell.height - 20 &&
                (!area || (saved.width < area.width - 40 && saved.height < area.height - 40));
            if (savedUsable) {
                basis._hilbertPseudoSize = { width: Math.round(saved.width), height: Math.round(saved.height) };
            } else {
                basis._hilbertPseudoSize = {
                    width: Math.max(200, Math.round(cell.width * 0.75)),
                    height: Math.max(150, Math.round(cell.height * 0.75))
                };
            }
        }
        this._retileWindowDesktops(basis);
    };

    HilbertEngine.prototype.resizeActiveWindow = function(dir) {
        if (this.isPaused) return;
        const basis = workspace.activeWindow;
        if (!basis || !basis.normalWindow) return;
        const step = (this.configManager.config.general && typeof this.configManager.config.general.resizeStep === "number") ? this.configManager.config.general.resizeStep : 40;
        const entry = this.registry ? this.registry.getEntry(basis) : null;
        if (entry && entry.state === "ignored") return;

        let isFloating = entry ? (entry.state === "floating") : (basis.tile === null);
        const output = basis.output || workspace.activeScreen || (workspace.screens && workspace.screens[0]);
        if (!isFloating && this.layoutManager && output) {
            const surfaceId = WorkspaceUtils.computeSurfaceId(output, workspace.currentDesktop);
            if (this.layoutManager.getActiveLayoutId(surfaceId) === "floating") {
                isFloating = true;
            }
        }

        if (isFloating) {
            const fg = basis.frameGeometry;
            if (!fg) return;
            let nw = fg.width;
            let nh = fg.height;
            if (dir === "right") nw += step;
            if (dir === "left") nw = Math.max(100, nw - step);
            if (dir === "down") nh += step;
            if (dir === "up") nh = Math.max(100, nh - step);
            GeometryUtils.assignWindowRect(basis, { x: fg.x, y: fg.y, width: nw, height: nh });
            delete basis._hilbertCellRect;
            print(`[Hilbert] Resized floating window by ${step}px (${dir})`);
            return;
        }

        const currentDesktop = workspace.currentDesktop;
        if (!output || !this.layoutManager) return;
        const surfaceId = WorkspaceUtils.computeSurfaceId(output, currentDesktop);
        const layoutId = this.layoutManager.getActiveLayoutId(surfaceId);
        const layoutEngine = this.layoutManager.getLayout(layoutId);
        if (layoutEngine && typeof layoutEngine.resizeWindow === "function") {
            if (layoutEngine.resizeWindow(basis, dir, step, output)) {
                this._retileWindowDesktops(basis);
            }
        } else {
            print(`[Hilbert] Active layout ${layoutId} does not support directional ratio resizing.`);
        }
    };
}
