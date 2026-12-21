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
    echo "[!] hilbert.kwinscript not found! Skipping..."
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

# Install Binaries
echo "[3/4] Installing Companion Binaries..."
mkdir -p "$HOME/.local/bin"
cp hilbert-tray.elf "$HOME/.local/bin/" 2>/dev/null || true
cp hilbert-osd.elf "$HOME/.local/bin/" 2>/dev/null || true
chmod +x "$HOME/.local/bin/hilbert-tray.elf" 2>/dev/null || true
chmod +x "$HOME/.local/bin/hilbert-osd.elf" 2>/dev/null || true

# Install Autostart entries
echo "[4/4] Setting up Autostart..."
mkdir -p "$HOME/.config/autostart"
cat << EOF > "$HOME/.config/autostart/hilbert-tray.desktop"
[Desktop Entry]
Name=Hilbert Tray
Exec=$HOME/.local/bin/hilbert-tray.elf
Icon=preferences-system-windows
Type=Application
X-KDE-StartupNotify=false
X-KDE-autostart-phase=2
EOF

cat << EOF > "$HOME/.config/autostart/hilbert-osd.desktop"
[Desktop Entry]
Name=Hilbert OSD
Exec=$HOME/.local/bin/hilbert-osd.elf
Icon=preferences-system-windows
Type=Application
X-KDE-StartupNotify=false
X-KDE-autostart-phase=2
EOF

# Reconfigure KWin
"$QDBUS_BIN" org.kde.KWin /KWin reconfigure || true

echo "======================================"
echo "  Installation Complete!              "
echo "  Please Log Out and Log Back In!     "
echo "======================================"
