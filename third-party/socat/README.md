# socat 1.8.1.3 for Linux x64

Copyright Gerhard Rieger and contributors. This separate executable is distributed
under GNU GPL version 2, without warranty. See COPYING and the upstream README
and CHANGES in the archive for the full terms, exceptions and credits.
OpenModelBridge remains MIT licensed.

The npm package includes the unmodified [upstream source archive from Debian](https://deb.debian.org/debian/pool/main/s/socat/socat_1.8.1.3.orig.tar.bz2)
and the complete build script in `dist/third-party/socat`. The source SHA-256
in build.sh comes from the [Debian source manifest](https://deb.debian.org/debian/pool/main/s/socat/socat_1.8.1.3-2.dsc).
The archive includes install-sh under its own permissive license.

Run `bash build.sh ./socat` here on Linux x64 with GCC, glibc development
headers, make, binutils, tar and bzip2. No network access is needed. The
packager embeds the resulting executable as base64 in dist/socat.js so that
older updaters retain it. SHA256SUMS identifies the executable in this npm
archive. Compiler and system header differences can change rebuilt bytes.

To verify a materialized copy, run `sha256sum -c /path/to/SHA256SUMS` from
`~/.local/share/openmodelbridge/dist/sandbox-bin`. After an in-place update,
obtain the matching source and checksum from the npm archive for the installed
version. The updater retains runtime modules only.
