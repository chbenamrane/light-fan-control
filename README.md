# Light/Fan Control

[![CI](https://github.com/chbenamrane/light-fan-control/actions/workflows/ci.yml/badge.svg)](https://github.com/chbenamrane/light-fan-control/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**A Windows desktop app that drives your PC fans from temperature curves and rules, and sets your RGB lighting, from one place.**

The interface is in French.

## Table of contents

- [Features](#features)
- [Tech stack](#tech-stack)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Scripts](#scripts)
- [Project structure](#project-structure)
- [Hardware support and safety](#hardware-support-and-safety)
- [Testing](#testing)
- [Deployment](#deployment)
- [Security](#security)
- [Contributing](#contributing)
- [License](#license)

## Features

- Live CPU and GPU temperatures, fan speeds and a journal of events
- Manual, curve or automatic control per fan, with fan groups
- "If temperature ... then ... else ..." rules for fans and LEDs
- Modes (work, gaming, sleep) with global keyboard shortcuts and a tray menu
- Per-LED colors and effects through OpenRGB, with color order calibration
- Thermal safety that forces fans to 100 % above a threshold
- Simulation mode that runs without touching the hardware

## Tech stack

Electron, plain HTML/CSS/JavaScript, a PowerShell helper on top of
[LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor),
[OpenRGB](https://openrgb.org) and AMD ADLX for Radeon fans.

## Quick start

Requirements: Windows 10 or 11 (64-bit), Node.js 22 or later, and administrator rights for
real hardware access.

```powershell
git clone https://github.com/chbenamrane/light-fan-control.git
```

```powershell
cd light-fan-control
```

```powershell
npm ci
```

Try it first in simulation mode:

```powershell
npm run start:mock
```

To control real hardware:

1. Install the [PawnIO driver](https://pawnio.eu).
2. Extract the `net472` build of a
   [LibreHardwareMonitor release](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases)
   (tested with 0.9.6) so that `vendor/lhm/LibreHardwareMonitorLib.dll` exists, with its DLLs
   next to it.
3. Extract the Windows 64-bit [OpenRGB](https://openrgb.org/releases.html) 1.x build so that
   `vendor/openrgb/OpenRGB.exe` exists.
4. Run `npm start` from an administrator terminal.

## Configuration

No configuration file is needed. Settings are changed in the app and saved to
`%APPDATA%\Light-Fan Control\config.json`. Settings from the former name, "Light Control", are
copied there on first run.

| Variable | Required | Description |
| --- | --- | --- |
| `LC_MOCK` | No | `1` starts in simulation mode |

## Scripts

| Command | Description |
| --- | --- |
| `npm start` | Run the app on real hardware |
| `npm run start:mock` | Run the app in simulation mode |
| `npm test` | Run the unit tests |
| `npm run dist` | Build the Windows installer into `dist/` |

## Project structure

```text
main.js        Electron main process, tray, shortcuts, IPC
preload.js     Bridge to the interface
lib/           Curve and rule engine, hardware, RGB, modes, settings
src/           Interface
helper/        PowerShell sensor and fan helper, AMD ADLX binding
build/         Installer script
test/          Unit tests
vendor/        Third-party binaries (not in the repository)
```

## Hardware support and safety

Fan and sensor support is whatever LibreHardwareMonitor and ADLX expose on your machine;
RGB support is whatever OpenRGB detects. Fans do not go below 20 % unless you allow them to
stop, and they are handed back to automatic control when the app quits. Use it at your own
risk and watch your temperatures when you first set up curves.

## Testing

`npm test` runs the tests without hardware and without opening a window.

## Deployment

`npm run dist` builds an installer with whatever is in `vendor/`, except PawnIO. Before you
publish an installer, read [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md): the bundled GPL
and LGPL components come with obligations.

## Security

The app runs as administrator. See [SECURITY.md](SECURITY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © 2026 Chams eddine BENAMRANE. Third-party components keep their own
licenses, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
