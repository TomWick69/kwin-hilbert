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

import { Logger } from "./core/Logger.js";
import { ConfigManager } from "./config/ConfigManager.js";
import { WindowRuleEngine } from "./config/WindowRuleEngine.js";
import { LayoutManager } from "./core/LayoutManager.js";
import { DBusBridge } from "../bridge/DBusBridge.js";
import { WorkspaceUtils } from "./utils/WorkspaceUtils.js";
import { GeometryUtils } from "./utils/GeometryUtils.js";
import { WindowRegistry } from "./core/WindowRegistry.js";
import { DirectionalEngine } from "./core/DirectionalEngine.js";
import { applyEngineInput } from "./core/EngineInput.js";
import { applyEngineWindowEvents } from "./core/EngineWindowEvents.js";
import { applyEngineRenderer } from "./core/EngineRenderer.js";
import { applyEngineDispatcher } from "./core/EngineDispatcher.js";

// Module-scoped QML hooks (Qt6 V4 does not expose globalThis in JS modules)
var _hilbertSetTimeoutFn = null;
var _hilbertClearTimeoutFn = null;
var _hilbertUnregisterShortcutFn = null;
var _hilbertReadConfigFileFn = null;
var _hilbertShowMessageFn = null;
var _hilbertQmlHandlesConfigChanged = false;
var _hilbertActiveEngine = null;

const RELOAD_NOTICE_MS = 1500; // hilbert-osd passes on changes to rules.json within a second
const RECENT_CHANGE_MS = 60000;

/** Every action with a shortcut of its own. The default keys are in ConfigManager. */
const BUILTIN_SHORTCUTS = {
    toggle_floating: "Toggle Float",
    toggle_maximize: "Toggle Maximize",
    toggle_desktop_isolation: "Toggle Desktop Isolation (Per-Desktop Layouts)",
    cycle_layout: "Cycle Layout on Current Monitor",
    promote_master: "Promote Active Window to Master / Largest Tile",
    focus_left: "Focus Left",
    focus_right: "Focus Right",
    focus_up: "Focus Up",
    focus_down: "Focus Down",
    consume_left: "Consume/Expel Window Left",
    consume_right: "Consume/Expel Window Right",
    consume_into_column: "Consume Window Into Column",
    scroll_left: "Scroll Columns Left (Niri)",
    scroll_right: "Scroll Columns Right (Niri)",
    move_left: "Move Focused Window Left",
    move_right: "Move Focused Window Right",
    move_up: "Move Focused Window Up",
    move_down: "Move Focused Window Down",
    togglesplit: "Toggle Dwindle Split Direction",
    pseudotile: "Toggle Pseudo-Tiling Mode",
    increase_width: "Increase Window Width",
    decrease_width: "Decrease Window Width",
    increase_height: "Increase Window Height",
    decrease_height: "Decrease Window Height",
    reload_config: "Hot-Reload Configuration",
    toggle_pause: "Pause Tiling Engine"
};

export function HilbertEngine() {
    this._destroyed = false;
    this._isInitializing = false;
    this.isPaused = false;
    this._isRetiling = false;
    this._suppressActivateRetile = false;
    this._retileAfterUnlock = false;
    this._screensSettling = false;
    this._screenSignature = "";
    this._builtinsRegistered = false;
    this._lastConfigReloadMs = 0;

    this.initTimer = null;
    this._retileTimer = null;
    this._screenTimer = null;
    this._reloadNoticeTimer = null;

    this.windowOrderMap = new Map(); // surfaceId -> windows laid out there, in order
    this._retilingSurfaces = new Set();
    this._lastCloseMs = 0;
    this._pendingNiriDriftWindows = [];
    this._hiddenSpawnWindows = new Map(); // window -> its own opacity
    this._registeredCustomShortcutIds = new Set();
    this._workspaceConns = [];
    this._windowConns = new Map(); // window -> [{ signal, fn }]
    this._windowTimers = new Map(); // window -> Map<timer name, handle>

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
};

HilbertEngine.prototype.destroy = function() {
    if (this._destroyed) return;
    this._destroyed = true;
    this.isPaused = true;
    print("[Hilbert] Shutting down engine instance and disconnecting all KWin signals...");

    const disconnectAll = (conns) => {
        for (let i = 0; i < conns.length; i++) {
            try { conns[i].signal.disconnect(conns[i].fn); } catch (e) {}
        }
    };
    disconnectAll(this._workspaceConns);
    this._workspaceConns = [];
    this._windowConns.forEach(disconnectAll);
    this._windowConns.clear();

    this._hiddenSpawnWindows.forEach((opacity, window) => {
        try { window.opacity = opacity; } catch (e) {}
    });
    this._hiddenSpawnWindows.clear();

    this._windowTimers.forEach((timers) => timers.forEach((handle) => this.kwinClearTimeout(handle)));
    this._windowTimers.clear();
    this.kwinClearTimeout(this.initTimer);
    this.kwinClearTimeout(this._retileTimer);
    this.kwinClearTimeout(this._screenTimer);
    this.kwinClearTimeout(this._reloadNoticeTimer);
};

HilbertEngine.prototype._init = function() {
    print("[Hilbert] Starting Wayland-First Tiling Manager for Plasma 6...");
    Logger.info("Main", "Starting Wayland-First Tiling Manager for Plasma 6...");

    this.debugSteps = [];
    this.configManager = new ConfigManager(_hilbertReadConfigFileFn);
    this.debugSteps.push("ConfigManager");

    this.ruleEngine = new WindowRuleEngine(this.configManager);
    this.registry = new WindowRegistry(this);
    this.layoutManager = new LayoutManager(this);
    this.dbusBridge = new DBusBridge(this);
    this.directionalEngine = new DirectionalEngine(this);
    this.debugSteps.push("Engines");

    this.animationDuration = this.configManager.getGeneralSettings().animationDuration;
    this._screenSignature = WorkspaceUtils.getScreenSignature();

    this.connectSignals();
    this.debugSteps.push("Signals");

    this.registerShortcuts();
    this.debugSteps.push("Shortcuts");

    const existing = WorkspaceUtils.getWorkspaceWindows();
    this.debugSteps.push("WindowsExtracted(" + existing.length + ")");
    Logger.info("Main", `Found ${existing.length} open windows`);
    this._isInitializing = true;
    try {
        for (let i = 0; i < existing.length; i++) {
            this.handleWindowAdded(existing[i]);
        }
    } finally {
        this._isInitializing = false;
    }

    const initDelay = workspace.screens && workspace.screens.length > 0 ? 16 : 200;
    this.initTimer = this.kwinSetTimeout(() => {
        this.initTimer = null;
        this.forceRetileImmediate();
        this.debugSteps.push("Retiled");
        print("[Hilbert] Successfully initialized. SUMMARY: " + this.debugSteps.join(" -> "));
    }, initDelay);
};

HilbertEngine.prototype.kwinSetTimeout = function(func, delayMs) {
    const self = this;
    let finished = false; // A fired timer goes back to a pool, so cancelling it late could stop someone else's
    const wrapped = () => {
        if (finished) return;
        finished = true;
        if (!self._destroyed) func();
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
                        if (finished) return;
                        finished = true;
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
                    if (finished) return;
                    finished = true;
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
                    if (finished) return;
                    finished = true;
                    try { timer.stop(); timer.deleteLater(); } catch (e) {}
                }
            };
        } catch (e) {}
    }
    try { wrapped(); } catch (e) {}
    return null;
};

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
};

/**
 * Runs a function once after a delay. A window has one timer per name, so setting it again restarts it,
 * and all of them end when the window closes.
 */
HilbertEngine.prototype._setWindowTimer = function(window, name, delayMs, fn) {
    this._cancelWindowTimer(window, name);
    let timers = this._windowTimers.get(window);
    if (!timers) {
        timers = new Map();
        this._windowTimers.set(window, timers);
    }
    timers.set(name, this.kwinSetTimeout(() => {
        timers.delete(name);
        fn();
    }, delayMs));
};

HilbertEngine.prototype._hasWindowTimer = function(window, name) {
    const timers = this._windowTimers.get(window);
    return !!timers && timers.has(name);
};

HilbertEngine.prototype._cancelWindowTimer = function(window, name) {
    if (!this._hasWindowTimer(window, name)) return;
    const timers = this._windowTimers.get(window);
    this.kwinClearTimeout(timers.get(name));
    timers.delete(name);
};

HilbertEngine.prototype._clearWindowTimers = function(window) {
    const timers = this._windowTimers.get(window);
    if (!timers) return;
    timers.forEach((handle) => this.kwinClearTimeout(handle));
    this._windowTimers.delete(window);
};

HilbertEngine.prototype.connectSignals = function() {
    this._connectWorkspaceSignal(workspace.windowActivated, (window) => {
        if (this._destroyed || !this.registry.getEntry(window)) return;
        this.registry.noteActivated(window);
        if (!this._canManage(window) || this._suppressActivateRetile || this.registry.getState(window) !== "tiled") return;
        // Focus scrolls the Niri strip. The other layouts do not depend on it.
        const surfaceId = WorkspaceUtils.getCurrentSurfaceId(WorkspaceUtils.getWindowOutput(window));
        if (this.layoutManager.getActiveLayoutId(surfaceId) === "niri-scrollable" && !WorkspaceUtils.isMaximized(window)) {
            this._retileWindowDesktops(window);
        }
    });
    this._connectWorkspaceSignal(workspace.windowAdded, (window) => this.handleWindowAdded(window));
    this._connectWorkspaceSignal(workspace.windowRemoved, (window) => this.handleWindowRemoved(window));

    this._connectWorkspaceSignal(workspace.screensChanged, () => {
        print("[Hilbert] Screen topology changed. Recomputing layouts...");
        this._settleScreens();
    });
    this._connectWorkspaceSignal(workspace.currentDesktopChanged, () => this.forceRetileImmediate());
    this._connectWorkspaceSignal(workspace.currentActivityChanged, () => this.forceRetileImmediate());

    // Connect Options.configChanged for standalone/non-QML execution (main.qml handles it when loaded declaratively)
    if (!_hilbertQmlHandlesConfigChanged) {
        try {
            const optObj = (typeof Options !== "undefined" && Options) ? Options : ((typeof options !== "undefined" && options) ? options : null);
            if (optObj && optObj.configChanged) {
                this._connectWorkspaceSignal(optObj.configChanged, () => {
                    if (!this._destroyed) this.reloadConfiguration(false);
                });
            }
        } catch (e) {}
    }
};

HilbertEngine.prototype.registerShortcuts = function() {
    const add = (id, name, keys, action, arg) => {
        try {
            registerShortcut(id, "Hilbert: " + name, keys, () => this.dbusBridge.triggerAction(action, arg));
        } catch (e) {
            print(`[Hilbert] Failed to register shortcut '${name}': ${e}`);
        }
    };

    if (!this._builtinsRegistered) {
        this._builtinsRegistered = true;
        const keys = this.configManager.config.shortcuts;
        Object.keys(BUILTIN_SHORTCUTS).forEach((action) => {
            add("hilbert_" + action, BUILTIN_SHORTCUTS[action], String(keys[action] || ""), action);
        });
    }

    // Custom shortcuts can change with every hot-reload
    const bindings = this.configManager.config.customBindings;
    const ids = new Set();
    for (let i = 0; i < bindings.length; i++) {
        ids.add(bindings[i].id);
        add(bindings[i].id, bindings[i].name, "", bindings[i].action, bindings[i].arg);
    }
    this._registeredCustomShortcutIds.forEach((id) => {
        if (!ids.has(id) && _hilbertUnregisterShortcutFn) _hilbertUnregisterShortcutFn(id);
    });
    this._registeredCustomShortcutIds = ids;
};

HilbertEngine.prototype.cycleLayout = function() {
    const output = workspace.activeScreen;
    if (output && this._canRetile() && this.layoutManager.cycleNextLayout(output)) this.retileScreen(output);
};

HilbertEngine.prototype.setLayout = function(layoutId) {
    const output = workspace.activeScreen;
    if (output && this._canRetile() && this.layoutManager.setActiveLayoutId(layoutId, output)) this.retileScreen(output);
};

HilbertEngine.prototype.toggleDesktopIsolation = function() {
    if (!this._canRetile()) return;
    const screens = workspace.screens;
    const oldIds = [];
    for (let i = 0; i < screens.length; i++) oldIds.push(WorkspaceUtils.getCurrentSurfaceId(screens[i]));

    WorkspaceUtils.perDesktopIsolation = !WorkspaceUtils.perDesktopIsolation;
    const newIds = new Map();
    for (let i = 0; i < screens.length; i++) newIds.set(oldIds[i], WorkspaceUtils.getCurrentSurfaceId(screens[i]));

    this.layoutManager.migrateSurfaces(newIds);
    this.windowOrderMap.clear();
    this.forceRetileImmediate();
};

HilbertEngine.prototype.togglePause = function() {
    this.isPaused = !this.isPaused;
    print(`[Hilbert] Tiling ${this.isPaused ? "paused" : "resumed"}`);
    if (this.isPaused) {
        this.kwinClearTimeout(this._screenTimer);
        this._screenTimer = null;
        this._screensSettling = false;
        return;
    }
    // Windows and monitors may have changed in the meantime
    this._screenSignature = WorkspaceUtils.getScreenSignature();
    this.registry.windows.forEach((entry, window) => {
        if (window.output) entry.homeOutput = window.output.name;
    });
    this._resyncWindows();
    this.forceRetileImmediate();
};

/** @param {boolean} [explicit] False if KWin only reported that some setting changed */
HilbertEngine.prototype.reloadConfiguration = function(explicit = true) {
    const changed = this.configManager.reloadFromKWin();
    // KWin also reports changes to settings that are not ours, and often reports one change twice
    const now = Date.now();
    if (!changed && (!explicit || now - this._lastConfigReloadMs < 80)) return;
    this._lastConfigReloadMs = now;

    print("[Hilbert] Executing supercharged hot-reload of all configurations and window rules...");
    if (explicit && !changed && !this.configManager.readsRulesFile) this._explainMissingChanges();
    this.animationDuration = this.configManager.getGeneralSettings().animationDuration;
    this.registerShortcuts();
    if (!this.isPaused) {
        this._resyncWindows();
        this.retileAll();
    }
    Logger.info("Config", "Supercharged hot-reload completed successfully.");
};

/**
 * KWin does not let scripts read rules.json, so its changes arrive through hilbert-osd or the tray. If a reload
 * finds nothing new and nothing arrived shortly before or after it either, tell the user why.
 */
HilbertEngine.prototype._explainMissingChanges = function() {
    this.kwinClearTimeout(this._reloadNoticeTimer);
    this._reloadNoticeTimer = this.kwinSetTimeout(() => {
        this._reloadNoticeTimer = null;
        if (!_hilbertShowMessageFn || Date.now() - this.configManager.lastChangeMs < RECENT_CHANGE_MS) return;
        _hilbertShowMessageFn("Hilbert: nothing new to load. If you just changed rules.json, check that hilbert-osd is running.");
    }, RELOAD_NOTICE_MS);
};

applyEngineInput(HilbertEngine);
applyEngineWindowEvents(HilbertEngine);
applyEngineRenderer(HilbertEngine);
applyEngineDispatcher(HilbertEngine);

export function startHilbert(api) {
    api = api || {};
    print("[Hilbert] Starting engine via startHilbert...");

    var ws = api.workspace || (typeof Workspace !== "undefined" ? Workspace : (typeof workspace !== "undefined" ? workspace : null));
    var opt = api.options || (typeof Options !== "undefined" ? Options : (typeof options !== "undefined" ? options : null));
    var kw = api.kwin || (typeof KWin !== "undefined" ? KWin : null);

    if (ws) {
        if (typeof workspace !== "undefined") workspace = ws;
        if (typeof Workspace !== "undefined") Workspace = ws;
        if (typeof globalThis !== "undefined") {
            globalThis.workspace = ws;
            globalThis.Workspace = ws;
        }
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
    if (opt) {
        if (typeof options !== "undefined") options = opt;
        if (typeof Options !== "undefined") Options = opt;
        if (typeof globalThis !== "undefined") {
            globalThis.options = opt;
            globalThis.Options = opt;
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
    _hilbertUnregisterShortcutFn = typeof api.unregisterShortcut === "function" ? api.unregisterShortcut : null;
    _hilbertReadConfigFileFn = typeof api.readConfigFile === "function" ? api.readConfigFile : null;
    _hilbertShowMessageFn = typeof api.showMessage === "function" ? api.showMessage : null;
    _hilbertQmlHandlesConfigChanged = !!api.qmlHandlesConfigChanged;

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
