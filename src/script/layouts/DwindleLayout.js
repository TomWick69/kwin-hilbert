// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Dwindle Layout Engine (Hyprland-style Persistent Binary Tree)
 * ============================================================================
 * Implements a persistent binary tree per virtual desktop and physical monitor.
 * - Windows that are only away (minimized, fullscreen, ...) keep their leaf, which
 *   takes no space until they return
 * - O(N) bottom-up subtree min-size propagation with zero per-node allocations
 * - Overflow-aware leaf splitting so deep spirals (11-50+ windows) never collapse
 * - Mouse resizing moves exactly the border that was dragged
 * - A new window splits the focused one and spirals inwards clockwise, like Hyprland:
 *   right, below, left, above, and again. "New Window Placement" only applies to Columns.
 */

import { LayoutEngine } from "../core/LayoutEngine.js";
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";

// Clockwise, the order in which new windows spiral inwards
const SPIRAL = ["right", "below", "left", "above"];

class DwindleNode {
    constructor(window = null) {
        this.isLeaf = (window !== null);
        this.window = window;
        this.parent = null;
        this.children = [null, null]; // A split always has both children
        this.splitTop = false; // false = left/right, true = top/bottom
        this.stacked = false; // Direction used by the last pass; differs from splitTop only when min sizes force it
        this.splitRatio = 1.0; // 1.0 = 50/50 split ratio
        this.visible = true; // false while every window below this node is away
        this.arrival = null; // Side of its split this leaf was created on (see SPIRAL), null for the first window
        this.box = { x: 0, y: 0, width: 0, height: 0 };
        // Cached bottom-up min-sizes (mutated in-place to avoid heap allocations per recalc)
        this._minW = 40;
        this._minH = 40;
        this._realMinW = 0;
        this._realMinH = 0;
    }

    setBox(x, y, width, height) {
        const box = this.box;
        box.x = x;
        box.y = y;
        box.width = width;
        box.height = height;
    }
}

export class DwindleLayout extends LayoutEngine {
    constructor() {
        super("dwindle", "Dwindle (Hyprland)");
        this.trees = new Map(); // surfaceId -> root DwindleNode
    }

    getSurfaceMaps() {
        return [this.trees];
    }

    _getTree(output) {
        return this.trees.get(WorkspaceUtils.getCurrentSurfaceId(output)) || null;
    }

    // --- Tree access ---

    _getLeaves(node, list = []) {
        if (!node) return list;
        if (node.isLeaf) {
            list.push(node);
        } else {
            this._getLeaves(node.children[0], list);
            this._getLeaves(node.children[1], list);
        }
        return list;
    }

    _getVisibleLeaves(root) {
        return this._getLeaves(root).filter((leaf) => leaf.visible);
    }

    _findLeaf(node, window) {
        if (!node) return null;
        if (node.isLeaf) return node.window === window ? node : null;
        return this._findLeaf(node.children[0], window) || this._findLeaf(node.children[1], window);
    }

    _findLeafAt(node, x, y) {
        if (!node || !node.visible) return null;
        const box = node.box;
        if (x < box.x || x > box.x + box.width || y < box.y || y > box.y + box.height) return null;
        if (node.isLeaf) return node;
        return this._findLeafAt(node.children[0], x, y) || this._findLeafAt(node.children[1], x, y);
    }

    /** Removes a leaf; its sibling takes the place of their parent. Returns the new root. */
    _removeLeaf(root, leaf) {
        const parent = leaf.parent;
        if (!parent) return null;
        const sibling = parent.children[parent.children[0] === leaf ? 1 : 0];
        const grand = parent.parent;
        sibling.parent = grand;
        if (!grand) return sibling;
        grand.children[grand.children[0] === parent ? 0 : 1] = sibling;
        return root;
    }

    // --- Insertion ---

    /**
     * Picks the leaf a new window splits: the focused window's. Several windows that arrive in one pass
     * (at startup or on a layout switch) each split the one before, as if each had taken the focus.
     * @param {KWin.Window|null} previous Window inserted just before in the same pass
     * @returns {DwindleNode}
     */
    _findInsertTarget(root, window, previous) {
        const visibleLeaf = (candidate) => {
            const leaf = candidate && candidate !== window ? this._findLeaf(root, candidate) : null;
            return leaf && leaf.visible ? leaf : null;
        };
        let leaf = visibleLeaf(previous);
        // A launcher often has the focus while an app opens, so fall back to the windows that had it before
        const registry = this.engine.registry;
        const candidates = [workspace.activeWindow, registry.lastActiveWindow, registry.previousActiveWindow];
        for (let i = 0; i < candidates.length && !leaf; i++) leaf = visibleLeaf(candidates[i]);
        return leaf || this._findNewestLeaf(root);
    }

    /** The innermost leaf of the spiral, which is the newest window. Visible leaves come first. */
    _findNewestLeaf(root) {
        let best = null;
        let bestScore = -1;
        const visit = (node, depth) => {
            if (!node.isLeaf) {
                visit(node.children[0], depth + 1);
                visit(node.children[1], depth + 1);
                return;
            }
            const score = depth + (node.visible ? 1e6 : 0);
            if (score >= bestScore) {
                bestScore = score;
                best = node;
            }
        };
        visit(root, 0);
        return best;
    }

    /**
     * Side of a leaf where the new window goes. The split follows the shape of the tile (side by side
     * if it is wider than tall), and the side continues the spiral clockwise from where the leaf itself
     * was created. On a landscape monitor this gives right, below, left, above, and again.
     * A leaf that is not on that side any more (the first window, or one that was split since) has
     * no direction: new windows go right of or below it.
     */
    _chooseDirection(leaf, stacked) {
        const arrival = this._getArrival(leaf);
        if (!arrival) return stacked ? "below" : "right";
        const start = SPIRAL.indexOf(arrival);
        for (let step = 1; step <= SPIRAL.length; step++) {
            const direction = SPIRAL[(start + step) % SPIRAL.length];
            if ((direction === "below" || direction === "above") === stacked) return direction;
        }
        return stacked ? "below" : "right";
    }

    /** The side a leaf was created on, if it is still there in its split. Closing its newer sibling puts it back. */
    _getArrival(leaf) {
        const parent = leaf.parent;
        if (!leaf.arrival || !parent) return null;
        const after = parent.children[1] === leaf;
        const side = parent.splitTop ? (after ? "below" : "above") : (after ? "right" : "left");
        return side === leaf.arrival ? side : null;
    }

    _insertWindow(root, window, leaf, area, gaps) {
        const newNode = new DwindleNode(window);
        if (!root) {
            newNode.setBox(area.x, area.y, area.width, area.height);
            return newNode;
        }

        const softFloorW = Math.min(150, Math.max(40, Math.floor(area.width / 6)));
        const softFloorH = Math.min(150, Math.max(40, Math.floor(area.height / 6)));
        const minWidth = (win) => Math.max(softFloorW, GeometryUtils.getMinWidth(win, area.width));
        const minHeight = (win) => Math.max(softFloorH, GeometryUtils.getMinHeight(win, area.height));
        const newMinW = minWidth(window);
        const newMinH = minHeight(window);
        const fitsBeside = (leaf) => leaf.box.width >= minWidth(leaf.window) + newMinW + gaps.innerHoriz;
        const fitsBelow = (leaf) => leaf.box.height >= minHeight(leaf.window) + newMinH + gaps.innerVert;

        // Overflow protection: when the target is too small to split without collapsing below minSize, split the
        // largest leaf that has room, so high window counts (11-50+) stay cleanly tiled with zero overlap.
        if (leaf.visible && !fitsBeside(leaf) && !fitsBelow(leaf)) {
            const leaves = this._getVisibleLeaves(root);
            let bestScore = -1;
            for (let i = 0; i < leaves.length; i++) {
                const candidate = leaves[i];
                const score = candidate.box.width * candidate.box.height +
                    ((fitsBeside(candidate) || fitsBelow(candidate)) ? 1e12 : 0);
                if (score > bestScore) {
                    bestScore = score;
                    leaf = candidate;
                }
            }
        }

        // Split direction: whichever fits the minimum sizes, else across the longer side of the tile.
        // Choose the side before replacing `leaf` in its parent, because _getArrival inspects parent.children.
        const box = leaf.box;
        const beside = fitsBeside(leaf);
        const below = fitsBelow(leaf);
        const splitTop = (beside !== below) ? below : box.height > box.width;
        const direction = this._chooseDirection(leaf, splitTop);

        const split = new DwindleNode();
        const parent = leaf.parent;
        split.setBox(box.x, box.y, box.width, box.height);
        split.splitTop = splitTop;
        split.parent = parent;
        if (parent) parent.children[parent.children[0] === leaf ? 0 : 1] = split;
        else root = split;

        newNode.arrival = direction;
        split.children = (direction === "left" || direction === "above") ? [newNode, leaf] : [leaf, newNode];
        leaf.parent = split;
        newNode.parent = split;

        // Local update, so the next insertion of this pass sees the right sizes
        this._computeMinSizes(split, gaps, area);
        this._arrange(split, gaps, null);
        return root;
    }

    // --- Sizing ---

    /**
     * Single O(N) bottom-up pass that refreshes visibility and minimum sizes in-place on every node.
     */
    _computeMinSizes(node, gaps, area) {
        if (node.isLeaf) {
            if (!node.visible) return;
            node._realMinW = GeometryUtils.getMinWidth(node.window, area.width);
            node._realMinH = GeometryUtils.getMinHeight(node.window, area.height);
            node._minW = Math.max(40, node._realMinW);
            node._minH = Math.max(40, node._realMinH);
            return;
        }
        const c0 = node.children[0];
        const c1 = node.children[1];
        this._computeMinSizes(c0, gaps, area);
        this._computeMinSizes(c1, gaps, area);
        node.visible = c0.visible || c1.visible;
        if (!c0.visible || !c1.visible) {
            const only = c0.visible ? c0 : c1;
            node._minW = only._minW;
            node._minH = only._minH;
            node._realMinW = only._realMinW;
            node._realMinH = only._realMinH;
            return;
        }
        if (!node.splitTop) {
            node._minW = c0._minW + c1._minW + gaps.innerHoriz;
            node._minH = Math.max(c0._minH, c1._minH);
            node._realMinW = c0._realMinW + c1._realMinW + (c0._realMinW > 0 && c1._realMinW > 0 ? gaps.innerHoriz : 0);
            node._realMinH = Math.max(c0._realMinH, c1._realMinH);
        } else {
            node._minW = Math.max(c0._minW, c1._minW);
            node._minH = c0._minH + c1._minH + gaps.innerVert;
            node._realMinW = Math.max(c0._realMinW, c1._realMinW);
            node._realMinH = c0._realMinH + c1._realMinH + (c0._realMinH > 0 && c1._realMinH > 0 ? gaps.innerVert : 0);
        }
    }

    /** Direction to split a node: the user's choice, unless only the other one can hold the minimum sizes. */
    _isStacked(node, gaps) {
        const c0 = node.children[0];
        const c1 = node.children[1];
        const box = node.box;
        const sumW = c0._realMinW + c1._realMinW;
        const sumH = c0._realMinH + c1._realMinH;
        const fitsBeside = sumW === 0 || sumW + gaps.innerHoriz <= box.width;
        const fitsStacked = sumH === 0 || sumH + gaps.innerVert <= box.height;
        if (!node.splitTop) {
            return !fitsBeside && fitsStacked && Math.max(c0._realMinW, c1._realMinW) <= box.width;
        }
        return fitsStacked || !fitsBeside || Math.max(c0._realMinH, c1._realMinH) > box.height;
    }

    /** Divides a length between two children. The parts and the gap always add up to exactly `length`. */
    _divide(length, wantedGap, ratio, min0, min1) {
        const gap = Math.min(wantedGap, Math.max(0, length - 2));
        const available = Math.max(2, length - gap);
        const minBound = Math.min(20, Math.floor(available / 2));
        let first;
        if (min0 + min1 <= available) {
            first = Math.max(min0, Math.min(available - min1, Math.floor((available / 2) * ratio)));
        } else {
            first = Math.floor(available * (min0 / (min0 + min1)));
        }
        first = Math.max(minBound, Math.min(available - minBound, first));
        return { first: first, second: available - first, gap: gap };
    }

    /** Computes the box of every visible node below `node` and, if `output` is given, moves the windows there. */
    _arrange(node, gaps, output) {
        if (!node.visible) return;
        if (node.isLeaf) {
            if (output) GeometryUtils.assignWindowRect(node.window, node.box, output);
            return;
        }
        const c0 = node.children[0];
        const c1 = node.children[1];
        const box = node.box;
        if (!c0.visible || !c1.visible) {
            const only = c0.visible ? c0 : c1;
            only.setBox(box.x, box.y, box.width, box.height);
            this._arrange(only, gaps, output);
            return;
        }

        node.stacked = this._isStacked(node, gaps);
        if (node.stacked) {
            const part = this._divide(box.height, gaps.innerVert, node.splitRatio, c0._minH, c1._minH);
            c0.setBox(box.x, box.y, box.width, part.first);
            c1.setBox(box.x, box.y + part.first + part.gap, box.width, part.second);
        } else {
            const part = this._divide(box.width, gaps.innerHoriz, node.splitRatio, c0._minW, c1._minW);
            c0.setBox(box.x, box.y, part.first, box.height);
            c1.setBox(box.x + part.first + part.gap, box.y, part.second, box.height);
        }
        this._arrange(c0, gaps, output);
        this._arrange(c1, gaps, output);
    }

    applyLayout(rootTile, windows, output, surfaceId, away = []) {
        let root = this.trees.get(surfaceId) || null;

        // Refresh which leaves are visible, and drop the ones whose window left this surface
        const visible = new Set(windows);
        const hidden = new Set(away);
        const seated = new Set();
        const leaves = this._getLeaves(root);
        for (let i = 0; i < leaves.length; i++) {
            const leaf = leaves[i];
            leaf.visible = visible.has(leaf.window);
            if (leaf.visible) seated.add(leaf.window);
            else if (!hidden.has(leaf.window)) root = this._removeLeaf(root, leaf);
        }

        if (windows.length > 0) {
            const gaps = this.getGaps();
            const area = this.getSafeArea(output, windows[0]);
            const measure = () => {
                root.setBox(area.x, area.y, area.width, area.height);
                this._computeMinSizes(root, gaps, area);
            };

            if (seated.size < windows.length) {
                if (root) {
                    measure();
                    this._arrange(root, gaps, null);
                }
                let previous = null;
                for (let i = 0; i < windows.length; i++) {
                    if (seated.has(windows[i])) continue;
                    const target = root ? this._findInsertTarget(root, windows[i], previous) : null;
                    root = this._insertWindow(root, windows[i], target, area, gaps);
                    previous = windows[i];
                }
            }
            measure();
            this._arrange(root, gaps, output);
            this._publishOrder(surfaceId, root, windows);
        }

        if (root) this.trees.set(surfaceId, root);
        else this.trees.delete(surfaceId);
    }

    // --- Window order ---

    /** Makes the shared window order match the tree, so other layouts show the windows in the same order. */
    _publishOrder(surfaceId, root, currentOrder) {
        const order = this._getVisibleLeaves(root).map((leaf) => leaf.window);
        for (let i = 0; i < order.length; i++) {
            if (order[i] !== currentOrder[i]) {
                this.engine.setWindowOrder(surfaceId, order);
                return;
            }
        }
    }

    adoptOrder(surfaceId, windows) {
        const root = this.trees.get(surfaceId);
        if (!root) return;
        const wanted = new Set(windows);
        const leaves = this._getLeaves(root).filter((leaf) => wanted.has(leaf.window));
        const present = new Set(leaves.map((leaf) => leaf.window));
        const order = windows.filter((window) => present.has(window));
        for (let i = 0; i < leaves.length; i++) leaves[i].window = order[i];
    }

    forgetWindow(window) {
        this.trees.forEach((root, surfaceId) => {
            const leaf = this._findLeaf(root, window);
            if (!leaf) return;
            const next = this._removeLeaf(root, leaf);
            if (next) this.trees.set(surfaceId, next);
            else this.trees.delete(surfaceId);
        });
    }

    swapWindows(winA, winB, output) {
        const root = this._getTree(output);
        const leafA = this._findLeaf(root, winA);
        const leafB = this._findLeaf(root, winB);
        if (!leafA || !leafB || leafA === leafB) return false;
        leafA.window = winB;
        leafB.window = winA;
        return true;
    }

    dropWindow(window, output, windows) {
        const surfaceId = WorkspaceUtils.getCurrentSurfaceId(output);
        const root = this.trees.get(surfaceId);
        const geom = window.frameGeometry;
        const target = this._findLeafAt(root, geom.x + geom.width / 2, geom.y + geom.height / 2);
        if (!target || target.window === window) return;

        const leaves = this._getVisibleLeaves(root);
        const order = leaves.map((leaf) => leaf.window);
        const from = order.indexOf(window);
        const to = leaves.indexOf(target);
        if (from === -1) return;
        order.splice(to, 0, order.splice(from, 1)[0]);
        for (let i = 0; i < leaves.length; i++) leaves[i].window = order[i];
        this.engine.setWindowOrder(surfaceId, order);
    }

    // --- Resizing ---

    /** Nearest split above a leaf whose two sides are both visible, optionally in one direction only. */
    _findSplit(leaf, stacked = null) {
        for (let node = leaf; node.parent; node = node.parent) {
            const split = node.parent;
            if (split.children[0].visible && split.children[1].visible && (stacked === null || split.stacked === stacked)) {
                return { split: split, child: node };
            }
        }
        return null;
    }

    /** Sets the size of a split's first child, in pixels out of `available`. */
    _setFirstSize(split, first, available) {
        const ratio = Math.max(0.15, Math.min(1.85, first * 2 / Math.max(2, available)));
        if (Math.abs(ratio - split.splitRatio) < 0.001) return false;
        split.splitRatio = ratio;
        return true;
    }

    /**
     * Moves the border at one side of a leaf by `delta` pixels.
     * @param {0|1} side 0 = the border after the leaf (right / bottom), 1 = the border before it (left / top)
     * @returns {boolean} False if there is no border, because that side is the edge of the layout
     */
    _moveBorder(leaf, stacked, side, delta) {
        const axis = stacked ? "height" : "width";
        const growth = side === 0 ? delta : -delta;
        const inner = [];
        for (let node = leaf; node.parent; node = node.parent) {
            const split = node.parent;
            const c0 = split.children[0];
            const c1 = split.children[1];
            if (split.stacked !== stacked || !c0.visible || !c1.visible) continue;
            const available = c0.box[axis] + c1.box[axis];
            if (split.children[side] !== node) {
                inner.push({ split: split, isFirst: c0 === node, available: available });
                continue;
            }
            this._setFirstSize(split, c0.box[axis] + delta, available);
            // Everything inside grew as well: give it all to the leaf, so its neighbours there keep their size
            for (let i = 0; i < inner.length; i++) {
                const it = inner[i];
                const first = it.split.children[0].box[axis] + (it.isFirst ? growth : 0);
                this._setFirstSize(it.split, first, it.available + growth);
            }
            return true;
        }
        return false;
    }

    resizeByEdges(window, output, windows, edges) {
        const leaf = this._findLeaf(this._getTree(output), window);
        if (!leaf) return;
        // An edge at the side of the screen has no border to move, so the opposite border takes over
        const resize = (stacked, startDelta, endDelta) => {
            if (startDelta && !this._moveBorder(leaf, stacked, 1, startDelta)) this._moveBorder(leaf, stacked, 0, -startDelta);
            if (endDelta && !this._moveBorder(leaf, stacked, 0, endDelta)) this._moveBorder(leaf, stacked, 1, -endDelta);
        };
        resize(false, edges.left, edges.right);
        resize(true, edges.top, edges.bottom);
    }

    resizeWindow(window, dir, step, output) {
        const leaf = this._findLeaf(this._getTree(output), window);
        if (!leaf) return false;
        const stacked = (dir === "up" || dir === "down");
        const found = this._findSplit(leaf, stacked);
        if (!found) return false;
        const growth = (dir === "right" || dir === "down") ? step : -step;
        const c0 = found.split.children[0];
        const c1 = found.split.children[1];
        const axis = stacked ? "height" : "width";
        const first = c0.box[axis] + (c0 === found.child ? growth : -growth);
        return this._setFirstSize(found.split, first, c0.box[axis] + c1.box[axis]);
    }

    toggleSplitDirection(window, output) {
        const leaf = this._findLeaf(this._getTree(output), window);
        const found = leaf ? this._findSplit(leaf) : null;
        if (!found) return false;
        found.split.splitTop = !found.split.splitTop;
        found.split.splitRatio = 1.0;
        return true;
    }
}
