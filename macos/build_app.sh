#!/bin/bash
# Builds macos/dist/Unrosetta.app for this Mac. It runs the client from this checkout.
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd)"
app="$script_dir/dist/Unrosetta.app"

write_info_plist() {
    local node_path client_path
    node_path="$(cd "$script_dir/.." && node -p process.execPath)"
    client_path="$(cd "$script_dir/../packages/client/src" && pwd)/cli.ts"
    cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
    <key>CFBundleExecutable</key><string>Unrosetta</string>
    <key>CFBundleIdentifier</key><string>org.unrosetta.app</string>
    <key>CFBundleName</key><string>Unrosetta</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>0.1.0</string>
    <key>LSMinimumSystemVersion</key><string>14.0</string>
    <key>NSDesktopFolderUsageDescription</key><string>Unrosetta looks for Intel-only applications on your desktop.</string>
    <key>NSDownloadsFolderUsageDescription</key><string>Unrosetta looks for Intel-only applications in your downloads.</string>
    <key>UnrosettaClientPath</key><string>$client_path</string>
    <key>UnrosettaNodePath</key><string>$node_path</string>
</dict></plist>
PLIST
}

swift build --package-path "$script_dir" --configuration release
mkdir -p "$app/Contents/MacOS"
cp "$script_dir/.build/release/Unrosetta" "$app/Contents/MacOS/Unrosetta"
write_info_plist
codesign --force --sign - "$app"
echo "OK built $app"
