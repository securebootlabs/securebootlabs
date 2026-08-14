# SecureBootLabs GRUB Theme

A cyber-security themed GRUB 2 interface for SecureBootLabs. The package includes a 1920×1080 background, scalable percentage-based layout, selection and scrollbar assets, timeout progress styling, and the original SBL logo.

## Preview

The theme uses a dark navy security-console layout with cyan and violet grid accents. Boot entries appear in the left panel; trust guidance and SBL branding appear on the right.

## Install

Copy the complete `sblgrub` folder into GRUB's themes directory:

```bash
sudo mkdir -p /boot/grub/themes
sudo cp -r sblgrub /boot/grub/themes/sblgrub
```

On Fedora and some UEFI installations, the GRUB directory may instead be `/boot/grub2`.

Set the theme in `/etc/default/grub`:

```ini
GRUB_THEME="/boot/grub/themes/sblgrub/theme.txt"
GRUB_GFXMODE=1920x1080,auto
GRUB_GFXPAYLOAD_LINUX=keep
```

Regenerate the GRUB configuration:

```bash
# Ubuntu, Debian, Linux Mint
sudo update-grub

# Arch, Garuda, EndeavourOS
sudo grub-mkconfig -o /boot/grub/grub.cfg

# Fedora BIOS
sudo grub2-mkconfig -o /boot/grub2/grub.cfg

# Fedora UEFI (confirm the correct path for your installation first)
sudo grub2-mkconfig -o /boot/efi/EFI/fedora/grub.cfg
```

Reboot to test. Keep a bootable recovery USB available before changing bootloader configuration.

## Fonts

The theme uses GRUB's bundled `Unifont Regular` font and does not require an external `.pf2` file. If your GRUB build lacks it, generate one:

```bash
grub-mkfont -s 18 -o /boot/grub/themes/sblgrub/sbl.pf2 /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf
```

Then replace `Unifont Regular` with the generated font name reported by `grub-mkfont`.

## Files

- `theme.txt` — GRUB theme layout
- `background.png` — 1920×1080 SecureBootLabs background
- `sbl-logo.png` — source brand asset
- `select_*.png` — selected-entry nine-slice frame
- `terminal_*.png` — terminal nine-slice frame
- `scrollbar_*.png` — scrollbar frame and thumb
- `progress_*.png` — timeout progress assets
- `generate-assets.ps1` — deterministic Windows asset generator

## Regenerate assets

From PowerShell in this folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\generate-assets.ps1
```

The generator only writes the theme's PNG assets in its own directory.
