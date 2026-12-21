// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import { NiriGrid } from "./NiriGrid.js";

export class NiriViewport {
    static getPeekWidth(safeAreaWidth) {
        return Math.max(20, Math.min(34, Math.round(safeAreaWidth * 0.018)));
    }

    static calculateColumnWidths(grid, windows, safeArea, widthOne, widthTwo, widthThree, innerHoriz = 10, sizingMode = 0, winById = null, registry = null) {
        const count = grid.columns.length;
        const gap = Math.max(0, typeof innerHoriz === "number" && isFinite(innerHoriz) ? innerHoriz : 10);
        const safeW = Math.max(40, safeArea.width);
        const minColW = Math.min(safeW, 100);
        const peek = Math.min(Math.floor(safeW * 0.1), NiriViewport.getPeekWidth(safeW));
        const halfW = Math.max(minColW, Math.floor((safeW - gap) / 2));
        // Middle column width satisfies BOTH edge pair and middle pair constraints without exceeding halfW or going negative
        const midW = Math.max(minColW, Math.min(halfW, Math.floor((safeW - (3 * gap) - (2 * peek)) / 2)));

        if (!winById && windows) {
            winById = new Map();
            for (let i = 0; i < windows.length; i++) {
                winById.set(NiriGrid.getWindowId(windows[i], grid), windows[i]);
            }
        }

        const safeRatio = (r, fallback) => {
            if (typeof r !== "number" || !isFinite(r) || r <= 0) return fallback;
            return Math.max(0.1, Math.min(1.0, r));
        };
        const r1 = safeRatio(widthOne, 1.0);
        const r2 = safeRatio(widthTwo, 0.5);
        const r3 = safeRatio(widthThree, 0.4);

        const result = new Array(count);
        for (let idx = 0; idx < count; idx++) {
            const col = grid.columns[idx];
            const ids = col.windowIds;
            let w = 0;

            if (col.widthRatio > 0) {
                w = Math.floor(safeW * col.widthRatio);
            } else if (sizingMode === 1) {
                // Baked (App Preferred): use the widest app's saved floating/preferred width, falling back sensibly
                let prefW = 0;
                for (let j = 0; j < ids.length; j++) {
                    const winObj = winById ? winById.get(ids[j]) : null;
                    if (!winObj) continue;
                    const entry = registry ? registry.getEntry(winObj) : null;
                    let candidate = 0;
                    if (entry && entry.floatingGeometry && typeof entry.floatingGeometry.width === "number" && entry.floatingGeometry.width >= 100) {
                        candidate = Math.round(entry.floatingGeometry.width);
                    } else if (!winObj._lastHilbertLayout && winObj.frameGeometry && typeof winObj.frameGeometry.width === "number" && winObj.frameGeometry.width >= 100 && winObj.frameGeometry.width < safeW) {
                        candidate = Math.round(winObj.frameGeometry.width);
                    } else if (winObj.minSize && typeof winObj.minSize.width === "number" && winObj.minSize.width >= 100) {
                        candidate = Math.ceil(winObj.minSize.width);
                    }
                    if (candidate > prefW) prefW = candidate;
                }
                if (prefW < minColW) {
                    prefW = Math.max(minColW, Math.floor(safeW * (count === 1 ? 0.65 : 0.5)));
                }
                w = Math.min(safeW, prefW);
            } else if (count === 1) {
                w = sizingMode === 0 ? safeW : Math.floor(safeW * r1);
            } else if (count === 2) {
                if (sizingMode === 0) {
                    w = (idx === 0) ? halfW : Math.max(minColW, safeW - gap - halfW);
                } else {
                    w = Math.floor(safeW * r2);
                }
            } else {
                if (sizingMode === 0) {
                    const isEdgeCol = (idx === 0 || idx === count - 1);
                    w = isEdgeCol ? halfW : midW;
                } else {
                    w = Math.floor(safeW * r3);
                }
            }

            let minW = minColW;
            for (let j = 0; j < ids.length; j++) {
                const winObj = winById ? winById.get(ids[j]) : null;
                if (winObj) {
                    const ms = winObj.minSize;
                    if (ms && typeof ms.width === "number" && ms.width > minW && ms.width <= safeW) {
                        minW = Math.ceil(ms.width);
                    }
                    const effW = winObj._hilbertMinEffectiveWidth;
                    if (typeof effW === "number" && effW > minW && effW <= safeW) {
                        minW = Math.ceil(effW);
                    }
                }
            }
            if (w < minW) w = minW;
            result[idx] = w;
        }
        return result;
    }

    static calculateScrollOffset(mode, edgeClamping, currentScrollPx, activeWinLeft, activeWinWidth, safeAreaWidth, defaultW, innerHoriz, columnsCount, activeColIdx = -1) {
        if (mode === 0) {
            const minX = Math.max(0, Math.floor((safeAreaWidth - activeWinWidth) / 2));
            return activeWinLeft - minX;
        }

        if (mode === 1 && columnsCount > 2 && activeColIdx !== -1) {
            const peek = NiriViewport.getPeekWidth(safeAreaWidth);
            const peekMargin = peek + innerHoriz;
            const leftMargin = (activeColIdx > 0) ? peekMargin : 0;
            const rightMargin = (activeColIdx < columnsCount - 1) ? peekMargin : 0;

            const activeWinRight = activeWinLeft + activeWinWidth;
            const minScrollForRight = activeWinRight - (safeAreaWidth - rightMargin);
            const maxScrollForLeft = activeWinLeft - leftMargin;

            if (minScrollForRight > maxScrollForLeft) {
                return activeWinLeft - Math.max(0, Math.floor((safeAreaWidth - activeWinWidth) / 2));
            }
            if (currentScrollPx < minScrollForRight) {
                return minScrollForRight;
            }
            if (currentScrollPx > maxScrollForLeft) {
                return maxScrollForLeft;
            }
            return currentScrollPx;
        }

        let minX = 0;
        let maxX = Math.max(0, safeAreaWidth - activeWinWidth);

        if (mode === 1 && columnsCount > 2) {
            minX = Math.floor((safeAreaWidth - activeWinWidth - defaultW - innerHoriz) / 2);
            maxX = safeAreaWidth - activeWinWidth - minX;
        }

        if (minX < 0) {
            minX = 0;
            maxX = Math.max(0, safeAreaWidth - activeWinWidth);
        }

        if (activeWinLeft - currentScrollPx < minX) {
            return activeWinLeft - minX;
        } else if (activeWinLeft - currentScrollPx > maxX) {
            return activeWinLeft - maxX;
        }
        return currentScrollPx;
    }

    static applyGracefulClamping(currentScrollPx, totalContentWidth, safeAreaWidth, edgeClamping, scrollMode = 0) {
        if (totalContentWidth <= safeAreaWidth) {
            return -Math.floor((safeAreaWidth - totalContentWidth) / 2);
        } else {
            if (edgeClamping || scrollMode === 1 || scrollMode === 2) {
                const maxScrollPx = totalContentWidth - safeAreaWidth;
                if (currentScrollPx > maxScrollPx) currentScrollPx = maxScrollPx;
                if (currentScrollPx < 0) currentScrollPx = 0;
            }
            return currentScrollPx;
        }
    }
}
