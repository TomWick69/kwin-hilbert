// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

export class NiriViewport {
    static getPeekWidth(safeAreaWidth) {
        return Math.max(20, Math.min(34, Math.round(safeAreaWidth * 0.018)));
    }

    static calculateColumnWidths(grid, windows, safeArea, widthOne, widthTwo, widthThree, innerHoriz = 10, sizingMode = 0, winById = null) {
        const count = grid.columns.length;
        const gap = typeof innerHoriz === "number" ? innerHoriz : 10;
        const peek = NiriViewport.getPeekWidth(safeArea.width);
        const halfW = Math.floor((safeArea.width - gap) / 2);
        // Middle column width satisfies BOTH:
        //   Edge pair:   halfW + gap + midW + gap + peek <= safeArea.width
        //   Middle pair: peek + gap + midW + gap + midW + gap + peek <= safeArea.width
        const midW = Math.max(200, Math.floor((safeArea.width - (3 * gap) - (2 * peek)) / 2));

        if (!winById && windows) {
            winById = new Map();
            for (let i = 0; i < windows.length; i++) {
                winById.set(String(windows[i].internalId), windows[i]);
            }
        }

        const result = new Array(count);
        for (let idx = 0; idx < count; idx++) {
            const col = grid.columns[idx];
            let w = 0;
            if (col.widthRatio > 0) {
                w = Math.floor(safeArea.width * col.widthRatio);
            } else if (count === 1) {
                w = sizingMode === 0 ? safeArea.width : Math.floor(safeArea.width * widthOne);
            } else if (count === 2) {
                if (sizingMode === 0) {
                    w = (idx === 0) ? halfW : (safeArea.width - gap - halfW);
                } else {
                    w = Math.floor(safeArea.width * widthTwo);
                }
            } else {
                if (sizingMode === 0) {
                    const isEdgeCol = (idx === 0 || idx === count - 1);
                    w = isEdgeCol ? halfW : midW;
                } else {
                    w = Math.floor(safeArea.width * widthThree);
                }
            }

            let minW = 0;
            const ids = col.windowIds;
            for (let j = 0; j < ids.length; j++) {
                const winObj = winById ? winById.get(ids[j]) : null;
                if (winObj) {
                    const ms = winObj.minSize;
                    if (ms && typeof ms.width === "number" && ms.width > minW && ms.width <= safeArea.width) {
                        minW = ms.width;
                    }
                    const effW = winObj._hilbertMinEffectiveWidth;
                    if (effW && effW > minW && effW <= safeArea.width) {
                        minW = effW;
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
                // Active column is wider than viewport minus peek margins -> center it cleanly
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
