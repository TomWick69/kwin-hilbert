// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Configuration Manager
 * ============================================================================
 * Manages KWin KConfig settings and external `~/.config/hilbert/rules.json`.
 * Controls global/tiered gaps, default layouts per monitor, and window rules.
 */

export const DEFAULT_IGNORE_CLASSES = "kscreenlocker,sddm,greeter,lockscreen,krunner,yakuake,spectacle,plasmashell,ksmserver,kded5,org.kde.kscreenlocker_greet,org.kde.plasmashell,kcalc,pavucontrol,org.kde.polkit-kde-authentication-agent-1,org.kde.kdialog,org.kde.hilbert.tray";
export const DEFAULT_IGNORE_TITLES = "Desktop — Plasma,Desktop,Screen Locker,Login Screen,Greeter,Open File,Save File,Preferences,Settings,Authentication";

export const DEFAULT_CONFIG = {
    version: "1.0",
    general: {
        defaultLayout: "dwindle",
        padding: 8,
        gapMode: 0,
        gaps: {
            globalPadding: 8,
            simpleOuterGap: 8,
            simpleInnerGap: 8,
            customOuterTop: 8,
            customOuterBottom: 8,
            customOuterLeft: 8,
            customOuterRight: 8,
            customInnerVert: 8,
            customInnerHoriz: 8
        },
        animationDuration: 0,
        morphingLaunchDelay: 0,
        resizeStep: 40,
        moveStep: 60,
        dragAction: 0,
        watchdogMaxRetries: 20,
        watchdogRetryDelayMs: 100,
        floatingCascadeOffset: 32,
        startFloatingDefault: false,
        cycleDwindle: true,
        cycleColumns: true,
        cycleMaster: true,
        cycleFloating: true,
        niriScrollingMode: 0,
        niriEdgeClamping: false,
        windowSpawnPlacement: 1,
        niriSizingMode: 0,
        niriWidthOne: 100,
        niriWidthTwo: 50,
        niriWidthThree: 40,
        revertTimeoutSeconds: 15
    },
    monitors: {},
    rulesConfig: {
        useRegexOverrides: true,
        ignoreClasses: DEFAULT_IGNORE_CLASSES,
        ignoreTitles: DEFAULT_IGNORE_TITLES
    },
    rules: [
        { match: { resourceClass: "krunner" }, action: "ignore" },
        { match: { resourceClass: "yakuake" }, action: "ignore" },
        { match: { resourceClass: "org.kde.spectacle" }, action: "float" },
        { match: { dialog: true }, action: "float" }
    ],
    shortcuts: {
        "toggle_floating": "Meta+Shift+F",
        "toggle_maximize": "Meta+F",
        "toggle_desktop_isolation": "Meta+Shift+Space",
        "cycle_layout": "Meta+Space",
        "promote_master": "Meta+Return",
        "focus_left": "Meta+H",
        "focus_right": "Meta+R",
        "focus_up": "Meta+K",
        "focus_down": "Meta+J",
        "move_left": "Meta+Shift+H",
        "move_right": "Meta+Shift+R",
        "move_up": "Meta+Shift+K",
        "move_down": "Meta+Shift+J",
        "togglesplit": "Meta+Y",
        "pseudotile": "Meta+P",
        "increase_width": "Meta+Ctrl+R",
        "decrease_width": "Meta+Ctrl+H",
        "increase_height": "Meta+Ctrl+K",
        "decrease_height": "Meta+Ctrl+J",
        "consume_left": "Meta+[",
        "consume_right": "Meta+]",
        "consume_into_column": "Meta+,",
        "scroll_left": "Meta+;",
        "scroll_right": "Meta+'",
        "reload_config": "Meta+Ctrl+Shift+R",
        "toggle_pause": "Meta+Shift+P"
    },
    customBindings: []
};

function _clampNonNegInt(val, fallback) {
    const n = Number(val);
    if (typeof n !== "number" || isNaN(n) || !isFinite(n)) return fallback;
    return Math.max(0, Math.round(n));
}

export class ConfigManager {
    constructor(readConfigFileFn = null) {
        this._readConfigFileFn = typeof readConfigFileFn === "function" ? readConfigFileFn : null;
        this.config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
        this.configVersion = 1;
        this._cachedGaps = null;
        this._lastConfigHash = "";
        this.onConfigChangedCallbacks = [];
        this.reloadFromKWin(true);
        this._rebuildGapsCache();
    }

    loadConfig(rawConfig) {
        try {
            const parsed = typeof rawConfig === "string" ? JSON.parse(rawConfig) : rawConfig;
            this.config = this.mergeConfig(DEFAULT_CONFIG, parsed);
            this._sanitizeGeneralConfig();
            this.configVersion++;
            this._rebuildGapsCache();
            this.notifyConfigChanged();
            return true;
        } catch (err) {
            print(`[Hilbert ConfigManager] Error loading JSON config: ${err}`);
            return false;
        }
    }

    mergeConfig(base, override) {
        const result = Object.assign({}, base);
        for (const key of Object.keys(override || {})) {
            if (override[key] && typeof override[key] === "object" && !Array.isArray(override[key])) {
                result[key] = this.mergeConfig(base[key] || {}, override[key]);
            } else {
                result[key] = override[key];
            }
        }
        return result;
    }

    _sanitizeGeneralConfig() {
        const gen = this.config.general;
        if (!gen) return;
        gen.padding = _clampNonNegInt(gen.padding, 8);
        if (gen.gaps) {
            const g = gen.gaps;
            g.globalPadding = _clampNonNegInt(g.globalPadding, 8);
            g.simpleOuterGap = _clampNonNegInt(g.simpleOuterGap, 8);
            g.simpleInnerGap = _clampNonNegInt(g.simpleInnerGap, 8);
            g.customOuterTop = _clampNonNegInt(g.customOuterTop, 8);
            g.customOuterBottom = _clampNonNegInt(g.customOuterBottom, 8);
            g.customOuterLeft = _clampNonNegInt(g.customOuterLeft, 8);
            g.customOuterRight = _clampNonNegInt(g.customOuterRight, 8);
            g.customInnerVert = _clampNonNegInt(g.customInnerVert, 8);
            g.customInnerHoriz = _clampNonNegInt(g.customInnerHoriz, 8);
        }
    }

    _rebuildGapsCache() {
        if (!this.config || !this.config.general || !this.config.general.gaps) {
            const pad = _clampNonNegInt(this.config && this.config.general ? this.config.general.padding : 8, 8);
            this._cachedGaps = { outerTop: pad, outerBottom: pad, outerLeft: pad, outerRight: pad, innerVert: pad, innerHoriz: pad };
            return;
        }
        const mode = this.config.general.gapMode || 0;
        const g = this.config.general.gaps;
        if (mode === 0) {
            const p = _clampNonNegInt(g.globalPadding, 8);
            this.config.general.padding = p;
            this._cachedGaps = { outerTop: p, outerBottom: p, outerLeft: p, outerRight: p, innerVert: p, innerHoriz: p };
        } else if (mode === 1) {
            const o = _clampNonNegInt(g.simpleOuterGap, 8);
            const i = _clampNonNegInt(g.simpleInnerGap, 8);
            this.config.general.padding = i;
            this._cachedGaps = { outerTop: o, outerBottom: o, outerLeft: o, outerRight: o, innerVert: i, innerHoriz: i };
        } else {
            const t = _clampNonNegInt(g.customOuterTop, 8);
            const b = _clampNonNegInt(g.customOuterBottom, 8);
            const l = _clampNonNegInt(g.customOuterLeft, 8);
            const r = _clampNonNegInt(g.customOuterRight, 8);
            const iv = _clampNonNegInt(g.customInnerVert, 8);
            const ih = _clampNonNegInt(g.customInnerHoriz, 8);
            this.config.general.padding = ih;
            this._cachedGaps = { outerTop: t, outerBottom: b, outerLeft: l, outerRight: r, innerVert: iv, innerHoriz: ih };
        }
    }

    getGapsForLayout(layoutId) {
        if (!this._cachedGaps) {
            this._rebuildGapsCache();
        }
        return this._cachedGaps;
    }

    getGeneralSettings() {
        return this.config.general || DEFAULT_CONFIG.general;
    }

    getRules() {
        return this.config.rules || [];
    }

    getLayoutForMonitor(outputName) {
        if (outputName && this.config.monitors && this.config.monitors[outputName]) {
            return this.config.monitors[outputName].layout || this.config.general.defaultLayout;
        }
        return this.config.general.defaultLayout;
    }

    _readExternalRulesJson(hasKWin) {
        let rawText = null;
        if (this._readConfigFileFn) {
            try {
                rawText = this._readConfigFileFn("hilbert/rules.json");
            } catch (e) {}
        }
        if (!rawText && hasKWin) {
            try {
                const synced = KWin.readConfig("externalRulesJson", "");
                if (synced && typeof synced === "string" && synced.trim().length > 0) {
                    rawText = synced;
                }
            } catch (e) {}
        }
        if (!rawText || typeof rawText !== "string") return null;
        try {
            const parsed = JSON.parse(rawText);
            return (parsed && typeof parsed === "object") ? parsed : null;
        } catch (e) {
            print("[Hilbert ConfigManager] Invalid rules.json: " + e);
            return null;
        }
    }

    reloadFromKWin(force = false) {
        const hasKWin = (typeof KWin !== "undefined" && KWin !== null && typeof KWin.readConfig === "function");
        const now = Date.now();
        if (!force && this._lastReload && (now - this._lastReload < 500)) {
            return { changed: false, rulesChanged: false, shortcutsChanged: false };
        }
        this._lastReload = now;

        const oldIgnoreClasses = this.config.rulesConfig ? this.config.rulesConfig.ignoreClasses : "";
        const oldIgnoreTitles = this.config.rulesConfig ? this.config.rulesConfig.ignoreTitles : "";
        const oldUseRegex = this.config.rulesConfig ? !!this.config.rulesConfig.useRegexOverrides : true;
        const oldRulesLen = this.config.rules ? this.config.rules.length : 0;

        try {
            const optObj = (typeof Options !== "undefined" && Options) ? Options : ((typeof options !== "undefined" && options) ? options : null);
            const getVal = (key, defVal) => {
                if (!force && optObj && typeof optObj[key] !== "undefined") {
                    return optObj[key];
                }
                if (hasKWin) {
                    const val = KWin.readConfig(key, defVal);
                    return (typeof val !== "undefined" && val !== null) ? val : defVal;
                }
                if (optObj && typeof optObj[key] !== "undefined") {
                    return optObj[key];
                }
                return defVal;
            };

            const readInt = (key, defVal, minVal, maxVal) => {
                const raw = getVal(key, defVal);
                if (raw === "" || raw === null || typeof raw === "undefined") return defVal;
                const n = parseInt(raw, 10);
                if (isNaN(n) || !isFinite(n)) return defVal;
                if (typeof minVal === "number" && n < minVal) return minVal;
                if (typeof maxVal === "number" && n > maxVal) return maxVal;
                return n;
            };

            const readBool = (key, defVal) => {
                const raw = getVal(key, defVal);
                if (typeof raw === "boolean") return raw;
                if (raw === "true" || raw === 1 || raw === "1") return true;
                if (raw === "false" || raw === 0 || raw === "0") return false;
                return defVal;
            };

            if (hasKWin || optObj) {
                const rawLayoutInt = readInt("defaultLayout", 0, 0, 3);
                let layoutStr = "dwindle";
                if (rawLayoutInt === 1) layoutStr = "niri-scrollable";
                else if (rawLayoutInt === 2) layoutStr = "master-stack";
                else if (rawLayoutInt === 3) layoutStr = "floating";

                const gen = this.config.general;
                gen.defaultLayout = layoutStr;
                gen.gapMode = readInt("gapMode", 0, 0, 2);
                gen.gaps = {
                    globalPadding: readInt("globalPadding", 8, 0, 500),
                    simpleOuterGap: readInt("simpleOuterGap", 8, 0, 500),
                    simpleInnerGap: readInt("simpleInnerGap", 8, 0, 500),
                    customOuterTop: readInt("customOuterTop", 8, 0, 500),
                    customOuterBottom: readInt("customOuterBottom", 8, 0, 500),
                    customOuterLeft: readInt("customOuterLeft", 8, 0, 500),
                    customOuterRight: readInt("customOuterRight", 8, 0, 500),
                    customInnerVert: readInt("customInnerVert", 8, 0, 500),
                    customInnerHoriz: readInt("customInnerHoriz", 8, 0, 500)
                };
                gen.padding = gen.gaps.globalPadding;

                gen.animationDuration = readInt("animationDuration", 0, 0, 5000);
                gen.morphingLaunchDelay = readInt("morphingLaunchDelay", 0, 0, 5000);
                gen.resizeStep = readInt("resizeStep", 40, 1, 1000);
                gen.moveStep = readInt("moveStep", 60, 1, 1000);
                gen.dragAction = readInt("dragAction", 0, 0, 1);
                gen.watchdogMaxRetries = readInt("watchdogMaxRetries", 20, 1, 200);
                gen.watchdogRetryDelayMs = readInt("watchdogRetryDelayMs", 100, 10, 2000);
                gen.floatingCascadeOffset = readInt("floatingCascadeOffset", 32, 0, 500);
                gen.startFloatingDefault = readBool("startFloatingDefault", false);
                gen.cycleDwindle = readBool("cycleDwindle", true);
                gen.cycleColumns = readBool("cycleColumns", true);
                gen.cycleMaster = readBool("cycleMaster", true);
                gen.cycleFloating = readBool("cycleFloating", true);
                gen.niriScrollingMode = readInt("niriScrollingMode", 0, 0, 2);
                gen.niriEdgeClamping = readBool("niriEdgeClamping", false);
                gen.windowSpawnPlacement = readInt("windowSpawnPlacement", 1, 0, 3);
                gen.niriSizingMode = readInt("niriSizingMode", 0, 0, 2);
                gen.niriWidthOne = readInt("niriWidthOne", 100, 10, 100);
                gen.niriWidthTwo = readInt("niriWidthTwo", 50, 10, 100);
                gen.niriWidthThree = readInt("niriWidthThree", 40, 10, 100);

                const useRegex = readBool("useRegexOverrides", true);
                let rawIgnoreClasses = getVal("ignoreClasses", DEFAULT_IGNORE_CLASSES);
                let rawIgnoreTitles = getVal("ignoreTitles", DEFAULT_IGNORE_TITLES);

                if (!force && this._userToggledRules && this.config.rulesConfig) {
                    rawIgnoreClasses = this.config.rulesConfig.ignoreClasses;
                    rawIgnoreTitles = this.config.rulesConfig.ignoreTitles;
                }

                this.config.rulesConfig = {
                    useRegexOverrides: useRegex,
                    ignoreClasses: (rawIgnoreClasses === null || typeof rawIgnoreClasses === "undefined") ? DEFAULT_IGNORE_CLASSES : String(rawIgnoreClasses),
                    ignoreTitles: (rawIgnoreTitles === null || typeof rawIgnoreTitles === "undefined") ? DEFAULT_IGNORE_TITLES : String(rawIgnoreTitles)
                };

                const rawCustomShortcuts = getVal("customShortcuts", "");
                const parsedBindings = [];
                if (rawCustomShortcuts && typeof rawCustomShortcuts === "string") {
                    const lines = rawCustomShortcuts.split("\n");
                    for (let i = 0; i < lines.length; i++) {
                        const line = lines[i].trim();
                        if (!line || line.startsWith("#")) continue;
                        const parts = line.replace(/^bind\s*=\s*/i, "").split(",").map(s => s.trim()).filter(Boolean);
                        if (parts.length >= 2) {
                            const name = parts[0].replace(/^["']|["']$/g, "").trim();
                            let action = parts[1].replace(/^["']|["']$/g, "").trim();
                            const message = parts[2] ? parts[2].replace(/^["']|["']$/g, "").trim() : "";
                            if (action.toLowerCase() === "this.window.togglefloat") action = "toggle_floating";
                            if (action.toLowerCase() === "this.layout.cycle") action = "cycle_layout";
                            const id = "hilbert_custom_" + name.toLowerCase().replace(/[^a-z0-9_]/g, "_");
                            parsedBindings.push({ id: id, name: "Hilbert: " + name, action: action, message: message });
                        }
                    }
                }
                this.config.customBindings = parsedBindings;
            }

            // Always reset dynamic rules/monitors from defaults before applying external rules.json
            this.config.rules = DEFAULT_CONFIG.rules.slice();
            this.config.monitors = {};
            this.config.shortcuts = Object.assign({}, DEFAULT_CONFIG.shortcuts);

            // Load and apply external ~/.config/hilbert/rules.json (if available via QML reader or KConfig sync)
            const extJson = this._readExternalRulesJson(hasKWin);
            if (extJson) {
                if (Array.isArray(extJson.rules) && extJson.rules.length > 0) {
                    // User-defined rules take precedence ahead of built-in defaults
                    this.config.rules = extJson.rules.concat(DEFAULT_CONFIG.rules);
                }
                if (extJson.monitors && typeof extJson.monitors === "object") {
                    this.config.monitors = Object.assign({}, extJson.monitors);
                }
                if (extJson.shortcuts && typeof extJson.shortcuts === "object") {
                    this.config.shortcuts = Object.assign(this.config.shortcuts, extJson.shortcuts);
                }
                if (extJson.rulesConfig && typeof extJson.rulesConfig === "object") {
                    const rc = extJson.rulesConfig;
                    if (typeof rc.extraIgnoreClasses === "string" && rc.extraIgnoreClasses.trim()) {
                        const base = this.config.rulesConfig.ignoreClasses;
                        this.config.rulesConfig.ignoreClasses = base ? (base + "," + rc.extraIgnoreClasses.trim()) : rc.extraIgnoreClasses.trim();
                    } else if (typeof rc.ignoreClasses === "string" && this.config.rulesConfig.ignoreClasses === DEFAULT_IGNORE_CLASSES && rc.ignoreClasses !== DEFAULT_IGNORE_CLASSES) {
                        this.config.rulesConfig.ignoreClasses = rc.ignoreClasses;
                    }
                    if (typeof rc.extraIgnoreTitles === "string" && rc.extraIgnoreTitles.trim()) {
                        const base = this.config.rulesConfig.ignoreTitles;
                        this.config.rulesConfig.ignoreTitles = base ? (base + "," + rc.extraIgnoreTitles.trim()) : rc.extraIgnoreTitles.trim();
                    } else if (typeof rc.ignoreTitles === "string" && this.config.rulesConfig.ignoreTitles === DEFAULT_IGNORE_TITLES && rc.ignoreTitles !== DEFAULT_IGNORE_TITLES) {
                        this.config.rulesConfig.ignoreTitles = rc.ignoreTitles;
                    }
                    if (typeof rc.useRegexOverrides === "boolean" && !hasKWin) {
                        this.config.rulesConfig.useRegexOverrides = rc.useRegexOverrides;
                    }
                }
                if (extJson.general && typeof extJson.general === "object" && !hasKWin) {
                    this.config.general = this.mergeConfig(this.config.general, extJson.general);
                    this._sanitizeGeneralConfig();
                }
            }

            this.configVersion++;
            this._rebuildGapsCache();

            const newIgnoreClasses = this.config.rulesConfig.ignoreClasses;
            const newIgnoreTitles = this.config.rulesConfig.ignoreTitles;
            const newUseRegex = !!this.config.rulesConfig.useRegexOverrides;
            const rulesChanged = (
                oldIgnoreClasses !== newIgnoreClasses ||
                oldIgnoreTitles !== newIgnoreTitles ||
                oldUseRegex !== newUseRegex ||
                oldRulesLen !== this.config.rules.length
            );

            const hash = JSON.stringify({
                g: this.config.general,
                r: this.config.rulesConfig,
                m: this.config.monitors,
                rl: this.config.rules.length,
                cb: this.config.customBindings
            });
            const changed = (hash !== this._lastConfigHash);
            this._lastConfigHash = hash;

            this.notifyConfigChanged();
            return { changed: changed, rulesChanged: rulesChanged };
        } catch (e) {
            print("[Hilbert ConfigManager] Error reading KWin config: " + e);
        }
        return { changed: false, rulesChanged: false };
    }

    getRulesConfig() {
        return this.config.rulesConfig || {
            useRegexOverrides: true,
            ignoreClasses: DEFAULT_IGNORE_CLASSES,
            ignoreTitles: DEFAULT_IGNORE_TITLES
        };
    }

    onConfigChanged(callback) {
        this.onConfigChangedCallbacks.push(callback);
    }

    notifyConfigChanged() {
        for (let i = 0; i < this.onConfigChangedCallbacks.length; i++) {
            try {
                this.onConfigChangedCallbacks[i](this.config);
            } catch (e) {
                print(`[Hilbert ConfigManager] Callback error: ${e}`);
            }
        }
    }
}
