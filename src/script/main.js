// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Wayland-First Tiling Manager for KWin Plasma 6
 * ============================================================================
 * Main Entry Point (`main.js`)
 * Orchestrates Configuration, Window Rules, D-Bus IPC, and Layout Engines.
 */

import { ConfigManager } from "./config/ConfigManager.js";
import { WindowRuleEngine } from "./config/WindowRuleEngine.js";
import { LayoutManager } from "./core/LayoutManager.js";
import { DBusBridge } from "../../bridge/DBusBridge.js";
import { WorkspaceUtils } from "./utils/WorkspaceUtils.js";
import { TileNodeUtils } from "./utils/TileNodeUtils.js";
import { GeometryUtils } from "./utils/GeometryUtils.js";
import { WindowRegistry } from "./core/WindowRegistry.js";
import { DirectionalEngine } from "./core/DirectionalEngine.js";
import { applyEngineInput } from "./core/EngineInput.js";
import { applyEngineWindowEvents } from "./core/EngineWindowEvents.js";
import { applyEngineRenderer } from "./core/EngineRenderer.js";
import { applyEngineDispatcher } from "./core/EngineDispatcher.js";

// Module-scoped QML timer hooks (Qt6 V4 does not expose globalThis in JS modules)
var _hilbertSetTimeoutFn = null;
var _hilbertClearTimeoutFn = null;
var _hilbertActiveEngine = null;

export function HilbertEngine() {


    this.closingWindows = new Set();
    this._hiddenSpawnWindows = new Map();
    this.initTimer = null;
    this._destroyed = false;
    this._isInitializing = false;
    this._lastConfigReloadMs = 0;
    this._workspaceConns = [];
    this._windowConns = new Map();
    this._windowTimers = new Map();

    try {
        this._init();
    } catch (e) {
        print("[Hilbert] FATAL ERROR IN _INIT: " + e);
    }
}

HilbertEngine.prototype._connectWorkspaceSignal = function(signalObj, fn) {
    if (!signalObj || typeof signalObj.connect !== "function") return;
    try {
        signalObj.connect(fn);
        this._workspaceConns.push({ signal: signalObj, fn: fn });
    } catch (e) {}
}

HilbertEngine.prototype.destroy = function() {
    if (this._destroyed) return;
    this._destroyed = true;
    this.isPaused = true;
    print("[Hilbert] Shutting down engine instance and disconnecting all KWin signals...");

    if (this._workspaceConns) {
        for (let i = 0; i < this._workspaceConns.length; i++) {
            const c = this._workspaceConns[i];
            try { c.signal.disconnect(c.fn); } catch (e) {}
        }
        this._workspaceConns = [];
    }

    if (this._hiddenSpawnWindows) {
        for (const [win, restoreOpacity] of this._hiddenSpawnWindows.entries()) {
            try {
                if (win && typeof win.opacity === "number" && win.opacity < 0.01) {
                    win.opacity = restoreOpacity > 0.05 ? restoreOpacity : 1.0;
                }
            } catch (e) {}
        }
        this._hiddenSpawnWindows.clear();
    }

    if (this._windowTimers) {
        for (const timers of this._windowTimers.values()) {
            for (const t of timers) {
                this.kwinClearTimeout(t);
            }
        }
        this._windowTimers.clear();
    }

    if (this.initTimer) {
        this.kwinClearTimeout(this.initTimer);
        this.initTimer = null;
    }

    if (this._retileDebounceTimer) {
        this.kwinClearTimeout(this._retileDebounceTimer);
        this._retileDebounceTimer = null;
        this._retileDebounce = false;
    }

    if (this._windowConns) {
        for (const [win, conns] of this._windowConns.entries()) {
            for (let i = 0; i < conns.length; i++) {
                try { conns[i].signal.disconnect(conns[i].fn); } catch (e) {}
            }
            try { if (win) delete win._hilbertConnected; } catch (e) {}
        }
        this._windowConns.clear();
    }
}
HilbertEngine.prototype._init = function() {
        print("[Hilbert] Starting Wayland-First Tiling Manager for Plasma 6...");
        if (typeof Logger !== "undefined") Logger.info("Main", "Starting Wayland-First Tiling Manager for Plasma 6...");

        this.debugSteps = [];
        // 1. Initialize Subsystems
        this.configManager = new ConfigManager();
        this.debugSteps.push("ConfigManager");

        this.ruleEngine = new WindowRuleEngine(this.configManager);
        this.registry = new WindowRegistry(this);
        this.layoutManager = new LayoutManager(this);
        this.dbusBridge = new DBusBridge(this);
        this.directionalEngine = new DirectionalEngine(this);
        this.debugSteps.push("Engines");

        // Track tiled normal windows per monitor output name
        this.windowsByOutput = new Map();
        this.windowOrderMap = new Map(); // key -> KWin.Window[]
        this.closingWindows = new Set();
        this.animationDuration = this.configManager.getGeneralSettings().animationDuration || 0;
        this.isPaused = false; // System animation duration wait (ms)

        // 2. Connect KWin Workspace Signals
        this.connectSignals();
        this.debugSteps.push("Signals");

        // 3. Register Global Keyboard Shortcuts
        this.registerShortcuts();
        this.debugSteps.push("Shortcuts");

        // 4. Initial Screen Setup & discover existing open windows
        const existing = WorkspaceUtils.getWorkspaceWindows();
        this.debugSteps.push("WindowsExtracted(" + existing.length + ")");
        if (typeof Logger !== "undefined") Logger.info("Main", "[Hilbert API Check] Extracted " + existing.length + " existing windows from workspace.");
        this._isInitializing = true;
        try {
            for (let i = 0; i < existing.length; i++) {
                this.handleWindowAdded(existing[i]);
            }
        } finally {
            this._isInitializing = false;
        }
        
        // Fast startup retile: if KWin already populated workspace.screens, retile on the next frame (16ms)
        // instead of stalling 350ms; only use a 200ms fallback when screens are still initializing at boot.
        const hasScreens = (typeof workspace !== "undefined" && workspace && workspace.screens && workspace.screens.length > 0);
        const initDelay = hasScreens ? 16 : 200;
        this.initTimer = this.kwinSetTimeout(() => {
            this.initTimer = null;
            this.forceRetileImmediate();
            this.debugSteps.push("Retiled");
            print("[Hilbert] Successfully initialized. SUMMARY: " + this.debugSteps.join(" -> "));
        }, initDelay);
    }

HilbertEngine.prototype.kwinSetTimeout = function(func, delayMs) {
        const self = this;
        let cancelled = false;
        const wrapped = () => {
            if (cancelled || self._destroyed) return;
            func();
        };
        const setFn = _hilbertSetTimeoutFn || (typeof globalThis !== "undefined" && typeof globalThis._hilbertSetTimeout === "function" ? globalThis._hilbertSetTimeout : null);
        if (setFn) {
            try {
                const t = setFn(wrapped, delayMs);
                if (t) {
                    return {
                        _type: "qml",
                        _raw: t,
                        cancel: () => {
                            cancelled = true;
                            if (_hilbertClearTimeoutFn) {
                                try { _hilbertClearTimeoutFn(t); } catch (e) {}
                            } else if (typeof t.cancel === "function") {
                                try { t.cancel(); } catch (e) {}
                            } else if (typeof t.stop === "function") {
                                try { t.stop(); } catch (e) {}
                            }
                        }
                    };
                }
            } catch (e) {}
        }
        if (typeof setTimeout === "function") {
            try {
                const id = setTimeout(wrapped, delayMs);
                return {
                    _type: "js",
                    _raw: id,
                    cancel: () => {
                        cancelled = true;
                        if (typeof clearTimeout === "function") {
                            try { clearTimeout(id); } catch (e) {}
                        }
                    }
                };
            } catch (e) {}
        }
        if (typeof QTimer === "function") {
            try {
                const timer = new QTimer();
                timer.interval = Math.max(1, Math.round(delayMs || 1));
                timer.singleShot = true;
                timer.timeout.connect(() => {
                    try { wrapped(); } catch (e) {}
                    try { timer.deleteLater(); } catch (e) {}
                });
                timer.start();
                return {
                    _type: "qtimer",
                    _raw: timer,
                    cancel: () => {
                        cancelled = true;
                        try { timer.stop(); timer.deleteLater(); } catch (e) {}
                    }
                };
            } catch (e) {}
        }
        try { wrapped(); } catch (e) {}
        return null;
    }

HilbertEngine.prototype.kwinClearTimeout = function(handle) {
        if (!handle) return;
        try {
            if (typeof handle.cancel === "function") {
                handle.cancel();
            } else if (_hilbertClearTimeoutFn) {
                _hilbertClearTimeoutFn(handle);
            } else if (typeof handle.stop === "function") {
                handle.stop();
            }
        } catch (e) {}
    }

HilbertEngine.prototype._trackWindowTimer = function(window, handle) {
        if (!window || !handle || !this._windowTimers) return handle;
        let set = this._windowTimers.get(window);
        if (!set) {
            set = new Set();
            this._windowTimers.set(window, set);
        }
        set.add(handle);
        return handle;
    }

HilbertEngine.prototype._untrackWindowTimer = function(window, handle) {
        if (!window || !handle || !this._windowTimers) return;
        const set = this._windowTimers.get(window);
        if (set) {
            set.delete(handle);
            if (set.size === 0) this._windowTimers.delete(window);
        }
    }

HilbertEngine.prototype._clearWindowTimers = function(window) {
        if (!window || !this._windowTimers) return;
        const set = this._windowTimers.get(window);
        if (!set) return;
        for (const h of set) {
            this.kwinClearTimeout(h);
        }
        this._windowTimers.delete(window);
    }

    HilbertEngine.prototype.connectSignals = function() {
        const self = this;
        // Handle window activation for auto-scrolling layouts
        this._connectWorkspaceSignal(workspace.windowActivated, (window) => {
            if (self._destroyed) return;
            if (window && window.output && window.normalWindow && !self.closingWindows.has(window)) {
                if (self.registry) {
                    if (self.registry.lastActiveWindow !== window) {
                        self.registry.previousActiveWindow = self.registry.lastActiveWindow;
                    }
                    self.registry.lastActiveWindow = window;
                }
                
                if (typeof WorkspaceUtils !== "undefined") {
                    const surfaceId = WorkspaceUtils.computeSurfaceId(window.output, workspace.currentDesktop);
                    const layoutId = self.layoutManager.getActiveLayoutId(surfaceId);
                    const entry = self.registry.getEntry(window);
                    const isMaximized = (typeof window.maximizeMode === "number" && window.maximizeMode !== 0);
                    if (layoutId === "niri-scrollable" && !window._hilbertSpawnDelayActive && !isMaximized && entry && entry.state === "tiled") {
                        self._retileWindowDesktops(window);
                    }
                }
            }
        });

        // Intercept new windows added to the workspace
        this._connectWorkspaceSignal(workspace.windowAdded, (window) => {
            if (self._destroyed) return;
            self.handleWindowAdded(window);
        });

        // Handle window removal (closed or moved away)
        this._connectWorkspaceSignal(workspace.windowRemoved, (window) => {
            if (self._destroyed) return;
            self.handleWindowRemoved(window);
        });

        // Handle screen topology changes (hotplug, resolution change)
        this._connectWorkspaceSignal(workspace.screensChanged, () => {
            if (self._destroyed) return;
            print("[Hilbert] Screen topology changed. Recomputing layouts...");
            self.retileAllScreens();
        });

        // Handle virtual desktop switching immediately (0ms) so newly focused desktop tiles without delay
        if (typeof workspace.currentDesktopChanged !== "undefined") {
            this._connectWorkspaceSignal(workspace.currentDesktopChanged, () => {
                if (self._destroyed || self.isPaused) return;
                self.forceRetileImmediate();
            });
        }

        // Handle system settings options changes with differential window check
        try {
            if (typeof options !== "undefined" && options.configChanged) {
                this._connectWorkspaceSignal(options.configChanged, () => {
                    if (self._destroyed) return;
                    console.log("[Hilbert] Options changed in System Settings. Triggering normal hot-reload...");
                    self.reloadConfiguration(true);
                });
            }
        } catch (e) {}
    }

HilbertEngine.prototype.registerShortcuts = function() {
        const shortcuts = this.configManager.config.shortcuts || {};
        const self = this;

        registerShortcut(
            "hilbert_toggle_floating",
            "Hilbert: Toggle Float",
            shortcuts["toggle_floating"] || "Meta+Shift+F",
            function() { self.dbusBridge.triggerAction("toggle_floating"); }
        );

        registerShortcut(
            "hilbert_toggle_maximize",
            "Hilbert: Toggle Maximize",
            shortcuts["toggle_maximize"] || "Meta+F",
            function() { self.dbusBridge.triggerAction("toggle_maximize"); }
        );

        registerShortcut(
            "hilbert_toggle_desktop_isolation",
            "Hilbert: Toggle Desktop Isolation (Per-Desktop Layouts)",
            shortcuts["toggle_desktop_isolation"] || "Meta+Shift+Space",
            function() { self.dbusBridge.triggerAction("toggle_desktop_isolation"); }
        );

        registerShortcut(
            "hilbert_cycle_layout",
            "Hilbert: Cycle Layout on Current Monitor",
            shortcuts["cycle_layout"] || "Meta+Space",
            function() { self.dbusBridge.triggerAction("cycle_layout"); }
        );

        registerShortcut(
            "hilbert_promote_master",
            "Hilbert: Promote Active Window to Master Position",
            shortcuts["promote_master"] || "Meta+Return",
            function() { self.dbusBridge.triggerAction("promote_master"); }
        );

        // Directional Focus Shortcuts
        registerShortcut("hilbert_focus_left", "Hilbert: Focus Left", shortcuts["focus_left"] || "Meta+H", function() { self.dbusBridge.triggerAction("focus_left"); });
        registerShortcut("hilbert_focus_right", "Hilbert: Focus Right", shortcuts["focus_right"] || "Meta+R", function() { self.dbusBridge.triggerAction("focus_right"); });
        registerShortcut("hilbert_focus_up", "Hilbert: Focus Up", shortcuts["focus_up"] || "Meta+K", function() { self.dbusBridge.triggerAction("focus_up"); });
        registerShortcut("hilbert_focus_down", "Hilbert: Focus Down", shortcuts["focus_down"] || "Meta+J", function() { self.dbusBridge.triggerAction("focus_down"); });

        // Niri Consume/Expel & Viewport Scroll Shortcuts
        registerShortcut("hilbert_consume_left", "Hilbert: Consume/Expel Window Left", shortcuts["consume_left"] || "Meta+[", function() { self.dbusBridge.triggerAction("consume_left"); });
        registerShortcut("hilbert_consume_right", "Hilbert: Consume/Expel Window Right", shortcuts["consume_right"] || "Meta+]", function() { self.dbusBridge.triggerAction("consume_right"); });
        registerShortcut("hilbert_consume_into_column", "Hilbert: Consume Window Into Column", shortcuts["consume_into_column"] || "Meta+,", function() { self.dbusBridge.triggerAction("consume_into_column"); });
        registerShortcut("hilbert_scroll_left", "Hilbert: Scroll Columns Left (Niri)", shortcuts["scroll_left"] || "Meta+;", function() { self.dbusBridge.triggerAction("scroll_left"); });
        registerShortcut("hilbert_scroll_right", "Hilbert: Scroll Columns Right (Niri)", shortcuts["scroll_right"] || "Meta+'", function() { self.dbusBridge.triggerAction("scroll_right"); });

        // Directional Move Shortcuts
        registerShortcut("hilbert_move_left", "Hilbert: Move Focused Window Left", shortcuts["move_left"] || "Meta+Shift+H", function() { self.dbusBridge.triggerAction("move_left"); });
        registerShortcut("hilbert_move_right", "Hilbert: Move Focused Window Right", shortcuts["move_right"] || "Meta+Shift+R", function() { self.dbusBridge.triggerAction("move_right"); });
        registerShortcut("hilbert_move_up", "Hilbert: Move Focused Window Up", shortcuts["move_up"] || "Meta+Shift+K", function() { self.dbusBridge.triggerAction("move_up"); });
        registerShortcut("hilbert_move_down", "Hilbert: Move Focused Window Down", shortcuts["move_down"] || "Meta+Shift+J", function() { self.dbusBridge.triggerAction("move_down"); });

        // Dwindle Features Shortcuts
        registerShortcut("hilbert_togglesplit", "Hilbert: Toggle Dwindle Split Direction", shortcuts["togglesplit"] || "Meta+Y", function() { self.dbusBridge.triggerAction("togglesplit"); });
        registerShortcut("hilbert_pseudotile", "Hilbert: Toggle Pseudo-Tiling Mode", shortcuts["pseudotile"] || "Meta+P", function() { self.dbusBridge.triggerAction("pseudotile"); });

        // Window Resize Shortcuts
        registerShortcut("hilbert_increase_width", "Hilbert: Increase Window Width", shortcuts["increase_width"] || "Meta+Ctrl+R", function() { self.dbusBridge.triggerAction("increase_width"); });
        registerShortcut("hilbert_decrease_width", "Hilbert: Decrease Window Width", shortcuts["decrease_width"] || "Meta+Ctrl+H", function() { self.dbusBridge.triggerAction("decrease_width"); });
        registerShortcut("hilbert_increase_height", "Hilbert: Increase Window Height", shortcuts["increase_height"] || "Meta+Ctrl+K", function() { self.dbusBridge.triggerAction("increase_height"); });
        registerShortcut("hilbert_decrease_height", "Hilbert: Decrease Window Height", shortcuts["decrease_height"] || "Meta+Ctrl+J", function() { self.dbusBridge.triggerAction("decrease_height"); });
        registerShortcut("hilbert_reload_config", "Hilbert: Hot-Reload Configuration", shortcuts["reload_config"] || "Meta+Ctrl+Shift+R", function() { self.reloadConfiguration(); });
        registerShortcut("hilbert_toggle_pause", "Hilbert: Pause Tiling Engine", shortcuts["toggle_pause"] || "Meta+Shift+P", function() { self.dbusBridge.triggerAction("toggle_pause"); });

        const customBindings = this.configManager.config.customBindings || [];
        for (let i = 0; i < customBindings.length; i++) {
            const cb = customBindings[i];
            try {
                registerShortcut(
                    cb.id,
                    cb.name,
                    "",
                    function() {
                        self.dbusBridge.triggerAction(cb.action);
                    }
                );
            } catch (e) {
                console.log(`[Hilbert] Failed to register custom shortcut '${cb.name}': ${e}`);
            }
        }
    }

HilbertEngine.prototype.showNotification = function(text) {
        // Keybind notifications intentionally disabled
    }

HilbertEngine.prototype.cycleLayout = function() {
        if (this.isPaused) {
            return;
        }
        const screen = workspace.activeScreen || (workspace.screens && workspace.screens.length > 0 ? workspace.screens[0] : null);
        if (!screen || !workspace.currentDesktop) return;
        const surfaceId = WorkspaceUtils.computeSurfaceId(screen, workspace.currentDesktop);
        this.layoutManager.cycleNextLayout(surfaceId);
        this.retileSurface(screen, workspace.currentDesktop);
    }

HilbertEngine.prototype.reloadConfiguration = function(force = true) {
        const now = Date.now();
        // Coalesce burst configChanged signals (options.configChanged + workspace.configChanged + invokeShortcut)
        if (this._lastConfigReloadMs && (now - this._lastConfigReloadMs) < 120) {
            return;
        }
        this._lastConfigReloadMs = now;

        print("[Hilbert] Executing supercharged hot-reload of all configurations and window rules...");
        const res = this.configManager.reloadFromKWin(force);
        if (this.ruleEngine && typeof this.ruleEngine.invalidateCache === "function") {
            this.ruleEngine.invalidateCache();
        }
        this.registerShortcuts();
        const genSettings = this.configManager.getGeneralSettings();
        this.animationDuration = typeof genSettings.animationDuration === "number" ? genSettings.animationDuration : 0;

        // Reload layout specific external configs
        if (this.layoutManager && this.layoutManager.engines) {
            this.layoutManager.engines.forEach(engine => {
                if (engine && typeof engine._loadDwindleConfig === "function") {
                    engine._loadDwindleConfig();
                }
            });
        }

        // Re-evaluate every open window across all screens against updated rules and ignore lists
        const allWin = WorkspaceUtils.getWorkspaceWindows();
        const affectedOutputs = new Set();
        for (let i = 0; i < allWin.length; i++) {
            const w = allWin[i];
            if (!w || !w.normalWindow || w.specialWindow || w.lockScreen || w.splash || w.dock || w.fullScreen) continue;
            const action = this.ruleEngine.evaluateWindow(w);
            const currentState = this.registry.getState(w);
            const isCurrentlyTiled = (currentState === "tiled");

            if (action === "ignore" || action === "float") {
                if (isCurrentlyTiled) {
                    print(`[Hilbert] Hot-reload: untiling window '${w.caption || w.resourceClass}' (${action})`);
                    this.registry.setState(w, action === "float" ? "floating" : "ignored");
                    TileNodeUtils.untileWindow(w);
                    if (w.output) affectedOutputs.add(w.output);
                }
            } else if (action === "tile") {
                if (!isCurrentlyTiled && !w.minimized && !this.closingWindows.has(w)) {
                    print(`[Hilbert] Hot-reload: tiling window '${w.caption || w.resourceClass}'`);
                    this.registry.setState(w, "tiled");
                    if (w.output) affectedOutputs.add(w.output);
                }
            }
        }

        if (affectedOutputs.size > 0) {
            affectedOutputs.forEach(output => this.retileScreen(output));
        } else {
            this.retileAllScreens();
        }
        if (typeof Logger !== "undefined") {
            Logger.info("Config", "Supercharged hot-reload completed successfully.");
            Logger.dumpToFile();
            try {
                if (typeof KWin !== "undefined" && typeof KWin.writeConfig === "function") {
                    KWin.writeConfig("lastLogSummary", Logger.getLogsText(300));
                }
            } catch (e) {}
        }
    }

// Exported start function for QML declarative entrypoint (ui/main.qml)
applyEngineInput(HilbertEngine);
applyEngineWindowEvents(HilbertEngine);
applyEngineRenderer(HilbertEngine);
applyEngineDispatcher(HilbertEngine);

export function startHilbert(api) {
    api = api || {};
    print("[Hilbert] Starting engine via startHilbert...");

    var ws = api.workspace || (typeof Workspace !== "undefined" ? Workspace : (typeof workspace !== "undefined" ? workspace : null));
    var kw = api.kwin || (typeof KWin !== "undefined" ? KWin : null);

    if (ws) {
        if (typeof workspace !== "undefined") workspace = ws;
        if (typeof Workspace !== "undefined") Workspace = ws;
        if (typeof globalThis !== "undefined") {
            globalThis.workspace = ws;
            globalThis.Workspace = ws;
        }
        ws._hilbertPopup = api.popupDialog;
        ws._hilbertMakeQRect = function(x, y, w, h) {
            if (typeof Qt !== "undefined" && typeof Qt.rect === "function") return Qt.rect(x, y, w, h);
            return { x: x, y: y, width: w, height: h };
        };
        if (typeof WorkspaceUtils !== "undefined" && typeof WorkspaceUtils.resetCache === "function") {
            WorkspaceUtils.resetCache();
        }
        if (typeof GeometryUtils !== "undefined" && typeof GeometryUtils.resetCache === "function") {
            GeometryUtils.resetCache();
        }
    }
    if (kw) {
        if (typeof KWin !== "undefined") KWin = kw;
        if (typeof globalThis !== "undefined") globalThis.KWin = kw;
    }
    if (api.registerShortcut) {
        if (typeof registerShortcut !== "undefined") registerShortcut = api.registerShortcut;
        if (typeof globalThis !== "undefined") globalThis.registerShortcut = api.registerShortcut;
    }
    if (api.setTimeout) {
        _hilbertSetTimeoutFn = api.setTimeout;
        if (typeof globalThis !== "undefined") globalThis._hilbertSetTimeout = api.setTimeout;
    }
    if (api.clearTimeout) {
        _hilbertClearTimeoutFn = api.clearTimeout;
        if (typeof globalThis !== "undefined") globalThis._hilbertClearTimeout = api.clearTimeout;
    }
    if (api.registerScreenEdge) {
        if (typeof registerScreenEdge !== "undefined") registerScreenEdge = api.registerScreenEdge;
        if (typeof globalThis !== "undefined") globalThis.registerScreenEdge = api.registerScreenEdge;
    }
    if (typeof assert !== "undefined" && typeof assert !== "function") {
        const assertFn = function(cond, msg) { if (!cond) throw new Error(msg || "Assertion failed"); };
        assert = assertFn;
        if (typeof globalThis !== "undefined") globalThis.assert = assertFn;
    }

    // Cleanly shut down any previous Hilbert engine instance before starting a new one (prevents ghost signal listeners on live-reload)
    try {
        const prev = _hilbertActiveEngine || (ws && ws._hilbertEngine) || (typeof globalThis !== "undefined" && globalThis._hilbertEngine) || null;
        if (prev) {
            if (typeof prev.destroy === "function") {
                prev.destroy();
            } else {
                prev._destroyed = true;
                prev.isPaused = true;
            }
        }
    } catch (e) {}

    var instance = new HilbertEngine();
    _hilbertActiveEngine = instance;
    if (ws) ws._hilbertEngine = instance;
    if (typeof Workspace !== "undefined") Workspace._hilbertEngine = instance;
    if (typeof workspace !== "undefined") workspace._hilbertEngine = instance;
    if (typeof globalThis !== "undefined") globalThis._hilbertEngine = instance;
    return instance;
}
