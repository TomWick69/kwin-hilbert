// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

"use strict";

/**
 * Hilbert Smooth Tiling Animations (KWin 6 Scripted Effect)
 *
 * Coordinates with Hilbert's instant zero-flash Wayland spawn tiling:
 * 1. If Hilbert hides a newly opened window (opacity == 0) while waiting for its
 *    initial asynchronous Wayland xdg_toplevel.configure to commit its tiled size,
 *    this effect grabs WindowAddedGrabRole (preventing a premature full-screen
 *    scale-in flash) and suppresses geometry morphing from the pre-tile geometry.
 * 2. The exact instant Hilbert restores the window's opacity at its final tiled
 *    slot, this effect plays a crisp Hyprland-style pop-in (Scale + Opacity) right
 *    inside the target tile.
 * 3. Simultaneously, all existing tiled windows smoothly glide/resize into place
 *    using a snappy OutExpo curve with automatic re-entrancy cancellation.
 */
class HilbertAnimationsEffect {
    constructor() {
        this.userResizing = false;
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
        const moveDur = effect.readConfig("MoveDuration", 155);
        const popDur = effect.readConfig("PopInDuration", 135);
        this.moveDuration = animationTime(moveDur);
        this.popInDuration = animationTime(popDur);
        this.popInScale = effect.readConfig("PopInScale", 0.89);
        const rawExcluded = effect.readConfig(
            "ExcludedWindowClasses",
            "krunner,yakuake,plasmashell,org.kde.plasmashell,spectacle,org.kde.spectacle,wallswitch,com.ritvik.wallswitch"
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
                activeAnimCount: 0,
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
            // Hilbert synchronously sets opacity = 0 in workspace.windowAdded (which runs BEFORE effects.windowAdded)
            // whenever a newly opened tiled window needs an asynchronous Wayland resize before appearing.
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
        // Hold window offscreen at scale 0 + opacity 0 WITHOUT WindowForceBlurRole so blur effects
        // like better_blur_dx never flash a full-screen frosted-glass sheet during the ~20ms Wayland configure!
        this.cancelHideHold(window);
        this.cleanupForcedRoles(window);
        data.hideAnim = set({
            window: window,
            duration: 1,
            keepAlive: false,
            animations: [
                {
                    type: Effect.Scale,
                    to: 0.0,
                },
                {
                    type: Effect.Translation,
                    to: {
                        value1: 100000,
                        value2: 100000,
                    },
                },
                {
                    type: Effect.Opacity,
                    to: 0.0,
                },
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

    onAnimationEnded(window) {
        if (!window || !window.hilbertAnimData) return;
        const data = window.hilbertAnimData;
        if (data.pendingReveal) return;
        data.activeAnimCount = Math.max(0, data.activeAnimCount - 1);
        if (data.activeAnimCount === 0) {
            data.geomAnim = null;
            data.popInAnim = null;
            this.cleanupForcedRoles(window);
            this.releaseAddGrab(window);
        }
    }

    onWindowClosed(window) {
        if (!window || !window.hilbertAnimData) return;
        const data = window.hilbertAnimData;
        data.pendingReveal = true; // Prevent cancelled hideAnim callbacks from mutating state during teardown
        this.cancelHideHold(window);
        data.pendingReveal = false;
        if (data.popInAnim) {
            cancel(data.popInAnim);
            data.popInAnim = null;
        }
        if (data.geomAnim) {
            cancel(data.geomAnim);
            data.geomAnim = null;
        }
        data.activeAnimCount = 0;
        this.cleanupForcedRoles(window);
        this.releaseAddGrab(window);
    }

    onWindowDataChanged(window, role) {
        if (!window || !window.hilbertAnimData) return;
        if (role === Effect.WindowAddedGrabRole) {
            const data = window.hilbertAnimData;
            if (!data.grabbedAdd && data.popInAnim && effect.isGrabbed(window, role)) {
                cancel(data.popInAnim);
                data.popInAnim = null;
                data.activeAnimCount = 0;
                this.cleanupForcedRoles(window);
            }
        }
    }

    onWindowOpacityChanged(window) {
        if (!window || !window.hilbertAnimData) return;
        const data = window.hilbertAnimData;
        const opacity = window.opacity;

        // On KWin 6 Wayland, effects.windowAdded normally fires right before a script's workspace.windowAdded
        // (same event loop turn, before the first composited frame). Detect Hilbert synchronously hiding the
        // window to await its initial async Wayland tile configure, and grab WindowAddedGrabRole immediately so
        // the Scale effect cancels its premature full-screen animation before frame 1.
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

        // Hilbert just restored opacity after the window committed its tiled geometry.
        // Cancel hideAnim WHILE pendingReveal is still true so any synchronous animationEnded callback is ignored.
        this.cancelHideHold(window);
        data.pendingReveal = false;
        data.suppressGeomUntil = Date.now() + 50;

        if (data.geomAnim) {
            cancel(data.geomAnim);
            data.geomAnim = null;
            data.activeAnimCount = 0;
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

        data.activeAnimCount += animations.length;
        data.popInAnim = animate({
            window: window,
            duration: this.popInDuration,
            animations: animations,
        });
    }

    onWindowFrameGeometryChanged(window, oldGeometry) {
        if (!window || !window.hilbertAnimData) return;
        const data = window.hilbertAnimData;

        const maximizationChange = data.maximizedStateAboutToChange;
        data.maximizedStateAboutToChange = false;

        // Fast JS-only guards before crossing C++ property getters
        if (data.pendingReveal) return;
        const now = Date.now();
        if (now < data.suppressGeomUntil) return;

        const windowAgeMs = now - data.createdTime;
        if (windowAgeMs < 0) {
            data.createdTime = now;
        } else if (windowAgeMs < 20) {
            // Synchronous initial placement — never animate from pre-placement rect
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

        const isUserMoveResize = window.move || window.resize || this.userResizing;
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

        // Skip imperceptible micro-nudges (e.g. terminal grid cell rounding)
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
            cancel(data.geomAnim);
            data.geomAnim = null;
            data.activeAnimCount = Math.max(0, data.activeAnimCount - 2);
        }

        const animations = [
            {
                type: Effect.Translation,
                from: {
                    value1: -xDelta - widthDelta / 2,
                    value2: -yDelta - heightDelta / 2,
                },
                to: {
                    value1: 0,
                    value2: 0,
                },
            },
            {
                type: Effect.Scale,
                from: {
                    value1: widthRatio,
                    value2: heightRatio,
                },
                to: {
                    value1: 1,
                    value2: 1,
                },
            },
        ];

        data.activeAnimCount += animations.length;
        window.setData(Effect.WindowForceBlurRole, true);

        data.geomAnim = animate({
            window: window,
            duration: this.moveDuration,
            curve: QEasingCurve.OutExpo,
            animations: animations,
        });
    }

    onWindowMaximizedStateAboutToChange(window, horizontal, vertical) {
        if (window && window.hilbertAnimData) {
            window.hilbertAnimData.maximizedStateAboutToChange = true;
        }
    }

    onWindowStartUserMovedResized(window) {
        this.userResizing = true;
    }

    onWindowFinishUserMovedResized(window) {
        this.userResizing = false;
    }
}

new HilbertAnimationsEffect();
