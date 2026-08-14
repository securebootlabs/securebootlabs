# Signing a BootForge Windows release

BootForge's public Windows installer must be signed with a certificate issued
to the SecureBootLabs legal organization. Do not use a self-signed certificate
for public downloads and never commit a certificate file or password.

## One-time enrollment

Use either a traditional Authenticode code-signing certificate or Microsoft
Artifact Signing. The certificate's verified subject must be the exact public
publisher name SecureBootLabs intends to display to users.

For a traditional certificate, export the signing identity as a password-
protected `.pfx` file and keep it in a secrets manager. Make the following
release-only environment variables available to the build machine or CI:

```powershell
$env:WIN_CSC_LINK = 'C:\secure-secrets\securebootlabs-code-signing.pfx'
$env:WIN_CSC_KEY_PASSWORD = '<certificate password>'
```

`WIN_CSC_LINK` may also be a secure HTTPS URL. For CI, use its secret store;
do not place the PFX or its base64 content in the repository.

## Build and verify

```powershell
cd C:\Users\domwi\Desktop\securebootlabs
pnpm --filter usb-creator package:win:release
pnpm --filter usb-creator verify:signature
```

The signed installer is written to:

`apps/usb-creator/release/BootForge-Setup-<version>.exe`

The release command deliberately fails without both signing credentials and
enables electron-builder's forced code-signing mode, so an unsigned installer
cannot be produced by the intended public-release command. The ordinary
`package:win` command is intentionally an unsigned development-package path.

For GitHub Actions, store the base64-encoded PFX as
`WINDOWS_SIGNING_CERTIFICATE_BASE64` and its password as
`WINDOWS_SIGNING_CERTIFICATE_PASSWORD`. The release workflow uses GitHub's temporary
`GITHUB_TOKEN` for publishing and never stores the certificate in the repository.

## SmartScreen expectation

Signing establishes the verified publisher but does not guarantee an immediate
absence of SmartScreen warnings for a new publisher. Keep using the same
publisher identity for every release so reputation can accumulate.
