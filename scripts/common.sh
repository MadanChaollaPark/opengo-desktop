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

extract_source() {
    local name="$1" dest="$sources/$2"
    local checksum
    checksum="$(shasum -a 256 "$downloads/$name" | awk '{print $1}')"
    if [[ ! -f "$dest/.archive-sha" ]] || [[ "$(cat "$dest/.archive-sha")" != "$checksum" ]]; then
        local unpack="$stage/$2"
        mkdir -p "$unpack"
        tar -xf "$downloads/$name" --strip-components=1 -C "$unpack"
        printf '%s\n' "$checksum" > "$unpack/.archive-sha"
        rm -rf "$dest"
        mv "$unpack" "$dest"
    fi
}

bundle_resources() {
    local katago_source="$1" model=kata1-b18c384nbt-s9996604416-d4316597426.bin.gz
    local external="$katago_source/cpp/external"
    verified_archive "$model" "https://media.katagotraining.org/uploaded/networks/models/kata1/$model" \
        9d7a6afed8ff5b74894727e156f04f0cd36060a24824892008fbb6e0cba51f1d
    cp "$downloads/$model" "$resources/model.bin.gz"
    cp "$repo/src/Network-License.txt" "$licenses/"
    cp "$repo/src/desktop-server.cjs" "$resources/"
    cp "$repo/vendor/opengo.commit" "$resources/upstream.commit"
    git init --bare --quiet "$stage/source.git"
    git -C "$stage/source.git" fetch --quiet "$repo/vendor/opengo.bundle" 'refs/heads/*:refs/heads/*'
    [[ "$(git -C "$stage/source.git" rev-parse "$opengo_commit^{commit}")" == "$opengo_commit" ]]
    git -C "$stage/source.git" archive "$opengo_commit" app/server app/web | tar -xf - -C "$resources/opengo"
    # The browser needs every imported module. Write the entry page last
    # so an interrupted manifest cannot look like a complete extraction.
    (cd "$resources/opengo/app/web" && shasum -a 256 css/*.css js/*.mjs index.html) > "$resources/web.sha256"

    cp "$katago_source/LICENSE" "$licenses/KataGo.txt"
    cp "$external/tclap-1.2.5/COPYING" "$licenses/TCLAP.txt"
    cp "$external/filesystem-1.5.8/LICENSE" "$licenses/Filesystem.txt"
    cp "$external/half-2.2.0/LICENSE.txt" "$licenses/Half.txt"
    sed -n '1,/^\*\//p' "$external/nlohmann_json/json.hpp" > "$licenses/JSON.txt"
    sed -n '3,/^ \*\//p' "$katago_source/cpp/core/sha2.cpp" > "$licenses/SHA2.txt"
    cp "$sources/eigen/COPYING.MPL2" "$licenses/Eigen-MPL2.txt"
    cp "$sources/eigen/COPYING.BSD" "$licenses/Eigen-BSD.txt"
    cp "$repo/src/ThirdParty.txt" "$licenses/ThirdParty.txt"
}
