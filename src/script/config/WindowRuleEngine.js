// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Window Rule Engine
 * ============================================================================
 * Evaluates application windows against pre-compiled rule matchers to decide
 * tiling vs. floating vs. ignoring.
 */

/** Rules for system components that apply after the user's own rules and lists. */
const BUILTIN_RULES = [
    { match: { resourceClass: "krunner" }, action: "ignore" },
    { match: { resourceClass: "yakuake" }, action: "ignore" },
    { match: { resourceClass: "org.kde.spectacle" }, action: "float" },
    { match: { dialog: true }, action: "float" }
];

const RULE_ACTIONS = ["tile", "float", "ignore"];
const RULE_CONDITIONS = ["resourceClass", "caption", "dialog"];

// Titles come from web pages and documents, and KWin waits while a pattern is matched. Qt stops patterns
// that would take forever, and this limit keeps the merely slow ones fast.
const MAX_MATCH_LENGTH = 256;

export class WindowRuleEngine {
    /**
     * @param {ConfigManager} configManager
     */
    constructor(configManager) {
        this.configManager = configManager;
        this._compiledVersion = -1;
        this._classMatcher = null;
        this._titleMatcher = null;
        this._userRules = [];
        this._builtinRules = this._compileRules(BUILTIN_RULES);
    }

    /**
     * Compiles a comma-separated exclusion list. In regex mode, an item counts as a pattern if it is written
     * as /pattern/ or uses unambiguous regex syntax, so titles like "App (Beta)", "v1.0" or "C++" stay plain text.
     * @param {boolean} exact Plain text must match the whole value, rather than any part of it
     */
    _compileList(list, useRegex, exact) {
        const matcher = { exact: exact, texts: [], patterns: [] };
        const regexSyntax = /(?:^\^|\$$|\.\*|\.\+|\.\?|\\[dDwWsSbB.^$*+?()[\]{}|\\]|\[[^\]]+\]|\{[\d,]+\}|\|)/;
        const items = list.split(",").map((item) => item.trim()).filter((item) => item !== "");
        for (let i = 0; i < items.length; i++) {
            const wrapped = /^\/(.+)\/$/.exec(items[i]);
            if (useRegex && (wrapped || regexSyntax.test(items[i]))) {
                try {
                    matcher.patterns.push(new RegExp(wrapped ? wrapped[1] : items[i], "i"));
                    continue;
                } catch (e) {
                    print(`[Hilbert RuleEngine] Exclusion "${items[i]}" is not a valid pattern, using it as plain text: ${e.message}`);
                }
            }
            matcher.texts.push(items[i].toLowerCase());
        }
        return matcher;
    }

    _matchesList(value, matcher) {
        const text = value.trim().toLowerCase();
        if (!text) return false;
        return matcher.texts.some((item) => (matcher.exact ? text === item : text.indexOf(item) !== -1)) ||
            matcher.patterns.some((pattern) => pattern.test(value));
    }

    /** Compiles rules, leaving out the ones with a mistake, which would otherwise match too many windows. */
    _compileRules(rules) {
        const compiled = [];
        for (let i = 0; i < rules.length; i++) {
            try {
                compiled.push(this._compileRule(rules[i]));
            } catch (e) {
                print(`[Hilbert RuleEngine] Skipping rule ${i + 1} in rules.json (${JSON.stringify(rules[i])}): ${e.message}`);
            }
        }
        return compiled;
    }

    _compileRule(rule) {
        const match = rule ? rule.match : null;
        if (!match || typeof match !== "object") throw new Error('it has no "match"');
        const action = rule.action || "tile";
        if (RULE_ACTIONS.indexOf(action) === -1) throw new Error(`unknown action, use ${RULE_ACTIONS.join(", ")}`);
        const unknown = Object.keys(match).filter((key) => RULE_CONDITIONS.indexOf(key) === -1);
        if (unknown.length > 0) throw new Error(`unknown condition "${unknown[0]}", use ${RULE_CONDITIONS.join(", ")}`);
        if ("dialog" in match && typeof match.dialog !== "boolean") throw new Error('"dialog" must be true or false');
        return {
            classRegex: "resourceClass" in match ? this._compilePattern(match.resourceClass) : null,
            captionRegex: "caption" in match ? this._compilePattern(match.caption) : null,
            dialog: "dialog" in match ? match.dialog : null,
            action: action
        };
    }

    _compilePattern(pattern) {
        if (typeof pattern !== "string" || !pattern) throw new Error("a pattern must be a text that is not empty");
        return new RegExp(pattern, "i"); // Throws if it is invalid
    }

    /** Action of the first rule that matches, or null. */
    _findAction(rules, classes, caption, isDialog) {
        for (let i = 0; i < rules.length; i++) {
            const rule = rules[i];
            if (rule.classRegex && !classes.some((name) => rule.classRegex.test(name))) continue;
            if (rule.captionRegex && !rule.captionRegex.test(caption)) continue;
            if (rule.dialog !== null && rule.dialog !== isDialog) continue;
            return rule.action;
        }
        return null;
    }

    _ensureCompiled() {
        const cm = this.configManager;
        if (this._compiledVersion === cm.configVersion) return;
        this._compiledVersion = cm.configVersion;

        const lists = cm.getRulesConfig();
        this._classMatcher = this._compileList(lists.ignoreClasses, lists.useRegexOverrides, false);
        this._titleMatcher = this._compileList(lists.ignoreTitles, lists.useRegexOverrides, true);
        this._userRules = this._compileRules(cm.getRules());
    }

    /** True if the app does not allow its window to be resized, so that it can never fill a tile. */
    static _isFixedSize(window) {
        const min = window.minSize;
        const max = window.maxSize;
        return !!min && !!max && max.width > 0 && max.height > 0 && max.width <= min.width && max.height <= min.height;
    }

    /**
     * Decides what to do with a window. Being fullscreen, maximized or pinned does not matter here,
     * because that only takes a window out of the grid for a while (see WindowFilter).
     *
     * The first of these that applies wins: system components, the user's rules, the exclusion lists,
     * the built-in rules, then dialogs and fixed-size windows float, and everything else is tiled.
     * @param {KWin.Window} window
     * @returns {"tile" | "float" | "ignore"}
     */
    evaluateWindow(window) {
        if (!window || !window.normalWindow || window.specialWindow || window.splash || window.lockScreen ||
            window.onScreenDisplay || window.popupWindow || window.dock || window.managed === false) {
            return "ignore";
        }

        const classes = [];
        const names = [window.resourceClass, window.resourceName, window.desktopFileName, window.windowRole];
        for (let i = 0; i < names.length; i++) {
            const name = names[i] ? String(names[i]).slice(0, MAX_MATCH_LENGTH) : "";
            if (name && classes.indexOf(name) === -1) classes.push(name);
        }
        if (typeof window.pid === "number" && window.pid <= 0 && !window.resourceClass) return "ignore";
        // Anchored, so normal apps like "my-greeter-tool" are never caught
        if (classes.some((name) => WindowRuleEngine.SAFETY_REGEX.test(name))) return "ignore";

        this._ensureCompiled();
        const caption = String(window.caption || "").slice(0, MAX_MATCH_LENGTH);
        const isDialog = !!window.dialog;

        const userAction = this._findAction(this._userRules, classes, caption, isDialog);
        if (userAction) return userAction;

        // Each name is tested on its own, so anchored patterns like ^firefox$ work
        if (classes.some((name) => this._matchesList(name, this._classMatcher))) return "ignore";
        if (this._matchesList(caption, this._titleMatcher)) return "ignore";

        const builtinAction = this._findAction(this._builtinRules, classes, caption, isDialog);
        if (builtinAction) return builtinAction;
        if (window.modal || window.transient || window.transientFor || WindowRuleEngine._isFixedSize(window)) return "float";
        return "tile";
    }
}

WindowRuleEngine.SAFETY_REGEX = /^(?:(?:org\.kde\.)?(?:kscreenlocker(?:_greet)?|sddm-greeter(?:-qt6)?|krunner|yakuake|spectacle|ksmserver|plasmashell|xwaylandvideobridge|polkit-kde-authentication-agent-1)|polkit-.*-agent.*|xwaylandvideobridge)$/i;
