#!/bin/bash
# Sourced by build-dmg.sh. Build the Metal engine with static third-party
# libraries so that it can run on a Mac without Homebrew.
build_metal() (
    set -euo pipefail
    command -v ninja >/dev/null || { echo "Building Metal requires Ninja." >&2; exit 1; }
    local prefix="$build/metal-deps" jobs="${BUILD_JOBS:-6}"
    verified_archive protobuf-29.3.tar.gz https://codeload.github.com/protocolbuffers/protobuf/tar.gz/refs/tags/v29.3 \
        008a11cc56f9b96679b4c285fd05f46d317d685be3ab524b2a310be0fbad987e
    verified_archive abseil-20240722.1.tar.gz https://codeload.github.com/abseil/abseil-cpp/tar.gz/refs/tags/20240722.1 \
        40cee67604060a7c8794d931538cb55f4d444073e556980c88b6c49bb9b19bb7
    verified_archive pkgconf-2.3.0.tar.xz https://distfiles.ariadne.space/pkgconf/pkgconf-2.3.0.tar.xz \
        3a9080ac51d03615e7c1910a0a2a8df08424892b5f13b0628a204d3fcce0ea8b
    extract_source protobuf-29.3.tar.gz protobuf
    extract_source abseil-20240722.1.tar.gz abseil
    extract_source pkgconf-2.3.0.tar.xz pkgconf
    export PATH="$prefix/bin:$PATH" MACOSX_DEPLOYMENT_TARGET="$deployment"
    export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig" PKG_CONFIG_PATH=
    local flags=(-G Ninja -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_PREFIX_PATH="$prefix"
        -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_STANDARD=17 -DCMAKE_OSX_ARCHITECTURES=arm64
        -DCMAKE_OSX_DEPLOYMENT_TARGET="$deployment" -DBUILD_SHARED_LIBS=OFF
        -DCMAKE_IGNORE_PREFIX_PATH="/opt/homebrew;/usr/local")
    if [[ ! -x "$prefix/bin/pkgconf" ]]; then
        (cd "$sources/pkgconf"; ./configure --prefix="$prefix" --disable-shared; make -j"$jobs"; make install)
    fi
    cmake -S "$sources/abseil" -B "$build/abseil" "${flags[@]}" -DABSL_PROPAGATE_CXX_STD=ON -DABSL_BUILD_TESTING=OFF
    cmake --build "$build/abseil" --target install --parallel "$jobs"
    cmake -S "$sources/protobuf" -B "$build/protobuf" "${flags[@]}" -Dprotobuf_BUILD_TESTS=OFF \
        -Dprotobuf_ABSL_PROVIDER=package -Dprotobuf_BUILD_SHARED_LIBS=OFF
    cmake --build "$build/protobuf" --target install --parallel "$jobs"
    cmake -S "$sources/katago/cpp" -B "$build/metal" "${flags[@]}" -DUSE_BACKEND=METAL \
        -DCMAKE_Swift_FLAGS="-target arm64-apple-macosx$deployment" \
        -DPKG_CONFIG_EXECUTABLE="$prefix/bin/pkgconf" -DUSE_TCMALLOC=OFF -DBUILD_DISTRIBUTED=OFF \
        -DNO_GIT_REVISION=ON -DLIBZIP_LIBRARY:FILEPATH= -DLIBZIP_INCLUDE_DIR_ZIP:PATH= -DLIBZIP_INCLUDE_DIR_ZIPCONF:PATH=
    cmake --build "$build/metal" --parallel "$jobs"
)
