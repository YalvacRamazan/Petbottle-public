#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 5 ] || [ "$#" -gt 6 ]; then
  echo "Usage: $0 <version> <short_sha> <deb_sha256> <license_sha256> <notice_sha256> [pkgbuild_path]" >&2
  exit 1
fi

VERSION="$1"
SHORT_SHA="$2"
DEB_SHA="$3"
LICENSE_SHA="$4"
NOTICE_SHA="$5"
PKGBUILD_PATH="${6:-distribution/arch/PKGBUILD}"

if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Invalid version: $VERSION" >&2
  exit 1
fi

if [[ ! "$SHORT_SHA" =~ ^[0-9a-f]{7,40}$ ]]; then
  echo "Invalid commit SHA: $SHORT_SHA" >&2
  exit 1
fi

for sum in "$DEB_SHA" "$LICENSE_SHA" "$NOTICE_SHA"; do
  if [[ ! "$sum" =~ ^[0-9a-f]{64}$ ]]; then
    echo "Invalid sha256 checksum: $sum" >&2
    exit 1
  fi
done

OLD_PKGVER=""
OLD_TAG_SHA=""
OLD_PKGREL="0"

if [ -f "$PKGBUILD_PATH" ]; then
  OLD_PKGVER="$(sed -n -E 's/^pkgver=([0-9]+\.[0-9]+\.[0-9]+)$/\1/p' "$PKGBUILD_PATH" | head -n 1)"
  OLD_TAG_SHA="$(sed -n -E 's/^_tag_sha=([0-9a-f]+)$/\1/p' "$PKGBUILD_PATH" | head -n 1)"
  OLD_PKGREL="$(sed -n -E 's/^pkgrel=([0-9]+)$/\1/p' "$PKGBUILD_PATH" | head -n 1)"
  OLD_PKGREL="${OLD_PKGREL:-0}"
fi

if [ "$OLD_PKGVER" != "$VERSION" ]; then
  NEW_PKGREL=1
elif [ "$OLD_TAG_SHA" = "$SHORT_SHA" ]; then
  NEW_PKGREL="$OLD_PKGREL"
else
  NEW_PKGREL=$((OLD_PKGREL + 1))
fi

TMP_FILE="$(mktemp "${PKGBUILD_PATH}.XXXXXX")"
trap 'rm -f "$TMP_FILE"' EXIT

cat <<EOF > "$TMP_FILE"
# Maintainer: Ramazan <YalvacRamazan@github.com>
pkgname=petbottle-bin
pkgver=${VERSION}
_tag_sha=${SHORT_SHA}
_release_tag="v\${pkgver}-\${_tag_sha}"
pkgrel=${NEW_PKGREL}
pkgdesc="Yerel not uygulamasi"
arch=('x86_64')
url="https://github.com/YalvacRamazan/Petbottle-public"
license=('Apache-2.0' 'LGPL')
provides=('petbottle')
conflicts=('petbottle')
depends=('gtk3' 'webkit2gtk-4.1' 'libappindicator-gtk3')
source=("\${pkgname}-\${pkgver}-\${_tag_sha}.deb::https://github.com/YalvacRamazan/Petbottle-public/releases/download/\${_release_tag}/petbottle_\${pkgver}_amd64.deb"
        "\${pkgname}-\${_release_tag}-LICENSE::https://raw.githubusercontent.com/YalvacRamazan/Petbottle-public/\${_release_tag}/LICENSE"
        "\${pkgname}-\${_release_tag}-NOTICE::https://raw.githubusercontent.com/YalvacRamazan/Petbottle-public/\${_release_tag}/NOTICE")
sha256sums=('${DEB_SHA}'
            '${LICENSE_SHA}'
            '${NOTICE_SHA}')

package() {
    bsdtar -xf "\${srcdir}"/data.tar.* -C "\${pkgdir}"

    mv "\${pkgdir}/usr/bin/petbottle" "\${pkgdir}/usr/bin/petbottle-bin"

    cat <<'WRAPPER' > "\${pkgdir}/usr/bin/petbottle"
#!/bin/sh
export WEBKIT_DISABLE_DMABUF_RENDERER=1
exec /usr/bin/petbottle-bin "\$@"
WRAPPER

    chmod 755 "\${pkgdir}/usr/bin/petbottle"
    chmod 755 "\${pkgdir}/usr/bin/petbottle-bin"

    # Install license and notice
    install -Dm644 "\${srcdir}/\${pkgname}-\${_release_tag}-LICENSE" "\${pkgdir}/usr/share/licenses/\${pkgname}/LICENSE"
    install -Dm644 "\${srcdir}/\${pkgname}-\${_release_tag}-NOTICE" "\${pkgdir}/usr/share/licenses/\${pkgname}/NOTICE"
}
EOF

bash -n "$TMP_FILE"
mv "$TMP_FILE" "$PKGBUILD_PATH"
trap - EXIT

echo "Updated ${PKGBUILD_PATH} to pkgver=${VERSION}, _tag_sha=${SHORT_SHA}, pkgrel=${NEW_PKGREL}"
