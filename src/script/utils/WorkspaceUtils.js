// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

export const WorkspaceUtils = {};

WorkspaceUtils.perDesktopIsolation = true;
WorkspaceUtils._winListMode = 0; // 0=auto, 1=windowList(), 2=windowList, 3=stackingOrder, 4=windows

WorkspaceUtils.resetCache = function() {
        WorkspaceUtils._winListMode = 0;
    };

WorkspaceUtils._extractList = function(list) {
        if (!list) return null;
        if (Array.isArray(list)) return list;
        const len = list.length;
        if (typeof len === "number") {
            const arr = new Array(len);
            for (let i = 0; i < len; i++) arr[i] = list[i];
            return arr;
        }
        const cnt = list.count;
        if (typeof cnt === "number") {
            const arr = new Array(cnt);
            const hasAt = typeof list.at === "function";
            for (let i = 0; i < cnt; i++) {
                arr[i] = typeof list[i] !== "undefined" ? list[i] : (hasAt ? list.at(i) : undefined);
            }
            return arr;
        }
        try { return Array.from(list); } catch (e) { return null; }
    };

WorkspaceUtils.getWorkspaceWindows = function() {
        if (typeof workspace === "undefined" || !workspace) return [];

        const mode = WorkspaceUtils._winListMode;
        if (mode === 1) {
            try { return WorkspaceUtils._extractList(workspace.windowList()) || []; } catch (e) { WorkspaceUtils._winListMode = 0; }
        } else if (mode === 2) {
            return WorkspaceUtils._extractList(workspace.windowList) || [];
        } else if (mode === 3) {
            return WorkspaceUtils._extractList(workspace.stackingOrder) || [];
        } else if (mode === 4) {
            return WorkspaceUtils._extractList(workspace.windows) || [];
        }

        // First-call API discovery: prefer KWin 6's canonical workspace.windowList()
        if (typeof workspace.windowList === "function") {
            try {
                const res = WorkspaceUtils._extractList(workspace.windowList());
                if (res) {
                    WorkspaceUtils._winListMode = 1;
                    return res;
                }
            } catch (e) {}
        }

        let bestArr = [];
        let bestMode = 0;
        const wlProp = (typeof workspace.windowList !== "undefined" && typeof workspace.windowList !== "function") ? WorkspaceUtils._extractList(workspace.windowList) : null;
        if (wlProp && wlProp.length >= bestArr.length) { bestArr = wlProp; bestMode = 2; }

        const soProp = (typeof workspace.stackingOrder !== "undefined") ? WorkspaceUtils._extractList(workspace.stackingOrder) : null;
        if (soProp && (bestMode === 0 || soProp.length > bestArr.length)) { bestArr = soProp; bestMode = 3; }

        const wProp = (typeof workspace.windows !== "undefined") ? WorkspaceUtils._extractList(workspace.windows) : null;
        if (wProp && (bestMode === 0 || wProp.length > bestArr.length)) { bestArr = wProp; bestMode = 4; }

        if (bestMode !== 0) {
            WorkspaceUtils._winListMode = bestMode;
        }
        return bestArr;
    }

WorkspaceUtils.isWindowOnDesktop = function(w, currentDesktop) {
        if (!w) return false;
        if (!currentDesktop || w.onAllDesktops) return true;
        const desks = w.desktops;
        if (desks && typeof desks.length !== "undefined") {
            const len = desks.length;
            if (len === 1 && desks[0] === currentDesktop) return true;
            const cdId = currentDesktop.id || currentDesktop.name || (typeof currentDesktop.desktop !== "undefined" ? currentDesktop.desktop : currentDesktop);
            for (let i = 0; i < len; i++) {
                const d = desks[i];
                if (!d) continue;
                if (d === currentDesktop) return true;
                const dId = d.id || d.name || (typeof d.desktop !== "undefined" ? d.desktop : d);
                if (dId === cdId) return true;
            }
        }
        if (typeof w.desktop !== "undefined") {
            if (w.desktop === currentDesktop) return true;
            const cdId = currentDesktop.id || currentDesktop.name || (typeof currentDesktop.desktop !== "undefined" ? currentDesktop.desktop : currentDesktop);
            if (w.desktop === cdId) return true;
        }
        return false;
    }

WorkspaceUtils.isWindowOnScreen = function(w, output) {
        if (!w) return false;
        if (!output || w.output === output) return true;
        if (typeof workspace !== "undefined" && workspace.screens && workspace.screens.length <= 1) return true;

        const outName = output.name || (typeof output === "string" ? output : "default");
        const wOut = w.output;
        const winOutName = wOut ? (wOut.name || (typeof wOut === "string" ? wOut : "default")) : "default";
        return winOutName === outName;
    }

WorkspaceUtils.computeSurfaceId = function(output, currentDesktop) {
        let outName = "default";
        if (output) {
            if (output.name) outName = output.name;
            else if (typeof output === "string") outName = output;
        }

        if (!WorkspaceUtils.perDesktopIsolation) {
            return outName + "_all";
        }

        let cdId = "all";
        if (currentDesktop) {
            if (currentDesktop.id) cdId = currentDesktop.id;
            else if (currentDesktop.name) cdId = currentDesktop.name;
            else if (typeof currentDesktop.desktop !== "undefined") cdId = currentDesktop.desktop;
            else cdId = currentDesktop;
        }

        return outName + "_" + cdId;
    }

/**
 * The virtual desktop shown on a monitor. Plasma 6.7+ can show a different one on each monitor
 * (PerOutputVirtualDesktops); older versions have a single current desktop.
 */
WorkspaceUtils.getCurrentDesktop = function(output) {
        if (typeof workspace === "undefined" || !workspace) return null;
        if (output && typeof workspace.currentDesktopForScreen === "function") {
            try {
                const desktop = workspace.currentDesktopForScreen(output);
                if (desktop) return desktop;
            } catch (e) {}
        }
        return workspace.currentDesktop || null;
    }

/** Surface ID (monitor + desktop) of what a monitor is showing now. */
WorkspaceUtils.getCurrentSurfaceId = function(output) {
        return WorkspaceUtils.computeSurfaceId(output, WorkspaceUtils.getCurrentDesktop(output));
    }

/** Monitor a window is on, falling back to the active one. */
WorkspaceUtils.getWindowOutput = function(window) {
        return (window && window.output) || workspace.activeScreen || (workspace.screens && workspace.screens[0]) || null;
    }

/**
 * Name of a window's app for log messages. Titles must never be logged: they are private, and a web page could
 * choose one that looks like a message from Hilbert to the programs reading the log.
 */
WorkspaceUtils.getAppName = function(window) {
        const name = String((window && (window.resourceClass || window.resourceName)) || "unknown app");
        return name.replace(/[^\w.@+ -]/g, "?").slice(0, 80);
    }

/** True if a window is maximized in at least one direction. */
WorkspaceUtils.isMaximized = function(window) {
        const mode = window.maximizeMode;
        return typeof mode === "number" && mode !== 0;
    }

/** False only for windows that belong to other Plasma Activities. */
WorkspaceUtils.isWindowOnCurrentActivity = function(window) {
        const activities = window.activities;
        const current = workspace.currentActivity;
        if (!activities || !activities.length || !current) return true;
        return activities.indexOf(current) !== -1;
    }

/** Changes whenever a monitor is added, removed, moved or resized. */
WorkspaceUtils.getScreenSignature = function() {
        const screens = workspace.screens || [];
        const parts = [];
        for (let i = 0; i < screens.length; i++) {
            const g = screens[i].geometry;
            parts.push(`${screens[i].name}:${g.x},${g.y},${g.width}x${g.height}`);
        }
        return parts.sort().join("|");
    }

WorkspaceUtils.findScreen = function(name) {
        const screens = workspace.screens || [];
        for (let i = 0; i < screens.length; i++) {
            if (screens[i].name === name) return screens[i];
        }
        return null;
    }

/** Monitor KWin assigns to a window centred on this point (same rule as KWin's Workspace::outputAt). */
WorkspaceUtils.getNearestScreen = function(x, y) {
        const screens = workspace.screens || [];
        let best = null;
        let bestDistance = Infinity;
        for (let i = 0; i < screens.length; i++) {
            const g = screens[i].geometry;
            const dx = Math.max(g.x, Math.min(x, g.x + g.width - 1)) - x;
            const dy = Math.max(g.y, Math.min(y, g.y + g.height - 1)) - y;
            const distance = dx * dx + dy * dy;
            if (distance < bestDistance) {
                bestDistance = distance;
                best = screens[i];
            }
        }
        return best;
    }

WorkspaceUtils.getUsableArea = function(output, sampleWin) {
        // Option 0 is KWin::PlacementArea (and Option 2 is KWin::MaximizeArea).
        // Both exclude static struts (static panels) while NOT excluding auto-hide panels.
        const opt = (typeof KWin !== "undefined" && typeof KWin.PlacementArea !== "undefined") ? KWin.PlacementArea : 0;
        if (output) {
            try {
                const area = workspace.clientArea(opt, output, WorkspaceUtils.getCurrentDesktop(output));
                if (area && area.width > 100 && area.height > 100) return area;
            } catch (e) {}
        }
        if (sampleWin) {
            try {
                const area = workspace.clientArea(opt, sampleWin);
                if (area && area.width > 100 && area.height > 100) return area;
            } catch (e) {}
        }
        return (output && output.geometry) ? output.geometry : { x: 0, y: 0, width: 1920, height: 1080 };
    }
