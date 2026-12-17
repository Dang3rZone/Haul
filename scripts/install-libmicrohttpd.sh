#!/usr/bin/env bash
# Based on install-libmicrohttpd.sh from ps5-web-file-manager by owendswang (GPL-3.0).
set -euo pipefail

LIB_VER="${LIBMICROHTTPD_VERSION:-1.0.1}"
# The SHA-256 of 1.0.1's tarball, which every download and kept copy must match. Another version needs its own.
LIB_SHA256="${LIBMICROHTTPD_SHA256:-a89e09fc9b4de34dde19f4fcb4faaa1ce10299b9908db1132bbfa1de47882b94}"
# Tried in order: any GNU mirror, GNU itself, then Debian's copy of the same tarball (ftp.gnu.org timed out in CI).
if [[ -n "${LIBMICROHTTPD_URL:-}" ]]; then
  LIB_URLS=("${LIBMICROHTTPD_URL}")
else
  LIB_URLS=(
    "https://ftpmirror.gnu.org/libmicrohttpd/libmicrohttpd-${LIB_VER}.tar.gz"
    "https://ftp.gnu.org/gnu/libmicrohttpd/libmicrohttpd-${LIB_VER}.tar.gz"
    "https://deb.debian.org/debian/pool/main/libm/libmicrohttpd/libmicrohttpd_${LIB_VER}.orig.tar.gz"
  )
fi
# Where the tarball is kept: used when it's there, else downloaded there (CI keeps it in its cache).
LIB_TARBALL="${LIBMICROHTTPD_TARBALL:-}"

if [[ -z "${PS5_PAYLOAD_SDK:-}" ]]; then
  echo "error: PS5_PAYLOAD_SDK is not set" >&2
  exit 1
fi

source "${PS5_PAYLOAD_SDK}/toolchain/prospero.sh"

if "${PS5_PAYLOAD_SDK}/bin/prospero-pkg-config" --exists libmicrohttpd; then
  echo "libmicrohttpd is already available in PS5_PAYLOAD_SDK"
  exit 0
fi

tmpdir="$(mktemp -d)"
trap 'rm -rf -- "${tmpdir}"' EXIT

fetch() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --connect-timeout 20 --retry 2 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 20 -t 3 -O "$2" "$1"
  else
    echo "error: install curl or wget, or set LIBMICROHTTPD_TARBALL" >&2
    exit 1
  fi
}

check() {
  echo "${LIB_SHA256}  $1" | sha256sum -c --status -
}

archive="${LIB_TARBALL:-${tmpdir}/libmicrohttpd-${LIB_VER}.tar.gz}"
if [[ ! -s "${archive}" ]]; then
  mkdir -p "$(dirname "${archive}")"
  for url in "${LIB_URLS[@]}"; do
    if fetch "${url}" "${archive}.part" && check "${archive}.part"; then
      mv "${archive}.part" "${archive}"
      break
    fi
    echo "warning: could not download ${url}, or it doesn't match the checksum" >&2
  done
  rm -f "${archive}.part"
  [[ -s "${archive}" ]] || { echo "error: could not download libmicrohttpd ${LIB_VER}" >&2; exit 1; }
fi
check "${archive}" || { echo "error: ${archive} doesn't match libmicrohttpd ${LIB_VER}'s checksum" >&2; exit 1; }

tar xf "${archive}" -C "${tmpdir}"
cd "${tmpdir}/libmicrohttpd-${LIB_VER}"

export CFLAGS="${CFLAGS:-} -O1"
./configure --prefix="${PREFIX}" \
  --host=x86_64-pc-freebsd \
  --enable-static \
  --disable-shared \
  --disable-doc \
  --disable-curl \
  --disable-examples

"${MAKE:-make}"
"${MAKE:-make}" install

if [[ -n "${PS5_CROSS_FIX_ROOT:-}" ]]; then
  "${PS5_CROSS_FIX_ROOT}" "${DESTDIR}/${PREFIX}"
fi

"${PS5_PAYLOAD_SDK}/bin/prospero-pkg-config" --exists libmicrohttpd
echo "libmicrohttpd installed for ps5-payload-sdk"
