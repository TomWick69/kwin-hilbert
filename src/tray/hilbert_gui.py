# SPDX-FileCopyrightText: 2026 Hilbert Contributors
# SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
# SPDX-License-Identifier: GPL-3.0-or-later

import sys
import os
import json
import shutil
import subprocess
import configparser
import threading
from pathlib import Path
from PyQt6.QtCore import QObject, pyqtSlot, pyqtProperty, pyqtSignal, QTimer
from PyQt6.QtGui import QIcon, QAction
from PyQt6.QtQml import QQmlApplicationEngine
from PyQt6.QtWidgets import QApplication, QSystemTrayIcon, QMenu

QDBUS_BIN = shutil.which("qdbus6") or shutil.which("qdbus-qt6") or "qdbus6"

DEFAULT_IGNORE_CLASSES = (
    "kscreenlocker,sddm,greeter,lockscreen,krunner,yakuake,spectacle,"
    "plasmashell,ksmserver,kded5,org.kde.kscreenlocker_greet,org.kde.plasmashell,"
    "kcalc,pavucontrol,org.kde.polkit-kde-authentication-agent-1,org.kde.kdialog,"
    "org.kde.hilbert.tray"
)
DEFAULT_IGNORE_TITLES = (
    "Desktop — Plasma,Desktop,Screen Locker,Login Screen,Greeter,"
    "Open File,Save File,Preferences,Settings,Authentication"
)


def is_hilbert_script_loaded():
    """Authoritative KWin 6 liveness check via Scripting.isScriptLoaded (never relies on stale kglobalaccel)."""
    try:
        res = subprocess.run(
            [QDBUS_BIN, "org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting.isScriptLoaded", "org.kde.kwin.hilbert"],
            capture_output=True, text=True, timeout=3
        )
        if res.returncode != 0:
            return None  # Transient D-Bus / KWin unavailability
        return res.stdout.strip().lower() == "true"
    except Exception:
        return None


class HilbertBackend(QObject):
    configChanged = pyqtSignal()
    toggleWindow = pyqtSignal()

    def __init__(self):
        super().__init__()
        self._kwinrc_path = Path.home() / ".config" / "kwinrc"
        self._kdeglobals_path = Path.home() / ".config" / "kdeglobals"
        self._hilbert_dir = Path.home() / ".config" / "hilbert"
        self._rules_json_path = self._hilbert_dir / "rules.json"
        self._log_file_path = self._hilbert_dir / "hilbert.log"
        self._pending_writes = {}

        self.writeFlushTimer = QTimer()
        self.writeFlushTimer.setSingleShot(True)
        self.writeFlushTimer.setInterval(120)
        self.writeFlushTimer.timeout.connect(self._flush_pending_writes)

        self.reconfigureTimer = QTimer()
        self.reconfigureTimer.setSingleShot(True)
        self.reconfigureTimer.setInterval(200)
        self.reconfigureTimer.timeout.connect(self._do_reconfigure)

        self.sync_from_kwinrc()

    def _read_ini(self, path):
        cfg = configparser.ConfigParser(strict=False, interpolation=None)
        cfg.optionxform = str  # preserve exact KConfig key casing
        try:
            cfg.read(path, encoding="utf-8")
        except Exception:
            pass
        return cfg

    def _get_int(self, section, key, default):
        if section is None:
            return default
        val = section.get(key, "").strip()
        try:
            return int(val) if val else default
        except ValueError:
            return default

    def _get_bool(self, section, key, default):
        if section is None:
            return default
        val = section.get(key, "").strip().lower()
        if val in ("true", "1"):
            return True
        if val in ("false", "0"):
            return False
        return default

    def _get_str(self, section, key, default):
        # Preserve intentionally cleared ("") strings; only fall back to default when key is absent
        if section is None or key not in section:
            return default
        return section.get(key, "").strip()

    def _read_recent_logs(self, max_lines=80):
        # Fast O(1) tail read from rotating hilbert.log
        if self._log_file_path.exists():
            try:
                size = self._log_file_path.stat().st_size
                if size > 0:
                    with open(self._log_file_path, "rb") as f:
                        read_size = min(size, 24576)
                        f.seek(size - read_size)
                        chunk = f.read(read_size).decode("utf-8", errors="replace")
                    lines = [ln for ln in chunk.splitlines() if ln.strip()]
                    if lines:
                        return "\n".join(lines[-max_lines:])
            except Exception:
                pass
        # Fallback: quick journalctl query for Hilbert messages
        try:
            res = subprocess.run(
                ["journalctl", "--user", "-u", "plasma-kwin_wayland", "-n", "120", "--no-pager", "--output=cat"],
                capture_output=True, text=True, timeout=2
            )
            if res.returncode == 0 and res.stdout:
                hilbert_lines = [ln for ln in res.stdout.splitlines() if "hilbert" in ln.lower()]
                if hilbert_lines:
                    return "\n".join(hilbert_lines[-max_lines:])
        except Exception:
            pass
        return ""

    def _sync_rules_json_to_kwinrc(self):
        """Sync valid ~/.config/hilbert/rules.json into kwinrc externalRulesJson so KWin 6 reads it natively."""
        if not self._rules_json_path.exists():
            return
        try:
            raw = self._rules_json_path.read_text(encoding="utf-8").strip()
            if not raw:
                return
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                compact = json.dumps(parsed, separators=(",", ":"))
                self.kwriteconfig("externalRulesJson", compact)
        except Exception:
            pass

    def sync_from_kwinrc(self):
        kwin_cfg = self._read_ini(self._kwinrc_path)
        sec = kwin_cfg["Script-org.kde.kwin.hilbert"] if kwin_cfg.has_section("Script-org.kde.kwin.hilbert") else None

        # Global Gaps
        self._gapMode = self._get_int(sec, "gapMode", 0)
        self._globalPadding = self._get_int(sec, "globalPadding", 8)
        self._simpleOuterGap = self._get_int(sec, "simpleOuterGap", 8)
        self._simpleInnerGap = self._get_int(sec, "simpleInnerGap", 8)
        self._customOuterTop = self._get_int(sec, "customOuterTop", 8)
        self._customOuterBottom = self._get_int(sec, "customOuterBottom", 8)
        self._customOuterLeft = self._get_int(sec, "customOuterLeft", 8)
        self._customOuterRight = self._get_int(sec, "customOuterRight", 8)
        self._customInnerVert = self._get_int(sec, "customInnerVert", 8)
        self._customInnerHoriz = self._get_int(sec, "customInnerHoriz", 8)

        # General
        self._defaultLayout = self._get_int(sec, "defaultLayout", 0)
        self._startFloatingDefault = self._get_bool(sec, "startFloatingDefault", False)
        self._cycleDwindle = self._get_bool(sec, "cycleDwindle", True)
        self._cycleColumns = self._get_bool(sec, "cycleColumns", True)
        self._cycleMaster = self._get_bool(sec, "cycleMaster", True)
        self._cycleFloating = self._get_bool(sec, "cycleFloating", True)

        # Animation & Movement
        self._animationDuration = self._get_int(sec, "animationDuration", 0)
        self._morphingLaunchDelay = self._get_int(sec, "morphingLaunchDelay", 0)
        self._resizeStep = self._get_int(sec, "resizeStep", 40)
        self._moveStep = self._get_int(sec, "moveStep", 60)
        self._dragAction = self._get_int(sec, "dragAction", 0)
        self._watchdogMaxRetries = self._get_int(sec, "watchdogMaxRetries", 20)
        self._watchdogRetryDelayMs = self._get_int(sec, "watchdogRetryDelayMs", 100)
        self._floatingCascadeOffset = self._get_int(sec, "floatingCascadeOffset", 32)

        # Niri
        self._niriSizingMode = self._get_int(sec, "niriSizingMode", 0)
        self._niriScrollingMode = self._get_int(sec, "niriScrollingMode", 0)
        self._niriEdgeClamping = self._get_bool(sec, "niriEdgeClamping", False)
        self._windowSpawnPlacement = self._get_int(sec, "windowSpawnPlacement", 1)
        self._niriWidthOne = max(10, self._get_int(sec, "niriWidthOne", 100))
        self._niriWidthTwo = max(10, self._get_int(sec, "niriWidthTwo", 50))
        self._niriWidthThree = max(10, self._get_int(sec, "niriWidthThree", 40))

        # Rules
        self._useRegexOverrides = self._get_bool(sec, "useRegexOverrides", True)
        self._ignoreClasses = self._get_str(sec, "ignoreClasses", DEFAULT_IGNORE_CLASSES)
        self._ignoreTitles = self._get_str(sec, "ignoreTitles", DEFAULT_IGNORE_TITLES)

        # OSD
        self._osdLogging = self._get_bool(sec, "osdLogging", True)
        self._osdCrashAlerts = self._get_bool(sec, "osdCrashAlerts", True)
        self._osdWatchdog = self._get_bool(sec, "osdWatchdog", True)
        self._osdNotificationStyle = self._get_int(sec, "osdNotificationStyle", 2)

        # Advanced & Live Diagnostics
        self._customShortcuts = self._get_str(sec, "customShortcuts", "")
        live_logs = self._read_recent_logs()
        kcfg_logs = self._get_str(sec, "lastLogSummary", "")
        self._lastLogSummary = live_logs or kcfg_logs or "No logs recorded yet..."

        self.scan_system_settings(kwin_cfg)
        self.configChanged.emit()

    def scan_system_settings(self, kwin_cfg=None):
        kde_cfg = self._read_ini(self._kdeglobals_path)
        try:
            val = kde_cfg.get("KDE", "AnimationDurationFactor", fallback="").strip()
            self._sysAnimDuration = float(val) if val else 1.0
        except Exception:
            self._sysAnimDuration = 1.0

        if kwin_cfg is None:
            kwin_cfg = self._read_ini(self._kwinrc_path)
        plugins = kwin_cfg["Plugins"] if kwin_cfg.has_section("Plugins") else None

        def read_plugin(key, default_enabled=True):
            if plugins is None or key not in plugins:
                return default_enabled
            val = plugins.get(key, "").strip().lower()
            if val in ("false", "0"):
                return False
            if val in ("true", "1"):
                return True
            return default_enabled

        # hilbert_animations replaces built-in kwin4_effect_geometry_change
        self._sysHilbertAnimations = read_plugin("hilbert_animationsEnabled", default_enabled=False)
        self._sysGeometryChange = read_plugin("kwin4_effect_geometry_changeEnabled", default_enabled=False)
        self._sysMagicLamp = read_plugin("magiclampEnabled", default_enabled=False)
        self._sysScale = read_plugin("scaleEnabled", default_enabled=True)
        self._sysSquash = read_plugin("squashEnabled", default_enabled=True)

    def kwriteconfig(self, key, value):
        val_str = str(value).lower() if isinstance(value, bool) else str(value)
        subprocess.run(
            ["kwriteconfig6", "--file", "kwinrc", "--group", "Script-org.kde.kwin.hilbert", "--key", key, val_str],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        )

    def _flush_pending_writes(self):
        if not self._pending_writes:
            return
        batch = dict(self._pending_writes)
        self._pending_writes.clear()
        for key, value in batch.items():
            self.kwriteconfig(key, value)

    @pyqtSlot()
    def trigger_reload(self):
        self._flush_pending_writes()
        self._sync_rules_json_to_kwinrc()
        self.reconfigureTimer.start()

    def _do_reconfigure(self):
        self._flush_pending_writes()
        subprocess.run([QDBUS_BIN, "org.kde.KWin", "/KWin", "reconfigure"], capture_output=True)
        subprocess.run([QDBUS_BIN, "org.kde.kglobalaccel", "/component/kwin", "invokeShortcut", "hilbert_reload_config"], capture_output=True)

    def _update_val(self, key, attr_name, val):
        if getattr(self, attr_name) != val:
            setattr(self, attr_name, val)
            self._pending_writes[key] = val
            self.writeFlushTimer.start()
            self.configChanged.emit()

    # --- Properties ---

    # Gaps
    @pyqtProperty(int, notify=configChanged)
    def gapMode(self): return self._gapMode
    @gapMode.setter
    def gapMode(self, val): self._update_val("gapMode", "_gapMode", val)

    @pyqtProperty(int, notify=configChanged)
    def globalPadding(self): return self._globalPadding
    @globalPadding.setter
    def globalPadding(self, val): self._update_val("globalPadding", "_globalPadding", val)
    @pyqtProperty(int, notify=configChanged)
    def simpleOuterGap(self): return self._simpleOuterGap
    @simpleOuterGap.setter
    def simpleOuterGap(self, val): self._update_val("simpleOuterGap", "_simpleOuterGap", val)
    @pyqtProperty(int, notify=configChanged)
    def simpleInnerGap(self): return self._simpleInnerGap
    @simpleInnerGap.setter
    def simpleInnerGap(self, val): self._update_val("simpleInnerGap", "_simpleInnerGap", val)
    @pyqtProperty(int, notify=configChanged)
    def customOuterTop(self): return self._customOuterTop
    @customOuterTop.setter
    def customOuterTop(self, val): self._update_val("customOuterTop", "_customOuterTop", val)
    @pyqtProperty(int, notify=configChanged)
    def customOuterBottom(self): return self._customOuterBottom
    @customOuterBottom.setter
    def customOuterBottom(self, val): self._update_val("customOuterBottom", "_customOuterBottom", val)
    @pyqtProperty(int, notify=configChanged)
    def customOuterLeft(self): return self._customOuterLeft
    @customOuterLeft.setter
    def customOuterLeft(self, val): self._update_val("customOuterLeft", "_customOuterLeft", val)
    @pyqtProperty(int, notify=configChanged)
    def customOuterRight(self): return self._customOuterRight
    @customOuterRight.setter
    def customOuterRight(self, val): self._update_val("customOuterRight", "_customOuterRight", val)
    @pyqtProperty(int, notify=configChanged)
    def customInnerVert(self): return self._customInnerVert
    @customInnerVert.setter
    def customInnerVert(self, val): self._update_val("customInnerVert", "_customInnerVert", val)
    @pyqtProperty(int, notify=configChanged)
    def customInnerHoriz(self): return self._customInnerHoriz
    @customInnerHoriz.setter
    def customInnerHoriz(self, val): self._update_val("customInnerHoriz", "_customInnerHoriz", val)

    # General
    @pyqtProperty(int, notify=configChanged)
    def defaultLayout(self): return self._defaultLayout
    @defaultLayout.setter
    def defaultLayout(self, val): self._update_val("defaultLayout", "_defaultLayout", val)
    @pyqtProperty(bool, notify=configChanged)
    def startFloatingDefault(self): return self._startFloatingDefault
    @startFloatingDefault.setter
    def startFloatingDefault(self, val): self._update_val("startFloatingDefault", "_startFloatingDefault", val)
    @pyqtProperty(bool, notify=configChanged)
    def cycleDwindle(self): return self._cycleDwindle
    @cycleDwindle.setter
    def cycleDwindle(self, val): self._update_val("cycleDwindle", "_cycleDwindle", val)
    @pyqtProperty(bool, notify=configChanged)
    def cycleColumns(self): return self._cycleColumns
    @cycleColumns.setter
    def cycleColumns(self, val): self._update_val("cycleColumns", "_cycleColumns", val)
    @pyqtProperty(bool, notify=configChanged)
    def cycleMaster(self): return self._cycleMaster
    @cycleMaster.setter
    def cycleMaster(self, val): self._update_val("cycleMaster", "_cycleMaster", val)
    @pyqtProperty(bool, notify=configChanged)
    def cycleFloating(self): return self._cycleFloating
    @cycleFloating.setter
    def cycleFloating(self, val): self._update_val("cycleFloating", "_cycleFloating", val)

    # Animation & Movement
    @pyqtProperty(int, notify=configChanged)
    def animationSpeed(self): return self._animationDuration
    @animationSpeed.setter
    def animationSpeed(self, val): self._update_val("animationDuration", "_animationDuration", val)
    @pyqtProperty(int, notify=configChanged)
    def morphingLaunchDelay(self): return self._morphingLaunchDelay
    @morphingLaunchDelay.setter
    def morphingLaunchDelay(self, val): self._update_val("morphingLaunchDelay", "_morphingLaunchDelay", val)
    @pyqtProperty(int, notify=configChanged)
    def resizeStep(self): return self._resizeStep
    @resizeStep.setter
    def resizeStep(self, val): self._update_val("resizeStep", "_resizeStep", val)
    @pyqtProperty(int, notify=configChanged)
    def moveStep(self): return self._moveStep
    @moveStep.setter
    def moveStep(self, val): self._update_val("moveStep", "_moveStep", val)
    @pyqtProperty(int, notify=configChanged)
    def dragAction(self): return self._dragAction
    @dragAction.setter
    def dragAction(self, val): self._update_val("dragAction", "_dragAction", val)

    @pyqtProperty(int, notify=configChanged)
    def watchdogMaxRetries(self): return self._watchdogMaxRetries
    @watchdogMaxRetries.setter
    def watchdogMaxRetries(self, val): self._update_val("watchdogMaxRetries", "_watchdogMaxRetries", val)
    @pyqtProperty(int, notify=configChanged)
    def watchdogRetryDelayMs(self): return self._watchdogRetryDelayMs
    @watchdogRetryDelayMs.setter
    def watchdogRetryDelayMs(self, val): self._update_val("watchdogRetryDelayMs", "_watchdogRetryDelayMs", val)
    @pyqtProperty(int, notify=configChanged)
    def floatingCascadeOffset(self): return self._floatingCascadeOffset
    @floatingCascadeOffset.setter
    def floatingCascadeOffset(self, val): self._update_val("floatingCascadeOffset", "_floatingCascadeOffset", val)

    # Niri
    @pyqtProperty(int, notify=configChanged)
    def niriSizingMode(self): return self._niriSizingMode
    @niriSizingMode.setter
    def niriSizingMode(self, val): self._update_val("niriSizingMode", "_niriSizingMode", val)
    @pyqtProperty(int, notify=configChanged)
    def niriScrollingMode(self): return self._niriScrollingMode
    @niriScrollingMode.setter
    def niriScrollingMode(self, val): self._update_val("niriScrollingMode", "_niriScrollingMode", val)
    @pyqtProperty(bool, notify=configChanged)
    def niriEdgeClamping(self): return self._niriEdgeClamping
    @niriEdgeClamping.setter
    def niriEdgeClamping(self, val): self._update_val("niriEdgeClamping", "_niriEdgeClamping", val)
    @pyqtProperty(int, notify=configChanged)
    def windowSpawnPlacement(self): return self._windowSpawnPlacement
    @windowSpawnPlacement.setter
    def windowSpawnPlacement(self, val): self._update_val("windowSpawnPlacement", "_windowSpawnPlacement", val)
    @pyqtProperty(int, notify=configChanged)
    def niriWidthOne(self): return self._niriWidthOne
    @niriWidthOne.setter
    def niriWidthOne(self, val): self._update_val("niriWidthOne", "_niriWidthOne", max(10, min(100, val)))
    @pyqtProperty(int, notify=configChanged)
    def niriWidthTwo(self): return self._niriWidthTwo
    @niriWidthTwo.setter
    def niriWidthTwo(self, val): self._update_val("niriWidthTwo", "_niriWidthTwo", max(10, min(100, val)))
    @pyqtProperty(int, notify=configChanged)
    def niriWidthThree(self): return self._niriWidthThree
    @niriWidthThree.setter
    def niriWidthThree(self, val): self._update_val("niriWidthThree", "_niriWidthThree", max(10, min(100, val)))

    # Rules
    @pyqtProperty(bool, notify=configChanged)
    def useRegexOverrides(self): return self._useRegexOverrides
    @useRegexOverrides.setter
    def useRegexOverrides(self, val): self._update_val("useRegexOverrides", "_useRegexOverrides", val)
    @pyqtProperty(str, notify=configChanged)
    def ignoreClasses(self): return self._ignoreClasses
    @ignoreClasses.setter
    def ignoreClasses(self, val): self._update_val("ignoreClasses", "_ignoreClasses", val)
    @pyqtProperty(str, notify=configChanged)
    def ignoreTitles(self): return self._ignoreTitles
    @ignoreTitles.setter
    def ignoreTitles(self, val): self._update_val("ignoreTitles", "_ignoreTitles", val)

    # OSD
    @pyqtProperty(bool, notify=configChanged)
    def osdLogging(self): return self._osdLogging
    @osdLogging.setter
    def osdLogging(self, val): self._update_val("osdLogging", "_osdLogging", val)
    @pyqtProperty(bool, notify=configChanged)
    def osdCrashAlerts(self): return self._osdCrashAlerts
    @osdCrashAlerts.setter
    def osdCrashAlerts(self, val): self._update_val("osdCrashAlerts", "_osdCrashAlerts", val)
    @pyqtProperty(bool, notify=configChanged)
    def osdWatchdog(self): return self._osdWatchdog
    @osdWatchdog.setter
    def osdWatchdog(self, val): self._update_val("osdWatchdog", "_osdWatchdog", val)
    @pyqtProperty(int, notify=configChanged)
    def osdNotificationStyle(self): return self._osdNotificationStyle
    @osdNotificationStyle.setter
    def osdNotificationStyle(self, val): self._update_val("osdNotificationStyle", "_osdNotificationStyle", val)

    @pyqtProperty(bool, notify=configChanged)
    def isPaused(self):
        return getattr(self, "_isPaused", False)

    @isPaused.setter
    def isPaused(self, value):
        self._isPaused = value
        self.configChanged.emit()

    # Advanced
    @pyqtProperty(str, notify=configChanged)
    def customShortcuts(self): return self._customShortcuts
    @customShortcuts.setter
    def customShortcuts(self, val): self._update_val("customShortcuts", "_customShortcuts", val)
    @pyqtProperty(str, notify=configChanged)
    def lastLogSummary(self): return self._lastLogSummary

    @pyqtSlot()
    def refreshLogs(self):
        live = self._read_recent_logs()
        self._lastLogSummary = live or "No logs recorded yet..."
        self.configChanged.emit()

    # --- System Diagnostics Properties ---
    @pyqtProperty(float, notify=configChanged)
    def sysAnimDuration(self): return self._sysAnimDuration
    @pyqtProperty(bool, notify=configChanged)
    def sysHilbertAnimations(self): return self._sysHilbertAnimations
    @pyqtProperty(bool, notify=configChanged)
    def sysGeometryChange(self): return self._sysGeometryChange
    @pyqtProperty(bool, notify=configChanged)
    def sysMagicLamp(self): return self._sysMagicLamp
    @pyqtProperty(bool, notify=configChanged)
    def sysScale(self): return self._sysScale
    @pyqtProperty(bool, notify=configChanged)
    def sysSquash(self): return self._sysSquash

    @pyqtSlot()
    def rescanSystemSettings(self):
        self.scan_system_settings()
        self.configChanged.emit()

    @pyqtSlot()
    def applyOptimizedSystemSettings(self):
        subprocess.run(["kwriteconfig6", "--file", "kdeglobals", "--group", "KDE", "--key", "AnimationDurationFactor", "0.5"])
        subprocess.run(["kwriteconfig6", "--file", "kwinrc", "--group", "Plugins", "--key", "kwin4_effect_geometry_changeEnabled", "false"])
        subprocess.run(["kwriteconfig6", "--file", "kwinrc", "--group", "Plugins", "--key", "hilbert_animationsEnabled", "true"])
        subprocess.run(["kwriteconfig6", "--file", "kwinrc", "--group", "Plugins", "--key", "magiclampEnabled", "false"])
        subprocess.run(["kwriteconfig6", "--file", "kwinrc", "--group", "Plugins", "--key", "scaleEnabled", "false"])
        subprocess.run(["kwriteconfig6", "--file", "kwinrc", "--group", "Plugins", "--key", "squashEnabled", "false"])
        subprocess.run([QDBUS_BIN, "org.kde.KWin", "/Effects", "org.kde.kwin.Effects.unloadEffect", "kwin4_effect_geometry_change"], capture_output=True)
        subprocess.run([QDBUS_BIN, "org.kde.KWin", "/Effects", "org.kde.kwin.Effects.loadEffect", "hilbert_animations"], capture_output=True)
        subprocess.run([QDBUS_BIN, "org.kde.KWin", "/KWin", "reconfigure"], capture_output=True)
        self.rescanSystemSettings()

    @pyqtSlot()
    def fixGlobalAnimationSpeed(self):
        subprocess.run(["kwriteconfig6", "--file", "kdeglobals", "--group", "KDE", "--key", "AnimationDurationFactor", "0.5"])
        subprocess.run([QDBUS_BIN, "org.kde.KWin", "/KWin", "reconfigure"], capture_output=True)
        self.rescanSystemSettings()

    @pyqtSlot()
    def fixGeometryChange(self):
        # Disable conflicting built-in geometry_change and enable Hilbert's dedicated hilbert_animations effect
        subprocess.run(["kwriteconfig6", "--file", "kwinrc", "--group", "Plugins", "--key", "kwin4_effect_geometry_changeEnabled", "false"])
        subprocess.run(["kwriteconfig6", "--file", "kwinrc", "--group", "Plugins", "--key", "hilbert_animationsEnabled", "true"])
        subprocess.run([QDBUS_BIN, "org.kde.KWin", "/Effects", "org.kde.kwin.Effects.unloadEffect", "kwin4_effect_geometry_change"], capture_output=True)
        subprocess.run([QDBUS_BIN, "org.kde.KWin", "/Effects", "org.kde.kwin.Effects.loadEffect", "hilbert_animations"], capture_output=True)
        subprocess.run([QDBUS_BIN, "org.kde.KWin", "/KWin", "reconfigure"], capture_output=True)
        self.rescanSystemSettings()

    @pyqtSlot()
    def fixMagicLamp(self):
        subprocess.run(["kwriteconfig6", "--file", "kwinrc", "--group", "Plugins", "--key", "magiclampEnabled", "false"])
        subprocess.run([QDBUS_BIN, "org.kde.KWin", "/KWin", "reconfigure"], capture_output=True)
        self.rescanSystemSettings()

    @pyqtSlot()
    def fixScaleSquash(self):
        subprocess.run(["kwriteconfig6", "--file", "kwinrc", "--group", "Plugins", "--key", "scaleEnabled", "false"])
        subprocess.run(["kwriteconfig6", "--file", "kwinrc", "--group", "Plugins", "--key", "squashEnabled", "false"])
        subprocess.run([QDBUS_BIN, "org.kde.KWin", "/KWin", "reconfigure"], capture_output=True)
        self.rescanSystemSettings()

    @pyqtSlot()
    def pingOSD(self):
        subprocess.Popen(
            [QDBUS_BIN, "org.kde.plasmashell", "/org/kde/osdService", "org.kde.osdService.showText", "preferences-system-windows", "Hilbert OSD Active"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        )

    @pyqtSlot()
    def toggle_pause(self):
        self.triggerShortcut("hilbert_toggle_pause")

    @pyqtSlot(str)
    def triggerShortcut(self, shortcut_name):
        subprocess.Popen(
            [QDBUS_BIN, "org.kde.kglobalaccel", "/component/kwin", "invokeShortcut", shortcut_name],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        )


class HilbertTrayApp:
    def __init__(self):
        self.app = QApplication(sys.argv)
        self.app.setDesktopFileName("org.kde.hilbert.tray")
        self.app.setQuitOnLastWindowClosed(False)

        self.backend = HilbertBackend()

        self.engine = QQmlApplicationEngine()
        self.engine.rootContext().setContextProperty("backend", self.backend)

        qml_file = os.path.join(os.path.dirname(__file__), "SettingsWindow.qml")
        self.engine.load(qml_file)

        if not self.engine.rootObjects():
            print("Failed to load QML layout!")
            sys.exit(-1)

        self.window = self.engine.rootObjects()[0]

        self.tray_icon = QSystemTrayIcon()
        self.tray_icon.setIcon(QIcon.fromTheme("preferences-desktop-display"))
        self.tray_icon.setToolTip("Hilbert Control Center")

        self.menu = QMenu()
        self.action_show = QAction("Open Settings")
        self.action_show.triggered.connect(self.toggle_window)
        self.menu.addAction(self.action_show)

        self.action_quit = QAction("Quit Hilbert Tray")
        self.action_quit.triggered.connect(self.app.quit)
        self.menu.addAction(self.action_quit)

        self.tray_icon.setContextMenu(self.menu)
        self.tray_icon.activated.connect(self.on_tray_activated)
        self.tray_icon.show()

        self.missed_pings = 0
        self.app.aboutToQuit.connect(self.backend._flush_pending_writes)
        self.liveness_timer = QTimer()
        self.liveness_timer.timeout.connect(self.check_liveness)
        self.liveness_timer.start(15000)

    def check_liveness(self):
        def _probe():
            loaded = is_hilbert_script_loaded()
            if loaded is False:
                self.missed_pings += 1
                if self.missed_pings >= 2:  # 30 seconds confirmed unloaded
                    print("[Hilbert Tray] Hilbert script not loaded. Auto-terminating to save memory.")
                    subprocess.Popen(
                        ["notify-send", "Hilbert Daemons Offline", "Hilbert not running, terminating tray...", "-i", "dialog-error", "-u", "critical"],
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
                    )
                    QTimer.singleShot(0, self.app.quit)
            elif loaded is True:
                self.missed_pings = 0
        threading.Thread(target=_probe, daemon=True).start()

    def toggle_window(self):
        if self.window.property("visible"):
            self.window.setProperty("visible", False)
        else:
            self.backend.sync_from_kwinrc()
            self.window.setProperty("visible", True)
            self.window.requestActivate()

    def on_tray_activated(self, reason):
        if reason == QSystemTrayIcon.ActivationReason.Trigger:
            self.toggle_window()

    def run(self):
        sys.exit(self.app.exec())


if __name__ == "__main__":
    tray = HilbertTrayApp()
    tray.run()
