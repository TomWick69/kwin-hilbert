# Hilbert Configuration, Rules & Actions

How settings reach the KWin script, how windows are classified, and how actions are dispatched. The user's view of the same things is in [Hilbert.md](Hilbert.md).

---

## Architecture Flow

```mermaid
graph TD
    Rules[~/.config/hilbert/rules.json] -- on save --> OSD[hilbert-osd]
    Rules -- on Apply --> Tray[hilbert-tray]
    KCM[System Settings] --> Kwinrc
    OSD -- copy --> Kwinrc[kwinrc, group Script-org.kde.kwin.hilbert]
    Tray --> Kwinrc
    Kwinrc -- options.configChanged --> ConfigMgr[ConfigManager.js]
    ConfigMgr --> RuleEngine[WindowRuleEngine.js]
    Keys[Global shortcuts, invokeShortcut] --> Bridge[DBusBridge.js]
    Bridge -- actions --> Engine[main.js]
    ConfigMgr --> Engine
    RuleEngine --> Engine
```

---

## 1. Settings (`ConfigManager.js`)

Three sources are merged in this order, and the last one wins:
1. The defaults in `ConfigManager.js`. `contents/config/main.xml` holds the same defaults for System Settings.
2. `kwinrc`, group `[Script-org.kde.kwin.hilbert]`, written by System Settings and the tray.
3. `rules.json`: `general`, `monitors`, `rules` and `rulesConfig`.

Every value is checked against the type and range in `GENERAL_SETTINGS` or `GAP_SETTINGS`, whichever source it comes from.

KWin does not let scripts read files, so the script normally sees `rules.json` as a copy in the `kwinrc` key `externalRulesJson`. `hilbert-osd` updates that copy when the file changes, and the tray does so on **Apply**. Both check that the file is valid JSON first and report a mistake. Only if KWin was started with `QML_XHR_ALLOW_FILE_READ=1` does the script read the file itself.

A reload that finds no difference does nothing, so it does not matter how often KWin reports a change.

---

## 2. Window Rule Engine (`WindowRuleEngine.js`)

`evaluateWindow(window)` returns `"tile"`, `"float"` or `"ignore"`. The first of these that applies wins:
1. System components (panels, popups, lock screen, KRunner, ...) are ignored.
2. The user's rules from `rules.json`, in their order.
3. The exclusion lists for window classes and titles: ignored.
4. The built-in rules, which float dialogs.
5. Modal, transient and fixed-size windows float.
6. Everything else is tiled.

Rules are compiled once per change of the settings. A rule with an invalid pattern, an unknown condition or an unknown action is skipped with a message in the log, because it would otherwise match too much. Windows are evaluated again when their class, title or type changes.

---

## 3. Actions (`DBusBridge.js`)

`DBusBridge.triggerAction(action, argument)` runs an action by its name, for the built-in shortcuts as well as for custom ones. [Hilbert.md](Hilbert.md#3-shortcuts--actions) lists all actions.

KWin 6 scripts cannot offer a D-Bus interface of their own. From outside, trigger the action's shortcut instead:
```bash
qdbus6 org.kde.kglobalaccel /component/kwin invokeShortcut hilbert_cycle_layout
```

---

## File Reference Table

| Module | File | Description |
| :--- | :--- | :--- |
| **Config Manager** | [`src/script/config/ConfigManager.js`](../src/script/config/ConfigManager.js) | Defaults, merging, validation, custom shortcuts |
| **Rule Engine** | [`src/script/config/WindowRuleEngine.js`](../src/script/config/WindowRuleEngine.js) | Decides between `tile`, `float` and `ignore` |
| **Action Bridge** | [`src/bridge/DBusBridge.js`](../src/bridge/DBusBridge.js) | Runs actions by name |
| **OSD Service** | [`src/osd/hilbert-osd`](../src/osd/hilbert-osd) | Passes `rules.json` on, logs, alerts, watchdog |
| **Tray** | [`src/tray/hilbert_gui.py`](../src/tray/hilbert_gui.py) | Tray icon and settings window |
