#!/usr/bin/env bash
set -e

echo "======================================"
echo "  Installing Hilbert & Companions     "
echo "======================================"

QDBUS_BIN="$(command -v qdbus6 || command -v qdbus-qt6 || echo qdbus6)"

# Install KWin Script
if [ -f "hilbert.kwinscript" ]; then
    echo "[1/4] Installing KWin Script..."
    kpackagetool6 -t KWin/Script -u hilbert.kwinscript 2>/dev/null || kpackagetool6 -t KWin/Script -i hilbert.kwinscript
    kwriteconfig6 --file kwinrc --group Plugins --key org.kde.kwin.hilbertEnabled true 2>/dev/null || true
else
    echo "[!] hilbert.kwinscript not found! Run ./package.sh first to build it."
fi

# Install KWin Animation Effect
if [ -d "src/effect/hilbert_animations" ] || [ -d "hilbert_animations" ]; then
    echo "[2/4] Installing KWin Effect 'hilbert_animations'..."
    EFFECT_SRC="src/effect/hilbert_animations"
    [ -d "hilbert_animations" ] && EFFECT_SRC="hilbert_animations"
    mkdir -p "$HOME/.local/share/kwin/effects"
    rm -rf "$HOME/.local/share/kwin/effects/hilbert_animations"
    cp -r "$EFFECT_SRC" "$HOME/.local/share/kwin/effects/hilbert_animations"
    kwriteconfig6 --file kwinrc --group Plugins --key kwin4_effect_geometry_changeEnabled false 2>/dev/null || true
    kwriteconfig6 --file kwinrc --group Plugins --key hilbert_animationsEnabled true 2>/dev/null || true
fi

# Install Companion Executables (supports both prebuilt .elf release binaries and source checkouts)
echo "[3/4] Installing Companion Executables..."
mkdir -p "$HOME/.local/bin" "$HOME/.config/autostart"
TRAY_EXEC=""
OSD_EXEC=""

if [ -f "hilbert-tray.elf" ]; then
    cp hilbert-tray.elf "$HOME/.local/bin/hilbert-tray.elf"
    chmod +x "$HOME/.local/bin/hilbert-tray.elf"
    TRAY_EXEC="$HOME/.local/bin/hilbert-tray.elf"
elif [ -f "src/tray/hilbert_gui.py" ] && [ -f "src/tray/SettingsWindow.qml" ]; then
    mkdir -p "$HOME/.local/share/hilbert/tray"
    cp src/tray/hilbert_gui.py src/tray/SettingsWindow.qml "$HOME/.local/share/hilbert/tray/"
    cat << 'EOF' > "$HOME/.local/bin/hilbert-tray"
#!/usr/bin/env bash
exec /usr/bin/python3 "$HOME/.local/share/hilbert/tray/hilbert_gui.py" "$@"
EOF
    chmod +x "$HOME/.local/bin/hilbert-tray"
    TRAY_EXEC="$HOME/.local/bin/hilbert-tray"
else
    echo "[!] Tray companion files not found; skipping tray installation."
fi

if [ -f "hilbert-osd.elf" ]; then
    cp hilbert-osd.elf "$HOME/.local/bin/hilbert-osd.elf"
    chmod +x "$HOME/.local/bin/hilbert-osd.elf"
    OSD_EXEC="$HOME/.local/bin/hilbert-osd.elf"
elif [ -f "src/osd/hilbert-osd" ]; then
    cp src/osd/hilbert-osd "$HOME/.local/bin/hilbert-osd"
    chmod +x "$HOME/.local/bin/hilbert-osd"
    OSD_EXEC="$HOME/.local/bin/hilbert-osd"
    if [ -f "src/osd/systemd/hilbert-osd.service" ]; then
        mkdir -p "$HOME/.config/systemd/user"
        cp src/osd/systemd/hilbert-osd.service "$HOME/.config/systemd/user/hilbert-osd.service"
        systemctl --user daemon-reload 2>/dev/null || true
        systemctl --user enable --now hilbert-osd.service 2>/dev/null || true
    fi
else
    echo "[!] OSD companion files not found; skipping OSD installation."
fi

# Install Autostart entries ONLY for verified executables
echo "[4/4] Setting up Autostart..."
if [ -n "$TRAY_EXEC" ] && [ -x "$TRAY_EXEC" ]; then
    cat << EOF > "$HOME/.config/autostart/hilbert-tray.desktop"
[Desktop Entry]
Name=Hilbert Tray
Exec=$TRAY_EXEC
Icon=preferences-system-windows
Type=Application
X-KDE-StartupNotify=false
X-KDE-autostart-phase=2
EOF
else
    echo "[!] Skipping hilbert-tray.desktop (no executable installed)."
fi

if [ -n "$OSD_EXEC" ] && [ -x "$OSD_EXEC" ] && [ ! -f "$HOME/.config/systemd/user/hilbert-osd.service" ]; then
    cat << EOF > "$HOME/.config/autostart/hilbert-osd.desktop"
[Desktop Entry]
Name=Hilbert OSD
Exec=$OSD_EXEC
Icon=preferences-system-windows
Type=Application
X-KDE-StartupNotify=false
X-KDE-autostart-phase=2
EOF
elif [ -z "$OSD_EXEC" ]; then
    echo "[!] Skipping hilbert-osd.desktop (no executable installed)."
fi

# Reconfigure KWin
"$QDBUS_BIN" org.kde.KWin /KWin reconfigure 2>/dev/null || true

echo "======================================"
echo "  Installation Complete!              "
echo "  Please Log Out and Log Back In!     "
echo "======================================"
