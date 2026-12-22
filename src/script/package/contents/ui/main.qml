// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import QtQuick
import QtCore
import org.kde.kwin
import "../code/engine.js" as HilbertBundle

Item {
    id: scriptRoot
    property var engineInstance: null
    property bool _xhrFileReadBlocked: false

    Connections {
        target: typeof Options !== "undefined" ? Options : (typeof options !== "undefined" ? options : null)
        ignoreUnknownSignals: true
        function onConfigChanged() {
            if (scriptRoot.engineInstance && typeof scriptRoot.engineInstance.reloadConfiguration === "function") {
                scriptRoot.engineInstance.reloadConfiguration(false);
            }
        }
    }

    Connections {
        target: typeof Workspace !== "undefined" ? Workspace : (typeof workspace !== "undefined" ? workspace : null)
        ignoreUnknownSignals: true
        function onConfigChanged() {
            if (scriptRoot.engineInstance && typeof scriptRoot.engineInstance.reloadConfiguration === "function") {
                scriptRoot.engineInstance.reloadConfiguration(false);
            }
        }
    }

    property var _shortcutMap: ({})
    property var _activeTimers: ([])
    property var _freeTimers: ([])

    Component {
        id: timerComponent
        Timer {
            id: pooledTimer
            repeat: false
            property var _cb: null
            property bool _active: false
            onTriggered: {
                if (!pooledTimer._active) return;
                pooledTimer._active = false;
                var fn = pooledTimer._cb;
                pooledTimer._cb = null;
                scriptRoot._releaseTimer(pooledTimer);
                if (typeof fn === "function") {
                    try {
                        fn();
                    } catch (e) {
                        console.warn("[Hilbert] Timer callback error: " + e);
                    }
                }
            }
        }
    }

    Component {
        id: shortcutComponent
        ShortcutHandler {
            // Re-registering a shortcut replaces this function, so one press can never run two of them
            property var callback: null
            onActivated: if (callback) callback()
        }
    }

    DBusCall {
        id: messageCall
        service: "org.kde.plasmashell"
        path: "/org/kde/osdService"
        dbusInterface: "org.kde.osdService"
        method: "showText"
    }

    /** Shows a short message on the screen, like Plasma does for the volume. */
    function showMessage(text) {
        messageCall.arguments = ["preferences-system-windows", text];
        messageCall.call();
    }

    function _releaseTimer(timer) {
        var idx = scriptRoot._activeTimers.indexOf(timer);
        if (idx !== -1) scriptRoot._activeTimers.splice(idx, 1);
        if (scriptRoot._freeTimers.length < 24) {
            scriptRoot._freeTimers.push(timer);
        } else {
            try { timer.destroy(); } catch (e) {}
        }
    }

    function clearTimeout(timer) {
        if (!timer) return;
        try {
            if (timer._active) {
                timer._active = false;
                timer._cb = null;
                timer.stop();
                scriptRoot._releaseTimer(timer);
            }
        } catch (e) {}
    }

    function setTimeout(callback, delayMs) {
        try {
            var timer = scriptRoot._freeTimers.length > 0
                ? scriptRoot._freeTimers.pop()
                : timerComponent.createObject(scriptRoot);
            if (!timer) return null;
            timer._cb = callback;
            timer._active = true;
            timer.interval = Math.max(1, Math.round(delayMs || 1));
            scriptRoot._activeTimers.push(timer);
            timer.start();
            return timer;
        } catch (e) {
            console.warn("[Hilbert] Failed to allocate pooled QML Timer: " + e);
            return null;
        }
    }

    /** Only works if KWin was started with QML_XHR_ALLOW_FILE_READ=1. Returns null otherwise. */
    function readConfigFile(relativePath) {
        if (scriptRoot._xhrFileReadBlocked || !relativePath) return null;
        try {
            var baseUrl = "";
            if (typeof StandardPaths !== "undefined" && typeof StandardPaths.writableLocation === "function") {
                baseUrl = String(StandardPaths.writableLocation(StandardPaths.GenericConfigLocation) || "");
            }
            if (!baseUrl) {
                var resolved = String(Qt.resolvedUrl(".") || "");
                var m = resolved.match(/^(file:\/\/\/(?:home\/[^/]+|root))/);
                if (m) baseUrl = m[1] + "/.config";
            }
            if (!baseUrl) return null;
            if (baseUrl.charAt(baseUrl.length - 1) === "/") {
                baseUrl = baseUrl.slice(0, -1);
            }
            var fullUrl = baseUrl + "/" + String(relativePath).replace(/^\/+/, "");
            var xhr = new XMLHttpRequest();
            xhr.open("GET", fullUrl, false);
            xhr.send();
            if ((xhr.status === 200 || xhr.status === 0) && xhr.responseText && xhr.responseText.length > 0) {
                return xhr.responseText;
            }
            scriptRoot._xhrFileReadBlocked = true; // Do not repeat Qt's warning on every reload
        } catch (e) {
            scriptRoot._xhrFileReadBlocked = true;
        }
        return null;
    }

    function createShortcut(id, title, sequence, callback) {
        var shortcut = scriptRoot._shortcutMap[id];
        if (shortcut) {
            shortcut.text = title;
            shortcut.callback = callback;
            return shortcut;
        }
        shortcut = shortcutComponent.createObject(scriptRoot, {
            "name": id,
            "text": title,
            "sequence": sequence,
            "callback": callback
        });
        if (!shortcut) {
            console.warn("[Hilbert] Failed to create shortcut " + id + ": " + shortcutComponent.errorString());
            return null;
        }
        scriptRoot._shortcutMap[id] = shortcut;
        return shortcut;
    }

    function unregisterShortcut(id) {
        var shortcut = scriptRoot._shortcutMap[id];
        if (!shortcut) return;
        delete scriptRoot._shortcutMap[id];
        shortcut.callback = null;
        shortcut.destroy();
    }

    Component.onDestruction: {
        try {
            if (scriptRoot._activeTimers) {
                for (var i = 0; i < scriptRoot._activeTimers.length; i++) {
                    try {
                        scriptRoot._activeTimers[i]._active = false;
                        scriptRoot._activeTimers[i]._cb = null;
                        scriptRoot._activeTimers[i].stop();
                        scriptRoot._activeTimers[i].destroy();
                    } catch (e) {}
                }
                scriptRoot._activeTimers = [];
            }
            if (scriptRoot._freeTimers) {
                for (var j = 0; j < scriptRoot._freeTimers.length; j++) {
                    try {
                        scriptRoot._freeTimers[j].destroy();
                    } catch (e) {}
                }
                scriptRoot._freeTimers = [];
            }
            if (scriptRoot.engineInstance && typeof scriptRoot.engineInstance.destroy === "function") {
                scriptRoot.engineInstance.destroy();
            }
            scriptRoot.engineInstance = null;
        } catch (e) {}
    }

    Component.onCompleted: {
        console.warn("[Hilbert] QML Declarative entrypoint initialized. Starting Hilbert engine v1...");
        try {
            if (typeof workspace !== "undefined") {
                workspace._hilbertMakeQRect = function(x, y, w, h) { return Qt.rect(x, y, w, h); };
            }
            if (typeof Workspace !== "undefined") {
                Workspace._hilbertMakeQRect = function(x, y, w, h) { return Qt.rect(x, y, w, h); };
            }
        } catch (e) {
            console.warn("[Hilbert] Error registering QRect bridge: " + e);
        }

        try {
            if (typeof HilbertBundle !== "undefined" && typeof HilbertBundle.startHilbert === "function") {
                scriptRoot.engineInstance = HilbertBundle.startHilbert({
                    "workspace": (typeof Workspace !== "undefined" ? Workspace : (typeof workspace !== "undefined" ? workspace : null)),
                    "options": (typeof Options !== "undefined" ? Options : (typeof options !== "undefined" ? options : null)),
                    "kwin": (typeof KWin !== "undefined" ? KWin : null),
                    "registerShortcut": createShortcut,
                    "unregisterShortcut": unregisterShortcut,
                    "readConfigFile": readConfigFile,
                    "showMessage": showMessage,
                    "qmlHandlesConfigChanged": true,
                    "setTimeout": setTimeout,
                    "clearTimeout": clearTimeout
                });
            } else {
                console.warn("[Hilbert] Could not find startHilbert on HilbertBundle");
            }
        } catch (e) {
            console.warn("[Hilbert] Error starting engine from QML: " + e);
            try { print("[Hilbert] Error starting engine from QML: " + e); } catch (err) {}
        }
    }
}
