# SecureBootLabs

> Professional platform for creating, managing, and maintaining bootable USB drives with multi-boot support and custom bootloader integration.

---

## Features

- Create bootable USB drives from ISO images
- Support UEFI and Legacy BIOS systems
- Automatic custom GRUB installation
- Multi-boot USB creation
- Multiple Linux distributions on one USB
- Windows installer support
- Persistent storage support
- Custom GRUB themes
- Secure Boot compatibility (where supported)
- USB verification and integrity checks
- Download and manage operating system images
- Cross-platform architecture

---

## Planned Architecture

```
SecureBootLabs
│
├── Electron Desktop Application
├── React UI
├── TypeScript Monorepo
├── Native Rust Components
├── GRUB Bootloader Engine
├── USB Imaging Engine
├── Filesystem Manager
└── Multi-Boot Manager
```

---

## Repository Structure

```text
apps/
packages/
native/
assets/
configs/
docs/
examples/
scripts/
tests/
tools/
```

---

## Technology Stack

| Technology | Purpose |
|------------|---------|
| TypeScript | Primary language |
| Electron | Desktop application |
| React | User interface |
| pnpm | Workspace management |
| TurboRepo | Build orchestration |
| Rust | Native performance-critical components |
| Vitest | Unit testing |
| Playwright | End-to-end testing |
| ESLint | Static analysis |
| Prettier | Code formatting |

---

## Requirements

- Node.js 22+
- pnpm 10+
- Git
- Rust (for native packages)

---

## Installation

```bash
git clone https://github.com/securebootlabs/securebootlabs.git

cd securebootlabs

pnpm install
```

---

## Development

Start all development tasks:

```bash
pnpm dev
```

Run only the desktop application:

```bash
pnpm dev:usb-creator
```

---

## Build

```bash
pnpm build
```

---

## Testing

```bash
pnpm test

pnpm test:coverage
```

---

## Code Quality

```bash
pnpm lint

pnpm typecheck

pnpm check
```

---

## Repository Principles

- Type-safe code
- Strict linting
- Automatic formatting
- Cross-platform compatibility
- Monorepo architecture
- Modular package design
- Production-quality code
- Comprehensive testing
- Clear documentation

---

## Roadmap

### Phase 1

- Repository foundation
- Build system
- Development tooling

### Phase 2

- Electron application
- React interface
- Dependency injection
- Platform services

### Phase 3

- USB imaging engine
- Device detection
- Filesystem manager
- ISO writer

### Phase 4

- Custom GRUB installer
- Multi-boot support
- Persistence
- Boot verification

### Phase 5

- Native Rust modules
- Performance optimization
- Installer generation
- Production release

---

## License

MIT

---

## Status

🚧 Active Development