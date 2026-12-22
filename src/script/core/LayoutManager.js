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
import { WindowFilter } from "../utils/WindowFilter.js";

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

    /**
     * Switches what a monitor is showing to another layout. The window order carries over, and every
     * layout keeps its own splits, columns and sizes for when it is used again.
     */
    setActiveLayoutId(layoutId, output) {
        if (!this.layouts.has(layoutId)) return false;
        const desktop = WorkspaceUtils.getCurrentDesktop(output);
        const surfaceId = WorkspaceUtils.computeSurfaceId(output, desktop);
        if (this.getActiveLayoutId(surfaceId) === layoutId) return false;
        const found = WindowFilter.collectSurfaceWindows(output, desktop, this.engine);
        if (!found) return false;

        this.activeLayoutIdBySurface.set(surfaceId, layoutId);
        const windows = found.tiled.concat(found.away);
        for (let i = 0; i < windows.length; i++) {
            delete windows[i]._hilbertMinEffectiveWidth;
            delete windows[i]._hilbertMinEffectiveHeight;
            delete windows[i]._hilbertPseudo;
            delete windows[i]._hilbertPseudoSize;
        }
        this.getLayout(layoutId).adoptOrder(surfaceId, this.engine.registry.sortWindows(windows));
        return true;
    }

    /**
     * Moves the layout choice and all layout state to new surface IDs when desktop isolation is toggled,
     * dropping what belongs to surfaces that no longer exist.
     * @param {Map<string, string>} newIds Old surface ID -> new surface ID
     */
    migrateSurfaces(newIds) {
        const maps = [this.activeLayoutIdBySurface];
        // Pin the layout in use, because the default may differ under the new ID
        newIds.forEach((newId, oldId) => {
            this.activeLayoutIdBySurface.set(oldId, this.getActiveLayoutId(oldId));
        });
        this.layouts.forEach((layout) => maps.push(...layout.getSurfaceMaps()));
        for (let i = 0; i < maps.length; i++) {
            const map = maps[i];
            const kept = [];
            newIds.forEach((newId, oldId) => {
                if (map.has(oldId)) kept.push([newId, map.get(oldId)]);
            });
            map.clear();
            for (let j = 0; j < kept.length; j++) map.set(kept[j][0], kept[j][1]);
        }
    }

    /** Drops every reference to a closed window. */
    forgetWindow(window) {
        this.layouts.forEach((layout) => layout.forgetWindow(window));
    }

    /** Switches a monitor to the next layout that is enabled for cycling. */
    cycleNextLayout(output) {
        const gen = this.engine.configManager.getGeneralSettings();
        let order = [];
        if (gen.cycleDwindle !== false) order.push("dwindle");
        if (gen.cycleColumns !== false) order.push("niri-scrollable");
        if (gen.cycleMaster !== false) order.push("master-stack");
        if (gen.cycleFloating !== false) order.push("floating");
        if (order.length === 0) order = this.layoutOrder;

        const current = this.getActiveLayoutId(WorkspaceUtils.getCurrentSurfaceId(output));
        return this.setActiveLayoutId(order[(order.indexOf(current) + 1) % order.length], output);
    }
}
