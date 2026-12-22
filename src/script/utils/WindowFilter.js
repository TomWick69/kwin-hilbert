// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import { WorkspaceUtils } from "./WorkspaceUtils.js";
import { TileNodeUtils } from "./TileNodeUtils.js";

const NORMAL_LAYER = 2; // KWin::NormalLayer

export class WindowFilter {
    static _matchesIdentity(re, w) {
        const rc = w.resourceClass;
        if (rc && re.test(rc)) return true;
        const rn = w.resourceName;
        return !!(rn && rn !== rc && re.test(rn));
    }

    /**
     * True for a window that is out of the grid only for now: fullscreen, or pinned with Keep Above / Keep Below.
     */
    static isSuspended(w) {
        return !!w.fullScreen || (typeof w.layer === "number" && w.layer !== NORMAL_LAYER);
    }

    /**
     * True if a maximized window should stay out of the grid. Windows that opened maximized are tiled,
     * and a maximize flag that does not match the real size is stale, so it is cleared.
     */
    static _isKeptMaximized(w, area, now) {
        if (!WorkspaceUtils.isMaximized(w)) return false;
        const mode = w.maximizeMode;
        if (w._hilbertSpawnUnmaxUntil && now < w._hilbertSpawnUnmaxUntil) return false;
        if (w._hilbertMaxChangingUntil && now < w._hilbertMaxChangingUntil) return true;

        const fg = w.frameGeometry;
        const stale = fg && area && (
            ((mode & 2) !== 0 && fg.width < area.width - 120) ||
            ((mode & 1) !== 0 && fg.height < area.height - 180)
        );
        if (stale) TileNodeUtils.untileWindow(w, true);
        return !stale;
    }

    /**
     * Collects the windows that have a place on a surface (monitor + desktop):
     * - tiled: visible now, so they are laid out
     * - away:  expected back, so layouts keep their place for them. Minimized, maximized, suspended,
     *          on another activity, or on another desktop while all desktops share one layout.
     * @returns {{tiled: KWin.Window[], away: KWin.Window[]}|null} null while the screen is locked
     */
    static collectSurfaceWindows(output, desktop, engine) {
        const allWin = WorkspaceUtils.getWorkspaceWindows();
        const registry = engine.registry;
        const now = Date.now();
        const area = WorkspaceUtils.getUsableArea(output, null);
        const tiled = [];
        const away = [];

        for (let i = 0; i < allWin.length; i++) {
            const w = allWin[i];
            if (!w) continue;

            const entry = registry.getEntry(w);
            if (!entry || entry.state !== "tiled") {
                if (w.lockScreen || WindowFilter._matchesIdentity(WindowFilter.LOCKSCREEN_REGEX, w)) return null;
                continue;
            }
            if (!WorkspaceUtils.isWindowOnScreen(w, output)) continue;

            const onDesktop = WorkspaceUtils.isWindowOnDesktop(w, desktop);
            if (!onDesktop && WorkspaceUtils.perDesktopIsolation) continue;

            const visible = onDesktop && !w.minimized && !w._hilbertSpawnDelayActive &&
                !WindowFilter.isSuspended(w) && WorkspaceUtils.isWindowOnCurrentActivity(w) &&
                !WindowFilter._isKeptMaximized(w, area, now);
            // Ending a stale maximized state can return the window to another monitor
            if (WorkspaceUtils.isWindowOnScreen(w, output)) (visible ? tiled : away).push(w);
        }

        return { tiled: tiled, away: away };
    }
}

// Exact lock screen and login greeter names, so apps such as "my-greeter-tool" never stop tiling
WindowFilter.LOCKSCREEN_REGEX = /^(?:(?:org\.kde\.)?(?:kscreenlocker(?:_greet)?|sddm-greeter(?:-qt6)?)|lockscreen)$/i;
