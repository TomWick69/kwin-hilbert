#!/usr/bin/env bash
# Installs Hilbert for the current user, or removes it again:
#   ./install.sh              install or upgrade
#   ./install.sh --uninstall  remove Hilbert, but keep ~/.config/hilbert with your rules and logs
# In a source checkout, run "./package.sh --install" instead, which builds hilbert.kwinscript first.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

SCRIPT_ID="org.kde.kwin.hilbert"
CONFIG_GROUP="Script-$SCRIPT_ID"
SCRIPT_DIR="$HOME/.local/share/kwin/scripts/$SCRIPT_ID"
EFFECT_DIR="$HOME/.local/share/kwin/effects/hilbert_animations"
TRAY_DIR="$HOME/.local/share/hilbert/tray"
BIN_DIR="$HOME/.local/bin"
AUTOSTART_DIR="$HOME/.config/autostart"
UNIT_DIR="$HOME/.config/systemd/user"
HILBERT_CONFIG="$HOME/.config/hilbert"
QDBUS_BIN="$(command -v qdbus6 || command -v qdbus-qt6 || true)"

say() { echo "[Hilbert] $*"; }
fail() { echo "[Hilbert] Error: $*" >&2; exit 1; }

# --- KWin ---

kwinrc() { kwriteconfig6 --file kwinrc "$@"; }
scripting() { "$QDBUS_BIN" org.kde.KWin /Scripting "org.kde.kwin.Scripting.$1" "${@:2}" >/dev/null 2>&1; }
effects() { "$QDBUS_BIN" org.kde.KWin /Effects "org.kde.kwin.Effects.$1" "${@:2}" >/dev/null 2>&1; }
forget_shortcut() { "$QDBUS_BIN" org.kde.kglobalaccel /kglobalaccel org.kde.KGlobalAccel.unregister kwin "$1" >/dev/null 2>&1; }
is_kwin_running() { "$QDBUS_BIN" org.kde.KWin /KWin org.freedesktop.DBus.Peer.Ping >/dev/null 2>&1; }
has_user_systemd() { systemctl --user show-environment >/dev/null 2>&1; }

# KWin compiles every build anew and never removes the old results
clear_qml_cache() {
    [ -d "$HOME/.cache/kwin/qmlcache" ] || return 0
    { grep -rlZ "$SCRIPT_ID" "$HOME/.cache/kwin/qmlcache" 2>/dev/null || true; } | xargs -0 -r rm -f
}

# Some old default keys belonged to Plasma, so these actions had no key at all. KWin remembers that, so forget it
# once for the new defaults to apply.
forget_dead_shortcuts() {
    [ "$(kreadconfig6 --file kwinrc --group "$CONFIG_GROUP" --key deadShortcutsForgotten)" != true ] || return 0
    local id
    for id in hilbert_focus_right hilbert_move_right hilbert_increase_width hilbert_pseudotile; do
        if grep -qE "^$id=(none)?," "$HOME/.config/kglobalshortcutsrc" 2>/dev/null; then
            forget_shortcut "$id" || true
        fi
    done
    kwinrc --group "$CONFIG_GROUP" --key deadShortcutsForgotten true
}

# --- Companion programs ---

# Stops a companion program of this user, given its path in the home folder as a pattern
stop_program() {
    local home
    home="$(printf '%s' "$HOME" | sed 's/[][\.*^$+?(){}|]/\\&/g')"
    pkill -u "$(id -u)" -f "^([^ ]*python3 )?$home/$1" || true
}

stop_companions() {
    systemctl --user stop hilbert-osd.service 2>/dev/null || true
    stop_program '\.local/bin/hilbert-(osd|osd\.elf|tray\.elf)$'
    stop_program '\.local/share/hilbert/tray/hilbert_gui\.py'
}

# Starts a program from ~/.local/bin that keeps running after this script ends
start_program() {
    setsid nohup "$BIN_DIR/$1" >> "$HILBERT_CONFIG/$1.log" 2>&1 < /dev/null &
}

remove_old_binaries() { rm -f "$BIN_DIR/hilbert-tray.elf" "$BIN_DIR/hilbert-osd.elf"; }

install_tray() {
    mkdir -p "$TRAY_DIR"
    cp src/tray/hilbert_gui.py src/tray/SettingsWindow.qml "$TRAY_DIR/"
    cat > "$BIN_DIR/hilbert-tray" <<'LAUNCHER'
#!/bin/sh
exec /usr/bin/python3 "$HOME/.local/share/hilbert/tray/hilbert_gui.py" "$@"
LAUNCHER
    chmod +x "$BIN_DIR/hilbert-tray"
    cp export/autostart/hilbert-tray.desktop "$AUTOSTART_DIR/"
    if ! /usr/bin/python3 -c "import PyQt6.QtQml, PyQt6.QtDBus" 2>/dev/null; then
        say "The tray needs PyQt6. Install it with: sudo pacman -S python-pyqt6"
    elif [ -n "${WAYLAND_DISPLAY:-}${DISPLAY:-}" ]; then
        start_program hilbert-tray
    fi
}

install_osd() {
    install -m 755 src/osd/hilbert-osd "$BIN_DIR/hilbert-osd"
    if has_user_systemd; then
        mkdir -p "$UNIT_DIR"
        cp src/osd/systemd/hilbert-osd.service "$UNIT_DIR/"
        rm -f "$AUTOSTART_DIR/hilbert-osd.desktop"
        systemctl --user daemon-reload
        systemctl --user enable --now --quiet hilbert-osd.service || say "hilbert-osd did not start. See: systemctl --user status hilbert-osd"
    else
        cp export/autostart/hilbert-osd.desktop "$AUTOSTART_DIR/"
        start_program hilbert-osd
    fi
}

# --- Main steps ---

check_requirements() {
    [ "$(id -u)" -ne 0 ] || fail "run this as your normal user, not with sudo. Hilbert is installed into your home folder."
    local tool file
    for tool in kpackagetool6 kwriteconfig6 kreadconfig6 python3; do
        command -v "$tool" >/dev/null || fail "$tool was not found. Hilbert needs KDE Plasma 6 and Python 3."
    done
    [ -n "$QDBUS_BIN" ] || fail "qdbus6 was not found. On Arch it is in the package qt6-tools."
    [ "$1" = install ] || return 0
    [ -f hilbert.kwinscript ] || fail "hilbert.kwinscript was not found. In a source checkout, run ./package.sh --install instead."
    for file in src/effect/hilbert_animations/metadata.json src/tray/hilbert_gui.py src/tray/SettingsWindow.qml \
        src/osd/hilbert-osd src/osd/systemd/hilbert-osd.service export/autostart/hilbert-{tray,osd}.desktop; do
        [ -f "$file" ] || fail "$file is missing. Please extract the whole release archive."
    done
}

install_hilbert() {
    mkdir -p "$BIN_DIR" "$AUTOSTART_DIR" "$HILBERT_CONFIG" "$(dirname "$EFFECT_DIR")"

    say "Installing the KWin script..."
    kpackagetool6 --type KWin/Script --upgrade hilbert.kwinscript >/dev/null 2>&1 ||
        kpackagetool6 --type KWin/Script --install hilbert.kwinscript
    kwinrc --group Plugins --key "${SCRIPT_ID}Enabled" true

    say "Installing the animation effect..."
    rm -rf "$EFFECT_DIR"
    cp -r src/effect/hilbert_animations "$EFFECT_DIR"
    kwinrc --group Plugins --key hilbert_animationsEnabled true
    # This effect from the KDE Store animates the same moves. Remember that it was on, for the uninstaller.
    if [ "$(kreadconfig6 --file kwinrc --group Plugins --key kwin4_effect_geometry_changeEnabled)" = true ]; then
        kwinrc --group Plugins --key kwin4_effect_geometry_changeEnabled false
        kwinrc --group "$CONFIG_GROUP" --key restoreGeometryChange true
    fi

    if [ ! -e "$HILBERT_CONFIG/rules.json" ]; then
        cat > "$HILBERT_CONFIG/rules.json" <<'RULES'
{
    "version": "1.0",
    "monitors": {},
    "rules": [],
    "rulesConfig": {
        "extraIgnoreClasses": "",
        "extraIgnoreTitles": ""
    }
}
RULES
    fi

    local running=false main_qml
    if is_kwin_running; then
        running=true
        say "Loading Hilbert into the running session..."
        scripting unloadScript "$SCRIPT_ID" || true
        forget_dead_shortcuts
        clear_qml_cache
        # Every build has its own folder, because KWin keeps using a file that it has already loaded
        main_qml="$(find "$SCRIPT_DIR/contents/ui" -path '*/v*/main.qml' | sort | tail -n 1)"
        scripting loadDeclarativeScript "${main_qml:-$SCRIPT_DIR/contents/ui/main.qml}" "$SCRIPT_ID" || running=false
        scripting start || running=false
        effects unloadEffect kwin4_effect_geometry_change || true
        effects unloadEffect hilbert_animations || true
        effects loadEffect hilbert_animations || true
    fi

    say "Installing the tray and hilbert-osd..."
    stop_companions
    remove_old_binaries
    install_tray
    install_osd

    if $running; then
        say "Done. Hilbert is running."
    else
        say "Done. Hilbert starts when you log in to Plasma the next time."
    fi
}

uninstall_hilbert() {
    say "Removing Hilbert..."
    stop_companions
    systemctl --user disable --quiet hilbert-osd.service 2>/dev/null || true

    if is_kwin_running; then
        scripting unloadScript "$SCRIPT_ID" || true
        effects unloadEffect hilbert_animations || true
        local id
        for id in $("$QDBUS_BIN" org.kde.kglobalaccel /component/kwin shortcutNames 2>/dev/null | grep '^hilbert_'); do
            forget_shortcut "$id" || true
        done
    else
        say "KWin is not running, so its list of shortcuts was not cleaned up."
    fi

    kpackagetool6 --type KWin/Script --remove "$SCRIPT_ID" >/dev/null 2>&1 || true
    rm -rf "$EFFECT_DIR" "$(dirname "$TRAY_DIR")"
    rm -f "$BIN_DIR/hilbert-tray" "$BIN_DIR/hilbert-osd" "$UNIT_DIR/hilbert-osd.service" \
        "$AUTOSTART_DIR/hilbert-tray.desktop" "$AUTOSTART_DIR/hilbert-osd.desktop"
    remove_old_binaries
    clear_qml_cache
    systemctl --user daemon-reload 2>/dev/null || true

    local key
    if [ "$(kreadconfig6 --file kwinrc --group "$CONFIG_GROUP" --key restoreGeometryChange)" = true ]; then
        kwinrc --group Plugins --key kwin4_effect_geometry_changeEnabled true
        effects loadEffect kwin4_effect_geometry_change || true
    fi
    while read -r key; do
        kwinrc --group "$CONFIG_GROUP" --key "$key" --delete
    done < <(sed -n "/^\[$CONFIG_GROUP\]\$/,/^\[/s/^\([A-Za-z]*\)=.*/\1/p" "$HOME/.config/kwinrc" 2>/dev/null)
    kwinrc --group Plugins --key "${SCRIPT_ID}Enabled" --delete
    kwinrc --group Plugins --key hilbert_animationsEnabled --delete

    say "Done. Your rules and logs are still in $HILBERT_CONFIG."
}

case "${1:-}" in
    "") check_requirements install; install_hilbert ;;
    --uninstall) check_requirements uninstall; uninstall_hilbert ;;
    *) echo "Usage: $0 [--uninstall]" >&2; exit 2 ;;
esac
