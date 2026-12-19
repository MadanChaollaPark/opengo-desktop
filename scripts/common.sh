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

finish_package() (
    local name="$1" output file update="$dist/.$1.update" installing=0
    # A failed checksum must leave the last successful build and checksum intact.
    cd "$stage" || return
    shasum -a 256 "$name" > "$name.sha256" || return
    shasum -a 256 --status -c "$name.sha256" || return
    # Serialize replacements of the same artifact, keeping backups on the
    # destination volume until the installed checksum has been checked.
    if ! mkdir "$update"; then
        printf 'Cannot reserve %s. Check for an active build or an interrupted update.\n' "$update" >&2
        return 1
    fi
    finish_update() {
        local status=$? item
        for item in "$name" "$name.sha256"; do
            # A successful rename consumed the candidate. Restore only
            # entries we replaced, leaving untouched destinations alone.
            if (( status && installing )) && [[ ! -f "$update/$item" ]]; then
                if [[ -f "$update/previous-$item" ]]; then
                    mv "$update/previous-$item" "$dist/$item" || return
                else
                    rm -f "$dist/$item" || return
                fi
            fi
            rm -f "$update/$item" "$update/previous-$item" || return
        done
        rmdir "$update"
    }
    trap finish_update EXIT
    for file in "$name" "$name.sha256"; do
        output="$dist/$file"
        if [[ -L "$output" || ( -e "$output" && ! -f "$output" ) ]]; then
            printf 'Expected a regular file at %s\n' "$output" >&2
            return 1
        fi
        if [[ -f "$output" ]]; then
            cp -p "$output" "$update/previous-$file" || return
        fi
        mv "$file" "$update/$file" || return
    done
    installing=1
    mv "$update/$name" "$dist/$name" || return
    mv "$update/$name.sha256" "$dist/$name.sha256" || return
    cd "$dist" || return
    shasum -a 256 --status -c "$name.sha256" || return
    printf 'Built %s\n' "$dist/$name"
)

prepare_sources() {
    # Cache verified downloads only. A stamp on a mutable source tree cannot
    # detect removed headers or changes left by an earlier configure step.
    sources="$stage/sources"
    native="$stage/native"
    mkdir "$sources" "$native"
}

extract_source() {
    local name="$1" dest="$sources/$2"
    mkdir "$dest" || return
    tar -xf "$downloads/$name" --strip-components=1 -C "$dest"
}

prepare_opengo() {
    local source="$stage/source.git" bundle="$repo/vendor/opengo.bundle" head
    opengo_commit="$(<"$repo/vendor/opengo.commit")"
    opengo_commit="${opengo_commit%$'\r'}"
    if [[ ! "$opengo_commit" =~ ^[0-9a-f]{40}$ ]]; then
        echo "Expected a single full commit ID in vendor/opengo.commit." >&2
        return 1
    fi

    # Check in an empty repository so the build cannot depend on local history.
    git init --bare --quiet "$source" || return
    git -C "$source" bundle verify "$bundle" >/dev/null || return
    git -C "$source" -c fetch.fsckObjects=true fetch --quiet --no-tags "$bundle" \
        'refs/heads/main:refs/heads/main' || return
    head="$(git -C "$source" rev-parse --verify 'refs/heads/main^{commit}')" || return
    if [[ "$head" != "$opengo_commit" ]]; then
        printf 'OpenGo bundle main is %s, but vendor/opengo.commit pins %s.\n' "$head" "$opengo_commit" >&2
        return 1
    fi
}

extract_opengo() {
    printf '%s\n' "$opengo_commit" > "$resources/upstream.commit"
    git -C "$stage/source.git" -c core.autocrlf=false archive "$opengo_commit" app/server app/web | tar -xf - -C "$resources/opengo"
}

bundle_resources() {
    local katago_source="$1" model=kata1-b18c384nbt-s9996604416-d4316597426.bin.gz
    local external="$katago_source/cpp/external"
    verified_archive "$model" "https://media.katagotraining.org/uploaded/networks/models/kata1/$model" \
        9d7a6afed8ff5b74894727e156f04f0cd36060a24824892008fbb6e0cba51f1d
    cp "$downloads/$model" "$resources/model.bin.gz"
    cp "$repo/src/Network-License.txt" "$licenses/"
    cp "$repo/src/desktop-server.cjs" "$resources/"
    extract_opengo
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
