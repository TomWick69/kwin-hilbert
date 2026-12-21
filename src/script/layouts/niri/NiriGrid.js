// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

export class NiriGrid {
    constructor() {
        this.columns = [];
        this._uidSeq = 0;
        this._winToId = new Map();
        this._idToWin = new Map();
    }

    /**
     * Per-grid collision-proof, leak-free window identifier:
     * returns exact String(internalId) when unique among live windows on this surface,
     * and disambiguates missing, empty, or duplicate internalIds without leaking closed windows.
     */
    getWindowId(win) {
        if (!win) return "";
        const existing = this._winToId.get(win);
        if (existing) return existing;
        const raw = win.internalId;
        const rawStr = (raw !== undefined && raw !== null) ? String(raw) : "";
        let id;
        if (rawStr !== "" && rawStr !== "undefined" && rawStr !== "null") {
            const owner = this._idToWin.get(rawStr);
            if (!owner || owner === win) {
                id = rawStr;
            } else {
                this._uidSeq++;
                id = rawStr + "#" + this._uidSeq;
            }
        } else {
            this._uidSeq++;
            id = "__hilbert_uid_" + this._uidSeq;
        }
        this._winToId.set(win, id);
        this._idToWin.set(id, win);
        return id;
    }

    static getWindowId(win, grid = null) {
        if (grid && typeof grid.getWindowId === "function") return grid.getWindowId(win);
        if (!win) return "";
        const raw = win.internalId;
        if (raw !== undefined && raw !== null && String(raw) !== "" && String(raw) !== "undefined" && String(raw) !== "null") {
            return String(raw);
        }
        if (!win._hilbertNiriFallbackId) {
            NiriGrid._fallbackSeq = (NiriGrid._fallbackSeq || 0) + 1;
            win._hilbertNiriFallbackId = "__hilbert_uid_" + NiriGrid._fallbackSeq;
        }
        return win._hilbertNiriFallbackId;
    }

    static getWindowMinHeight(win, maxAllowedH) {
        if (!win) return 0;
        let mh = 0;
        const ms = win.minSize;
        if (ms && typeof ms.height === "number" && ms.height > 0 && ms.height <= maxAllowedH) {
            mh = Math.ceil(ms.height);
        }
        const effH = win._hilbertMinEffectiveHeight;
        if (typeof effH === "number" && effH > mh && effH <= maxAllowedH) {
            mh = Math.ceil(effH);
        }
        return mh;
    }

    syncWindows(windows) {
        const len = windows.length;
        const liveWinSet = new Set(windows);

        // Prune closed windows from per-grid ID maps so closed KWin.Window objects are never retained
        if (this._winToId.size > len) {
            for (const [w, id] of this._winToId.entries()) {
                if (!liveWinSet.has(w)) {
                    this._winToId.delete(w);
                    if (this._idToWin.get(id) === w) this._idToWin.delete(id);
                }
            }
        }

        const winIds = new Array(len);
        const currentWindowIds = new Set();
        for (let i = 0; i < len; i++) {
            const id = this.getWindowId(windows[i]);
            winIds[i] = id;
            currentWindowIds.add(id);
        }

        // Remove closed/unmanaged windows and track surviving IDs
        const existingIdsInGrid = new Set();
        for (let i = this.columns.length - 1; i >= 0; i--) {
            const ids = this.columns[i].windowIds;
            const origLen = ids.length;
            let writeIdx = 0;
            for (let j = 0; j < origLen; j++) {
                const id = ids[j];
                if (currentWindowIds.has(id)) {
                    ids[writeIdx++] = id;
                    existingIdsInGrid.add(id);
                }
            }
            if (writeIdx === 0) {
                this.columns.splice(i, 1);
            } else if (writeIdx !== origLen) {
                ids.length = writeIdx;
                this.columns[i].heightRatios = null;
            }
        }

        // Fast-path: no new windows to insert
        if (existingIdsInGrid.size === currentWindowIds.size) {
            return;
        }

        // Insert missing windows in O(N) preserving exact neighbor ordering
        for (let wIdx = 0; wIdx < len; wIdx++) {
            const nwId = winIds[wIdx];
            if (existingIdsInGrid.has(nwId)) continue;
            let insertIdx = 0;
            if (wIdx > 0) {
                const prevWId = winIds[wIdx - 1];
                for (let c = 0; c < this.columns.length; c++) {
                    if (this.columns[c].windowIds.indexOf(prevWId) !== -1) {
                        insertIdx = c + 1;
                        break;
                    }
                }
            }
            this.columns.splice(insertIdx, 0, {
                windowIds: [nwId],
                widthRatio: 0,
                heightRatios: null
            });
            existingIdsInGrid.add(nwId);
        }
    }

    _swapGridSlots(cA, rA, cB, rB) {
        const colA = this.columns[cA];
        const colB = this.columns[cB];
        const idA = colA.windowIds[rA];
        const idB = colB.windowIds[rB];

        colA.windowIds[rA] = idB;
        colB.windowIds[rB] = idA;

        if (cA !== cB) {
            const tmpRatio = colA.widthRatio;
            colA.widthRatio = colB.widthRatio;
            colB.widthRatio = tmpRatio;

            // Migrate heightRatios keys cleanly across columns so no orphaned keys or lost ratios occur
            if (colA.heightRatios) {
                const oldA = colA.heightRatios[idA];
                delete colA.heightRatios[idA];
                if (typeof oldA === "number") {
                    colA.heightRatios[idB] = oldA;
                }
            }
            if (colB.heightRatios) {
                const oldB = colB.heightRatios[idB];
                delete colB.heightRatios[idB];
                if (typeof oldB === "number") {
                    colB.heightRatios[idA] = oldB;
                }
            }
        } else if (colA.heightRatios) {
            const defR = 1.0 / colA.windowIds.length;
            const valA = typeof colA.heightRatios[idA] === "number" ? colA.heightRatios[idA] : defR;
            const valB = typeof colA.heightRatios[idB] === "number" ? colA.heightRatios[idB] : defR;
            colA.heightRatios[idA] = valB;
            colA.heightRatios[idB] = valA;
        }
    }

    /**
     * Ensures no multi-window column has hard minimum heights exceeding safeArea.height.
     * Automatically splits overflowing windows into an adjacent column so tall windows never overlap.
     */
    enforceVerticalFit(safeAreaHeight, innerVert, winById) {
        const gap = Math.max(0, typeof innerVert === "number" ? innerVert : 8);
        for (let c = 0; c < this.columns.length; c++) {
            const col = this.columns[c];
            if (col.windowIds.length <= 1) continue;

            let accH = 0;
            let splitAt = -1;
            for (let r = 0; r < col.windowIds.length; r++) {
                const w = winById ? winById.get(col.windowIds[r]) : null;
                const mh = NiriGrid.getWindowMinHeight(w, safeAreaHeight);
                const nextH = accH + mh + (r > 0 ? gap : 0);
                if (r > 0 && mh > 0 && nextH > safeAreaHeight) {
                    splitAt = r;
                    break;
                }
                accH = nextH;
            }
            if (splitAt > 0) {
                const overflow = col.windowIds.splice(splitAt);
                col.heightRatios = null;
                this.columns.splice(c + 1, 0, {
                    windowIds: overflow,
                    widthRatio: col.widthRatio || 0,
                    heightRatios: null
                });
            }
        }
    }

    _canMergeIntoColumn(targetCol, winId, safeArea, innerVert, winById) {
        if (!safeArea || !winById) return true;
        const maxH = safeArea.height;
        const gap = Math.max(0, typeof innerVert === "number" ? innerVert : 8);
        let sumMin = 0;
        let hasHardMin = false;
        for (let i = 0; i < targetCol.windowIds.length; i++) {
            const mh = NiriGrid.getWindowMinHeight(winById.get(targetCol.windowIds[i]), maxH);
            if (mh > 0) hasHardMin = true;
            sumMin += mh;
        }
        const addMh = NiriGrid.getWindowMinHeight(winById.get(winId), maxH);
        if (addMh > 0) hasHardMin = true;
        sumMin += addMh;
        if (!hasHardMin) return true;
        const totalNeeded = sumMin + targetCol.windowIds.length * gap;
        return totalNeeded <= maxH;
    }

    applyAction(action, window, safeArea = null, innerVert = 8, winById = null) {
        if (!action || !window) return false;
        const winId = this.getWindowId(window);
        let c = -1, r = -1;
        for (let sc = 0; sc < this.columns.length; sc++) {
            const sr = this.columns[sc].windowIds.indexOf(winId);
            if (sr !== -1) { c = sc; r = sr; break; }
        }
        if (c === -1 || r === -1) return false;

        if (action === "consume_left") {
            if (this.columns[c].windowIds.length === 1) {
                if (c > 0 && this._canMergeIntoColumn(this.columns[c - 1], winId, safeArea, innerVert, winById)) {
                    this.columns[c - 1].windowIds.push(winId);
                    this.columns[c - 1].heightRatios = null;
                    this.columns.splice(c, 1);
                    return true;
                }
            } else {
                this.columns[c].windowIds.splice(r, 1);
                this.columns[c].heightRatios = null;
                this.columns.splice(c, 0, { windowIds: [winId], widthRatio: 0, heightRatios: null });
                return true;
            }
        } else if (action === "consume_right") {
            if (this.columns[c].windowIds.length === 1) {
                if (c < this.columns.length - 1 && this._canMergeIntoColumn(this.columns[c + 1], winId, safeArea, innerVert, winById)) {
                    this.columns[c + 1].windowIds.push(winId);
                    this.columns[c + 1].heightRatios = null;
                    this.columns.splice(c, 1);
                    return true;
                }
            } else {
                this.columns[c].windowIds.splice(r, 1);
                this.columns[c].heightRatios = null;
                this.columns.splice(c + 1, 0, { windowIds: [winId], widthRatio: 0, heightRatios: null });
                return true;
            }
        } else if (action === "consume_into_column") {
            if (c < this.columns.length - 1) {
                const rightCol = this.columns[c + 1];
                if (rightCol.windowIds.length > 0) {
                    const grabbedId = rightCol.windowIds[0];
                    if (this._canMergeIntoColumn(this.columns[c], grabbedId, safeArea, innerVert, winById)) {
                        rightCol.windowIds.splice(0, 1);
                        this.columns[c].windowIds.push(grabbedId);
                        this.columns[c].heightRatios = null;
                        if (rightCol.windowIds.length === 0) {
                            this.columns.splice(c + 1, 1);
                        } else {
                            rightCol.heightRatios = null;
                        }
                        return true;
                    }
                }
            }
        }
        return false;
    }

    handleInteractiveEvent(window, windows, isDrop, safeArea, dragAction = 0, winById = null, innerVert = 8) {
        let didChange = false;
        const geom = window ? window.frameGeometry : null;

        // Always drain any pending custom action on this window (never leave stuck on window)
        if (window && window._hilbertPendingNiriAction) {
            const pendingAction = window._hilbertPendingNiriAction;
            window._hilbertPendingNiriAction = null;
            if (this.applyAction(pendingAction, window, safeArea, innerVert, winById)) {
                didChange = true;
            }
        }

        if (!geom) return didChange;

        if (!isDrop && window.resize && !window.move) {
            const winId = this.getWindowId(window);
            let col = null;
            for (let i = 0; i < this.columns.length; i++) {
                if (this.columns[i].windowIds.indexOf(winId) !== -1) {
                    col = this.columns[i];
                    break;
                }
            }
            if (col && window._hilbertNiriBox) {
                const widthDiff = Math.abs(geom.width - window._hilbertNiriBox.width);
                const heightDiff = Math.abs(geom.height - window._hilbertNiriBox.height);
                if (widthDiff > 6 || heightDiff > 6) {
                    if (widthDiff >= heightDiff) {
                        const screenW = (safeArea && safeArea.width > 20) ? safeArea.width : Math.max(20, window._hilbertNiriBox.width);
                        col.widthRatio = Math.min(1.0, Math.max(0.15, geom.width / screenW));
                    } else if (col.windowIds.length > 1) {
                        if (!col.heightRatios) col.heightRatios = {};
                        const n = col.windowIds.length;
                        for (let i = 0; i < n; i++) {
                            const id = col.windowIds[i];
                            if (typeof col.heightRatios[id] !== "number") col.heightRatios[id] = 1.0 / n;
                        }
                        // Use invariant column usable height (NEVER divide old box height by mutated ratio!)
                        const gap = Math.max(0, typeof innerVert === "number" ? innerVert : 8);
                        const totalUsableH = (typeof window._hilbertNiriColUsableH === "number" && window._hilbertNiriColUsableH > 10)
                            ? window._hilbertNiriColUsableH
                            : Math.max(20, (safeArea ? safeArea.height : 1000) - (n - 1) * gap);

                        const minRatio = Math.min(0.1, 0.5 / n);
                        const maxRatio = 1.0 - minRatio * (n - 1);
                        const rIdx = col.windowIds.indexOf(winId);
                        const adjacentIdx = rIdx < n - 1 ? rIdx + 1 : rIdx - 1;
                        const adjacentId = col.windowIds[adjacentIdx];

                        const currentRatio = col.heightRatios[winId];
                        const adjacentRatio = col.heightRatios[adjacentId];
                        const targetRatio = Math.min(maxRatio, Math.max(minRatio, geom.height / totalUsableH));
                        let diff = targetRatio - currentRatio;

                        if (diff > 0) {
                            const maxGrow = Math.max(0, adjacentRatio - minRatio);
                            diff = Math.min(diff, maxGrow);
                        } else if (diff < 0) {
                            const maxShrink = Math.max(0, currentRatio - minRatio);
                            diff = -Math.min(-diff, maxShrink);
                        }

                        col.heightRatios[winId] = currentRatio + diff;
                        col.heightRatios[adjacentId] = adjacentRatio - diff;
                    }
                    didChange = true;
                }
            }
        }

        if (isDrop) {
            const sourceId = this.getWindowId(window);
            const movedPos = !window._hilbertNiriBox ||
                Math.abs(geom.x - window._hilbertNiriBox.x) > 15 ||
                Math.abs(geom.y - window._hilbertNiriBox.y) > 15;
            if (dragAction === 1 && (window._hilbertInteractiveMoved || movedPos)) {
                for (let c = 0; c < this.columns.length; c++) {
                    const r = this.columns[c].windowIds.indexOf(sourceId);
                    if (r !== -1) {
                        this.columns[c].windowIds.splice(r, 1);
                        if (this.columns[c].windowIds.length === 0) {
                            this.columns.splice(c, 1);
                        } else {
                            this.columns[c].heightRatios = null;
                        }
                        return { float: true };
                    }
                }
            } else {
                if (!winById && windows) {
                    winById = new Map();
                    for (let i = 0; i < windows.length; i++) {
                        winById.set(this.getWindowId(windows[i]), windows[i]);
                    }
                }
                const centerX = geom.x + geom.width / 2.0;
                const centerY = geom.y + geom.height / 2.0;
                let swapped = false;
                for (let c = 0; c < this.columns.length && !swapped; c++) {
                    const col = this.columns[c];
                    for (let r = 0; r < col.windowIds.length; r++) {
                        const targetId = col.windowIds[r];
                        if (targetId === sourceId) continue;

                        const targetWin = winById ? winById.get(targetId) : null;
                        if (!targetWin) continue;

                        const box = targetWin._hilbertNiriBox || targetWin.frameGeometry;
                        if (!box) continue;

                        if (centerX >= box.x && centerX <= box.x + box.width && centerY >= box.y && centerY <= box.y + box.height) {
                            let sourceC = -1, sourceR = -1;
                            for (let sc = 0; sc < this.columns.length; sc++) {
                                const sr = this.columns[sc].windowIds.indexOf(sourceId);
                                if (sr !== -1) { sourceC = sc; sourceR = sr; break; }
                            }
                            if (sourceC !== -1 && sourceR !== -1) {
                                this._swapGridSlots(sourceC, sourceR, c, r);
                                didChange = true;
                                swapped = true;
                            }
                            break;
                        }
                    }
                }
            }
        }

        return didChange;
    }

    swapWindows(winA, winB) {
        const idA = this.getWindowId(winA);
        const idB = this.getWindowId(winB);
        let cA = -1, rA = -1, cB = -1, rB = -1;

        for (let c = 0; c < this.columns.length; c++) {
            const r1 = this.columns[c].windowIds.indexOf(idA);
            if (r1 !== -1) { cA = c; rA = r1; }
            const r2 = this.columns[c].windowIds.indexOf(idB);
            if (r2 !== -1) { cB = c; rB = r2; }
        }

        if (cA !== -1 && cB !== -1) {
            this._swapGridSlots(cA, rA, cB, rB);
            return true;
        }
        return false;
    }

    resizeWindow(window, dir, step, widthOneRatio, safeArea = null) {
        const winId = this.getWindowId(window);
        let col = null;
        let colIdx = -1;
        for (let i = 0; i < this.columns.length; i++) {
            if (this.columns[i].windowIds.indexOf(winId) !== -1) {
                col = this.columns[i];
                colIdx = i;
                break;
            }
        }
        if (!col) return false;

        const isVertical = (dir === "up" || dir === "down");

        if (isVertical) {
            const n = col.windowIds.length;
            if (n <= 1) return false;

            if (!col.heightRatios) col.heightRatios = {};
            for (let i = 0; i < n; i++) {
                const id = col.windowIds[i];
                if (typeof col.heightRatios[id] !== "number") {
                    col.heightRatios[id] = 1.0 / n;
                }
            }

            const rIdx = col.windowIds.indexOf(winId);
            const currentRatio = col.heightRatios[winId];
            const baseStep = (typeof step === "number" && step > 0 && safeArea && safeArea.height > 100)
                ? Math.max(0.01, Math.min(0.4, step / safeArea.height))
                : 0.05;
            let delta = (dir === "down") ? baseStep : -baseStep;

            const adjacentIdx = rIdx < n - 1 ? rIdx + 1 : rIdx - 1;
            const adjacentId = col.windowIds[adjacentIdx];
            const adjacentRatio = col.heightRatios[adjacentId];

            // Dynamic minimum ratio & sign-preserving clamping (never inverts direction even with 11+ stacked windows)
            const minRatio = Math.min(0.1, 0.5 / n);
            if (delta > 0) {
                const maxGrow = Math.max(0, adjacentRatio - minRatio);
                delta = Math.min(delta, maxGrow);
            } else if (delta < 0) {
                const maxShrink = Math.max(0, currentRatio - minRatio);
                delta = -Math.min(-delta, maxShrink);
            }
            if (delta === 0) return false;

            col.heightRatios[winId] = currentRatio + delta;
            col.heightRatios[adjacentId] = adjacentRatio - delta;
            return true;
        } else {
            const isEdge = (colIdx === 0 || colIdx === this.columns.length - 1);
            const defaultRatio = this.columns.length === 1 ? widthOneRatio : (this.columns.length === 2 || isEdge ? 0.5 : 0.45);
            const currentRatio = col.widthRatio || defaultRatio;
            const baseStep = (typeof step === "number" && step > 0 && safeArea && safeArea.width > 100)
                ? Math.max(0.01, Math.min(0.4, step / safeArea.width))
                : 0.05;
            col.widthRatio = currentRatio + ((dir === "right") ? baseStep : -baseStep);
            if (col.widthRatio < 0.1) col.widthRatio = 0.1;
            if (col.widthRatio > 1.0) col.widthRatio = 1.0;
            return true;
        }
    }
}

NiriGrid._fallbackSeq = 0;
