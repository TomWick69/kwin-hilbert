// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Configuration Manager
 * ============================================================================
 * Merges the built-in defaults, the KWin settings (kwinrc) and the user's
 * `~/.config/hilbert/rules.json`, in this order. The last one wins.
 * Every value is checked against SETTINGS, whichever file it comes from.
 */

export const DEFAULT_IGNORE_CLASSES = "kscreenlocker,sddm,greeter,lockscreen,krunner,yakuake,spectacle,plasmashell,ksmserver,kded5,org.kde.kscreenlocker_greet,org.kde.plasmashell,kcalc,pavucontrol,org.kde.polkit-kde-authentication-agent-1,org.kde.kdialog,org.kde.hilbert.tray";
export const DEFAULT_IGNORE_TITLES = "Desktop — Plasma,Screen Locker,Login Screen,Greeter,Open File,Save File,Authentication";

// The default up to v1.0, which the tray saved to kwinrc. It also hid every app titled "Settings".
const OLD_DEFAULT_IGNORE_TITLES = "Desktop — Plasma,Desktop,Screen Locker,Login Screen,Greeter,Open File,Save File,Preferences,Settings,Authentication";

const LAYOUT_IDS = ["dwindle", "niri-scrollable", "master-stack", "floating"]; // Index = value in kwinrc

const GAP_SETTINGS = {
    globalPadding: { value: 8, min: 0, max: 500 },
    simpleOuterGap: { value: 8, min: 0, max: 500 },
    simpleInnerGap: { value: 8, min: 0, max: 500 },
    customOuterTop: { value: 8, min: 0, max: 500 },
    customOuterBottom: { value: 8, min: 0, max: 500 },
    customOuterLeft: { value: 8, min: 0, max: 500 },
    customOuterRight: { value: 8, min: 0, max: 500 },
    customInnerVert: { value: 8, min: 0, max: 500 },
    customInnerHoriz: { value: 8, min: 0, max: 500 }
};

const GENERAL_SETTINGS = {
    gapMode: { value: 0, min: 0, max: 2 },
    animationDuration: { value: 0, min: 0, max: 5000 },
    morphingLaunchDelay: { value: 0, min: 0, max: 5000 },
    resizeStep: { value: 40, min: 1, max: 1000 },
    moveStep: { value: 60, min: 1, max: 1000 },
    dragAction: { value: 0, min: 0, max: 1 },
    watchdogMaxRetries: { value: 20, min: 1, max: 200 },
    watchdogRetryDelayMs: { value: 100, min: 10, max: 2000 },
    floatingCascadeOffset: { value: 32, min: 0, max: 500 },
    startFloatingDefault: { value: false },
    cycleDwindle: { value: true },
    cycleColumns: { value: true },
    cycleMaster: { value: true },
    cycleFloating: { value: true },
    niriScrollingMode: { value: 0, min: 0, max: 2 },
    niriEdgeClamping: { value: false },
    windowSpawnPlacement: { value: 1, min: 0, max: 3 },
    niriSizingMode: { value: 0, min: 0, max: 2 },
    niriWidthOne: { value: 100, min: 10, max: 100 },
    niriWidthTwo: { value: 50, min: 10, max: 100 },
    niriWidthThree: { value: 40, min: 10, max: 100 }
};

const DEFAULT_SHORTCUTS = {
    "toggle_floating": "Meta+Shift+F",
    "toggle_maximize": "Meta+F",
    "toggle_desktop_isolation": "Meta+Shift+Space",
    "cycle_layout": "Meta+Space",
    "promote_master": "Meta+Return",
    "focus_left": "Meta+H",
    "focus_right": "Meta+N", // Not Meta+L, which locks the screen, nor Meta+R, which Spectacle uses
    "focus_up": "Meta+K",
    "focus_down": "Meta+J",
    "move_left": "Meta+Shift+H",
    "move_right": "Meta+Shift+N",
    "move_up": "Meta+Shift+K",
    "move_down": "Meta+Shift+J",
    "togglesplit": "Meta+Y",
    "pseudotile": "Meta+Shift+Y", // Meta+P switches displays in Plasma
    "increase_width": "Meta+Ctrl+N",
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
};

// Names from other tools that are accepted for actions in custom shortcuts, in lower case
const ACTION_ALIASES = {
    "this.window.togglefloat": "toggle_floating",
    "this.layout.cycle": "cycle_layout"
};

/** Reads a setting that may be a string, falling back to its default and keeping it within its range. */
function parseSetting(raw, setting) {
    if (typeof setting.value === "boolean") {
        if (raw === true || raw === "true" || raw === 1 || raw === "1") return true;
        if (raw === false || raw === "false" || raw === 0 || raw === "0") return false;
        return setting.value;
    }
    const number = parseInt(raw, 10);
    return isFinite(number) ? Math.max(setting.min, Math.min(setting.max, number)) : setting.value;
}

function isPlainObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

export class ConfigManager {
    constructor(readConfigFileFn = null) {
        this._readConfigFileFn = readConfigFileFn;
        this._externalConfig = {}; // Last valid content of rules.json
        this._configHash = "";
        this._gaps = null;
        this.configVersion = 0; // Goes up when something changed
        this.readsRulesFile = false; // False if rules.json only arrives as a copy in kwinrc
        this.config = null;
        this.reloadFromKWin();
        this.lastChangeMs = 0; // Loading them for the first time is no change
    }

    // --- Access ---

    getGeneralSettings() {
        return this.config.general;
    }

    getGapsForLayout(layoutId) {
        return this._gaps;
    }

    /** The user's own rules from rules.json. */
    getRules() {
        return this.config.rules;
    }

    getRulesConfig() {
        return this.config.rulesConfig;
    }

    /** Sets every gap to the same size until the next reload. */
    setPadding(padding) {
        const gaps = this.config.general.gaps;
        Object.keys(gaps).forEach((key) => {
            gaps[key] = parseSetting(padding, GAP_SETTINGS[key]);
        });
        this._rebuildGaps();
    }

    // --- Loading ---

    /**
     * Reads all settings again.
     * @returns {boolean} True if any of them changed
     */
    reloadFromKWin() {
        const external = this._readExternalConfig();
        const config = {
            general: this._loadGeneral(external.general),
            rulesConfig: this._loadIgnoreLists(external.rulesConfig),
            rules: Array.isArray(external.rules) ? external.rules : [],
            monitors: isPlainObject(external.monitors) ? external.monitors : {},
            shortcuts: Object.assign({}, DEFAULT_SHORTCUTS, isPlainObject(external.shortcuts) ? external.shortcuts : {}),
            customBindings: this._parseCustomBindings(String(this._read("customShortcuts", "")))
        };

        const hash = JSON.stringify(config);
        if (hash === this._configHash) return false;
        this._configHash = hash;
        this.config = config;
        this.configVersion++;
        this.lastChangeMs = Date.now();
        this._rebuildGaps();
        return true;
    }

    _read(key, fallback) {
        if (typeof KWin === "undefined" || !KWin || typeof KWin.readConfig !== "function") return fallback;
        const value = KWin.readConfig(key, fallback);
        return (typeof value === "undefined" || value === null) ? fallback : value;
    }

    /**
     * Content of rules.json. KWin does not let scripts read files, unless it was started with
     * QML_XHR_ALLOW_FILE_READ=1, so this normally is the copy that the OSD and the tray keep in kwinrc.
     */
    _readExternalConfig() {
        const fileText = this._readConfigFileFn ? this._readConfigFileFn("hilbert/rules.json") : null;
        this.readsRulesFile = !!fileText;
        const text = fileText || String(this._read("externalRulesJson", ""));
        if (!text.trim()) {
            this._externalConfig = {};
            return this._externalConfig;
        }
        try {
            const parsed = JSON.parse(text);
            if (!isPlainObject(parsed)) throw new Error("it must be a JSON object");
            this._externalConfig = parsed;
        } catch (e) {
            print(`[Hilbert ConfigManager] Invalid rules.json, keeping the last valid one: ${e}`);
        }
        return this._externalConfig;
    }

    _loadGeneral(external) {
        const general = {
            defaultLayout: LAYOUT_IDS[parseSetting(this._read("defaultLayout", 0), { value: 0, min: 0, max: 3 })],
            gaps: {}
        };
        Object.keys(GENERAL_SETTINGS).forEach((key) => {
            general[key] = parseSetting(this._read(key, GENERAL_SETTINGS[key].value), GENERAL_SETTINGS[key]);
        });
        Object.keys(GAP_SETTINGS).forEach((key) => {
            general.gaps[key] = parseSetting(this._read(key, GAP_SETTINGS[key].value), GAP_SETTINGS[key]);
        });

        if (!isPlainObject(external)) return general;
        Object.keys(external).forEach((key) => {
            const value = external[key];
            if (key === "defaultLayout" && LAYOUT_IDS.indexOf(value) !== -1) {
                general.defaultLayout = value;
            } else if (key === "padding") {
                general.gaps.globalPadding = parseSetting(value, GAP_SETTINGS.globalPadding);
            } else if (GENERAL_SETTINGS.hasOwnProperty(key)) {
                general[key] = parseSetting(value, GENERAL_SETTINGS[key]);
            } else if (GAP_SETTINGS.hasOwnProperty(key)) {
                general.gaps[key] = parseSetting(value, GAP_SETTINGS[key]);
            } else {
                print(`[Hilbert ConfigManager] rules.json: ignoring unknown setting general.${key} = ${JSON.stringify(value)}`);
            }
        });
        return general;
    }

    _loadIgnoreLists(external) {
        const lists = {
            useRegexOverrides: parseSetting(this._read("useRegexOverrides", true), { value: true }),
            ignoreClasses: String(this._read("ignoreClasses", DEFAULT_IGNORE_CLASSES)),
            ignoreTitles: String(this._read("ignoreTitles", DEFAULT_IGNORE_TITLES))
        };
        if (lists.ignoreTitles === OLD_DEFAULT_IGNORE_TITLES) lists.ignoreTitles = DEFAULT_IGNORE_TITLES;
        if (!isPlainObject(external)) return lists;

        const apply = (key, extraKey, defaultValue) => {
            const extra = typeof external[extraKey] === "string" ? external[extraKey].trim() : "";
            if (extra) lists[key] = lists[key] ? lists[key] + "," + extra : extra;
            else if (typeof external[key] === "string" && lists[key] === defaultValue) lists[key] = external[key];
        };
        apply("ignoreClasses", "extraIgnoreClasses", DEFAULT_IGNORE_CLASSES);
        apply("ignoreTitles", "extraIgnoreTitles", DEFAULT_IGNORE_TITLES);
        return lists;
    }

    /**
     * Parses custom shortcuts, one per line:  bind = Name, action [argument], "note"
     * The keys themselves are assigned in System Settings, so the ID made from the name must stay the same.
     */
    _parseCustomBindings(text) {
        const bindings = [];
        const ids = new Set();
        // Older versions of the tray saved line breaks as a literal \n
        const lines = text.split(/\r?\n|\\n/);
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line || line.charAt(0) === "#") continue;
            const parts = line.replace(/^bind\s*=\s*/i, "").split(",").map((part) => part.trim().replace(/^["']|["']$/g, "").trim());
            const words = parts.length > 1 ? parts[1].split(/\s+/) : [];
            if (!parts[0] || !words[0]) {
                print(`[Hilbert ConfigManager] Custom shortcut needs a name and an action: ${line}`);
                continue;
            }

            let id = "hilbert_custom_" + parts[0].toLowerCase()
                .replace(/[^\x00-\x7f]/g, (char) => "u" + char.charCodeAt(0).toString(16))
                .replace(/[^a-z0-9_]/g, "_");
            while (ids.has(id)) id += "_2";
            ids.add(id);
            const alias = words[0].toLowerCase();
            bindings.push({
                id: id,
                name: parts[0],
                action: ACTION_ALIASES.hasOwnProperty(alias) ? ACTION_ALIASES[alias] : words[0],
                arg: words.slice(1).join(" ")
            });
        }
        return bindings;
    }

    _rebuildGaps() {
        const mode = this.config.general.gapMode;
        const g = this.config.general.gaps;
        const uniform = (outer, inner) => ({
            outerTop: outer, outerBottom: outer, outerLeft: outer, outerRight: outer, innerVert: inner, innerHoriz: inner
        });
        if (mode === 0) {
            this._gaps = uniform(g.globalPadding, g.globalPadding);
        } else if (mode === 1) {
            this._gaps = uniform(g.simpleOuterGap, g.simpleInnerGap);
        } else {
            this._gaps = {
                outerTop: g.customOuterTop, outerBottom: g.customOuterBottom, outerLeft: g.customOuterLeft,
                outerRight: g.customOuterRight, innerVert: g.customInnerVert, innerHoriz: g.customInnerHoriz
            };
        }
    }
}
