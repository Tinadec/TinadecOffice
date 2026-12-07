<details>
<summary><b>Installation</b> &nbsp;·&nbsp; Windows x64 / Linux x64 / macOS arm64</summary>

<br>

| Platform | Asset |
| --- | --- |
| Windows x64 | `TinadecOffice-__VERSION__-win-x64-setup.exe` (installer) or `TinadecOffice-__VERSION__-win-x64-portable.exe` |
| Linux x64 | `TinadecOffice-__VERSION__-linux-x64.deb` (x86_64, Ubuntu 24.04 tested) |
| macOS arm64 | `TinadecOffice-__VERSION__-osx-arm64.dmg` (Apple Silicon) |

Each platform also ships `tinadec-office-tools`, `tinadec-office-core` and `tinadec-office-gateway` runtime modules plus a `tinadec-office-agentpack` archive. `catalog.json` describes all five products and their per-platform artifacts for Tinadec Manager.

`SHA256SUMS` covers every published asset. Its keys follow the release layout (`./<installer>`, `./office-channel/<module>`), so verify it from a directory that mirrors that structure rather than from a flattened download.

</details>

<details>
<summary><b>Known boundaries</b> &nbsp;·&nbsp; unsigned builds, no auto-update, per-platform sandboxing</summary>

<br>

- The Windows installer is not code-signed and the macOS app is ad-hoc signed without notarization: SmartScreen and Gatekeeper will warn on first launch.
- Linux ships an x86_64 `.deb` only (no arm64, no AppImage).
- There is no in-app auto-update. `latest.yml` is published for tooling; the app does not consume it.
- Sub-agent sandboxing is per platform: Landlock on Linux, seatbelt on macOS, a restricted local account on Windows.

</details>

<details>
<summary><b>Bundled Extension / Aggregate Notice</b> &nbsp;·&nbsp; GPL-3.0 core vs optional TinadecDenv bundle</summary>

<br>

- **TinadecOffice** source code (desktop workbench, Gateway, Core, and Tools) is licensed under **GPL-3.0-or-later**.
- Official release installers may additionally aggregate an independent, precompiled **TinadecDenv** extension bundle under `resources/denv/` verified by `denv-bundle.manifest.json`. TinadecDenv runs in an isolated standalone window and is distributed as a separate work in an aggregate (GPLv3 §5); its proprietary terms apply only to the TinadecDenv bundle and do not restrict building or running TinadecOffice from source.
- Community and pull-request builds omit the proprietary TinadecDenv bundle by default and remain fully functional without it.

</details>
