#!/usr/bin/env bash
# Builds libsmb2 (LGPL-2.1, https://github.com/sahlberg/libsmb2) as a static library into the PS5 SDK.
set -euo pipefail

LIB_COMMIT="${LIBSMB2_COMMIT:-6923153c5ee8feb054649b1dbd02d5d70c24e33b}"

if [[ -z "${PS5_PAYLOAD_SDK:-}" ]]; then
  echo "error: PS5_PAYLOAD_SDK is not set" >&2
  exit 1
fi

source "${PS5_PAYLOAD_SDK}/toolchain/prospero.sh"

tmpdir="$(mktemp -d)"
trap 'rm -rf -- "${tmpdir}"' EXIT

curl -sSL -o "${tmpdir}/libsmb2.tar.gz" "https://github.com/sahlberg/libsmb2/archive/${LIB_COMMIT}.tar.gz"
tar xf "${tmpdir}/libsmb2.tar.gz" -C "${tmpdir}"
mkdir "${tmpdir}/build"
cd "${tmpdir}/build"

"${PS5_PAYLOAD_SDK}/bin/prospero-cmake" "${tmpdir}/libsmb2-${LIB_COMMIT}" \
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
echo "libsmb2 installed for ps5-payload-sdk"
