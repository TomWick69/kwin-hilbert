// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import QtQuick
import QtQuick.Controls
import QtQuick.Window
import org.kde.plasma.core as PlasmaCore
import org.kde.plasma.extras as PlasmaExtras
import org.kde.kirigami as Kirigami
import org.kde.ksvg as KSvg
import org.kde.kwin
import "../code/engine.js" as HilbertBundle

Item {
    id: scriptRoot
    property var engineInstance: null

    Connections {
        target: typeof options !== "undefined" ? options : null
        ignoreUnknownSignals: true
        function onConfigChanged() {
            console.warn("[Hilbert QML] options.configChanged emitted. Reloading engine configuration...");
            if (scriptRoot.engineInstance && typeof scriptRoot.engineInstance.reloadConfiguration === "function") {
                scriptRoot.engineInstance.reloadConfiguration(true);
            }
        }
    }

    Connections {
        target: typeof workspace !== "undefined" ? workspace : null
        ignoreUnknownSignals: true
        function onConfigChanged() {
            console.warn("[Hilbert QML] workspace.configChanged emitted. Reloading engine configuration...");
            if (scriptRoot.engineInstance && typeof scriptRoot.engineInstance.reloadConfiguration === "function") {
                scriptRoot.engineInstance.reloadConfiguration(true);
            }
        }
    }

    PlasmaCore.Window {
        id: osdWindow
        visible: false
        flags: Qt.X11BypassWindowManagerHint | Qt.FramelessWindowHint | Qt.WindowStaysOnTopHint
        color: "transparent"

        property string messageText: ""

        width: mainItem.implicitWidth
        height: mainItem.implicitHeight

        mainItem: Item {
            id: dialogItem
            implicitWidth: Math.max(240, contentLayout.implicitWidth + (frame.margins ? frame.margins.left + frame.margins.right : 32) + 32)
            implicitHeight: Math.max(64, contentLayout.implicitHeight + (frame.margins ? frame.margins.top + frame.margins.bottom : 24) + 20)

            KSvg.FrameSvgItem {
                id: frame
                anchors.fill: parent
                imagePath: "dialogs/background"

                Kirigami.Theme.inherit: false
                Kirigami.Theme.colorSet: Kirigami.Theme.Window

                Row {
                    id: contentLayout
                    anchors.centerIn: parent
                    spacing: Kirigami.Units.largeSpacing

                    Kirigami.Icon {
                        source: "preferences-system-windows"
                        width: Kirigami.Units.iconSizes.medium
                        height: Kirigami.Units.iconSizes.medium
                        anchors.verticalCenter: parent.verticalCenter
                    }

                    PlasmaExtras.Heading {
                        level: 3
                        text: osdWindow.messageText
                        anchors.verticalCenter: parent.verticalCenter
                        wrapMode: Text.NoWrap
                        elide: Text.ElideRight
                    }
                }

                Timer {
                    id: hideTimer
                    repeat: false
                    onTriggered: {
                        osdWindow.visible = false;
                    }
                }
            }
        }

        function show(text, area, duration) {
            hideTimer.stop();
            osdWindow.messageText = text;
            
            var targetW = Math.max(240, contentLayout.implicitWidth + (frame.margins ? frame.margins.left + frame.margins.right : 32) + 32);
            var targetH = Math.max(64, contentLayout.implicitHeight + (frame.margins ? frame.margins.top + frame.margins.bottom : 24) + 20);
            
            var screenArea = area || { x: 0, y: 0, width: 1920, height: 1080 };
            osdWindow.width = targetW;
            osdWindow.height = targetH;
            osdWindow.x = Math.round((screenArea.x + screenArea.width / 2) - (targetW / 2));
            osdWindow.y = Math.round((screenArea.y + screenArea.height / 2) - (targetH / 2));
            
            osdWindow.visible = true;
            hideTimer.interval = duration || 1400;
            hideTimer.start();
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
        ShortcutHandler {}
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

    function createShortcut(id, title, sequence, callback) {
        try {
            if (scriptRoot._shortcutMap[id]) {
                return scriptRoot._shortcutMap[id];
            }
            var obj = null;
            if (shortcutComponent.status === Component.Ready) {
                obj = shortcutComponent.createObject(scriptRoot, {
                    "name": id,
                    "text": title,
                    "sequence": sequence
                });
            }
            if (!obj) {
                var qmlString = 'import QtQuick 2.15\nimport org.kde.kwin 3.0\nShortcutHandler {\n    name: "' + id + '"\n    text: "' + title + '"\n    sequence: "' + sequence + '"\n}';
                obj = Qt.createQmlObject(qmlString, scriptRoot, "Shortcut_" + id);
            }
            if (obj && typeof callback === "function") {
                obj.activated.connect(callback);
            }
            scriptRoot._shortcutMap[id] = obj;
            return obj;
        } catch (e) {
            console.warn("[Hilbert] Failed to create shortcut " + id + ": " + e);
            return null;
        }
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
                workspace._hilbertPopup = osdWindow;
                workspace._hilbertMakeQRect = function(x, y, w, h) { return Qt.rect(x, y, w, h); };
            }
            if (typeof Workspace !== "undefined") {
                Workspace._hilbertPopup = osdWindow;
                Workspace._hilbertMakeQRect = function(x, y, w, h) { return Qt.rect(x, y, w, h); };
            }
        } catch (e) {
            console.warn("[Hilbert] Error registering popup bridge: " + e);
        }

        try {
            if (typeof HilbertBundle !== "undefined" && typeof HilbertBundle.startHilbert === "function") {
                scriptRoot.engineInstance = HilbertBundle.startHilbert({
                    "popupDialog": osdWindow,
                    "workspace": (typeof Workspace !== "undefined" ? Workspace : (typeof workspace !== "undefined" ? workspace : null)),
                    "kwin": (typeof KWin !== "undefined" ? KWin : null),
                    "registerShortcut": createShortcut,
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
