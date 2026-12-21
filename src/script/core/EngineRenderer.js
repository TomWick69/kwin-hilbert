// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { WindowFilter } from "../utils/WindowFilter.js";

export function applyEngineRenderer(HilbertEngine) {
    HilbertEngine.prototype._retileSurfaceInternal = function(output, desktop, ignoreWin = null) {
        if (this.isPaused) return;
        if (!output || typeof output.name === "undefined") {
            output = workspace.activeScreen || (workspace.screens && workspace.screens.length > 0 ? workspace.screens[0] : null);
        }
        if (!output || !desktop) return;

        // Early exit for background desktops BEFORE scanning workspace windows, sorting, or calling KWin C++ rootTile
        const curDesktop = workspace.currentDesktop;
        if (curDesktop && desktop !== curDesktop && desktop.id !== curDesktop.id && desktop.name !== curDesktop.name) {
            return;
        }

        const surfaceId = WorkspaceUtils.computeSurfaceId(output, desktop);

        let windows = WindowFilter.getValidWindowsForSurface(output, desktop, this);
        if (windows === null) return; // Lockscreen detected

        if (ignoreWin) {
            const filtered = [];
            for (let i = 0; i < windows.length; i++) {
                if (windows[i] !== ignoreWin) filtered.push(windows[i]);
            }
            windows = filtered;
        }

        const layoutId = this.layoutManager.getActiveLayoutId(surfaceId);
        const layoutEngine = this.layoutManager.getLayout(layoutId);

        if (windows.length === 0) {
            this.windowOrderMap.set(surfaceId, []);
            if (layoutEngine && typeof layoutEngine.applyLayout === "function") {
                layoutEngine.applyLayout(null, [], output, surfaceId);
            }
            return;
        }

        let rootTile = null;
        try {
            if (typeof workspace.rootTile === "function") {
                rootTile = workspace.rootTile(output, desktop);
            }
        } catch (e) {}
        if (!rootTile && typeof workspace.tilingForScreen === "function") {
            const tm = workspace.tilingForScreen(output);
            if (tm) rootTile = tm.rootTile;
        }

        const gaps = this.configManager.getGapsForLayout(layoutId);
        const padding = (gaps && typeof gaps.innerHoriz === "number" && isFinite(gaps.innerHoriz)) ? Math.max(0, gaps.innerHoriz) : 0;
        if (rootTile && rootTile.padding !== padding) {
            try { rootTile.padding = padding; } catch (e) {}
        }

        const registry = this.registry;
        const ordered = windows.slice();
        ordered.sort((a, b) => {
            const entryA = registry.getEntry(a);
            const entryB = registry.getEntry(b);
            const posA = entryA ? (typeof entryA.layoutPosition === "number" ? entryA.layoutPosition : entryA.absoluteOrder) : 9999;
            const posB = entryB ? (typeof entryB.layoutPosition === "number" ? entryB.layoutPosition : entryB.absoluteOrder) : 9999;
            return posA - posB;
        });
        this.windowOrderMap.set(surfaceId, ordered);

        if (layoutEngine && typeof layoutEngine.applyLayout === "function") {
            try {
                layoutEngine.applyLayout(rootTile, ordered, output, surfaceId);
            } catch (e) {
                print(`[Hilbert] ERROR calling applyLayout: ${e}\n${e.stack}`);
            }
            for (let i = 0; i < ordered.length; i++) {
                if (ordered[i]) ordered[i]._lastHilbertLayout = layoutId;
            }
        } else {
            print(`[Hilbert] WARNING: No valid layout engine found for ${layoutId}`);
        }
    };
}
