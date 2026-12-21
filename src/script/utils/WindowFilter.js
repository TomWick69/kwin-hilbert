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

        // Compute usable area ONCE (excludes thick panels/docks) so legitimately maximized windows are never falsely flagged as stale
        const usableArea = output ? WorkspaceUtils.getUsableArea(output, null) : null;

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

            // Allow startup-maximized windows through during spawn unmaximize window; heal genuinely stale maximizeMode flags
            const maxMode = w.maximizeMode;
            if (typeof maxMode === "number" && maxMode !== 0) {
                const unmaxUntil = w._hilbertSpawnUnmaxUntil;
                const isStartupUnmax = !!(unmaxUntil && now < unmaxUntil);
                if (!isStartupUnmax) {
                    const isTransitioning = !!(w._hilbertMaxChangingUntil && now < w._hilbertMaxChangingUntil);
                    const fg = w.frameGeometry;
                    const refArea = usableArea || (output ? output.geometry : null);
                    const staleMaxFlag = !isTransitioning && fg && refArea && (
                        ((maxMode & 2) !== 0 && fg.width < refArea.width - 120) ||
                        ((maxMode & 1) !== 0 && fg.height < refArea.height - 180)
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

// Anchored exact system lockscreen/greeter identifiers so normal apps like "my-greeter-tool" never freeze tiling
WindowFilter.LOCKSCREEN_REGEX = /^(?:(?:org\.kde\.)?(?:kscreenlocker(?:_greet)?|sddm-greeter(?:-qt6)?)|lockscreen)$/i;
WindowFilter.IGNORE_REGEX = /^(?:(?:org\.kde\.)?(?:kscreenlocker(?:_greet)?|sddm-greeter(?:-qt6)?|polkit-kde-authentication-agent-1)|polkit-.*-agent.*)$/i;
