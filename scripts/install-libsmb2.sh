#!/usr/bin/env bash
# Builds libsmb2 (LGPL-2.1, https://github.com/sahlberg/libsmb2) as a static library: into the PS5 SDK when
# PS5_PAYLOAD_SDK is set, else for this machine into PREFIX (default /usr/local) for the Linux build.
set -euo pipefail

LIB_COMMIT="${LIBSMB2_COMMIT:-6923153c5ee8feb054649b1dbd02d5d70c24e33b}"

if [[ -n "${PS5_PAYLOAD_SDK:-}" ]]; then
  source "${PS5_PAYLOAD_SDK}/toolchain/prospero.sh"
  cmake=("${PS5_PAYLOAD_SDK}/bin/prospero-cmake")
else
  PREFIX="${PREFIX:-/usr/local}"
  cmake=(cmake)
fi

tmpdir="$(mktemp -d)"
trap 'rm -rf -- "${tmpdir}"' EXIT

curl -sSL -o "${tmpdir}/libsmb2.tar.gz" "https://github.com/sahlberg/libsmb2/archive/${LIB_COMMIT}.tar.gz"
tar xf "${tmpdir}/libsmb2.tar.gz" -C "${tmpdir}"
mkdir "${tmpdir}/build"
cd "${tmpdir}/build"

"${cmake[@]}" "${tmpdir}/libsmb2-${LIB_COMMIT}" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_INSTALL_PREFIX="${PREFIX}" \
  -DBUILD_SHARED_LIBS=OFF \
  -DENABLE_EXAMPLES=OFF \
  -DENABLE_UTILS=OFF \
  -DENABLE_LIBDCERPC=OFF \
  -DENABLE_LIBKRB5=OFF \
  -DENABLE_GSSAPI=OFF \
  -DENABLE_LIBQUIC=OFF \
  -DENABLE_RDMA=OFF

"${MAKE:-make}" -j"$(nproc)"
"${MAKE:-make}" install
echo "libsmb2 installed in ${PREFIX}"
