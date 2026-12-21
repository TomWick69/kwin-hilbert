// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Master-Stack Layout Engine (DWM / Krohnkite style)
 * ============================================================================
 * Splits the screen into two main columns:
 * - Left column: Master area holding the primary window(s)
 * - Right column: Stack area holding remaining windows split vertically
 */

import { LayoutEngine } from "../core/LayoutEngine.js";
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { TileNodeUtils } from "../utils/TileNodeUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";

export class MasterStackLayout extends LayoutEngine {
    constructor(masterCount = 1, masterRatio = 0.55) {
        super("master-stack", "Master & Stack");
        this.masterCount = masterCount;
        this.masterRatio = masterRatio;
    }

    applyLayout(rootTile, windows, output) {
        if (!windows || windows.length === 0 || !output) return;

        const area = WorkspaceUtils.getUsableArea(output, windows[0]);
        let gaps = { outerTop: 8, outerBottom: 8, outerLeft: 8, outerRight: 8, innerVert: 8, innerHoriz: 8 };
        if (this.engine && this.engine.configManager && typeof this.engine.configManager.getGapsForLayout === "function") {
            gaps = this.engine.configManager.getGapsForLayout(this.id);
        }

        if (windows.length === 1) {
            GeometryUtils.assignWindowRect(windows[0], {
                x: area.x + gaps.outerLeft,
                y: area.y + gaps.outerTop,
                width: area.width - (gaps.outerLeft + gaps.outerRight),
                height: area.height - (gaps.outerTop + gaps.outerBottom)
            });
            return;
        }

        const safeW = Math.max(100, area.width - (gaps.outerLeft + gaps.outerRight) - gaps.innerHoriz);
        const getMinW = (w) => {
            let mw = 100;
            if (!w) return mw;
            const ms = w.minSize;
            if (ms && typeof ms.width === "number" && ms.width > mw && ms.width <= area.width) mw = Math.ceil(ms.width);
            const effW = w._hilbertMinEffectiveWidth;
            if (typeof effW === "number" && effW > mw && effW <= area.width) mw = Math.ceil(effW);
            return mw;
        };
        const masterMinW = getMinW(windows[0]);
        let stackMinW = 100;
        for (let i = 1; i < windows.length; i++) {
            stackMinW = Math.max(stackMinW, getMinW(windows[i]));
        }

        let masterColW = Math.floor(safeW * this.masterRatio);
        if (masterMinW + stackMinW <= safeW) {
            masterColW = Math.max(masterMinW, Math.min(safeW - stackMinW, masterColW));
        } else {
            masterColW = Math.max(40, Math.min(safeW - 40, Math.floor(safeW * (masterMinW / Math.max(1, masterMinW + stackMinW)))));
        }
        const stackColW = safeW - masterColW;

        // Master window on the left
        GeometryUtils.assignWindowRect(windows[0], {
            x: area.x + gaps.outerLeft,
            y: area.y + gaps.outerTop,
            width: masterColW,
            height: area.height - (gaps.outerTop + gaps.outerBottom)
        });

        // Stack windows on the right, stacked vertically
        const numStack = windows.length - 1;
        const safeH = Math.max(100, area.height - (gaps.outerTop + gaps.outerBottom) - (numStack > 1 ? (numStack - 1) * gaps.innerVert : 0));
        const sliceH = Math.floor(safeH / numStack);
        let curY = area.y + gaps.outerTop;
        for (let i = 1; i < windows.length; i++) {
            const rowIdx = i - 1;
            const h = (rowIdx === numStack - 1) ? ((area.y + area.height - gaps.outerBottom) - curY) : sliceH;

            GeometryUtils.assignWindowRect(windows[i], {
                x: area.x + gaps.outerLeft + masterColW + gaps.innerHoriz,
                y: curY,
                width: stackColW,
                height: Math.max(40, h)
            });
            curY += Math.max(40, h) + gaps.innerVert;
        }
    }

    resizeWindow(window, dir, step, output) {
        if (!window || !output) return false;
        if (dir !== "left" && dir !== "right") return false;
        const area = WorkspaceUtils.getUsableArea(output, window);
        const delta = (step || 40) / Math.max(200, area.width);
        const sign = (dir === "right") ? 1 : -1;
        this.masterRatio = Math.max(0.2, Math.min(0.85, this.masterRatio + sign * delta));
        return true;
    }

    handleWindowInteractiveEvent(window, output, windows, isDrop = false) {
        if (!window || !windows) return;

        const geom = window.frameGeometry;
        if (!geom) return;

        if (isDrop) {
            const centerX = geom.x + geom.width / 2.0;
            const centerY = geom.y + geom.height / 2.0;

            for (let i = 0; i < windows.length; i++) {
                const target = windows[i];
                if (target === window || !target.frameGeometry) continue;

                const tx = target.frameGeometry.x;
                const ty = target.frameGeometry.y;
                const tw = target.frameGeometry.width;
                const th = target.frameGeometry.height;

                // If mouse drop coordinates are inside another window
                if (centerX >= tx && centerX <= tx + tw && centerY >= ty && centerY <= ty + th) {
                    if (this.engine && this.engine.registry) {
                        const entryA = this.engine.registry.getEntry(window);
                        const entryB = this.engine.registry.getEntry(target);
                        if (entryA && entryB && typeof entryA.layoutPosition === "number" && typeof entryB.layoutPosition === "number") {
                            // Swap layout positions (so they change places in the layout order)
                            const tempPos = entryA.layoutPosition;
                            entryA.layoutPosition = entryB.layoutPosition;
                            entryB.layoutPosition = tempPos;
                            
                            print(`[Hilbert MasterStack] Swapped places between '${window.caption}' and '${target.caption}'`);
                            break;
                        }
                    }
                }
            }
        }
    }
}
