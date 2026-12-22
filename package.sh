#!/usr/bin/env bash
# Builds hilbert.kwinscript from the source files:
#   ./package.sh                build only
#   ./package.sh --install      build, install and load it into the running session
#   ./package.sh --live-reload  the same
#   ./package.sh --uninstall    remove Hilbert
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

BUILD_DIR="build_package"
OUTPUT_FILE="hilbert.kwinscript"

# The files are joined in this order and share one scope
MODULES=(
    src/script/core/Logger.js
    src/script/utils/WorkspaceUtils.js
    src/script/utils/TileNodeUtils.js
    src/script/utils/GeometryUtils.js
    src/script/utils/WindowFilter.js
    src/script/core/WindowRegistry.js
    src/script/core/DirectionalEngine.js
    src/script/core/EngineInput.js
    src/script/core/EngineWindowEvents.js
    src/script/core/EngineRenderer.js
    src/script/core/EngineDispatcher.js
    src/script/core/LayoutEngine.js
    src/script/layouts/niri/NiriGrid.js
    src/script/layouts/niri/NiriViewport.js
    src/script/layouts/DwindleLayout.js
    src/script/layouts/ScrollableNiriLayout.js
    src/script/layouts/FloatingLayout.js
    src/script/layouts/MasterStackLayout.js
    src/script/core/LayoutManager.js
    src/script/config/ConfigManager.js
    src/script/config/WindowRuleEngine.js
    src/bridge/DBusBridge.js
    src/script/main.js
)

print_bundle() {
    echo "// Hilbert KWin Plasma 6 Script Bundle ($(date '+%Y-%m-%d %H:%M:%S'))"
    cat <<'JS'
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
JS
    local file
    for file in "${MODULES[@]}"; do
        printf '\n// --- Module: %s ---\n' "$file"
        sed -e '/^import /d' -e 's/^export \(class\|const\|function\) /\1 /' "$file"
    done
}

build() {
    echo "[Hilbert Packager] Building $OUTPUT_FILE..."
    trap 'rm -rf "$BUILD_DIR"' EXIT
    rm -rf "$BUILD_DIR" "$OUTPUT_FILE"

    # KWin keeps using a QML file that it has already loaded, so every build gets its own folder
    local build_tag ui="$BUILD_DIR/contents/ui"
    build_tag="v$(date '+%Y%m%d%H%M%S')"
    mkdir -p "$ui/$build_tag" "$BUILD_DIR/contents/code" "$BUILD_DIR/contents/config"

    cp src/script/package/metadata.json "$BUILD_DIR/"
    cp src/script/package/contents/config/main.xml "$BUILD_DIR/contents/config/"
    cp src/script/package/contents/ui/config.ui "$ui/"
    print_bundle > "$ui/$build_tag/engine.js"
    sed 's|../code/engine.js|./engine.js|g' src/script/package/contents/ui/main.qml > "$ui/$build_tag/main.qml"
    sed "s|../code/engine.js|./$build_tag/engine.js|g" src/script/package/contents/ui/main.qml > "$ui/main.qml"

    # Fallback for loading the script without QML
    {
        cat "$ui/$build_tag/engine.js"
        printf '\n// Auto-start standalone engine if loaded without QML declarative loader\n'
        echo "if (typeof startHilbert === 'function' && typeof _hilbertEngine === 'undefined') startHilbert({});"
    } > "$BUILD_DIR/contents/code/main.js"

    # Python writes the zip archive, as the zip command is often not installed
    (cd "$BUILD_DIR" && python3 -m zipfile -c "../$OUTPUT_FILE" metadata.json contents/)
    echo "[Hilbert Packager] Successfully generated: $PWD/$OUTPUT_FILE"
}

case "${1:-}" in
    "" | --export)
        build
        echo "[Hilbert Packager] Install it with: ./install.sh"
        ;;
    --install | -i | --upgrade | -u | --live-reload | -r)
        build
        ./install.sh
        ;;
    --uninstall)
        ./install.sh --uninstall
        ;;
    *)
        echo "Usage: $0 [--install | --live-reload | --uninstall]" >&2
        exit 2
        ;;
esac
