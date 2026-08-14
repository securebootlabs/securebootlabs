# Bundled GRUB UEFI payload

`BOOTX64.EFI` is the `grubx64.efi` monolithic x86_64 UEFI image from Debian's
`grub-efi-amd64-unsigned` package, version `2.12-9+deb13u2`.

- Package: https://packages.debian.org/trixie/grub-efi-amd64-unsigned
- Binary package: https://deb.debian.org/debian/pool/main/g/grub2/grub-efi-amd64-unsigned_2.12-9+deb13u2_amd64.deb
- Corresponding source: https://deb.debian.org/debian/pool/main/g/grub2/grub2_2.12.orig.tar.xz
- Debian patches: https://deb.debian.org/debian/pool/main/g/grub2/grub2_2.12-9+deb13u2.debian.tar.xz
- License: GNU GPL version 3 or later
- SHA-256: `80cd4771d21b0d50fa492d02295c8634be01da6713765a69b96d93fc5e071ddd`

This image is not signed for the Microsoft UEFI trust chain. Secure Boot must
be disabled when booting media installed with this payload.
