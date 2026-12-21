// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

export class NiriGrid {
    constructor() {
        this.columns = [];
    }

    syncWindows(windows) {
        const len = windows.length;
        const winIds = new Array(len);
        const currentWindowIds = new Set();
        for (let i = 0; i < len; i++) {
            const id = String(windows[i].internalId);
            winIds[i] = id;
            currentWindowIds.add(id);
        }

        // Remove dead windows and index surviving window IDs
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

        // Fast-path: no new windows to insert (common steady-state case on focus/scroll/retile)
        if (existingIdsInGrid.size === currentWindowIds.size) {
            return;
        }

        // Insert missing windows in O(N) using exact neighbor ordering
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
                widthRatio: 0
            });
            existingIdsInGrid.add(nwId);
        }
    }

    handleInteractiveEvent(window, windows, isDrop, osdCallback, safeArea, dragAction = 0, winById = null) {
        let didChange = false;
        const geom = window.frameGeometry;
        if (!geom) return false;

        if (!isDrop && window.resize && !window.move) {
            const winId = String(window.internalId);
            const col = this.columns.find(c => c.windowIds.includes(winId));
            if (col && window._hilbertNiriBox) {
                const widthDiff = Math.abs(geom.width - window._hilbertNiriBox.width);
                const heightDiff = Math.abs(geom.height - window._hilbertNiriBox.height);
                if (widthDiff > 6 || heightDiff > 6) {
                    if (widthDiff >= heightDiff) {
                        const screenW = safeArea ? safeArea.width : window._hilbertNiriBox.width;
                        col.widthRatio = Math.min(1.0, Math.max(0.15, geom.width / screenW));
                    } else if (col.windowIds.length > 1) {
                        if (!col.heightRatios) col.heightRatios = {};
                        col.windowIds.forEach(id => {
                            if (typeof col.heightRatios[id] !== "number") col.heightRatios[id] = 1.0 / col.windowIds.length;
                        });
                        const targetH = window._hilbertNiriBox.height / col.heightRatios[winId];
                        if (targetH > 10) {
                            let newRatio = Math.min(0.9, Math.max(0.1, geom.height / targetH));
                            const rIdx = col.windowIds.indexOf(winId);
                            const adjacentIdx = rIdx < col.windowIds.length - 1 ? rIdx + 1 : rIdx - 1;
                            const adjacentId = col.windowIds[adjacentIdx];
                            
                            const currentRatio = col.heightRatios[winId];
                            const adjacentRatio = col.heightRatios[adjacentId];
                            let diff = newRatio - currentRatio;
                            
                            if (adjacentRatio - diff < 0.1) {
                                diff = adjacentRatio - 0.1;
                                newRatio = currentRatio + diff;
                            }
                            
                            col.heightRatios[winId] = newRatio;
                            col.heightRatios[adjacentId] = adjacentRatio - diff;
                        }
                    }
                    didChange = true;
                }
            }
        }

        if (isDrop) {
            const sourceId = String(window.internalId);
            if (dragAction === 1) {
                // Untile & Float action
                for (let c = 0; c < this.columns.length; c++) {
                    const r = this.columns[c].windowIds.indexOf(sourceId);
                    if (r !== -1) {
                        this.columns[c].windowIds.splice(r, 1);
                        if (this.columns[c].windowIds.length === 0) {
                            this.columns.splice(c, 1);
                        }
                        if (osdCallback) osdCallback(window, `Floating Window`);
                        return { float: true };
                    }
                }
            } else {
                // Default Swap Tiles action
                if (!winById && windows) {
                    winById = new Map();
                    for (let i = 0; i < windows.length; i++) {
                        winById.set(String(windows[i].internalId), windows[i]);
                    }
                }
                const centerX = geom.x + geom.width / 2.0;
                const centerY = geom.y + geom.height / 2.0;
                for (let c = 0; c < this.columns.length; c++) {
                const col = this.columns[c];
                for (let r = 0; r < col.windowIds.length; r++) {
                    const targetId = col.windowIds[r];
                    if (targetId === sourceId) continue;
                    
                    const targetWin = winById ? winById.get(targetId) : null;
                    if (!targetWin) continue;

                    const box = targetWin._hilbertNiriBox || targetWin.frameGeometry;
                    if (!box) continue;

                    if (centerX >= box.x && centerX <= box.x + box.width && centerY >= box.y && centerY <= box.y + box.height) {
                        if (osdCallback) osdCallback(window, `Drop inside ${targetWin.caption.substring(0, 6)}!`);
                        
                        let sourceC = -1, sourceR = -1;
                        for (let sc = 0; sc < this.columns.length; sc++) {
                            const sr = this.columns[sc].windowIds.indexOf(sourceId);
                            if (sr !== -1) {
                                sourceC = sc; sourceR = sr; break;
                            }
                        }
                        
                        if (sourceC !== -1 && sourceR !== -1) {
                            this.columns[sourceC].windowIds[sourceR] = targetId;
                            this.columns[c].windowIds[r] = sourceId;
                            
                            if (sourceC !== c) {
                                const tmpRatio = this.columns[sourceC].widthRatio;
                                this.columns[sourceC].widthRatio = this.columns[c].widthRatio;
                                this.columns[c].widthRatio = tmpRatio;
                            }
                            didChange = true;
                        }
                        break;
                    }
                }
                if (didChange) break;
                }
            }
        }

        if (!didChange) {
            const winId = String(window.internalId);
            let c = -1, r = -1;
            for (let sc = 0; sc < this.columns.length; sc++) {
                const sr = this.columns[sc].windowIds.indexOf(winId);
                if (sr !== -1) { c = sc; r = sr; break; }
            }

            if (c !== -1 && r !== -1 && window._hilbertPendingNiriAction) {
                const action = window._hilbertPendingNiriAction;
                window._hilbertPendingNiriAction = null;

                if (action === "consume_left") {
                    if (this.columns[c].windowIds.length === 1) {
                        if (c > 0) {
                            this.columns[c - 1].windowIds.push(winId);
                            this.columns[c - 1].heightRatios = null;
                            this.columns.splice(c, 1);
                            didChange = true;
                        }
                    } else {
                        this.columns[c].windowIds.splice(r, 1);
                        this.columns[c].heightRatios = null;
                        this.columns.splice(c, 0, { windowIds: [winId], widthRatio: 0 });
                        didChange = true;
                    }
                } else if (action === "consume_right") {
                    if (this.columns[c].windowIds.length === 1) {
                        if (c < this.columns.length - 1) {
                            this.columns[c + 1].windowIds.push(winId);
                            this.columns[c + 1].heightRatios = null;
                            this.columns.splice(c, 1);
                            didChange = true;
                        }
                    } else {
                        this.columns[c].windowIds.splice(r, 1);
                        this.columns[c].heightRatios = null;
                        this.columns.splice(c + 1, 0, { windowIds: [winId], widthRatio: 0 });
                        didChange = true;
                    }
                } else if (action === "consume_into_column") {
                    if (c < this.columns.length - 1) {
                        const rightCol = this.columns[c + 1];
                        if (rightCol.windowIds.length > 0) {
                            const grabbedId = rightCol.windowIds[0];
                            rightCol.windowIds.splice(0, 1);
                            this.columns[c].windowIds.push(grabbedId);
                            this.columns[c].heightRatios = null;
                            if (rightCol.windowIds.length === 0) {
                                this.columns.splice(c + 1, 1);
                            } else {
                                rightCol.heightRatios = null;
                            }
                            didChange = true;
                        }
                    }
                }
            }
        }
        return didChange;
    }

    swapWindows(winA, winB) {
        const idA = String(winA.internalId);
        const idB = String(winB.internalId);
        let cA = -1, rA = -1, cB = -1, rB = -1;
        
        for (let c = 0; c < this.columns.length; c++) {
            const r1 = this.columns[c].windowIds.indexOf(idA);
            if (r1 !== -1) { cA = c; rA = r1; }
            const r2 = this.columns[c].windowIds.indexOf(idB);
            if (r2 !== -1) { cB = c; rB = r2; }
        }

        if (cA !== -1 && cB !== -1) {
            this.columns[cA].windowIds[rA] = idB;
            this.columns[cB].windowIds[rB] = idA;
            if (cA !== cB) {
                const tmpRatio = this.columns[cA].widthRatio;
                this.columns[cA].widthRatio = this.columns[cB].widthRatio;
                this.columns[cB].widthRatio = tmpRatio;
            } else {
                if (this.columns[cA].heightRatios && typeof this.columns[cA].heightRatios[idA] !== "undefined") {
                    const tmpR = this.columns[cA].heightRatios[idA];
                    this.columns[cA].heightRatios[idA] = this.columns[cA].heightRatios[idB];
                    this.columns[cA].heightRatios[idB] = tmpR;
                }
            }
            return true;
        }
        return false;
    }

    resizeWindow(window, dir, step, widthOneRatio) {
        const winId = String(window.internalId);
        const col = this.columns.find(c => c.windowIds.includes(winId));
        if (!col) return false;

        const isVertical = dir === "up" || dir === "down";
        
        if (isVertical) {
            // Adjust vertical proportion
            if (col.windowIds.length <= 1) return false;
            
            if (!col.heightRatios) col.heightRatios = {};
            // Initialize default ratios if missing
            col.windowIds.forEach(id => {
                if (typeof col.heightRatios[id] !== "number") {
                    col.heightRatios[id] = 1.0 / col.windowIds.length;
                }
            });

            const rIdx = col.windowIds.indexOf(winId);
            const currentRatio = col.heightRatios[winId];
            let delta = (dir === "down") ? 0.05 : -0.05;

            // If we are shrinking, or if we are growing, we steal/give from the adjacent window
            const adjacentIdx = rIdx < col.windowIds.length - 1 ? rIdx + 1 : rIdx - 1;
            const adjacentId = col.windowIds[adjacentIdx];
            const adjacentRatio = col.heightRatios[adjacentId];

            if (currentRatio + delta < 0.1) delta = 0.1 - currentRatio;
            if (adjacentRatio - delta < 0.1) delta = adjacentRatio - 0.1;

            col.heightRatios[winId] = currentRatio + delta;
            col.heightRatios[adjacentId] = adjacentRatio - delta;

            return true;
        } else {
            // Horizontal resize
            const colIdx = this.columns.indexOf(col);
            const isEdge = (colIdx === 0 || colIdx === this.columns.length - 1);
            const defaultRatio = this.columns.length === 1 ? widthOneRatio : (this.columns.length === 2 || isEdge ? 0.5 : 0.45);
            const currentRatio = col.widthRatio || defaultRatio;
            col.widthRatio = currentRatio + ((dir === "right") ? 0.05 : -0.05);
            if (col.widthRatio < 0.1) col.widthRatio = 0.1;
            if (col.widthRatio > 1.0) col.widthRatio = 1.0;
            return true;
        }
    }
}
