# SPDX-FileCopyrightText: 2026 Hilbert Contributors
# SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
# SPDX-License-Identifier: GPL-3.0-or-later

"""Tray icon and settings window (SettingsWindow.qml) of the Hilbert KWin script."""

import configparser
import fcntl
import json
import os
import re
import subprocess
import sys
from pathlib import Path

from PyQt6.QtCore import QObject, QTimer, pyqtProperty, pyqtSignal, pyqtSlot
from PyQt6.QtDBus import QDBusConnection, QDBusMessage, QDBusPendingCallWatcher, QDBusPendingReply
from PyQt6.QtGui import QAction, QIcon
from PyQt6.QtWidgets import QApplication, QMenu, QSystemTrayIcon

SCRIPT_ID = "org.kde.kwin.hilbert"
CONFIG_GROUP = f"Script-{SCRIPT_ID}"
CONFIG_HOME = Path.home() / ".config"
HILBERT_DIR = CONFIG_HOME / "hilbert"

WRITE_DELAY_MS = 120  # Collects the changes while a slider moves
LIVENESS_INTERVAL_MS = 15000
LOG_LINES = 80

# The same defaults as in main.xml
DEFAULT_IGNORE_CLASSES = (
    "kscreenlocker,sddm,greeter,lockscreen,krunner,yakuake,spectacle,"
    "plasmashell,ksmserver,kded5,org.kde.kscreenlocker_greet,org.kde.plasmashell,"
    "kcalc,pavucontrol,org.kde.polkit-kde-authentication-agent-1,org.kde.kdialog,"
    "org.kde.hilbert.tray"
)
DEFAULT_IGNORE_TITLES = "Desktop — Plasma,Screen Locker,Login Screen,Greeter,Open File,Save File,Authentication"

ESCAPES = {"s": " ", "t": "\t", "n": "\n", "r": "\r", "\\": "\\"}


def unescape(value):
    """Undoes the escaping of KDE's config files, where a line break is stored as \\n."""
    def replace(match):
        code = match.group(1)
        return chr(int(code[1:], 16)) if len(code) == 3 else ESCAPES.get(code, match.group(0))
    return re.sub(r"\\(x[0-9A-Fa-f]{2}|.)", replace, value)


def read_config(name):
    """Reads one of KDE's config files. The result maps each section to its keys and values."""
    config = configparser.ConfigParser(strict=False, interpolation=None, allow_no_value=True)
    config.optionxform = str  # Keys are case-sensitive
    try:
        config.read(CONFIG_HOME / name, encoding="utf-8")
    except (configparser.Error, UnicodeError) as error:
        print(f"Cannot read {name}: {error}")
    return {section: {key: unescape(value or "") for key, value in config.items(section)} for section in config.sections()}


def write_config(file, group, key, value):
    text = str(value).lower() if isinstance(value, bool) else str(value)
    try:
        subprocess.run(["kwriteconfig6", "--file", file, "--group", group, "--key", key, "--", text],
                       stdout=subprocess.DEVNULL, timeout=5)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"Cannot write {key} to {file}: {error}")


def parse(text, default):
    """Converts a value from a config file to the type of the default, or returns the default if it cannot."""
    if text is None:
        return default
    if isinstance(default, bool):
        return {"true": True, "1": True, "false": False, "0": False}.get(text.lower(), default)
    if isinstance(default, (int, float)):
        try:
            return type(default)(text)
        except ValueError:
            return default
    return text


def call_dbus(service, path, method, *args):
    """Calls a D-Bus method without waiting for it. The method includes its interface."""
    interface, _, name = method.rpartition(".")
    message = QDBusMessage.createMethodCall(service, path, interface, name)
    message.setArguments(list(args))
    return QDBusConnection.sessionBus().asyncCall(message)


def call_kwin(path, method, *args):
    return call_dbus("org.kde.KWin", path, method, *args)


class Backend(QObject):
    """Everything that SettingsWindow.qml shows and does."""

    configChanged = pyqtSignal()
    problem = pyqtSignal(str)

    DEFAULTS = {}  # Filled by _setting()

    def _setting(key, default, defaults=DEFAULTS, notify=configChanged):
        """A property for one setting of the KWin script."""
        defaults[key] = default
        return pyqtProperty(type(default), lambda self: self._values[key],
                            lambda self, value: self._change(key, value), notify=notify)

    gapMode = _setting("gapMode", 0)
    globalPadding = _setting("globalPadding", 8)
    simpleOuterGap = _setting("simpleOuterGap", 8)
    simpleInnerGap = _setting("simpleInnerGap", 8)
    customOuterTop = _setting("customOuterTop", 8)
    customOuterBottom = _setting("customOuterBottom", 8)
    customOuterLeft = _setting("customOuterLeft", 8)
    customOuterRight = _setting("customOuterRight", 8)
    customInnerVert = _setting("customInnerVert", 8)
    customInnerHoriz = _setting("customInnerHoriz", 8)

    defaultLayout = _setting("defaultLayout", 0)
    startFloatingDefault = _setting("startFloatingDefault", False)
    cycleDwindle = _setting("cycleDwindle", True)
    cycleColumns = _setting("cycleColumns", True)
    cycleMaster = _setting("cycleMaster", True)
    cycleFloating = _setting("cycleFloating", True)

    animationDuration = _setting("animationDuration", 0)
    morphingLaunchDelay = _setting("morphingLaunchDelay", 0)
    resizeStep = _setting("resizeStep", 40)
    moveStep = _setting("moveStep", 60)
    dragAction = _setting("dragAction", 0)
    watchdogMaxRetries = _setting("watchdogMaxRetries", 20)
    watchdogRetryDelayMs = _setting("watchdogRetryDelayMs", 100)
    floatingCascadeOffset = _setting("floatingCascadeOffset", 32)

    niriSizingMode = _setting("niriSizingMode", 0)
    niriScrollingMode = _setting("niriScrollingMode", 0)
    niriEdgeClamping = _setting("niriEdgeClamping", False)
    windowSpawnPlacement = _setting("windowSpawnPlacement", 1)
    niriWidthOne = _setting("niriWidthOne", 100)
    niriWidthTwo = _setting("niriWidthTwo", 50)
    niriWidthThree = _setting("niriWidthThree", 40)

    useRegexOverrides = _setting("useRegexOverrides", True)
    ignoreClasses = _setting("ignoreClasses", DEFAULT_IGNORE_CLASSES)
    ignoreTitles = _setting("ignoreTitles", DEFAULT_IGNORE_TITLES)
    customShortcuts = _setting("customShortcuts", "")

    osdLogging = _setting("osdLogging", True)
    osdCrashAlerts = _setting("osdCrashAlerts", True)
    osdWatchdog = _setting("osdWatchdog", True)
    osdNotificationStyle = _setting("osdNotificationStyle", 2)

    del _setting

    def __init__(self):
        super().__init__()
        self._values = dict(self.DEFAULTS)
        self._unsaved = {}
        self._log_text = ""
        self._is_running = True
        self._speed = 1.0
        self._effects = {}

        self._write_timer = QTimer(self)
        self._write_timer.setSingleShot(True)
        self._write_timer.setInterval(WRITE_DELAY_MS)
        self._write_timer.timeout.connect(self.save)
        self.load()

    # --- Settings ---

    def load(self):
        """Reads all settings, as they may have been changed in System Settings."""
        self.save()
        kwinrc = read_config("kwinrc")
        stored = kwinrc.get(CONFIG_GROUP, {})
        self._values = {key: parse(stored.get(key), default) for key, default in self.DEFAULTS.items()}
        self._scan_system_settings(kwinrc)
        self.configChanged.emit()

    def _change(self, key, value):
        if self._values[key] == value:
            return
        self._values[key] = value
        self._unsaved[key] = value
        self._write_timer.start()
        self.configChanged.emit()

    def save(self):
        self._write_timer.stop()
        unsaved, self._unsaved = self._unsaved, {}
        for key, value in unsaved.items():
            write_config("kwinrc", CONFIG_GROUP, key, value)

    @pyqtSlot()
    def apply(self):
        """Makes KWin read the settings and rules.json. Hilbert notices this and reloads them by itself."""
        self.save()
        self._pass_on_rules()
        call_kwin("/KWin", "org.kde.KWin.reconfigure")

    def _pass_on_rules(self):
        """KWin does not let scripts read files, so rules.json is copied into kwinrc."""
        try:
            rules = json.loads((HILBERT_DIR / "rules.json").read_text(encoding="utf-8"))
            if not isinstance(rules, dict):
                raise ValueError("the file must start with { and end with }")
            compact = json.dumps(rules, separators=(",", ":"), allow_nan=False)
        except OSError:
            return  # There is no such file
        except (ValueError, RecursionError) as error:
            self.problem.emit(f"rules.json was not loaded, the old rules stay active: {error}")
            return
        write_config("kwinrc", CONFIG_GROUP, "externalRulesJson", compact)

    # --- State of Hilbert ---

    @pyqtProperty(bool, notify=configChanged)
    def isRunning(self):
        return self._is_running

    def set_running(self, running):
        if running != self._is_running:
            self._is_running = running
            self.configChanged.emit()

    @pyqtProperty(str, notify=configChanged)
    def lastLogSummary(self):
        return self._log_text

    @pyqtSlot()
    def refreshLogs(self):
        self._log_text = self._read_log() or "No logs recorded yet..."
        self.configChanged.emit()

    @staticmethod
    def _read_log():
        """The last lines that hilbert-osd logged, or that are in the journal if it does not run."""
        try:
            with open(HILBERT_DIR / "hilbert.log", "rb") as file:
                size = file.seek(0, os.SEEK_END)
                file.seek(max(0, size - 24576))
                text = file.read().decode("utf-8", errors="replace")
        except OSError:
            text = ""
        if not text:
            try:
                text = subprocess.run(
                    ["journalctl", "--user", "-u", "plasma-kwin_wayland", "-n", "200", "--no-pager", "--output=cat"],
                    capture_output=True, encoding="utf-8", errors="replace", timeout=2).stdout
            except (OSError, subprocess.SubprocessError):
                return ""
            text = "\n".join(line for line in text.splitlines() if "hilbert" in line.lower())
        return "\n".join(text.splitlines()[-LOG_LINES:])

    @pyqtSlot(str)
    def triggerShortcut(self, name):
        call_dbus("org.kde.kglobalaccel", "/component/kwin", "org.kde.kglobalaccel.Component.invokeShortcut", name)

    @pyqtSlot()
    def pingOSD(self):
        call_dbus("org.kde.plasmashell", "/org/kde/osdService", "org.kde.osdService.showText",
                  "preferences-system-windows", "Hilbert OSD Active")

    # --- Plasma settings that get in the way of tiling ---

    def _scan_system_settings(self, kwinrc):
        self._speed = parse(read_config("kdeglobals").get("KDE", {}).get("AnimationDurationFactor"), 1.0)
        plugins = kwinrc.get("Plugins", {})
        self._effects = {
            "hilbert_animations": parse(plugins.get("hilbert_animationsEnabled"), False),
            "kwin4_effect_geometry_change": parse(plugins.get("kwin4_effect_geometry_changeEnabled"), False),
            "magiclamp": parse(plugins.get("magiclampEnabled"), False),
            "scale": parse(plugins.get("scaleEnabled"), True),
            "squash": parse(plugins.get("squashEnabled"), True),
        }

    def _set_effects(self, **effects):
        for name, enabled in effects.items():
            write_config("kwinrc", "Plugins", f"{name}Enabled", enabled)
            call_kwin("/Effects", f"org.kde.kwin.Effects.{'loadEffect' if enabled else 'unloadEffect'}", name)
        call_kwin("/KWin", "org.kde.KWin.reconfigure")
        self.rescanSystemSettings()

    @pyqtProperty(float, notify=configChanged)
    def sysAnimDuration(self):
        return self._speed

    @pyqtProperty(bool, notify=configChanged)
    def sysHilbertAnimations(self):
        return self._effects["hilbert_animations"]

    @pyqtProperty(bool, notify=configChanged)
    def sysGeometryChange(self):
        return self._effects["kwin4_effect_geometry_change"]

    @pyqtProperty(bool, notify=configChanged)
    def sysMagicLamp(self):
        return self._effects["magiclamp"]

    @pyqtProperty(bool, notify=configChanged)
    def sysScale(self):
        return self._effects["scale"]

    @pyqtProperty(bool, notify=configChanged)
    def sysSquash(self):
        return self._effects["squash"]

    @pyqtSlot()
    def rescanSystemSettings(self):
        self._scan_system_settings(read_config("kwinrc"))
        self.configChanged.emit()

    @pyqtSlot()
    def fixGlobalAnimationSpeed(self):
        write_config("kdeglobals", "KDE", "AnimationDurationFactor", 0.5)
        self._set_effects()

    @pyqtSlot()
    def fixGeometryChange(self):
        self._set_effects(kwin4_effect_geometry_change=False, hilbert_animations=True)

    @pyqtSlot()
    def fixMagicLamp(self):
        self._set_effects(magiclamp=False)

    @pyqtSlot()
    def fixScaleSquash(self):
        self._set_effects(scale=False, squash=False)

    @pyqtSlot()
    def applyOptimizedSystemSettings(self):
        write_config("kdeglobals", "KDE", "AnimationDurationFactor", 0.5)
        self._set_effects(kwin4_effect_geometry_change=False, hilbert_animations=True,
                          magiclamp=False, scale=False, squash=False)


class TrayApp:
    def __init__(self):
        self.app = QApplication(sys.argv)
        self.app.setDesktopFileName("org.kde.hilbert.tray")
        self.app.setQuitOnLastWindowClosed(False)

        self.backend = Backend()
        self.app.aboutToQuit.connect(self.backend.save)

        self.engine = None
        self.window = None  # Created when it is opened for the first time

        self.menu = QMenu()
        self.action_show = QAction("Open Settings")
        self.action_show.triggered.connect(self.toggle_window)
        self.menu.addAction(self.action_show)
        self.action_quit = QAction("Quit Hilbert Tray")
        self.action_quit.triggered.connect(self.app.quit)
        self.menu.addAction(self.action_quit)

        self.tray_icon = QSystemTrayIcon(QIcon.fromTheme("preferences-desktop-display"))
        self.tray_icon.setToolTip("Hilbert Control Center")
        self.tray_icon.setContextMenu(self.menu)
        self.tray_icon.activated.connect(self.on_tray_activated)
        self.tray_icon.show()
        self.backend.problem.connect(self.show_problem)

        self.missed_probes = 0
        self.probe = None
        self.liveness_timer = QTimer()
        self.liveness_timer.timeout.connect(self.check_liveness)
        self.liveness_timer.start(LIVENESS_INTERVAL_MS)

    def show_problem(self, text):
        self.tray_icon.showMessage("Hilbert", text, QSystemTrayIcon.MessageIcon.Warning)

    def check_liveness(self):
        """Asks KWin whether Hilbert runs. If the user turned it off, nobody needs the tray either."""
        call = call_kwin("/Scripting", "org.kde.kwin.Scripting.isScriptLoaded", SCRIPT_ID)
        self.probe = QDBusPendingCallWatcher(call)
        self.probe.finished.connect(self.on_probed)

    def on_probed(self, watcher):
        reply = QDBusPendingReply(watcher)
        if reply.isError():
            return  # KWin is restarting
        running = bool(reply.value())
        self.backend.set_running(running)
        self.missed_probes = 0 if running else self.missed_probes + 1
        if self.missed_probes >= 2 and not parse(read_config("kwinrc").get("Plugins", {}).get(f"{SCRIPT_ID}Enabled"), False):
            print("Hilbert is turned off, so the tray quits too")
            self.app.quit()

    def create_window(self):
        """Loads the settings window. It takes more memory than the rest of the tray, and most sessions never open it."""
        from PyQt6.QtQml import QQmlApplicationEngine
        self.engine = QQmlApplicationEngine()
        self.engine.rootContext().setContextProperty("backend", self.backend)
        self.engine.load(str(Path(__file__).with_name("SettingsWindow.qml")))
        if not self.engine.rootObjects():
            self.engine = None
            self.show_problem("The settings window could not be loaded. It needs Kirigami, which comes with Plasma.")
            return False
        self.window = self.engine.rootObjects()[0]
        return True

    def toggle_window(self):
        if self.window is None and not self.create_window():
            return
        if self.window.property("visible"):
            self.window.setProperty("visible", False)
            return
        self.backend.load()
        self.backend.refreshLogs()
        self.check_liveness()
        self.window.setProperty("visible", True)
        self.window.requestActivate()

    def on_tray_activated(self, reason):
        if reason == QSystemTrayIcon.ActivationReason.Trigger:
            self.toggle_window()

    def run(self):
        exit_code = self.app.exec()
        # The window must go first, as it uses the backend to the end
        self.window = None
        self.engine = None
        return exit_code


def main():
    HILBERT_DIR.mkdir(parents=True, exist_ok=True)
    lock = open(Path(os.environ.get("XDG_RUNTIME_DIR", HILBERT_DIR)) / "hilbert-tray.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        sys.exit("The Hilbert tray is already running")
    sys.exit(TrayApp().run())


if __name__ == "__main__":
    main()
