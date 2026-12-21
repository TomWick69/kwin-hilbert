#!/usr/bin/env bash
set -e

echo "[Hilbert Packager] Building distributable KWin Plasma 6 script package..."

BUILD_DIR="build_package"
OUTPUT_FILE="hilbert.kwinscript"

# Clean previous build artifacts
rm -rf "$BUILD_DIR" "$OUTPUT_FILE"
mkdir -p "$BUILD_DIR/contents/code" "$BUILD_DIR/contents/ui" "$BUILD_DIR/contents/config"

# Copy package manifest, config XML, and settings UI
cp src/script/package/metadata.json "$BUILD_DIR/"
cp src/script/package/contents/config/main.xml "$BUILD_DIR/contents/config/"
cp src/script/package/contents/ui/* "$BUILD_DIR/contents/ui/"

# Bundle source modules for QML declarative entrypoint (unique build suffix bypasses KWin's in-memory QQmlEngine URL cache on live-reload)
BUILD_TAG="$(date '+%Y%m%d%H%M%S')"
ENGINE_FILENAME="engine_${BUILD_TAG}.js"
BUNDLE="$BUILD_DIR/contents/code/$ENGINE_FILENAME"
echo "// Hilbert KWin Plasma 6 Script Bundle ($(date '+%Y-%m-%d %H:%M:%S'))" > "$BUNDLE"
cat << 'EOF' >> "$BUNDLE"
var workspace = typeof Workspace !== "undefined" ? Workspace : (typeof globalThis !== "undefined" && globalThis.workspace ? globalThis.workspace : null);
var Workspace = typeof Workspace !== "undefined" ? Workspace : (typeof globalThis !== "undefined" && globalThis.Workspace ? globalThis.Workspace : null);
var Options = typeof Options !== "undefined" ? Options : (typeof globalThis !== "undefined" && globalThis.Options ? globalThis.Options : null);
var options = typeof Options !== "undefined" && Options ? Options : (typeof globalThis !== "undefined" && globalThis.options ? globalThis.options : null);
var KWin = typeof KWin !== "undefined" ? KWin : (typeof globalThis !== "undefined" && globalThis.KWin ? globalThis.KWin : null);
var registerShortcut = typeof globalThis !== "undefined" && globalThis.registerShortcut ? globalThis.registerShortcut : function() {};
var registerScreenEdge = typeof globalThis !== "undefined" && globalThis.registerScreenEdge ? globalThis.registerScreenEdge : function() {};
var assert = typeof globalThis !== "undefined" && globalThis.assert ? globalThis.assert : function(cond, msg) { if (!cond) throw new Error(msg || "Assertion failed"); };
var print = typeof console !== "undefined" && typeof console.warn === "function" ? function(msg) { console.warn(msg); } : (typeof print === "function" ? print : function() {});
if (typeof globalThis !== "undefined") globalThis.print = print;
EOF

for file in \
    src/script/core/Logger.js \
    src/script/utils/WorkspaceUtils.js \
    src/script/utils/TileNodeUtils.js \
    src/script/utils/GeometryUtils.js \
    src/script/utils/WindowFilter.js \
    src/script/core/WindowRegistry.js \
    src/script/core/DirectionalEngine.js \
    src/script/core/EngineInput.js \
    src/script/core/EngineWindowEvents.js \
    src/script/core/EngineRenderer.js \
    src/script/core/EngineDispatcher.js \
    src/script/core/LayoutEngine.js \
    src/script/layouts/niri/NiriGrid.js \
    src/script/layouts/niri/NiriViewport.js \
    src/script/layouts/DwindleLayout.js \
    src/script/layouts/ScrollableNiriLayout.js \
    src/script/layouts/FloatingLayout.js \
    src/script/layouts/MasterStackLayout.js \
    src/script/core/LayoutManager.js \
    src/script/config/ConfigManager.js \
    src/script/config/WindowRuleEngine.js \
    src/bridge/DBusBridge.js \
    src/script/main.js; do
    echo "" >> "$BUNDLE"
    echo "// --- Module: $file ---" >> "$BUNDLE"
    sed -e '/^import /d' -e 's/^export class /class /g' -e 's/^export const /const /g' -e 's/^export function /function /g' "$file" >> "$BUNDLE"
done

# Point packaged main.qml to the cache-busted bundle inside a fresh subdir
mkdir -p "$BUILD_DIR/contents/ui/v${BUILD_TAG}"
cp "$BUNDLE" "$BUILD_DIR/contents/ui/v${BUILD_TAG}/engine.js"
sed "s|../code/engine.js|./engine.js|g" "$BUILD_DIR/contents/ui/main.qml" > "$BUILD_DIR/contents/ui/v${BUILD_TAG}/main.qml"
sed -i "s|../code/engine.js|./v${BUILD_TAG}/engine.js|g" "$BUILD_DIR/contents/ui/main.qml"
cp "$BUNDLE" "$BUILD_DIR/contents/code/engine.js"

# Create non-QML standalone fallback (main.js) and remove unreferenced intermediate bundle copy
sed '/^\.pragma library/d' "$BUNDLE" > "$BUILD_DIR/contents/code/main.js"
rm -f "$BUNDLE"
echo "" >> "$BUILD_DIR/contents/code/main.js"
echo "// Auto-start standalone engine if loaded without QML declarative loader" >> "$BUILD_DIR/contents/code/main.js"
echo "if (typeof startHilbert === 'function' && typeof _hilbertEngine === 'undefined') startHilbert({});" >> "$BUILD_DIR/contents/code/main.js"

# Create the .kwinscript archive (zip archive containing metadata.json at root)
cd "$BUILD_DIR"
zip -r "../$OUTPUT_FILE" metadata.json contents/ > /dev/null
cd ..

rm -rf "$BUILD_DIR"

# Ensure external configuration directory and clean rules.json template exist
CONF_DIR="$HOME/.config/hilbert"
mkdir -p "$CONF_DIR/layouts"

if [ ! -f "$CONF_DIR/rules.json" ]; then
    echo "[Hilbert Packager] Initializing external rules.json in $CONF_DIR..."
    cat << 'EOF' > "$CONF_DIR/rules.json"
{
    "version": "1.0",
    "monitors": {},
    "rules": [],
    "rulesConfig": {
        "extraIgnoreClasses": "",
        "extraIgnoreTitles": ""
    }
}
EOF
fi

echo "[Hilbert Packager] Successfully generated: $OUTPUT_FILE"
echo "[Hilbert Packager] External config directory verified: $CONF_DIR"
echo "To install via CLI:"
echo "  kpackagetool6 --type KWin/Script --install $OUTPUT_FILE"
echo "To upgrade an existing install:"
echo "  kpackagetool6 --type KWin/Script --upgrade $OUTPUT_FILE"

QDBUS_BIN="$(command -v qdbus6 || command -v qdbus-qt6 || echo qdbus6)"

if [ "$1" = "--uninstall" ]; then
    echo "[Hilbert Packager] Uninstalling Hilbert KWin script, effect, and companion service..."
    kpackagetool6 --type KWin/Script --remove org.kde.kwin.hilbert 2>/dev/null || true
    kwriteconfig6 --file kwinrc --group Plugins --key org.kde.kwin.hilbertEnabled false 2>/dev/null || true
    "$QDBUS_BIN" org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript "org.kde.kwin.hilbert" 2>/dev/null || true
    "$QDBUS_BIN" org.kde.KWin /Effects org.kde.kwin.Effects.unloadEffect "hilbert_animations" 2>/dev/null || true
    rm -rf "$HOME/.local/share/kwin/effects/hilbert_animations"
    rm -rf "$HOME/.local/share/hilbert"
    kwriteconfig6 --file kwinrc --group Plugins --key hilbert_animationsEnabled false 2>/dev/null || true
    systemctl --user stop hilbert-osd.service 2>/dev/null || true
    systemctl --user disable hilbert-osd.service 2>/dev/null || true
    rm -f "$HOME/.config/systemd/user/hilbert-osd.service" "$HOME/.local/bin/hilbert-osd" "$HOME/.local/bin/hilbert-tray"
    rm -f "$HOME/.config/autostart/hilbert-tray.desktop" "$HOME/.config/autostart/hilbert-osd.desktop"
    systemctl --user daemon-reload 2>/dev/null || true
    echo "[Hilbert Packager] Uninstalled successfully."
    exit 0
fi

if [ "$1" = "--install" ] || [ "$1" = "--live-reload" ] || [ "$1" = "-r" ] || [ "$1" = "-i" ] || [ "$1" = "--upgrade" ] || [ "$1" = "-u" ] || [ "$1" = "--export" ]; then
    TRAY_INSTALL_DIR="$HOME/.local/share/hilbert/tray"
    echo "[Hilbert Packager] Exporting portable autostart files..."
    mkdir -p export/autostart
    cat << 'EOF' > export/autostart/hilbert-tray.desktop
[Desktop Entry]
Type=Application
Exec=sh -c 'mkdir -p "$HOME/.config/hilbert" && exec "$HOME/.local/bin/hilbert-tray" >> "$HOME/.config/hilbert/hilbert-tray.log" 2>&1'
Hidden=false
NoDisplay=false
Terminal=false
X-GNOME-Autostart-enabled=true
Name=Hilbert Tray Applet
Comment=KWin Tiling Layout and Gaps Controller
Icon=preferences-system-windows
EOF
    cat << 'EOF' > export/autostart/hilbert-osd.desktop
[Desktop Entry]
Type=Application
Exec=sh -c 'exec "$HOME/.local/bin/hilbert-osd"'
Hidden=false
NoDisplay=false
Terminal=false
X-GNOME-Autostart-enabled=true
Name=Hilbert OSD Daemon
Comment=KWin Tiling Crash and Notification Daemon
Icon=dialog-information
EOF

    if [ "$1" = "--export" ]; then
        echo "[Hilbert Packager] Export complete! Skipping installation."
        exit 0
    fi

    echo "[Hilbert Packager] Installing portable Tray Applet into $TRAY_INSTALL_DIR..."
    mkdir -p "$TRAY_INSTALL_DIR" "$HOME/.local/bin" "$HOME/.config/autostart" "$HOME/.config/systemd/user"
    cp src/tray/hilbert_gui.py src/tray/SettingsWindow.qml "$TRAY_INSTALL_DIR/"
    cat << 'EOF' > "$HOME/.local/bin/hilbert-tray"
#!/usr/bin/env bash
exec /usr/bin/python3 "$HOME/.local/share/hilbert/tray/hilbert_gui.py" "$@"
EOF
    chmod +x "$HOME/.local/bin/hilbert-tray"
    cp export/autostart/hilbert-tray.desktop "$HOME/.config/autostart/hilbert-tray.desktop"

    echo "[Hilbert Packager] Installing/Upgrading companion service 'hilbert-osd'..."
    cp src/osd/hilbert-osd "$HOME/.local/bin/hilbert-osd"
    chmod +x "$HOME/.local/bin/hilbert-osd"
    cp src/osd/systemd/hilbert-osd.service "$HOME/.config/systemd/user/hilbert-osd.service"
    systemctl --user daemon-reload 2>/dev/null || true
    systemctl --user enable --now hilbert-osd.service 2>/dev/null || true
    systemctl --user restart hilbert-osd.service 2>/dev/null || true

    echo "[Hilbert Packager] Launching Tray Applet..."
    if ! pgrep -f "hilbert_gui.py" > /dev/null; then
        nohup sh -c 'mkdir -p "$HOME/.config/hilbert" && exec "$HOME/.local/bin/hilbert-tray" >> "$HOME/.config/hilbert/hilbert-tray.log" 2>&1' >/dev/null 2>&1 &
    fi

    echo "[Hilbert Packager] Upgrading installed package via kpackagetool6..."
    kpackagetool6 --type KWin/Script --upgrade "$OUTPUT_FILE" 2>/dev/null || kpackagetool6 --type KWin/Script --install "$OUTPUT_FILE"
    kwriteconfig6 --file kwinrc --group Plugins --key org.kde.kwin.hilbertEnabled true 2>/dev/null || true

    # Sync external rules.json into kwinrc if present and valid
    if [ -f "$CONF_DIR/rules.json" ]; then
        COMPACT_RULES="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(json.dumps(d,separators=(",",":")))' "$CONF_DIR/rules.json" 2>/dev/null || true)"
        if [ -n "$COMPACT_RULES" ]; then
            kwriteconfig6 --file kwinrc --group "Script-org.kde.kwin.hilbert" --key externalRulesJson "$COMPACT_RULES" 2>/dev/null || true
        fi
    fi

    if [ -d "src/effect/hilbert_animations" ]; then
        echo "[Hilbert Packager] Installing companion KWin effect 'hilbert_animations'..."
        mkdir -p "$HOME/.local/share/kwin/effects"
        rm -rf "$HOME/.local/share/kwin/effects/hilbert_animations"
        cp -r src/effect/hilbert_animations "$HOME/.local/share/kwin/effects/hilbert_animations"
        kwriteconfig6 --file kwinrc --group Plugins --key kwin4_effect_geometry_changeEnabled false 2>/dev/null || true
        kwriteconfig6 --file kwinrc --group Plugins --key hilbert_animationsEnabled true 2>/dev/null || true
    fi

    if [ "$1" = "--live-reload" ] || [ "$1" = "-r" ]; then
        echo "[Hilbert Packager] Live-rebooting KWin script 'org.kde.kwin.hilbert' and effect 'hilbert_animations' via D-Bus..."
        # Only prune Hilbert's own cached QML bytecode (never wipe caches for other KWin/Plasma components)
        if [ -d "$HOME/.cache/kwin/qmlcache" ]; then
            grep -rlZ "hilbert" "$HOME/.cache/kwin/qmlcache" 2>/dev/null | xargs -0 -r rm -f 2>/dev/null || true
        fi

        "$QDBUS_BIN" org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript "org.kde.kwin.hilbert" 2>/dev/null || true
        "$QDBUS_BIN" org.kde.KWin /Scripting org.kde.kwin.Scripting.loadDeclarativeScript "$HOME/.local/share/kwin/scripts/org.kde.kwin.hilbert/contents/ui/v${BUILD_TAG}/main.qml" "org.kde.kwin.hilbert"
        "$QDBUS_BIN" org.kde.KWin /Scripting org.kde.kwin.Scripting.start 2>/dev/null || true

        "$QDBUS_BIN" org.kde.KWin /Effects org.kde.kwin.Effects.unloadEffect "kwin4_effect_geometry_change" 2>/dev/null || true
        "$QDBUS_BIN" org.kde.KWin /Effects org.kde.kwin.Effects.unloadEffect "hilbert_animations" 2>/dev/null || true
        "$QDBUS_BIN" org.kde.KWin /Effects org.kde.kwin.Effects.loadEffect "hilbert_animations" 2>/dev/null || true
        echo "[Hilbert Packager] Live-reboot complete!"
    else
        echo "[Hilbert Packager] Upgrade complete! Please remove and re-add in System Settings GUI (or log out and back in) to apply."
    fi
fi
