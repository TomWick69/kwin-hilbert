// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import { WorkspaceUtils } from "./WorkspaceUtils.js";
import { TileNodeUtils } from "./TileNodeUtils.js";

export class WindowFilter {
    static _matchesIdentity(re, w) {
        const rc = w.resourceClass;
        if (rc && re.test(rc)) return true;
        const rn = w.resourceName;
        if (rn && rn !== rc && re.test(rn)) return true;
        const aid = w.appId;
        if (aid && aid !== rc && aid !== rn && re.test(aid)) return true;
        return false;
    }

    static getValidWindowsForSurface(output, desktop, engine) {
        const allWin = WorkspaceUtils.getWorkspaceWindows();
        const len = allWin.length;
        const now = Date.now();
        const lockRe = WindowFilter.LOCKSCREEN_REGEX;
        const ignoreRe = WindowFilter.IGNORE_REGEX;
        const closing = engine.closingWindows;
        const registry = engine.registry;
        const isSingleScreen = !(typeof workspace !== "undefined" && workspace.screens && workspace.screens.length > 1);
        const validWindows = [];

        // Single pass: fast-fail on any lockscreen/greeter while collecting valid tiled windows for this surface
        for (let i = 0; i < len; i++) {
            const w = allWin[i];
            if (!w) continue;

            const layer = w.layer;
            if (w.lockScreen || layer === 10 || WindowFilter._matchesIdentity(lockRe, w)) {
                print("[Hilbert] Login/lock screen greeter detected. Operating in pure vanilla mode.");
                return null;
            }

            if (!w.normalWindow || w.specialWindow || w.minimized || w.splash || w.dock || w.fullScreen || (typeof layer === "number" && layer !== 2) || closing.has(w) || w._hilbertSpawnDelayActive) {
                continue;
            }

            // Allow startup-maximized windows through during their spawn unmaximize window so Hilbert can unmaximize & tile them cleanly.
            // Also heal stale KWin maximizeMode flags where the window is NOT actually maximized on screen (e.g. half-width with maxMode=3).
            const maxMode = w.maximizeMode;
            if (typeof maxMode === "number" && maxMode !== 0) {
                const unmaxUntil = w._hilbertSpawnUnmaxUntil;
                const isStartupUnmax = !!(unmaxUntil && now < unmaxUntil);
                if (!isStartupUnmax) {
                    const isTransitioning = !!(w._hilbertMaxChangingUntil && now < w._hilbertMaxChangingUntil);
                    const fg = w.frameGeometry;
                    const outGeo = output ? output.geometry : null;
                    const staleMaxFlag = !isTransitioning && fg && outGeo && (
                        ((maxMode & 2) !== 0 && fg.width < outGeo.width - 120) ||
                        ((maxMode & 1) !== 0 && fg.height < outGeo.height - 180)
                    );
                    if (staleMaxFlag) {
                        TileNodeUtils.untileWindow(w, true);
                    } else {
                        continue;
                    }
                }
            }

            if (WindowFilter._matchesIdentity(ignoreRe, w)) {
                continue;
            }

            if (!isSingleScreen && !WorkspaceUtils.isWindowOnScreen(w, output)) {
                continue;
            }
            if (!WorkspaceUtils.isWindowOnDesktop(w, desktop)) {
                continue;
            }

            const entry = registry.getEntry(w);
            if (!entry) continue;
            if (entry.state === "tiled") {
                validWindows.push(w);
            } else if (entry.state === "floating") {
                TileNodeUtils.untileWindow(w);
            }
        }

        return validWindows;
    }
}

WindowFilter.LOCKSCREEN_REGEX = /kscreenlocker|sddm|greeter/i;
WindowFilter.IGNORE_REGEX = /kscreenlocker|sddm|greeter|polkit/i;
