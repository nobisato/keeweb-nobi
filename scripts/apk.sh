#!/usr/bin/env bash
# Builds the signed APK for phones (arm64) into release/keeweb-nobi.apk. See docs/android.md.
# Other targets: scripts/apk.sh x86_64
set -euo pipefail
cd "$(dirname "$0")/.."
target=${1:-aarch64}
export ANDROID_HOME=${ANDROID_HOME:-$HOME/Android/Sdk}
export NDK_HOME=${NDK_HOME:-$(ls -d "$ANDROID_HOME"/ndk/* | sort -V | tail -1)}
export JAVA_HOME=${JAVA_HOME:-$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")}
[ -f ~/.keeweb-nobi/keystore.properties ] || { echo "No signing key in ~/.keeweb-nobi, see docs/android.md"; exit 1; }

# The cloud apps' IDs: from the environment, or from this computer's own settings.
own=~/.config/io.github.keewebnobi.app/oauth.json
if [ -z "${NOBI_GOOGLE_CLIENT_ID:-}" ] && [ -f "$own" ]; then
    get() { python3 -c 'import json, sys; print(json.load(open(sys.argv[1])).get(sys.argv[2], {}).get(sys.argv[3], ""))' "$own" "$1" "$2"; }
    NOBI_GOOGLE_CLIENT_ID=$(get google id)
    NOBI_GOOGLE_CLIENT_SECRET=$(get google secret)
    NOBI_MICROSOFT_CLIENT_ID=$(get microsoft id)
fi
export NOBI_GOOGLE_CLIENT_ID=${NOBI_GOOGLE_CLIENT_ID:-} NOBI_GOOGLE_CLIENT_SECRET=${NOBI_GOOGLE_CLIENT_SECRET:-} NOBI_MICROSOFT_CLIENT_ID=${NOBI_MICROSOFT_CLIENT_ID:-}
# Keeps this computer's folder names out of the app.
export RUSTFLAGS="--remap-path-prefix=$HOME=/build"

npx tauri android build --apk --target "$target" --ci
mkdir -p release
apk=release/keeweb-nobi.apk
[ "$target" = aarch64 ] || apk=release/keeweb-nobi-$target.apk
cp src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk "$apk"
"$(ls -d "$ANDROID_HOME"/build-tools/*/apksigner | sort -V | tail -1)" verify --print-certs "$apk" | grep 'SHA-256'
sha256sum "$apk"
