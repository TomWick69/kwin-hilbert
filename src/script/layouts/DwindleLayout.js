// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Dwindle Layout Engine (Hyprland-style Persistent Binary Tree)
 * ============================================================================
 * Implements a persistent binary tree per virtual desktop and physical monitor.
 * Exactly models Hyprland's SDwindleNodeData and CDwindleAlgorithm:
 * - Persistent split container nodes tracking splitRatio (default 1.0) and direction (splitTop)
 * - Dynamic ratio adjustment when user drag-resizes window borders (persists across add/remove)
 * - Array-shift node replacement when user drag-moves a window onto another tiled window
 */

import { LayoutEngine } from "../core/LayoutEngine.js";
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { TileNodeUtils } from "../utils/TileNodeUtils.js";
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
    }
}

export class DwindleLayout extends LayoutEngine {
    constructor() {
        super("dwindle", "Dwindle (Hyprland)");
        // Key: `${outputName}_${desktopId}` -> DwindleNode root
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

    _getLeafMinSize(window, screenArea = null) {
        let minW = 100;
        let minH = 100;
        if (!window) return { width: minW, height: minH };

        const maxAllowedW = (screenArea && screenArea.width > 200) ? screenArea.width : 1920;
        const maxAllowedH = (screenArea && screenArea.height > 200) ? screenArea.height : 1080;

        const ms = window.minSize;
        if (ms) {
            const mw = ms.width;
            const mh = ms.height;
            if (typeof mw === "number" && mw > 0 && mw <= maxAllowedW && mw > minW) minW = Math.ceil(mw);
            if (typeof mh === "number" && mh > 0 && mh <= maxAllowedH && mh > minH) minH = Math.ceil(mh);
        }
        const effW = window._hilbertMinEffectiveWidth;
        if (typeof effW === "number" && effW > 0 && effW <= maxAllowedW && effW > minW) {
            minW = Math.ceil(effW);
        }
        const effH = window._hilbertMinEffectiveHeight;
        if (typeof effH === "number" && effH > 0 && effH <= maxAllowedH && effH > minH) {
            minH = Math.ceil(effH);
        }
        return { width: minW, height: minH };
    }

    _computeSubtreeMinSize(node, gaps, screenArea = null) {
        if (!node) return { width: 100, height: 100 };
        if (node.isLeaf) {
            return this._getLeafMinSize(node.window, screenArea);
        }
        if (!node.children[0] || !node.children[1]) {
            return this._computeSubtreeMinSize(node.children[0] || node.children[1], gaps, screenArea);
        }
        const innerHoriz = typeof gaps.innerHoriz === "number" ? gaps.innerHoriz : 8;
        const innerVert = typeof gaps.innerVert === "number" ? gaps.innerVert : 8;
        const m0 = this._computeSubtreeMinSize(node.children[0], gaps, screenArea);
        const m1 = this._computeSubtreeMinSize(node.children[1], gaps, screenArea);
        if (!node.splitTop) {
            return { width: m0.width + m1.width + innerHoriz, height: Math.max(m0.height, m1.height) };
        } else {
            return { width: Math.max(m0.width, m1.width), height: m0.height + m1.height + innerVert };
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

    _insertWindow(root, newWin, area, targetWin, gaps = null) {
        const zeroGaps = gaps || { outerTop: 0, outerBottom: 0, outerLeft: 0, outerRight: 0, innerVert: 0, innerHoriz: 0 };
        if (!root) {
            const node = new DwindleNode(newWin);
            node.box.x = area.x; node.box.y = area.y; node.box.width = area.width; node.box.height = area.height;
            return node;
        }

        let targetLeaf = null;
        if (targetWin && targetWin !== newWin) {
            targetLeaf = this._findLeafByWindow(root, targetWin);
        }
        if (!targetLeaf) {
            targetLeaf = this._getLastLeaf(root);
        }
        if (!targetLeaf) {
            const node = new DwindleNode(newWin);
            node.box.x = area.x; node.box.y = area.y; node.box.width = area.width; node.box.height = area.height;
            return node;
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

        // Pure Hyprland Dwindle spiral rule: if box height > width split vertically, else horizontally.
        // This guarantees the signature Fibonacci spiral (Horizontal -> Vertical -> Horizontal -> Vertical).
        newParent.splitTop = (newParent.box.height > newParent.box.width);
        newParent.splitRatio = 1.0;

        newParent.children[0] = targetLeaf;
        newParent.children[1] = newNode;
        targetLeaf.parent = newParent;
        newNode.parent = newParent;

        // O(1) local box update for only the newly split pair (avoids 2 redundant full-tree traversals per insert)
        this._recalcSizePosRecursive(newParent, zeroGaps, false, area);
        return root;
    }



    resizeWindow(window, dir, step, output) {
        if (!window || !output || !step) return false;
        const key = this._getKey(output);
        const root = this.trees.get(key);
        if (!root) return false;
        const leaf = this._findLeafByWindow(root, window);
        if (!leaf || !leaf.parent) return false;

        const isVerticalMove = (dir === "up" || dir === "down");
        let curr = leaf;
        while (curr.parent) {
            if (curr.parent.splitTop === isVerticalMove) {
                const boxDim = isVerticalMove ? curr.parent.box.height : curr.parent.box.width;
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
        
        // Invert the split direction of the parent container
        leaf.parent.splitTop = !leaf.parent.splitTop;
        
        // Reset the split ratio to 1.0 since the axis has changed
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
            const innerHoriz = typeof gaps.innerHoriz === "number" ? gaps.innerHoriz : 8;
            const innerVert = typeof gaps.innerVert === "number" ? gaps.innerVert : 8;
            const nb = node.box;
            const availW = Math.max(20, nb.width - innerHoriz);
            const availH = Math.max(20, nb.height - innerVert);

            // Keep node.splitTop deterministic (true Hyprland spiral: never silently flip axes during recalc).
            // Only adjust split boundary for direct leaf minSize constraints so deep terminal spirals never shift top-level 50/50 windows.
            const c0IsLeaf = c0.isLeaf;
            const c1IsLeaf = c1.isLeaf;
            const m0 = c0IsLeaf ? this._getLeafMinSize(c0.window, screenArea) : null;
            const m1 = c1IsLeaf ? this._getLeafMinSize(c1.window, screenArea) : null;

            if (!node.splitTop) {
                // Horizontal split (left / right)
                let firstW = Math.floor((availW / 2.0) * node.splitRatio);
                if (c0IsLeaf || c1IsLeaf) {
                    const m0W = m0 ? m0.width : 100;
                    const m1W = m1 ? m1.width : 100;
                    if (m0W + m1W <= availW) {
                        firstW = Math.max(m0W, Math.min(availW - m1W, firstW));
                    } else if (c0IsLeaf && c1IsLeaf) {
                        const totalMin = Math.max(1, m0W + m1W);
                        firstW = Math.max(40, Math.min(availW - 40, Math.floor(availW * (m0W / totalMin))));
                    }
                }
                firstW = Math.max(40, Math.min(availW - 40, firstW));
                c0.box.x = nb.x; c0.box.y = nb.y; c0.box.width = firstW; c0.box.height = nb.height;
                c1.box.x = nb.x + firstW + innerHoriz; c1.box.y = nb.y; c1.box.width = availW - firstW; c1.box.height = nb.height;
            } else {
                // Vertical split (top / bottom)
                let firstH = Math.floor((availH / 2.0) * node.splitRatio);
                if (c0IsLeaf || c1IsLeaf) {
                    const m0H = m0 ? m0.height : 100;
                    const m1H = m1 ? m1.height : 100;
                    if (m0H + m1H <= availH) {
                        firstH = Math.max(m0H, Math.min(availH - m1H, firstH));
                    } else if (c0IsLeaf && c1IsLeaf) {
                        const totalMin = Math.max(1, m0H + m1H);
                        firstH = Math.max(40, Math.min(availH - 40, Math.floor(availH * (m0H / totalMin))));
                    }
                }
                firstH = Math.max(40, Math.min(availH - 40, firstH));
                c0.box.x = nb.x; c0.box.y = nb.y; c0.box.width = nb.width; c0.box.height = firstH;
                c1.box.x = nb.x; c1.box.y = nb.y + firstH + innerVert; c1.box.width = nb.width; c1.box.height = availH - firstH;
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
        let gaps = { outerTop: 8, outerBottom: 8, outerLeft: 8, outerRight: 8, innerVert: 8, innerHoriz: 8 };
        if (this.engine && this.engine.configManager && typeof this.engine.configManager.getGapsForLayout === "function") {
            gaps = this.engine.configManager.getGapsForLayout(this.id);
        }

        const safeArea = {
            x: area.x + gaps.outerLeft,
            y: area.y + gaps.outerTop,
            width: Math.max(100, area.width - (gaps.outerLeft + gaps.outerRight)),
            height: Math.max(100, area.height - (gaps.outerTop + gaps.outerBottom))
        };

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

        const activeWin = (typeof workspace !== "undefined" && workspace.activeWindow) ? workspace.activeWindow : null;
        const prevActiveWin = (this.engine && this.engine.registry) ? this.engine.registry.previousActiveWindow : null;

        // Collect windows that are not yet in the Dwindle tree and sort them by true creation order (oldest first -> newest last)
        // so that rebuilding the tree (e.g. cycling back to Dwindle) ALWAYS keeps the oldest window largest and spirals newer windows smaller.
        const toInsert = [];
        for (let i = 0; i < windows.length; i++) {
            if (!leafWinSet.has(windows[i])) toInsert.push(windows[i]);
        }

        const isFreshRebuild = (root === null && toInsert.length > 1);
        if (toInsert.length > 1 && this.engine && this.engine.registry) {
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
                this._recalcSizePosRecursive(root, gaps, false, safeArea);
            }
        }

        for (let i = 0; i < toInsert.length; i++) {
            const win = toInsert[i];
            let targetWin = null;
            if (!isFreshRebuild) {
                if (win._hilbertSpawnTarget && win._hilbertSpawnTarget !== win && leafWinSet.has(win._hilbertSpawnTarget)) {
                    targetWin = win._hilbertSpawnTarget;
                } else if (activeWin && activeWin !== win && leafWinSet.has(activeWin)) {
                    targetWin = activeWin;
                } else if (prevActiveWin && prevActiveWin !== win && leafWinSet.has(prevActiveWin)) {
                    targetWin = prevActiveWin;
                }
            }
            delete win._hilbertSpawnTarget;
            root = this._insertWindow(root, win, safeArea, targetWin, gaps);
            leafWinSet.add(win);
        }

        this.trees.set(key, root);

        if (root) {
            root.box.x = safeArea.x;
            root.box.y = safeArea.y;
            root.box.width = safeArea.width;
            root.box.height = safeArea.height;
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

        // 1. Check if the user dragged/moved the window over another tiled window
        // Intended goal: array-like shift replacement.
        if (isDrop) {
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
                    print(`[Hilbert Dwindle] Replaced window order: moved ${window.caption} to index ${toIdx}`);
                    return;
                }
            }
        }

        // 2. Check if the user resized the window border (adjust splitRatio on the relevant parent container)
        if (!isDrop && (!window.resize || window.move)) return;
        const widthDiff = Math.abs(geom.width - leaf.box.width);
        const heightDiff = Math.abs(geom.height - leaf.box.height);

        if (widthDiff > 6 || heightDiff > 6) {
            if (widthDiff >= heightDiff) {
                // Horizontal width resize: walk up to find the first parent that splits left/right (!splitTop)
                let curr = leaf;
                while (curr.parent) {
                    if (!curr.parent.splitTop && curr.parent.children[0] && curr.parent.children[1]) {
                        const targetHalfW = curr.parent.box.width / 2.0;
                        if (targetHalfW > 10) {
                            if (curr === curr.parent.children[0]) {
                                curr.parent.splitRatio = Math.max(0.15, Math.min(1.85, geom.width / targetHalfW));
                            } else {
                                const leftW = curr.parent.box.width - geom.width;
                                curr.parent.splitRatio = Math.max(0.15, Math.min(1.85, leftW / targetHalfW));
                            }
                        }
                        break;
                    }
                    curr = curr.parent;
                }
            } else {
                // Vertical height resize: walk up to find the first parent that splits top/bottom (splitTop)
                let curr = leaf;
                while (curr.parent) {
                    if (curr.parent.splitTop && curr.parent.children[0] && curr.parent.children[1]) {
                        const targetHalfH = curr.parent.box.height / 2.0;
                        if (targetHalfH > 10) {
                            if (curr === curr.parent.children[0]) {
                                curr.parent.splitRatio = Math.max(0.15, Math.min(1.85, geom.height / targetHalfH));
                            } else {
                                const topH = curr.parent.box.height - geom.height;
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
