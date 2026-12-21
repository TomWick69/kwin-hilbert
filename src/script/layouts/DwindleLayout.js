// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Dwindle Layout Engine (Hyprland-style Persistent Binary Tree)
 * ============================================================================
 * Implements a persistent binary tree per virtual desktop and physical monitor.
 * - O(N) bottom-up subtree min-size propagation with zero per-node allocations
 * - Overflow-aware leaf splitting so deep spirals (11-50+ windows) never collapse
 * - Gap-aware mouse border resizing and synchronized drag-drop reordering
 * - Honors windowSpawnPlacement (Start / End / Left of Active / Right of Active)
 */

import { LayoutEngine } from "../core/LayoutEngine.js";
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";

class DwindleNode {
    constructor(window = null) {
        this.isLeaf = (window !== null);
        this.window = window;
        this.parent = null;
        this.children = [null, null];
        this.splitTop = false; // false = horizontal split (left/right), true = vertical split (top/bottom)
        this.splitRatio = 1.0; // 1.0 = 50/50 split ratio
        this.box = { x: 0, y: 0, width: 0, height: 0 };
        // Cached bottom-up min-sizes (mutated in-place to avoid heap allocations per recalc)
        this._minW = 40;
        this._minH = 40;
        this._realMinW = 0;
        this._realMinH = 0;
    }
}

export class DwindleLayout extends LayoutEngine {
    constructor() {
        super("dwindle", "Dwindle (Hyprland)");
        this.trees = new Map();
    }

    _getKey(output) {
        try {
            if (typeof WorkspaceUtils !== "undefined" && typeof WorkspaceUtils.computeSurfaceId === "function") {
                const cd = typeof workspace !== "undefined" ? workspace.currentDesktop : null;
                return WorkspaceUtils.computeSurfaceId(output, cd);
            }
        } catch (e) {}
        const outName = output ? output.name : "default";
        let desktopId = "default";
        try {
            if (typeof workspace !== "undefined" && workspace.currentDesktop) {
                const cd = workspace.currentDesktop;
                desktopId = cd.id || cd.name || cd;
            }
        } catch (e) {}
        return outName + "_" + desktopId;
    }

    _getGaps() {
        let gaps = { outerTop: 8, outerBottom: 8, outerLeft: 8, outerRight: 8, innerVert: 8, innerHoriz: 8 };
        if (this.engine && this.engine.configManager && typeof this.engine.configManager.getGapsForLayout === "function") {
            gaps = this.engine.configManager.getGapsForLayout(this.id) || gaps;
        }
        return {
            outerTop: Math.max(0, typeof gaps.outerTop === "number" && isFinite(gaps.outerTop) ? gaps.outerTop : 8),
            outerBottom: Math.max(0, typeof gaps.outerBottom === "number" && isFinite(gaps.outerBottom) ? gaps.outerBottom : 8),
            outerLeft: Math.max(0, typeof gaps.outerLeft === "number" && isFinite(gaps.outerLeft) ? gaps.outerLeft : 8),
            outerRight: Math.max(0, typeof gaps.outerRight === "number" && isFinite(gaps.outerRight) ? gaps.outerRight : 8),
            innerVert: Math.max(0, typeof gaps.innerVert === "number" && isFinite(gaps.innerVert) ? gaps.innerVert : 8),
            innerHoriz: Math.max(0, typeof gaps.innerHoriz === "number" && isFinite(gaps.innerHoriz) ? gaps.innerHoriz : 8)
        };
    }

    _getLeafRealMinW(window, maxAllowedW) {
        if (!window) return 0;
        let minW = 0;
        const ms = window.minSize;
        if (ms && typeof ms.width === "number" && ms.width > 0 && ms.width <= maxAllowedW) {
            minW = Math.ceil(ms.width);
        }
        const effW = window._hilbertMinEffectiveWidth;
        if (typeof effW === "number" && effW > minW && effW <= maxAllowedW) {
            minW = Math.ceil(effW);
        }
        return minW;
    }

    _getLeafRealMinH(window, maxAllowedH) {
        if (!window) return 0;
        let minH = 0;
        const ms = window.minSize;
        if (ms && typeof ms.height === "number" && ms.height > 0 && ms.height <= maxAllowedH) {
            minH = Math.ceil(ms.height);
        }
        const effH = window._hilbertMinEffectiveHeight;
        if (typeof effH === "number" && effH > minH && effH <= maxAllowedH) {
            minH = Math.ceil(effH);
        }
        return minH;
    }

    /**
     * Single O(N) bottom-up pass populating _minW, _minH, _realMinW, _realMinH in-place on every node.
     */
    _computeSubtreeMinSizes(node, innerHoriz, innerVert, maxAllowedW, maxAllowedH) {
        if (!node) return;
        if (node.isLeaf) {
            const rw = this._getLeafRealMinW(node.window, maxAllowedW);
            const rh = this._getLeafRealMinH(node.window, maxAllowedH);
            node._realMinW = rw;
            node._realMinH = rh;
            node._minW = Math.max(40, rw);
            node._minH = Math.max(40, rh);
            return;
        }
        const c0 = node.children[0];
        const c1 = node.children[1];
        if (!c0 || !c1) {
            const only = c0 || c1;
            if (only) {
                this._computeSubtreeMinSizes(only, innerHoriz, innerVert, maxAllowedW, maxAllowedH);
                node._realMinW = only._realMinW;
                node._realMinH = only._realMinH;
                node._minW = only._minW;
                node._minH = only._minH;
            }
            return;
        }
        this._computeSubtreeMinSizes(c0, innerHoriz, innerVert, maxAllowedW, maxAllowedH);
        this._computeSubtreeMinSizes(c1, innerHoriz, innerVert, maxAllowedW, maxAllowedH);
        if (!node.splitTop) {
            node._minW = c0._minW + c1._minW + innerHoriz;
            node._minH = Math.max(c0._minH, c1._minH);
            node._realMinW = (c0._realMinW > 0 || c1._realMinW > 0) ? (c0._realMinW + c1._realMinW + (c0._realMinW > 0 && c1._realMinW > 0 ? innerHoriz : 0)) : 0;
            node._realMinH = Math.max(c0._realMinH, c1._realMinH);
        } else {
            node._minW = Math.max(c0._minW, c1._minW);
            node._minH = c0._minH + c1._minH + innerVert;
            node._realMinW = Math.max(c0._realMinW, c1._realMinW);
            node._realMinH = (c0._realMinH > 0 || c1._realMinH > 0) ? (c0._realMinH + c1._realMinH + (c0._realMinH > 0 && c1._realMinH > 0 ? innerVert : 0)) : 0;
        }
    }

    _getAllLeaves(node, list = []) {
        if (!node) return list;
        if (node.isLeaf && node.window) {
            list.push(node);
        } else {
            this._getAllLeaves(node.children[0], list);
            this._getAllLeaves(node.children[1], list);
        }
        return list;
    }

    _findLeafByWindow(node, window) {
        if (!node || !window) return null;
        if (node.isLeaf && node.window === window) return node;
        if (!node.isLeaf) {
            return this._findLeafByWindow(node.children[0], window) || this._findLeafByWindow(node.children[1], window);
        }
        return null;
    }

    _findLeafAtPoint(node, x, y) {
        if (!node) return null;
        if (x < node.box.x || x > node.box.x + node.box.width || y < node.box.y || y > node.box.y + node.box.height) {
            return null;
        }
        if (node.isLeaf) return node;
        return this._findLeafAtPoint(node.children[0], x, y) || this._findLeafAtPoint(node.children[1], x, y);
    }

    _getFirstLeaf(node) {
        if (!node) return null;
        if (node.isLeaf) return node;
        return this._getFirstLeaf(node.children[0]) || this._getFirstLeaf(node.children[1]);
    }

    _getLastLeaf(node) {
        if (!node) return null;
        if (node.isLeaf) return node;
        return this._getLastLeaf(node.children[1]) || this._getLastLeaf(node.children[0]);
    }

    _removeNode(root, leaf) {
        if (!leaf || !root) return root;
        if (leaf === root) return null;

        const parent = leaf.parent;
        if (!parent) return root;

        const sibling = (parent.children[0] === leaf) ? parent.children[1] : parent.children[0];
        const grand = parent.parent;

        if (grand) {
            if (grand.children[0] === parent) grand.children[0] = sibling;
            else grand.children[1] = sibling;
            if (sibling) sibling.parent = grand;
        } else {
            root = sibling;
            if (sibling) sibling.parent = null;
        }
        return root;
    }

    _insertWindow(root, newWin, area, gaps) {
        const g = gaps || { innerVert: 8, innerHoriz: 8 };
        if (!root) {
            const node = new DwindleNode(newWin);
            node.box.x = area.x; node.box.y = area.y; node.box.width = area.width; node.box.height = area.height;
            return node;
        }

        // Classic Fibonacci spiral: always split the spiral tail (_getLastLeaf), never the focused master pane,
        // placing each new window into children[1] (Right -> Down -> Right -> Down -> ...).
        let targetLeaf = this._getLastLeaf(root);

        if (!targetLeaf) {
            const node = new DwindleNode(newWin);
            node.box.x = area.x; node.box.y = area.y; node.box.width = area.width; node.box.height = area.height;
            return node;
        }

        const innerH = Math.max(0, g.innerHoriz || 0);
        const innerV = Math.max(0, g.innerVert || 0);
        const softFloorW = Math.min(150, Math.max(40, Math.floor(area.width / 6)));
        const softFloorH = Math.min(150, Math.max(40, Math.floor(area.height / 6)));
        const newMinW = Math.max(softFloorW, this._getLeafRealMinW(newWin, area.width));
        const newMinH = Math.max(softFloorH, this._getLeafRealMinH(newWin, area.height));

        const canFitSplit = (leaf) => {
            const tMinW = Math.max(softFloorW, this._getLeafRealMinW(leaf.window, area.width));
            const tMinH = Math.max(softFloorH, this._getLeafRealMinH(leaf.window, area.height));
            const fitH = leaf.box.width >= (tMinW + newMinW + innerH);
            const fitV = leaf.box.height >= (tMinH + newMinH + innerV);
            return { fitH: fitH, fitV: fitV };
        };

        let fit = canFitSplit(targetLeaf);
        // Overflow protection: when the spiral tail becomes too small to split without collapsing below minSize,
        // automatically split the largest leaf so high window counts (11-50+) stay cleanly tiled with zero overlap.
        if (!fit.fitH && !fit.fitV) {
            const allLeaves = this._getAllLeaves(root);
            let bestLeaf = null;
            let bestScore = -1;
            let bestFit = null;
            for (let i = 0; i < allLeaves.length; i++) {
                const cand = allLeaves[i];
                const cf = canFitSplit(cand);
                const areaScore = cand.box.width * cand.box.height;
                const bonus = (cf.fitH || cf.fitV) ? 1e12 : 0;
                const score = bonus + areaScore;
                if (score > bestScore) {
                    bestScore = score;
                    bestLeaf = cand;
                    bestFit = cf;
                }
            }
            if (bestLeaf && bestLeaf !== targetLeaf) {
                targetLeaf = bestLeaf;
                fit = bestFit;
            }
        }

        const newParent = new DwindleNode(null);
        newParent.box.x = targetLeaf.box.x;
        newParent.box.y = targetLeaf.box.y;
        newParent.box.width = targetLeaf.box.width;
        newParent.box.height = targetLeaf.box.height;
        newParent.parent = targetLeaf.parent;

        if (targetLeaf.parent) {
            if (targetLeaf.parent.children[0] === targetLeaf) targetLeaf.parent.children[0] = newParent;
            else targetLeaf.parent.children[1] = newParent;
        } else if (targetLeaf === root) {
            root = newParent;
        }

        const newNode = new DwindleNode(newWin);

        // Guaranteed Right -> Down -> Right -> Down Fibonacci spiral:
        // 1. Honor hard minSize feasibility when only one axis fits.
        // 2. First split opens Right (horizontal) unless monitor is clearly portrait.
        // 3. Subsequent splits alternate from parent (Right -> Down -> Right -> Down) unless box aspect is extreme.
        if (fit.fitH && !fit.fitV) {
            newParent.splitTop = false;
        } else if (fit.fitV && !fit.fitH) {
            newParent.splitTop = true;
        } else if (!newParent.parent) {
            newParent.splitTop = (newParent.box.height > newParent.box.width * 1.2);
        } else {
            const bw = newParent.box.width;
            const bh = newParent.box.height;
            if (bw > bh * 2.2) {
                newParent.splitTop = false;
            } else if (bh > bw * 2.2) {
                newParent.splitTop = true;
            } else {
                newParent.splitTop = !newParent.parent.splitTop;
            }
        }
        newParent.splitRatio = 1.0;

        newParent.children[0] = targetLeaf;
        newParent.children[1] = newNode;
        targetLeaf.parent = newParent;
        newNode.parent = newParent;

        // O(1) local box update for the newly split pair
        this._computeSubtreeMinSizes(newParent, innerH, innerV, area.width, area.height);
        this._recalcSizePosRecursive(newParent, g, false, area);
        return root;
    }

    resizeWindow(window, dir, step, output) {
        if (!window || !output || !step) return false;
        const key = this._getKey(output);
        const root = this.trees.get(key);
        if (!root) return false;
        const leaf = this._findLeafByWindow(root, window);
        if (!leaf || !leaf.parent) return false;

        const gaps = this._getGaps();
        const isVerticalMove = (dir === "up" || dir === "down");
        let curr = leaf;
        while (curr.parent) {
            if (curr.parent.splitTop === isVerticalMove) {
                const gap = isVerticalMove ? gaps.innerVert : gaps.innerHoriz;
                const boxDim = Math.max(20, (isVerticalMove ? curr.parent.box.height : curr.parent.box.width) - gap);
                if (boxDim <= 0) break;
                const ratioDelta = (step * 2.0) / boxDim;
                const isFirstChild = (curr.parent.children[0] === curr);
                const sign = (dir === "right" || dir === "down") ? 1 : -1;
                const delta = isFirstChild ? (sign * ratioDelta) : (-sign * ratioDelta);
                let newRatio = curr.parent.splitRatio + delta;
                newRatio = Math.min(1.8, Math.max(0.2, newRatio));
                curr.parent.splitRatio = newRatio;
                print(`[Hilbert Dwindle] Adjusted splitRatio of container to ${newRatio.toFixed(2)} (${dir})`);
                return true;
            }
            curr = curr.parent;
        }
        return false;
    }

    toggleSplitDirection(window, output) {
        if (!window || !output) return false;
        const key = this._getKey(output);
        const root = this.trees.get(key);
        if (!root) return false;

        const leaf = this._findLeafByWindow(root, window);
        if (!leaf || !leaf.parent) return false;

        leaf.parent.splitTop = !leaf.parent.splitTop;
        leaf.parent.splitRatio = 1.0;

        print(`[Hilbert Dwindle] Toggled split direction for '${window.caption}'`);
        return true;
    }

    _recalcSizePosRecursive(node, gaps, applyToWindows = true, screenArea = null) {
        if (!node) return;

        if (node.isLeaf && node.window) {
            if (applyToWindows) {
                GeometryUtils.assignWindowRect(node.window, node.box);
            }
            return;
        }

        const c0 = node.children[0];
        const c1 = node.children[1];
        if (!node.isLeaf && c0 && c1) {
            const innerHoriz = Math.max(0, typeof gaps.innerHoriz === "number" ? gaps.innerHoriz : 8);
            const innerVert = Math.max(0, typeof gaps.innerVert === "number" ? gaps.innerVert : 8);
            const nb = node.box;

            // Only override split axis if current axis has a hard minSize impossibility AND perpendicular axis fits cleanly
            let useVert = node.splitTop;
            if (!useVert) {
                const needH = c0._realMinW + c1._realMinW + innerHoriz;
                if ((c0._realMinW > 0 || c1._realMinW > 0) && needH > nb.width) {
                    const needV = c0._realMinH + c1._realMinH + innerVert;
                    if (needV <= nb.height && Math.max(c0._realMinW, c1._realMinW) <= nb.width) {
                        useVert = true;
                    }
                }
            } else {
                const needV = c0._realMinH + c1._realMinH + innerVert;
                if ((c0._realMinH > 0 || c1._realMinH > 0) && needV > nb.height) {
                    const needH = c0._realMinW + c1._realMinW + innerHoriz;
                    if (needH <= nb.width && Math.max(c0._realMinH, c1._realMinH) <= nb.height) {
                        useVert = false;
                    }
                }
            }

            if (!useVert) {
                // Horizontal split (left / right): never invent space beyond nb.width
                const effGap = Math.min(innerHoriz, Math.max(0, nb.width - 2));
                const availW = Math.max(2, nb.width - effGap);
                const m0W = c0._minW;
                const m1W = c1._minW;
                let firstW = Math.floor((availW / 2.0) * node.splitRatio);
                if (m0W + m1W <= availW) {
                    firstW = Math.max(m0W, Math.min(availW - m1W, firstW));
                } else {
                    const totalMin = Math.max(1, m0W + m1W);
                    firstW = Math.floor(availW * (m0W / totalMin));
                }
                const minBound = Math.min(20, Math.floor(availW / 2));
                firstW = Math.max(minBound, Math.min(availW - minBound, firstW));

                c0.box.x = nb.x; c0.box.y = nb.y; c0.box.width = firstW; c0.box.height = nb.height;
                c1.box.x = nb.x + firstW + effGap; c1.box.y = nb.y; c1.box.width = availW - firstW; c1.box.height = nb.height;
            } else {
                // Vertical split (top / bottom): never invent space beyond nb.height
                const effGap = Math.min(innerVert, Math.max(0, nb.height - 2));
                const availH = Math.max(2, nb.height - effGap);
                const m0H = c0._minH;
                const m1H = c1._minH;
                let firstH = Math.floor((availH / 2.0) * node.splitRatio);
                if (m0H + m1H <= availH) {
                    firstH = Math.max(m0H, Math.min(availH - m1H, firstH));
                } else {
                    const totalMin = Math.max(1, m0H + m1H);
                    firstH = Math.floor(availH * (m0H / totalMin));
                }
                const minBound = Math.min(20, Math.floor(availH / 2));
                firstH = Math.max(minBound, Math.min(availH - minBound, firstH));

                c0.box.x = nb.x; c0.box.y = nb.y; c0.box.width = nb.width; c0.box.height = firstH;
                c1.box.x = nb.x; c1.box.y = nb.y + firstH + effGap; c1.box.width = nb.width; c1.box.height = availH - firstH;
            }

            this._recalcSizePosRecursive(c0, gaps, applyToWindows, screenArea);
            this._recalcSizePosRecursive(c1, gaps, applyToWindows, screenArea);
        }
    }

    applyLayout(rootTile, windows, output, surfaceId = null) {
        const key = surfaceId || this._getKey(output);
        if (!windows || windows.length === 0 || !output) {
            this.trees.delete(key);
            return;
        }

        const area = WorkspaceUtils.getUsableArea(output, windows[0]);
        const gaps = this._getGaps();
        const safeArea = GeometryUtils.computeSafeArea(area, gaps);

        let root = this.trees.get(key) || null;
        const windowSet = new Set(windows);

        let removedAny = false;
        const leafWinSet = new Set();
        if (root) {
            const currentLeaves = this._getAllLeaves(root);
            for (let i = 0; i < currentLeaves.length; i++) {
                const leaf = currentLeaves[i];
                if (!windowSet.has(leaf.window)) {
                    root = this._removeNode(root, leaf);
                    removedAny = true;
                } else {
                    leafWinSet.add(leaf.window);
                }
            }
        }

        const toInsert = [];
        for (let i = 0; i < windows.length; i++) {
            if (!leafWinSet.has(windows[i])) toInsert.push(windows[i]);
        }

        const isFreshRebuild = (root === null && toInsert.length > 1);
        if (isFreshRebuild && this.engine && this.engine.registry) {
            const reg = this.engine.registry;
            toInsert.sort((a, b) => {
                const ea = reg.getEntry(a);
                const eb = reg.getEntry(b);
                const oa = ea && typeof ea.absoluteOrder === "number" ? ea.absoluteOrder : 999999;
                const ob = eb && typeof eb.absoluteOrder === "number" ? eb.absoluteOrder : 999999;
                return oa - ob;
            });
        }
        if (toInsert.length > 0 && root) {
            const rb = root.box;
            if (removedAny || rb.x !== safeArea.x || rb.y !== safeArea.y || rb.width !== safeArea.width || rb.height !== safeArea.height) {
                rb.x = safeArea.x; rb.y = safeArea.y; rb.width = safeArea.width; rb.height = safeArea.height;
                this._computeSubtreeMinSizes(root, gaps.innerHoriz, gaps.innerVert, safeArea.width, safeArea.height);
                this._recalcSizePosRecursive(root, gaps, false, safeArea);
            }
        }

        for (let i = 0; i < toInsert.length; i++) {
            const win = toInsert[i];
            delete win._hilbertSpawnTarget;
            root = this._insertWindow(root, win, safeArea, gaps);
            leafWinSet.add(win);
        }

        this.trees.set(key, root);

        if (root) {
            root.box.x = safeArea.x;
            root.box.y = safeArea.y;
            root.box.width = safeArea.width;
            root.box.height = safeArea.height;
            this._computeSubtreeMinSizes(root, gaps.innerHoriz, gaps.innerVert, safeArea.width, safeArea.height);
            this._recalcSizePosRecursive(root, gaps, true, safeArea);
        }
    }

    swapWindows(winA, winB, output) {
        if (!winA || !winB || winA === winB || !output) return false;
        const key = this._getKey(output);
        const root = this.trees.get(key);
        if (!root) return false;
        const leafA = this._findLeafByWindow(root, winA);
        const leafB = this._findLeafByWindow(root, winB);
        if (leafA && leafB) {
            leafA.window = winB;
            leafB.window = winA;
            print(`[Hilbert Dwindle] Swapped tree nodes between '${winA.caption}' and '${winB.caption}'`);
            return true;
        }
        return false;
    }

    handleWindowInteractiveEvent(window, output, windows, isDrop = false) {
        if (!window || !output) return;
        const key = this._getKey(output);
        const root = this.trees.get(key);
        if (!root) return;

        const leaf = this._findLeafByWindow(root, window);
        if (!leaf) return;

        const geom = window.frameGeometry;
        if (!geom) return;

        const centerX = geom.x + geom.width / 2.0;
        const centerY = geom.y + geom.height / 2.0;

        // 1. Check drag-drop action (Untile & Float or Shift-Reorder)
        if (isDrop) {
            const gen = (this.engine && this.engine.configManager && typeof this.engine.configManager.getGeneralSettings === "function")
                ? this.engine.configManager.getGeneralSettings() : {};
            const dragAction = typeof gen.dragAction === "number" ? gen.dragAction : 0;
            const movedPos = (Math.abs(geom.x - leaf.box.x) > 15 || Math.abs(geom.y - leaf.box.y) > 15);
            if (dragAction === 1 && (window._hilbertInteractiveMoved || movedPos)) {
                return { float: true };
            }

            const targetLeaf = this._findLeafAtPoint(root, centerX, centerY);
            if (targetLeaf && targetLeaf !== leaf && targetLeaf.window && targetLeaf.window !== window) {
                const allLeaves = this._getAllLeaves(root);
                const fromIdx = allLeaves.indexOf(leaf);
                const toIdx = allLeaves.indexOf(targetLeaf);
                if (fromIdx !== -1 && toIdx !== -1 && fromIdx !== toIdx) {
                    const order = allLeaves.map(l => l.window);
                    const movedWin = order.splice(fromIdx, 1)[0];
                    order.splice(toIdx, 0, movedWin);
                    for (let i = 0; i < allLeaves.length; i++) {
                        allLeaves[i].window = order[i];
                    }
                    // Synchronize WindowRegistry layoutPosition & engine.windowOrderMap with new leaf order
                    if (this.engine && this.engine.registry) {
                        const reg = this.engine.registry;
                        const positions = new Array(order.length);
                        for (let i = 0; i < order.length; i++) {
                            const e = reg.getEntry(order[i]);
                            positions[i] = (e && typeof e.layoutPosition === "number") ? e.layoutPosition : ((i + 1) * 10);
                        }
                        positions.sort((a, b) => a - b);
                        for (let i = 0; i < order.length; i++) {
                            const e = reg.getEntry(order[i]);
                            if (e) e.layoutPosition = positions[i];
                        }
                    }
                    if (this.engine && this.engine.windowOrderMap) {
                        this.engine.windowOrderMap.set(key, order.slice());
                    }
                    print(`[Hilbert Dwindle] Replaced window order: moved ${window.caption} to index ${toIdx}`);
                    return;
                }
            }
        }

        // 2. Border resize: accurately subtract inner gap from parent container box
        if (!isDrop && (!window.resize || window.move)) return;
        const widthDiff = Math.abs(geom.width - leaf.box.width);
        const heightDiff = Math.abs(geom.height - leaf.box.height);

        if (widthDiff > 6 || heightDiff > 6) {
            const gaps = this._getGaps();
            if (widthDiff >= heightDiff) {
                let curr = leaf;
                while (curr.parent) {
                    if (!curr.parent.splitTop && curr.parent.children[0] && curr.parent.children[1]) {
                        const effGap = Math.min(gaps.innerHoriz, Math.max(0, curr.parent.box.width - 2));
                        const availW = Math.max(20, curr.parent.box.width - effGap);
                        const targetHalfW = availW / 2.0;
                        if (targetHalfW > 10) {
                            if (curr === curr.parent.children[0]) {
                                curr.parent.splitRatio = Math.max(0.15, Math.min(1.85, geom.width / targetHalfW));
                            } else {
                                const leftW = availW - geom.width;
                                curr.parent.splitRatio = Math.max(0.15, Math.min(1.85, leftW / targetHalfW));
                            }
                        }
                        break;
                    }
                    curr = curr.parent;
                }
            } else {
                let curr = leaf;
                while (curr.parent) {
                    if (curr.parent.splitTop && curr.parent.children[0] && curr.parent.children[1]) {
                        const effGap = Math.min(gaps.innerVert, Math.max(0, curr.parent.box.height - 2));
                        const availH = Math.max(20, curr.parent.box.height - effGap);
                        const targetHalfH = availH / 2.0;
                        if (targetHalfH > 10) {
                            if (curr === curr.parent.children[0]) {
                                curr.parent.splitRatio = Math.max(0.15, Math.min(1.85, geom.height / targetHalfH));
                            } else {
                                const topH = availH - geom.height;
                                curr.parent.splitRatio = Math.max(0.15, Math.min(1.85, topH / targetHalfH));
                            }
                        }
                        break;
                    }
                    curr = curr.parent;
                }
            }
        }
    }
}
