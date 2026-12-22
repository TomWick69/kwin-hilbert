// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

"use strict";

/**
 * Hilbert Smooth Tiling Animations (KWin 6 Scripted Effect)
 *
 * Coordinates with Hilbert's instant zero-flash Wayland spawn tiling:
 * 1. Grabs WindowAddedGrabRole while a newly opened window awaits its initial
 *    async Wayland tiled configure, preventing full-screen spawn flashes.
 * 2. Plays a crisp Hyprland-style pop-in (Scale + Opacity) right inside the
 *    target tile once Hilbert restores opacity.
 * 3. Smoothly glides existing tiled windows into place using OutExpo with
 *    accurate animation tracking and leak-free per-window teardown.
 */
class HilbertAnimationsEffect {
    constructor() {
        this._resizingWindows = new Set();
        this.configVersion = 0;
        this.excludedWindowClassSet = new Set();

        // Pre-bind signal handlers ONCE (eliminates 5 closure allocations per window)
        this._onFrameGeometryChanged = this.onWindowFrameGeometryChanged.bind(this);
        this._onOpacityChanged = this.onWindowOpacityChanged.bind(this);
        this._onMaximizedAboutToChange = this.onWindowMaximizedStateAboutToChange.bind(this);
        this._onStartUserMoveResize = this.onWindowStartUserMovedResized.bind(this);
        this._onFinishUserMoveResize = this.onWindowFinishUserMovedResized.bind(this);

        this.loadConfig();

        effect.configChanged.connect(this.loadConfig.bind(this));
        effect.animationEnded.connect(this.onAnimationEnded.bind(this));

        effects.windowAdded.connect(this.onWindowAdded.bind(this));
        effects.windowClosed.connect(this.onWindowClosed.bind(this));
        effects.windowDataChanged.connect(this.onWindowDataChanged.bind(this));

        const existing = effects.stackingOrder;
        for (let i = 0; i < existing.length; i++) {
            this.manage(existing[i], true);
        }
    }

    loadConfig() {
        const moveDur = effect.readConfig("MoveDuration", 120);
        const popDur = effect.readConfig("PopInDuration", 100);
        this.moveDuration = animationTime(moveDur);
        this.popInDuration = animationTime(popDur);
        this.popInScale = effect.readConfig("PopInScale", 0.89);
        const rawExcluded = effect.readConfig(
            "ExcludedWindowClasses",
            "krunner,yakuake,plasmashell,org.kde.plasmashell,spectacle,org.kde.spectacle,org.kde.hilbert.tray,kscreenlocker,org.kde.kscreenlocker_greet,sddm,sddm-greeter,sddm-greeter-qt6,polkit,org.kde.polkit-kde-authentication-agent-1,org.kde.kdialog"
        );
        const items = String(rawExcluded).split(",");
        const set = new Set();
        for (let i = 0; i < items.length; i++) {
            const trimmed = items[i].trim();
            if (trimmed) set.add(trimmed);
        }
        this.excludedWindowClassSet = set;
        this.configVersion++;
    }

    isWindowExcluded(window, data) {
        if (!window) return true;
        if (data && data.excludedVersion === this.configVersion) {
            return data.excluded;
        }
        const windowClass = window.windowClass;
        let excluded = false;
        if (windowClass) {
            const clsStr = String(windowClass);
            if (this.excludedWindowClassSet.has(clsStr)) {
                excluded = true;
            } else if (clsStr.indexOf(" ") !== -1) {
                const parts = clsStr.split(" ");
                for (let i = 0; i < parts.length; i++) {
                    if (this.excludedWindowClassSet.has(parts[i])) {
                        excluded = true;
                        break;
                    }
                }
            }
        }
        if (data) {
            data.excluded = excluded;
            data.excludedVersion = this.configVersion;
        }
        return excluded;
    }

    _registerAnimIds(data, animHandle) {
        if (!animHandle) return;
        if (Array.isArray(animHandle)) {
            for (let i = 0; i < animHandle.length; i++) {
                data.activeIds.add(animHandle[i]);
            }
        } else {
            data.activeIds.add(animHandle);
        }
    }

    _cancelAnimHandle(data, animHandle) {
        if (!animHandle) return;
        // Remove tracked IDs BEFORE cancel() so any synchronous or async animationEnded callback is idempotent (no double-decrement)
        if (Array.isArray(animHandle)) {
            for (let i = 0; i < animHandle.length; i++) {
                data.activeIds.delete(animHandle[i]);
            }
        } else {
            data.activeIds.delete(animHandle);
        }
        cancel(animHandle);
    }

    onWindowAdded(window) {
        this.manage(window, false);
    }

    manage(window, isInitialScan) {
        if (!window) return;
        let data = window.hilbertAnimData;
        if (!data) {
            data = {
                createdTime: Date.now(),
                pendingReveal: false,
                suppressGeomUntil: 0,
                grabbedAdd: false,
                hideAnim: null,
                geomAnim: null,
                popInAnim: null,
                maximizedStateAboutToChange: false,
                activeIds: new Set(),
                excluded: false,
                excludedVersion: -1,
            };
            window.hilbertAnimData = data;

            window.windowFrameGeometryChanged.connect(this._onFrameGeometryChanged);
            if (window.windowOpacityChanged) {
                window.windowOpacityChanged.connect(this._onOpacityChanged);
            }
            window.windowMaximizedStateAboutToChange.connect(this._onMaximizedAboutToChange);
            window.windowStartUserMovedResized.connect(this._onStartUserMoveResize);
            window.windowFinishUserMovedResized.connect(this._onFinishUserMoveResize);
        }

        if (!isInitialScan) {
            data.createdTime = Date.now();
            data.excludedVersion = -1;
            if (
                window.opacity < 0.01 &&
                window.managed &&
                window.visible &&
                (window.normalWindow || window.dialog) &&
                !this.isWindowExcluded(window, data)
            ) {
                this.beginPendingReveal(window);
            }
        }
    }

    beginPendingReveal(window) {
        if (!window || !window.hilbertAnimData) return;
        const data = window.hilbertAnimData;
        if (data.pendingReveal) return;
        data.pendingReveal = true;
        if (effect.grab(window, Effect.WindowAddedGrabRole)) {
            data.grabbedAdd = true;
        }
        this.cancelHideHold(window);
        this.cleanupForcedRoles(window);
        data.hideAnim = set({
            window: window,
            duration: 1,
            keepAlive: false,
            animations: [
                { type: Effect.Scale, to: 0.0 },
                { type: Effect.Translation, to: { value1: 100000, value2: 100000 } },
                { type: Effect.Opacity, to: 0.0 },
            ],
        });
        if (data.hideAnim) {
            complete(data.hideAnim);
        }
    }

    cancelHideHold(window) {
        if (!window || !window.hilbertAnimData) return;
        const data = window.hilbertAnimData;
        if (data.hideAnim) {
            cancel(data.hideAnim);
            data.hideAnim = null;
        }
    }

    cleanupForcedRoles(window) {
        if (!window) return;
        window.setData(Effect.WindowForceBlurRole, null);
        window.setData(Effect.WindowForceBackgroundContrastRole, null);
    }

    releaseAddGrab(window) {
        if (!window || !window.hilbertAnimData) return;
        const data = window.hilbertAnimData;
        if (data.grabbedAdd) {
            effect.ungrab(window, Effect.WindowAddedGrabRole);
            data.grabbedAdd = false;
        }
    }

    onAnimationEnded(window, animationId) {
        if (!window || !window.hilbertAnimData) return;
        const data = window.hilbertAnimData;
        if (data.pendingReveal) return;

        if (typeof animationId !== "undefined" && animationId !== null) {
            // Exact ID tracking: cancelled handles are already removed from activeIds, preventing double-decrement
            if (!data.activeIds.delete(animationId)) {
                return;
            }
        } else if (data.activeIds.size > 0) {
            // Fallback when KWin build omits animationId: remove one tracked entry safely
            const iter = data.activeIds.values().next();
            if (!iter.done) data.activeIds.delete(iter.value);
        }

        if (data.activeIds.size === 0) {
            data.geomAnim = null;
            data.popInAnim = null;
            this.cleanupForcedRoles(window);
            this.releaseAddGrab(window);
        }
    }

    onWindowClosed(window) {
        if (!window) return;
        // Always release per-window resize tracking so closing a window mid-drag never breaks animations globally
        this._resizingWindows.delete(window);

        if (!window.hilbertAnimData) return;
        const data = window.hilbertAnimData;
        data.pendingReveal = true;
        this.cancelHideHold(window);
        data.pendingReveal = false;
        if (data.popInAnim) {
            this._cancelAnimHandle(data, data.popInAnim);
            data.popInAnim = null;
        }
        if (data.geomAnim) {
            this._cancelAnimHandle(data, data.geomAnim);
            data.geomAnim = null;
        }
        data.activeIds.clear();
        this.cleanupForcedRoles(window);
        this.releaseAddGrab(window);
    }

    onWindowDataChanged(window, role) {
        if (!window || !window.hilbertAnimData) return;
        if (role === Effect.WindowAddedGrabRole) {
            const data = window.hilbertAnimData;
            if (!data.grabbedAdd && data.popInAnim && effect.isGrabbed(window, role)) {
                this._cancelAnimHandle(data, data.popInAnim);
                data.popInAnim = null;
                if (data.activeIds.size === 0) {
                    this.cleanupForcedRoles(window);
                }
            }
        }
    }

    onWindowOpacityChanged(window) {
        if (!window || !window.hilbertAnimData) return;
        const data = window.hilbertAnimData;
        const opacity = window.opacity;

        if (!data.pendingReveal) {
            if (opacity < 0.01) {
                const ageMs = Date.now() - data.createdTime;
                if (
                    ageMs >= 0 &&
                    ageMs <= 80 &&
                    window.managed &&
                    window.visible &&
                    (window.normalWindow || window.dialog) &&
                    !this.isWindowExcluded(window, data)
                ) {
                    this.beginPendingReveal(window);
                }
            }
            return;
        }

        if (opacity <= 0.01) return;

        this.cancelHideHold(window);
        data.pendingReveal = false;
        data.suppressGeomUntil = Date.now() + 50;

        if (data.geomAnim) {
            this._cancelAnimHandle(data, data.geomAnim);
            data.geomAnim = null;
        }

        if (
            effects.hasActiveFullScreenEffect ||
            !window.visible ||
            !window.onCurrentDesktop ||
            window.minimized ||
            window.deleted
        ) {
            this.releaseAddGrab(window);
            return;
        }

        window.setData(Effect.WindowForceBackgroundContrastRole, true);
        window.setData(Effect.WindowForceBlurRole, true);

        const animations = [
            {
                type: Effect.Scale,
                curve: QEasingCurve.OutExpo,
                from: this.popInScale,
                to: 1.0,
            },
            {
                type: Effect.Opacity,
                curve: QEasingCurve.OutCubic,
                from: 0.0,
                to: 1.0,
            },
        ];

        data.popInAnim = animate({
            window: window,
            duration: this.popInDuration,
            animations: animations,
        });
        this._registerAnimIds(data, data.popInAnim);
    }

    onWindowFrameGeometryChanged(window, oldGeometry) {
        if (!window || !window.hilbertAnimData) return;
        const data = window.hilbertAnimData;

        const maximizationChange = data.maximizedStateAboutToChange;
        data.maximizedStateAboutToChange = false;

        if (data.pendingReveal) return;
        const now = Date.now();
        if (now < data.suppressGeomUntil) return;

        const windowAgeMs = now - data.createdTime;
        if (windowAgeMs < 0) {
            data.createdTime = now;
        } else if (windowAgeMs < 20) {
            return;
        }

        if (
            !window.managed ||
            !window.visible ||
            !window.onCurrentDesktop ||
            window.minimized ||
            window.deleted ||
            window.opacity < 0.01
        ) {
            return;
        }

        if (!(window.normalWindow || window.dialog || window.modal)) {
            return;
        }

        const isUserMoveResize = window.move || window.resize || this._resizingWindows.size > 0;
        if (isUserMoveResize && !maximizationChange) {
            return;
        }

        if (this.isWindowExcluded(window, data)) {
            return;
        }

        const newGeometry = window.geometry;
        if (
            !oldGeometry ||
            !newGeometry ||
            oldGeometry.width <= 0 ||
            oldGeometry.height <= 0 ||
            newGeometry.width <= 0 ||
            newGeometry.height <= 0
        ) {
            return;
        }

        const xDelta = newGeometry.x - oldGeometry.x;
        const yDelta = newGeometry.y - oldGeometry.y;
        const widthDelta = newGeometry.width - oldGeometry.width;
        const heightDelta = newGeometry.height - oldGeometry.height;

        if (
            Math.abs(xDelta) <= 2 &&
            Math.abs(yDelta) <= 2 &&
            Math.abs(widthDelta) <= 4 &&
            Math.abs(heightDelta) <= 4
        ) {
            return;
        }

        const widthRatio = oldGeometry.width / newGeometry.width;
        const heightRatio = oldGeometry.height / newGeometry.height;

        if (data.geomAnim) {
            this._cancelAnimHandle(data, data.geomAnim);
            data.geomAnim = null;
        }

        const animations = [
            {
                type: Effect.Translation,
                from: {
                    value1: -xDelta - widthDelta / 2,
                    value2: -yDelta - heightDelta / 2,
                },
                to: { value1: 0, value2: 0 },
            },
            {
                type: Effect.Scale,
                from: { value1: widthRatio, value2: heightRatio },
                to: { value1: 1, value2: 1 },
            },
        ];

        window.setData(Effect.WindowForceBlurRole, true);

        data.geomAnim = animate({
            window: window,
            duration: this.moveDuration,
            curve: QEasingCurve.OutExpo,
            animations: animations,
        });
        this._registerAnimIds(data, data.geomAnim);
    }

    onWindowMaximizedStateAboutToChange(window, horizontal, vertical) {
        if (window && window.hilbertAnimData) {
            window.hilbertAnimData.maximizedStateAboutToChange = true;
        }
    }

    onWindowStartUserMovedResized(window) {
        if (window) this._resizingWindows.add(window);
    }

    onWindowFinishUserMovedResized(window) {
        if (window) this._resizingWindows.delete(window);
    }
}

new HilbertAnimationsEffect();
