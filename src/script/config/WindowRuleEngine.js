// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Window Rule Engine
 * ============================================================================
 * Evaluates application windows against the JSON rules matrix to decide
 * tiling vs. floating vs. ignoring.
 */

export class WindowRuleEngine {
    /**
     * @param {ConfigManager} configManager
     */
    constructor(configManager) {
        this.configManager = configManager;
        this._compiledVersion = -1;
        this._compiledKey = "";
        this._classMatcher = null;
        this._titleMatcher = null;
        this._compiledRules = [];

        if (configManager && typeof configManager.onConfigChanged === "function") {
            configManager.onConfigChanged(() => this.invalidateCache());
        }
        this._ensureCompiled();
    }

    invalidateCache() {
        this._compiledVersion = -1;
        this._compiledKey = "";
    }

    _compileList(configString, useRegex, exactByDefault) {
        const matcher = {
            empty: true,
            exactSet: null,
            combinedRegex: null,
            extraRegexes: null,
            substrings: null
        };
        if (!configString) return matcher;

        const rawItems = String(configString).split(",");
        const exacts = [];
        const regexSources = [];
        const extraRegexes = [];
        const substrings = [];
        const metaRe = /[\^$.*+?()[\]{}|\\]/;
        const backRefRe = /\\[1-9]/;

        for (let i = 0; i < rawItems.length; i++) {
            const item = rawItems[i].trim();
            if (!item) continue;
            if (exactByDefault && !metaRe.test(item)) {
                exacts.push(item.toLowerCase());
                continue;
            }
            if (useRegex) {
                try {
                    const compiled = new RegExp(item, "i");
                    if (backRefRe.test(item)) {
                        extraRegexes.push(compiled);
                    } else {
                        regexSources.push("(?:(?:" + item + "))");
                    }
                } catch (e) {
                    substrings.push(item.toLowerCase());
                }
            } else {
                substrings.push(item.toLowerCase());
            }
        }

        if (exacts.length > 0) matcher.exactSet = new Set(exacts);
        if (regexSources.length > 0) {
            try {
                matcher.combinedRegex = new RegExp(regexSources.join("|"), "i");
            } catch (e) {
                for (let i = 0; i < regexSources.length; i++) {
                    try { extraRegexes.push(new RegExp(regexSources[i], "i")); } catch (err) {}
                }
            }
        }
        if (extraRegexes.length > 0) matcher.extraRegexes = extraRegexes;
        if (substrings.length > 0) matcher.substrings = substrings;
        matcher.empty = !matcher.exactSet && !matcher.combinedRegex && !matcher.extraRegexes && !matcher.substrings;
        return matcher;
    }

    _testCompiledMatcher(value, matcher) {
        if (!value || !matcher || matcher.empty) return false;
        const strVal = String(value).trim();
        if (!strVal) return false;

        if (matcher.combinedRegex && matcher.combinedRegex.test(strVal)) {
            return true;
        }
        if (matcher.extraRegexes) {
            for (let i = 0; i < matcher.extraRegexes.length; i++) {
                if (matcher.extraRegexes[i].test(strVal)) return true;
            }
        }
        if (matcher.exactSet || matcher.substrings) {
            const lower = strVal.toLowerCase();
            if (matcher.exactSet && matcher.exactSet.has(lower)) return true;
            if (matcher.substrings) {
                for (let i = 0; i < matcher.substrings.length; i++) {
                    const sub = matcher.substrings[i];
                    if (lower === sub || lower.indexOf(sub) !== -1) return true;
                }
            }
        }
        return false;
    }

    _ensureCompiled() {
        const cm = this.configManager;
        const rulesConfig = (cm && typeof cm.getRulesConfig === "function") ? cm.getRulesConfig() : null;
        const ver = (cm && typeof cm.configVersion === "number") ? cm.configVersion : 0;
        const key = rulesConfig
            ? `${ver}|${rulesConfig.useRegexOverrides ? 1 : 0}|${rulesConfig.ignoreClasses || ""}|${rulesConfig.ignoreTitles || ""}`
            : `${ver}|none`;

        if (this._compiledVersion === ver && this._compiledKey === key) {
            return;
        }

        this._compiledVersion = ver;
        this._compiledKey = key;

        if (rulesConfig) {
            const useRegex = !!rulesConfig.useRegexOverrides;
            this._classMatcher = this._compileList(rulesConfig.ignoreClasses, useRegex, false);
            this._titleMatcher = this._compileList(rulesConfig.ignoreTitles, useRegex, true);
        } else {
            this._classMatcher = null;
            this._titleMatcher = null;
        }

        const rules = (cm && typeof cm.getRules === "function") ? cm.getRules() : [];
        const compiled = [];
        for (let i = 0; i < rules.length; i++) {
            const r = rules[i];
            if (!r || !r.match) continue;
            let rcRe = null;
            let capRe = null;
            if (r.match.resourceClass) {
                try { rcRe = new RegExp(r.match.resourceClass, "i"); } catch (e) {}
            }
            if (r.match.caption) {
                try { capRe = new RegExp(r.match.caption, "i"); } catch (e) {}
            }
            compiled.push({
                rcRe: rcRe,
                capRe: capRe,
                hasDialog: typeof r.match.dialog === "boolean",
                dialog: r.match.dialog,
                action: r.action || "tile"
            });
        }
        this._compiledRules = compiled;
    }

    /**
     * Evaluates a KWin window and returns the action to take.
     * @param {KWin.Window} window
     * @returns {"tile" | "float" | "ignore"}
     */
    evaluateWindow(window) {
        if (!window) return "ignore";

        // Built-in safety checks from Krohnkite & Karousel: skip non-normal, special, unmanaged, internal (pid <= 0), popups, lock/splash, dock, and full-screen geometries
        if (!window.normalWindow || window.specialWindow || window.splash || window.lockScreen || window.onScreenDisplay || window.popupWindow || window.dock || window.fullScreen) {
            return "ignore";
        }
        if (typeof window.managed !== "undefined" && !window.managed) {
            return "ignore";
        }
        // In KWin integer enum Workspace::Layer, 2 is NormalLayer (0=Desktop, 10=Screenlocker, etc.). Skip any non-normal layer immediately.
        if (typeof window.layer === "number" && window.layer !== 2) {
            return "ignore";
        }
        const rc = window.resourceClass || "";
        if (typeof window.pid === "number" && window.pid <= 0 && !rc) {
            return "ignore";
        }

        const rn = window.resourceName || "";
        const dfn = window.desktopFileName || "";
        const aid = window.appId || "";
        const role = window.windowRole ? String(window.windowRole) : (window.windowType ? String(window.windowType) : "");

        // Comprehensive lockscreen and safety ignores (check class/appId/role without allocating when possible)
        const safetyRe = WindowRuleEngine.SAFETY_REGEX;
        if ((rc && safetyRe.test(rc)) || (rn && rn !== rc && safetyRe.test(rn)) || (dfn && dfn !== rc && safetyRe.test(dfn)) || (aid && aid !== rc && safetyRe.test(aid)) || (role && safetyRe.test(role))) {
            return "ignore";
        }

        this._ensureCompiled();

        if (this._classMatcher && !this._classMatcher.empty) {
            let classIdentity = rc;
            if (rn && rn !== rc) classIdentity = classIdentity ? (classIdentity + " " + rn) : rn;
            if (dfn && dfn !== rc && dfn !== rn) classIdentity = classIdentity ? (classIdentity + " " + dfn) : dfn;
            if (aid && aid !== rc && aid !== rn && aid !== dfn) classIdentity = classIdentity ? (classIdentity + " " + aid) : aid;
            if (role) classIdentity = classIdentity ? (classIdentity + " " + role) : role;
            if (this._testCompiledMatcher(classIdentity, this._classMatcher)) {
                return "ignore";
            }
        }

        const caption = window.caption || "";
        if (caption && this._titleMatcher && !this._titleMatcher.empty) {
            if (this._testCompiledMatcher(caption, this._titleMatcher)) {
                return "ignore";
            }
        }

        const compiledRules = this._compiledRules;
        for (let i = 0; i < compiledRules.length; i++) {
            const rule = compiledRules[i];
            if (rule.rcRe && !rule.rcRe.test(rc)) continue;
            if (rule.capRe && !rule.capRe.test(caption)) continue;
            if (rule.hasDialog && window.dialog !== rule.dialog) continue;
            return rule.action;
        }

        // By default, only true modal or transient child dialogs float; normal app windows tile
        if (window.modal || window.dialog || window.transient || window.transientFor) {
            return "float";
        }

        return "tile";
    }

    matchesConfigList(value, configString, useRegex, exactByDefault = false) {
        if (!value || !configString) return false;
        return this._testCompiledMatcher(value, this._compileList(configString, useRegex, exactByDefault));
    }

    /**
     * Checks whether a window matches a JSON rule filter object.
     * Supports exact string match or regex matching for resourceClass/caption.
     * @param {KWin.Window} window
     * @param {Object} matchFilter
     */
    matchesRule(window, matchFilter) {
        if (!matchFilter) return false;

        if (matchFilter.resourceClass) {
            const pattern = new RegExp(matchFilter.resourceClass, "i");
            if (!pattern.test(window.resourceClass || "")) {
                return false;
            }
        }

        if (matchFilter.caption) {
            const pattern = new RegExp(matchFilter.caption, "i");
            if (!pattern.test(window.caption || "")) {
                return false;
            }
        }

        if (typeof matchFilter.dialog === "boolean") {
            if (window.dialog !== matchFilter.dialog) {
                return false;
            }
        }

        return true;
    }
}

WindowRuleEngine.SAFETY_REGEX = /kscreenlocker|sddm|greeter|krunner|yakuake|spectacle|ksmserver|plasmashell|xwaylandvideobridge|polkit/i;
