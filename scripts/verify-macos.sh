#!/bin/bash

verify_macos_binary() {
    local binary="$1" deployment="$2" arch version libraries
    arch="$(xcrun lipo -archs "$binary")" || return
    if [[ "$arch" != arm64 ]]; then
        echo "Expected arm64 in $binary, found $arch." >&2
        return 1
    fi
    version="$(xcrun vtool -show-build "$binary")" || return
    if ! awk -v target="$deployment" '
        BEGIN { split(target, limit, "[.]") }
        $1 == "platform" && toupper($2) != "MACOS" { bad = 1 }
        $1 == "minos" {
            seen = 1
            if ($2 !~ /^[0-9]+\.[0-9]+(\.[0-9]+)?$/) bad = 1
            split($2, parts, "[.]")
            for (i = 1; i <= 3; i++) {
                if (parts[i] + 0 < limit[i] + 0) break
                if (parts[i] + 0 > limit[i] + 0) { bad = 1; break }
            }
        }
        END { exit (!seen || bad) }' <<< "$version"; then
        echo "Invalid minimum macOS version in $binary (expected $deployment or earlier)." >&2
        return 1
    fi

    # Read the complete listing first. An inspection failure or empty result
    # must not look like a successful check with no third-party dependencies.
    libraries="$(otool -L "$binary")" || return
    if ! awk '
        NR > 1 && NF {
            seen = 1
            if ($1 !~ /^\/usr\/lib\// && $1 !~ /^\/System\/Library\//) {
                print $0
                bad = 1
            }
        }
        END { exit (!seen || bad) }' <<< "$libraries" >&2; then
        echo "Missing or unexpected linked libraries in $binary." >&2
        return 1
    fi
}

verify_macos_binaries() {
    local contents="$1" deployment="$2" file
    for file in Helpers/node Helpers/katago Helpers/katago-cpu MacOS/OpenGo; do
        verify_macos_binary "$contents/$file" "$deployment" || return
    done
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    set -euo pipefail
    verify_macos_binaries "$1" "$2"
fi
