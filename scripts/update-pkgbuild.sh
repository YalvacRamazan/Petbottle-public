#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 6 ] || [ "$#" -gt 7 ]; then
  echo "Usage: $0 <app_version> <pkgver> <release_tag> <deb_sha256> <license_sha256> <notice_sha256> [pkgbuild_path]" >&2
  exit 1
fi

APP_VERSION="$1"
PKGVER="$2"
RELEASE_TAG="$3"
DEB_SHA="$4"
LICENSE_SHA="$5"
NOTICE_SHA="$6"
PKGBUILD_PATH="${7:-distribution/arch/PKGBUILD}"

if [[ ! "$APP_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Invalid app_version: $APP_VERSION" >&2
  exit 1
fi

if [[ ! "$PKGVER" =~ ^[0-9]+\.[0-9]+\.[0-9]+(\.r[0-9]+\.g[0-9a-f]{7,40})?$ ]]; then
  echo "Invalid pkgver (must not contain hyphens): $PKGVER" >&2
  exit 1
fi

if [[ ! "$RELEASE_TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z._-]+)?$ ]]; then
  echo "Invalid release_tag: $RELEASE_TAG" >&2
  exit 1
fi

for sum in "$DEB_SHA" "$LICENSE_SHA" "$NOTICE_SHA"; do
  if [[ ! "$sum" =~ ^[0-9a-f]{64}$ ]]; then
    echo "Invalid sha256 checksum: $sum" >&2
    exit 1
  fi
done

OLD_PKGVER=""
OLD_DEB_SHA=""
OLD_PKGREL="0"

if [ -f "$PKGBUILD_PATH" ]; then
  OLD_PKGVER="$(sed -n -E 's/^pkgver=([0-9A-Za-z._+]+)$/\1/p' "$PKGBUILD_PATH" | head -n 1)"
  OLD_DEB_SHA="$(sed -n -E "s/^sha256sums=\('([0-9a-f]{64})'$/\1/p" "$PKGBUILD_PATH" | head -n 1)"
  OLD_PKGREL="$(sed -n -E 's/^pkgrel=([0-9]+)$/\1/p' "$PKGBUILD_PATH" | head -n 1)"
  OLD_PKGREL="${OLD_PKGREL:-0}"
fi

if [ "$OLD_PKGVER" != "$PKGVER" ]; then
  NEW_PKGREL=1
elif [ "$OLD_DEB_SHA" = "$DEB_SHA" ]; then
  NEW_PKGREL="$OLD_PKGREL"
else
  NEW_PKGREL=$((OLD_PKGREL + 1))
fi

if [ "$RELEASE_TAG" = "v${PKGVER}" ]; then
  RELEASE_TAG_LINE='_release_tag="v${pkgver}"'
else
  RELEASE_TAG_LINE="_release_tag=\"${RELEASE_TAG}\""
fi

TMP_FILE="$(mktemp "${PKGBUILD_PATH}.XXXXXX")"
trap 'rm -f "$TMP_FILE"' EXIT

cat <<EOF > "$TMP_FILE"
# Maintainer: Ramazan <YalvacRamazan@github.com>
pkgname=petbottle-bin
pkgver=${PKGVER}
_appver=${APP_VERSION}
${RELEASE_TAG_LINE}
pkgrel=${NEW_PKGREL}
pkgdesc="Yerel not uygulamasi"
arch=('x86_64')
url="https://github.com/YalvacRamazan/Petbottle-public"
license=('Apache-2.0' 'LGPL')
provides=('petbottle')
conflicts=('petbottle')
depends=('gtk3' 'webkit2gtk-4.1' 'libappindicator-gtk3')
options=('!strip' '!debug')
source=("\${pkgname}-\${pkgver}.deb::https://github.com/YalvacRamazan/Petbottle-public/releases/download/\${_release_tag}/petbottle_\${_appver}_amd64.deb"
        "\${pkgname}-\${pkgver}-LICENSE::https://raw.githubusercontent.com/YalvacRamazan/Petbottle-public/\${_release_tag}/LICENSE"
        "\${pkgname}-\${pkgver}-NOTICE::https://raw.githubusercontent.com/YalvacRamazan/Petbottle-public/\${_release_tag}/NOTICE")
sha256sums=('${DEB_SHA}'
            '${LICENSE_SHA}'
            '${NOTICE_SHA}')

package() {
    bsdtar -xf "\${srcdir}"/data.tar.* -C "\${pkgdir}"

    mv "\${pkgdir}/usr/bin/petbottle" "\${pkgdir}/usr/bin/petbottle-bin"

    cat <<'WRAPPER' > "\${pkgdir}/usr/bin/petbottle"
#!/bin/sh
# Preserve WebKitGTK GPU hardware acceleration while avoiding NVIDIA Wayland explicit-sync stalls/crashes
if [ -e /dev/nvidiactl ] && [ -z "\${__NV_DISABLE_EXPLICIT_SYNC+x}" ]; then
  export __NV_DISABLE_EXPLICIT_SYNC=1
fi
exec /usr/bin/petbottle-bin "\$@"
WRAPPER

    chmod 755 "\${pkgdir}/usr/bin/petbottle"
    chmod 755 "\${pkgdir}/usr/bin/petbottle-bin"

    # Install license and notice
    install -Dm644 "\${srcdir}/\${pkgname}-\${pkgver}-LICENSE" "\${pkgdir}/usr/share/licenses/\${pkgname}/LICENSE"
    install -Dm644 "\${srcdir}/\${pkgname}-\${pkgver}-NOTICE" "\${pkgdir}/usr/share/licenses/\${pkgname}/NOTICE"
}
EOF

bash -n "$TMP_FILE"
mv "$TMP_FILE" "$PKGBUILD_PATH"
trap - EXIT

echo "Updated ${PKGBUILD_PATH} to pkgver=${PKGVER}, _release_tag=${RELEASE_TAG}, pkgrel=${NEW_PKGREL}"
