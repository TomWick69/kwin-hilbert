// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import { GeometryUtils } from "../../utils/GeometryUtils.js";

export class NiriViewport {
    static getPeekWidth(safeAreaWidth) {
        return Math.max(20, Math.min(34, Math.round(safeAreaWidth * 0.018)));
    }

    /**
     * Width of each visible column in pixels.
     * @param {Object[]} columns Visible columns (see NiriGrid)
     * @param {Object} ws Width settings: { sizingMode, widthOne, widthTwo, widthThree }
     */
    static calculateColumnWidths(columns, safeArea, ws, gap, registry) {
        const count = columns.length;
        const safeW = Math.max(40, safeArea.width);
        const minColW = Math.min(safeW, 100);
        const peek = Math.min(Math.floor(safeW * 0.1), NiriViewport.getPeekWidth(safeW));
        const halfW = Math.max(minColW, Math.floor((safeW - gap) / 2));
        // Middle column width satisfies BOTH edge pair and middle pair constraints without exceeding halfW or going negative
        const midW = Math.max(minColW, Math.min(halfW, Math.floor((safeW - (3 * gap) - (2 * peek)) / 2)));

        const result = new Array(count);
        for (let idx = 0; idx < count; idx++) {
            const col = columns[idx];
            let w = 0;

            if (col.widthRatio > 0) {
                w = Math.floor(safeW * col.widthRatio);
            } else if (ws.sizingMode === 1) {
                w = NiriViewport._getPreferredWidth(col, safeW, minColW, count, registry);
            } else if (count === 1) {
                w = Math.floor(safeW * ws.widthOne);
            } else if (count === 2) {
                if (ws.sizingMode === 0) {
                    w = (idx === 0) ? halfW : Math.max(minColW, safeW - gap - halfW);
                } else {
                    w = Math.floor(safeW * ws.widthTwo);
                }
            } else if (ws.sizingMode === 0) {
                w = (idx === 0 || idx === count - 1) ? halfW : midW;
            } else {
                w = Math.floor(safeW * ws.widthThree);
            }

            w = Math.max(w, NiriViewport.getMinColumnWidth(col, safeW));
            result[idx] = w;
            col.width = w;
        }
        return result;
    }

    static getMinColumnWidth(col, safeW) {
        let min = Math.min(safeW, 100);
        for (let i = 0; i < col.visible.length; i++) {
            min = Math.max(min, GeometryUtils.getMinWidth(col.visible[i], safeW));
        }
        return min;
    }

    /** Baked (App Preferred) sizing: the widest app's own width, falling back to a sensible share of the screen. */
    static _getPreferredWidth(col, safeW, minColW, count, registry) {
        let preferred = 0;
        for (let i = 0; i < col.visible.length; i++) {
            const window = col.visible[i];
            const entry = registry.getEntry(window);
            const saved = entry ? entry.floatingGeometry : null;
            const fg = window.frameGeometry;
            let candidate = 0;
            if (saved && saved.width >= 100) {
                candidate = Math.round(saved.width);
            } else if (!window._lastHilbertLayout && fg && fg.width >= 100 && fg.width < safeW) {
                candidate = Math.round(fg.width);
            } else {
                candidate = GeometryUtils.getMinWidth(window, safeW);
            }
            preferred = Math.max(preferred, candidate);
        }
        if (preferred < minColW) preferred = Math.max(minColW, Math.floor(safeW * (count === 1 ? 0.65 : 0.5)));
        return Math.min(safeW, preferred);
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
