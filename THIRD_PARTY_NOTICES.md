# Third-party notices

The MIT license in [LICENSE](LICENSE) covers the source code of Light/Fan Control only.
The components below keep their own licenses. None of the hardware binaries are stored in
this repository; they are downloaded separately into `vendor/` (see the README).

## npm dependencies

| Component | License |
| --- | --- |
| [openrgb-sdk](https://github.com/mola19/openrgb-sdk) | MIT |
| bufferpack (dependency of openrgb-sdk) | see the LICENSE file in the package |
| [Electron](https://github.com/electron/electron) (bundles Chromium and Node.js) | MIT, plus the licenses shipped in `LICENSES.chromium.html` |
| [electron-builder](https://github.com/electron-userland/electron-builder) (build only) | MIT |

## `vendor/lhm` (sensors and motherboard fans)

| Component | License |
| --- | --- |
| [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) | MPL-2.0 |
| [RAMSPDToolkit](https://github.com/Blacktempel/RAMSPDToolkit), [DiskInfoToolkit](https://github.com/Blacktempel/DiskInfoToolkit), [BlackSharp](https://github.com/Blacktempel/BlackSharp) | MPL-2.0 |
| [HidSharp](https://www.zer7.com/software/hidsharp) | Apache-2.0 |
| [TaskScheduler](https://github.com/dahall/TaskScheduler) | MIT |
| Microsoft .NET libraries | MIT |

## `vendor/openrgb` (RGB lighting)

OpenRGB is run unmodified as a separate program; Light/Fan Control only talks to it over
its local network SDK.

| Component | License | Source |
| --- | --- | --- |
| [OpenRGB](https://gitlab.com/CalcProgrammer1/OpenRGB) | GPL-2.0-or-later | same link |
| Qt 6 | LGPL-3.0 | <https://download.qt.io/> |
| [libusb](https://github.com/libusb/libusb) | LGPL-2.1-or-later | same link |
| [HIDAPI](https://github.com/libusb/hidapi) | GPL-3.0, BSD-3-Clause or original HIDAPI license | same link |
| [PawnIOLib](https://github.com/namazso/PawnIOLib) and [PawnIO modules](https://github.com/namazso/PawnIO.Modules) | LGPL-2.1-or-later | same links |
| DirectX Shader Compiler (`dxcompiler.dll`, `dxil.dll`) | NCSA / Microsoft terms | <https://github.com/microsoft/DirectXShaderCompiler> |

Anyone who distributes an installer containing these files must ship their license texts and
make the corresponding source of the GPL and LGPL parts available.

## PawnIO driver

[PawnIO](https://pawnio.eu) is required for CPU temperature and motherboard fans. It is **not**
included: the official build is proprietary and its author states it
[cannot be redistributed together with OpenRGB](https://github.com/namazso/PawnIO.Modules/issues/165).
Users install it themselves.

## AMD ADLX

`helper/AmdFans.cs` calls the ADLX library installed by the AMD graphics driver, following the
interface layout of AMD's public [ADLX SDK](https://github.com/GPUOpen-LibrariesAndSDKs/ADLX).
No AMD code or binary is included.
