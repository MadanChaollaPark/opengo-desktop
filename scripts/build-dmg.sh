#!/bin/bash

verified_archive() {
    local name="$1" url="$2" checksum="$3" destination="$downloads/$1"
    if [[ -f "$destination" ]]; then
        if printf '%s  %s\n' "$checksum" "$destination" | shasum -a 256 --status -c -; then
            return 0
        fi
        printf 'Cached %s failed SHA-256 verification. Downloading again.\n' "$name" >&2
    fi

    curl --fail --location --retry 2 --silent --show-error "$url" -o "$stage/$name" || return
    printf '%s  %s\n' "$checksum" "$stage/$name" | shasum -a 256 -c - || return
    mv "$stage/$name" "$destination" || return
    printf '%s  %s\n' "$checksum" "$destination" | shasum -a 256 -c -
}

# Allow the archive checks to run independently of packaging.
if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return; fi

set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
build="$repo/.build"
downloads="$build/downloads"
sources="$build/sources"
dist="$repo/dist"
deployment=14.0
node_version=v24.24.0
katago_commit=fd0723fdbc0e9d82cf269c9630af8c27c57c07c4
katago_archive=katago-v1.18.2.tar.gz
eigen_archive=eigen-3.4.0.tar.gz
node_folder="node-$node_version-darwin-arm64"
read -r opengo_commit < "$repo/vendor/opengo.commit"

[[ "$(uname -s)/$(uname -m)" == Darwin/arm64 ]] || {
    echo "Build on an Apple Silicon Mac with Xcode and CMake." >&2
    exit 1
}
command -v cmake >/dev/null
mkdir -p "$downloads" "$sources" "$dist"
stage="$(mktemp -d "$build/stage.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT

verified_archive "$node_folder.tar.gz" "https://nodejs.org/dist/$node_version/$node_folder.tar.gz" \
    a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14
verified_archive "$katago_archive" "https://codeload.github.com/lightvector/KataGo/tar.gz/$katago_commit" \
    5d663965f8c8886c1022b89565b9f1841045397bf7eb79c5cd57ea5881556a8a
verified_archive "$eigen_archive" "https://gitlab.com/libeigen/eigen/-/archive/3.4.0/$eigen_archive" \
    8586084f71f9bde545ee7fa6d00288b264a2b7ac3607b974e54d13e7162c1c72

extract_source() {
    local name="$1" dest="$sources/$2"
    local checksum
    checksum="$(shasum -a 256 "$downloads/$name" | awk '{print $1}')"
    if [[ ! -f "$dest/.archive-sha" ]] || [[ "$(cat "$dest/.archive-sha")" != "$checksum" ]]; then
        local unpack="$stage/$2"
        mkdir -p "$unpack"
        tar -xzf "$downloads/$name" --strip-components=1 -C "$unpack"
        printf '%s\n' "$checksum" > "$unpack/.archive-sha"
        rm -rf "$dest"
        mv "$unpack" "$dest"
    fi
}
extract_source "$katago_archive" katago
extract_source "$eigen_archive" eigen

cmake -S "$sources/katago/cpp" -B "$build/katago" \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_ARCHITECTURES=arm64 \
    -DCMAKE_OSX_DEPLOYMENT_TARGET="$deployment" -DCMAKE_CXX_FLAGS=-DEIGEN_MPL2_ONLY \
    -DUSE_BACKEND=EIGEN -DUSE_TCMALLOC=OFF -DBUILD_DISTRIBUTED=OFF -DNO_GIT_REVISION=ON \
    -DEIGEN3_INCLUDE_DIRS="$sources/eigen" \
    -DLIBZIP_LIBRARY:FILEPATH= -DLIBZIP_INCLUDE_DIR_ZIP:PATH= -DLIBZIP_INCLUDE_DIR_ZIPCONF:PATH= \
    > "$build/katago-configure.log" 2>&1 || { tail -70 "$build/katago-configure.log" >&2; exit 1; }
cmake --build "$build/katago" --parallel "${BUILD_JOBS:-7}" \
    > "$build/katago-build.log" 2>&1 || { tail -70 "$build/katago-build.log" >&2; exit 1; }

app="$stage/image/OpenGo.app"
contents="$app/Contents"
resources="$contents/Resources"
helpers="$contents/Helpers"
licenses="$resources/Licenses"
mkdir -p "$contents/MacOS" "$helpers" "$licenses" "$resources/opengo"
cp "$repo/src/Info.plist" "$contents/Info.plist"
cp "$repo/src/desktop-server.cjs" "$resources/"
cp "$repo/vendor/opengo.commit" "$resources/upstream.commit"

git init --bare --quiet "$stage/source.git"
git -C "$stage/source.git" fetch --quiet "$repo/vendor/opengo.bundle" 'refs/heads/*:refs/heads/*'
[[ "$(git -C "$stage/source.git" rev-parse "$opengo_commit^{commit}")" == "$opengo_commit" ]]
git -C "$stage/source.git" archive "$opengo_commit" app/server app/web | tar -xf - -C "$resources/opengo"

tar -xzf "$downloads/$node_folder.tar.gz" -C "$stage" "$node_folder/bin/node" "$node_folder/LICENSE"
install -m 755 "$stage/$node_folder/bin/node" "$helpers/node"
install -m 755 "$build/katago/katago" "$helpers/katago"
xcrun strip -x "$helpers/katago"
cp "$stage/$node_folder/LICENSE" "$licenses/Node.js.txt"
cp "$sources/katago/LICENSE" "$licenses/KataGo.txt"
cp "$sources/katago/cpp/external/tclap-1.2.5/COPYING" "$licenses/TCLAP.txt"
cp "$sources/katago/cpp/external/filesystem-1.5.8/LICENSE" "$licenses/Filesystem.txt"
cp "$sources/katago/cpp/external/half-2.2.0/LICENSE.txt" "$licenses/Half.txt"
cp "$sources/eigen/COPYING.MPL2" "$licenses/Eigen-MPL2.txt"
cp "$sources/eigen/COPYING.BSD" "$licenses/Eigen-BSD.txt"
cp "$repo/src/ThirdParty.txt" "$licenses/ThirdParty.txt"

xcrun swiftc -parse-as-library -O -target "arm64-apple-macos$deployment" \
    "$repo/src/OpenGo.swift" -o "$contents/MacOS/OpenGo"
xcrun swift "$repo/src/Icon.swift" "$stage/OpenGo.iconset"
iconutil -c icns "$stage/OpenGo.iconset" -o "$resources/OpenGo.icns"

for binary in "$helpers/node" "$helpers/katago" "$contents/MacOS/OpenGo"; do
    [[ "$(xcrun lipo -archs "$binary")" == arm64 ]]
    if otool -L "$binary" | awk 'NR > 1 { print $1 }' | grep -vE '^(/usr/lib/|/System/Library/)' ; then
        echo "Unexpected non-system library in $binary" >&2
        exit 1
    fi
done

codesign -f -s - "$helpers/node"
codesign -f -s - "$helpers/katago"
codesign -f -s - "$app"
codesign --verify --deep --strict "$app"

ln -s /Applications "$stage/image/Applications"
version="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$contents/Info.plist")"
name="OpenGo-$version-arm64-local-test.dmg"
hdiutil create -volname "OpenGo" -srcfolder "$stage/image" -fs HFS+ -format UDZO "$stage/$name"
hdiutil verify "$stage/$name"
mv "$stage/$name" "$dist/$name"
(cd "$dist" && shasum -a 256 "$name" > "$name.sha256")
printf 'Built %s\n' "$dist/$name"
