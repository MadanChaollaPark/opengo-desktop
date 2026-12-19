#!/bin/bash
# Cross-build a portable Windows 10/11 x64 folder. No system Node or GPU SDK.
build_windows_launcher() (
    cd "$repo/src" || return
    x86_64-w64-mingw32-windres OpenGo.rc -O coff -o "$stage/icon.o" || return
    # Keep the PE header independent of the build clock.
    x86_64-w64-mingw32-clang -std=c11 -O2 -Wall -Wextra -Werror -municode -mwindows -s \
        -Wl,--no-insert-timestamp OpenGo.c "$stage/icon.o" -o "$app/OpenGo.exe" -luser32 -lshell32 -lgdi32 -lcomdlg32
)

archive_windows() (
    local name="$1" timestamp tree
    cd "$stage" || return
    # The verified source repository is private to this build. Use its
    # temporary index to sort entries and normalize Windows file modes.
    unset GIT_INDEX_FILE
    export TZ=UTC GIT_ATTR_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
    local git_stage=(git --git-dir=source.git --work-tree=. -c core.autocrlf=false)
    timestamp="$("${git_stage[@]}" show -s --format=%ct "$opengo_commit")" || return
    "${git_stage[@]}" add --force --chmod=-x -- OpenGo || return
    tree="$("${git_stage[@]}" write-tree)" || return
    "${git_stage[@]}" archive --format=zip -6 --mtime="@$timestamp" -o "$name" "$tree" OpenGo
)

if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return; fi

set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
source "$repo/scripts/common.sh"
build="$repo/.build"
downloads="$build/downloads"
dist="$repo/dist"
mkdir -p "$downloads" "$dist"
stage="$(mktemp -d "$build/windows.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
prepare_opengo
prepare_sources
version="$(sed -n 's/.*CFBundleShortVersionString.*<string>\([^<]*\).*/\1/p' "$repo/src/Info.plist")"
[[ -n "$version" ]]
node=node-v24.24.0-win-x64
release=https://github.com/lightvector/KataGo/releases/download/v1.18.1
verified_archive "$node.zip" "https://nodejs.org/dist/v24.24.0/$node.zip" \
    97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc
verified_archive katago-eigen.zip "$release/katago-v1.18.1-eigen-windows-x64%2Bbs50.zip" \
    e299cde01e8394bdb756a627a56fd9fe433f79a5179c8546888d380241796f04
verified_archive katago-opencl.zip "$release/katago-v1.18.1-opencl-windows-x64%2Bbs50.zip" \
    12896c7dd4c418166e17748d3a053cc4b7be72e103f68ff793c3fdc6cb6f3b22
verified_archive katago-v1.18.1.tar.gz https://codeload.github.com/lightvector/KataGo/tar.gz/refs/tags/v1.18.1 \
    011a205c60c22f83008ba92d31f91196640f620edbfc2f09af79ef3f3311750c
verified_archive eigen-3.4.0.tar.gz https://gitlab.com/libeigen/eigen/-/archive/3.4.0/eigen-3.4.0.tar.gz \
    8586084f71f9bde545ee7fa6d00288b264a2b7ac3607b974e54d13e7162c1c72
extract_source katago-v1.18.1.tar.gz katago-windows
extract_source eigen-3.4.0.tar.gz eigen
if [[ "$(uname -s)" == Darwin ]]; then
    verified_archive llvm-mingw-20261202.tar.xz \
        https://github.com/mstorsjo/llvm-mingw/releases/download/20261202/llvm-mingw-20261202-ucrt-macos-universal.tar.xz \
        cbf33e0d169989c45f250c01e22f6db85471def1c53474a9b408419de2f2e4fa
    extract_source llvm-mingw-20261202.tar.xz llvm-mingw
    export PATH="$sources/llvm-mingw/bin:$PATH"
fi
app="$stage/OpenGo"
resources="$app/resources"
licenses="$resources/Licenses"
runtime="$app/runtime"
mkdir -p "$licenses" "$resources/opengo" "$runtime"
bundle_resources "$sources/katago-windows"
cp "$sources/katago-windows/cpp/external/clblast/LICENSE" "$licenses/CLBlast.txt"
unzip -p "$downloads/$node.zip" "$node/node.exe" > "$runtime/node.exe"
unzip -p "$downloads/$node.zip" "$node/LICENSE" > "$licenses/Node.js.txt"
for backend in eigen opencl; do
    unzip -q "$downloads/katago-$backend.zip" katago.exe '*.dll' -d "$runtime/$backend"
done
# Compare the complete extracted runtime before compiling the launcher.
(
    cd "$runtime"
    export LC_ALL=C
    shasum -a 256 eigen/* node.exe opencl/* > "$stage/windows-runtime.sha256"
    diff -u "$repo/scripts/windows-runtime.sha256" "$stage/windows-runtime.sha256"
)
unzip -p "$downloads/katago-eigen.zip" README.txt > "$licenses/KataGo-README.txt"
build_windows_launcher
cp "$repo/tests/sample.sgf" "$app/"
cp "$repo/src/Windows.txt" "$app/README.txt"
name="OpenGo-$version-windows-x64.zip"
archive_windows "$name"
unzip -tq "$stage/$name"
finish_package "$name"
