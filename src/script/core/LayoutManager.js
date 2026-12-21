// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Layout Manager
 * ============================================================================
 * Coordinates all available layout engines, tracks per-surface active layout,
 * and handles layout cycling, migration, and application.
 */

import { DwindleLayout } from "../layouts/DwindleLayout.js";
import { ScrollableNiriLayout } from "../layouts/ScrollableNiriLayout.js";
import { FloatingLayout } from "../layouts/FloatingLayout.js";
import { MasterStackLayout } from "../layouts/MasterStackLayout.js";
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { TileNodeUtils } from "../utils/TileNodeUtils.js";

export class LayoutManager {
    constructor(engine = null) {
        this.engine = engine;
        this.layouts = new Map();
        this.activeLayoutIdBySurface = new Map();

        this.registerLayout(new DwindleLayout());
        this.registerLayout(new ScrollableNiriLayout());
        this.registerLayout(new FloatingLayout());
        this.registerLayout(new MasterStackLayout(1, 0.55));

        this.layoutOrder = [
            "dwindle",
            "niri-scrollable",
            "master-stack",
            "floating"
        ];
    }

    registerLayout(layoutEngine) {
        layoutEngine.engine = this.engine;
        this.layouts.set(layoutEngine.id, layoutEngine);
    }

    getLayout(layoutId) {
        return this.layouts.get(layoutId) || this.layouts.get("dwindle");
    }

    _extractOutputName(surfaceId) {
        if (!surfaceId || typeof surfaceId !== "string") return "";
        const lastUnderscore = surfaceId.lastIndexOf("_");
        return lastUnderscore > 0 ? surfaceId.slice(0, lastUnderscore) : surfaceId;
    }

    _isPrimaryOutputName(outputName) {
        try {
            if (typeof workspace !== "undefined" && workspace.screens && workspace.screens.length > 0) {
                let primaryScreen = workspace.screens[0];
                for (let i = 0; i < workspace.screens.length; i++) {
                    if (workspace.screens[i] && workspace.screens[i].primary === true) {
                        primaryScreen = workspace.screens[i];
                        break;
                    }
                }
                const primaryName = primaryScreen ? primaryScreen.name : "";
                if (primaryName && outputName && outputName !== primaryName) {
                    return false;
                }
            }
        } catch (e) {}
        return true;
    }

    getActiveLayoutId(surfaceId) {
        if (this.activeLayoutIdBySurface.has(surfaceId)) {
            return this.activeLayoutIdBySurface.get(surfaceId);
        }

        const outputName = this._extractOutputName(surfaceId);
        const isPrimary = this._isPrimaryOutputName(outputName);

        let def = "dwindle";
        if (this.engine && this.engine.configManager) {
            const cm = this.engine.configManager;
            // Per-monitor override from rules.json takes precedence if defined
            if (outputName && cm.config && cm.config.monitors && cm.config.monitors[outputName] && cm.config.monitors[outputName].layout) {
                const monLayout = cm.config.monitors[outputName].layout;
                if (this.layouts.has(monLayout)) return monLayout;
            }
            if (typeof cm.getGeneralSettings === "function") {
                const gen = cm.getGeneralSettings();
                if (!isPrimary && gen.startFloatingDefault === true) {
                    return "floating";
                }
                if (gen.defaultLayout && this.layouts.has(gen.defaultLayout)) {
                    def = gen.defaultLayout;
                }
            }
        }

        return def;
    }

    getActiveLayout(surfaceId) {
        const layoutId = this.getActiveLayoutId(surfaceId);
        return this.getLayout(layoutId);
    }

    setActiveLayoutId(surfaceId, layoutId, output = null, desktop = null) {
        if (!this.layouts.has(layoutId)) return;
        const oldId = this.getActiveLayoutId(surfaceId);
        if (oldId !== layoutId) {
            try {
                const dwindle = this.layouts.get("dwindle");
                if (dwindle && dwindle.trees) {
                    dwindle.trees.delete(surfaceId);
                }
            } catch (e) {}

            // Strictly scope cleanup to windows on THIS surface (never corrupt other monitors or desktops)
            try {
                const targetOutName = output ? (output.name || String(output)) : this._extractOutputName(surfaceId);
                const curDesktop = desktop || (typeof workspace !== "undefined" ? workspace.currentDesktop : null);
                const wins = WorkspaceUtils.getWorkspaceWindows();
                const reg = this.engine ? this.engine.registry : null;

                for (let i = 0; i < wins.length; i++) {
                    const w = wins[i];
                    if (!w || !w.normalWindow) continue;

                    // Strictly match screen output
                    if (output) {
                        if (!WorkspaceUtils.isWindowOnScreen(w, output)) continue;
                    } else if (targetOutName) {
                        const wOut = w.output;
                        const wOutName = wOut ? (wOut.name || String(wOut)) : "";
                        if (wOutName && wOutName !== targetOutName) continue;
                    }

                    // Strictly match virtual desktop when per-desktop isolation is active
                    if (WorkspaceUtils.perDesktopIsolation && curDesktop) {
                        if (!WorkspaceUtils.isWindowOnDesktop(w, curDesktop)) continue;
                    }

                    const entry = reg ? reg.getEntry(w) : null;
                    if (entry && entry.state !== "tiled") continue;

                    delete w._hilbertFloatingLayoutApplied;
                    delete w._hilbertMinEffectiveWidth;
                    delete w._hilbertMinEffectiveHeight;
                    delete w._hilbertPseudo;
                    delete w._hilbertPseudoSize;
                    if (layoutId === "floating") {
                        delete w._hilbertCellRect;
                    }
                    // Preserve legitimately maximized windows on this surface when switching layouts
                    const isMax = (typeof w.maximizeMode === "number" && w.maximizeMode !== 0);
                    if (!isMax) {
                        TileNodeUtils.untileWindow(w, false);
                    }
                    if (entry && typeof entry.absoluteOrder === "number") {
                        entry.layoutPosition = entry.absoluteOrder;
                    }
                }
                if (reg && this.engine && this.engine.windowOrderMap && this.engine.windowOrderMap.has(surfaceId)) {
                    const list = this.engine.windowOrderMap.get(surfaceId);
                    this.engine.windowOrderMap.set(surfaceId, reg.sortWindows(list, false));
                }
            } catch (e) {}
        }
        this.activeLayoutIdBySurface.set(surfaceId, layoutId);
    }

    /**
     * Migrates active surface layout IDs and internal layout state maps when toggling desktop isolation,
     * pruning orphaned entries from the previous key scheme.
     */
    migrateSurfaces(snapshots, oldToNewSidMap) {
        const nextActive = new Map();
        for (let i = 0; i < snapshots.length; i++) {
            const snap = snapshots[i];
            const newSid = oldToNewSidMap.get(snap.oldSid);
            if (newSid) {
                nextActive.set(newSid, snap.layoutId);
            }
        }
        this.activeLayoutIdBySurface = nextActive;

        const migrateMap = (map) => {
            if (!map || typeof map.get !== "function") return;
            const next = new Map();
            for (const [oldSid, newSid] of oldToNewSidMap.entries()) {
                if (map.has(oldSid)) {
                    next.set(newSid, map.get(oldSid));
                }
            }
            map.clear();
            for (const [k, v] of next.entries()) {
                map.set(k, v);
            }
        };

        const dwindle = this.layouts.get("dwindle");
        if (dwindle && dwindle.trees) migrateMap(dwindle.trees);

        const niri = this.layouts.get("niri-scrollable");
        if (niri) {
            if (niri.gridStates) migrateMap(niri.gridStates);
            if (niri.scrollOffsets) migrateMap(niri.scrollOffsets);
        }

        const master = this.layouts.get("master-stack");
        if (master) {
            if (master.masterRatios) migrateMap(master.masterRatios);
            if (master.stackHeightRatios) migrateMap(master.stackHeightRatios);
        }

        const floating = this.layouts.get("floating");
        if (floating && floating.cascadeIndices) migrateMap(floating.cascadeIndices);
    }

    cycleNextLayout(surfaceId, output = null, desktop = null) {
        let activeOrder = [];
        if (this.engine && this.engine.configManager && typeof this.engine.configManager.getGeneralSettings === "function") {
            const gen = this.engine.configManager.getGeneralSettings();
            if (gen.cycleDwindle !== false) activeOrder.push("dwindle");
            if (gen.cycleColumns !== false) activeOrder.push("niri-scrollable");
            if (gen.cycleMaster !== false) activeOrder.push("master-stack");
            if (gen.cycleFloating !== false) activeOrder.push("floating");
        }

        if (activeOrder.length === 0) activeOrder = this.layoutOrder;

        const currentId = this.getActiveLayoutId(surfaceId);
        const currentIdx = activeOrder.indexOf(currentId);
        const nextIdx = currentIdx === -1 ? 0 : (currentIdx + 1) % activeOrder.length;
        const nextId = activeOrder[nextIdx];

        this.setActiveLayoutId(surfaceId, nextId, output, desktop);
        return this.getLayout(nextId);
    }

    applyLayoutToSurface(tileManager, windows, surfaceId, output) {
        try {
            if (!tileManager || !tileManager.rootTile || !windows) return;
            const layoutId = this.getActiveLayoutId(surfaceId);
            const layoutEngine = this.getLayout(layoutId);

            TileNodeUtils.resetRootTile(tileManager.rootTile);
            layoutEngine.applyLayout(tileManager.rootTile, windows, output, surfaceId);

            for (let i = 0; i < windows.length; i++) {
                if (windows[i]) windows[i]._lastHilbertLayout = layoutId;
            }
        } catch (e) {
            print(`[Hilbert] CRITICAL ERROR in applyLayoutToSurface: ${e}\n${e.stack}`);
        }
    }

    swapWindows(winA, winB, surfaceId, output) {
        if (!surfaceId || !output) return false;
        const layoutId = this.getActiveLayoutId(surfaceId);
        const layoutEngine = this.getLayout(layoutId);
        if (layoutEngine && typeof layoutEngine.swapWindows === "function") {
            return layoutEngine.swapWindows(winA, winB, output);
        }
        return false;
    }
}
