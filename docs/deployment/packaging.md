# Packaging Scripts

All scripts live in `Packaging/`. They are called in sequence during the release pipeline; see [releasing-the-overlay.md](releasing-the-overlay.md) for the full order.

---

## Packaging/package-downloads.ps1

**Purpose:** Build the two desktop human-download ZIP archives and the target-specific optional
in-game HUD-mod ZIP from the raw `electron-builder` artifacts and current HUD widget source.

**Usage:**
```powershell
.\Packaging\package-downloads.ps1 -Version X.Y.Z
```

**What it does:**
1. Locates `Fallout Chat Mod Setup X.Y.Z.exe`, `Fallout Chat Mod-X.Y.Z.AppImage`, and `Fallout Chat Mod-X.Y.Z.deb` in `cross-platform-overlay/dist-electron/` (the `.deb` artifact name is pinned by `build.deb.artifactName`; a missing `.deb` fails the build)
2. Reads instruction files from `cross-platform-overlay/assets/install/`: `INSTALL-WINDOWS.txt`, `INSTALL-LINUX.txt`, and `fallout-chatmod-keepabove.kwinrule`
3. Stages each artifact + its instruction file(s) in a temp directory on the same drive as the dist dir (avoids cross-drive copies on dev machines where C: may be full)
4. Compresses the staging contents (files at root, not nested in a subfolder) into:
   - `Fallout Chat Mod Setup X.Y.Z (Windows).zip` — installer + `INSTALL-WINDOWS.txt`
   - `Fallout Chat Mod-X.Y.Z.AppImage (Linux).zip` — AppImage + **`.deb`** + `INSTALL-LINUX.txt` + `.kwinrule`
   - `FCM HUD Mod-<widget-version> (PROD).zip` — complete `ZFE (Install for ZFE only)/` and
     `xScal (Install for xScal only)/` folders, each with the same BA2, editable UI INI, provider config,
     a labeled `Data (drag the contents into data folder)/` folder, a provider-root
     `Fallout76Custom.ini` merge template, and install guide; one `README.txt` at ZIP root
5. All three ZIPs land in `cross-platform-overlay/dist-electron/` alongside the raw files

The `.deb` ships inside the Linux ZIP so apt users can `sudo apt install ./'Fallout Chat Mod-X.Y.Z.deb'` (or `dpkg -i`) — an in-place, apt-managed alternative to the AppImage. `Packaging/release.ps1` also verifies + uploads the raw `.deb` alongside the AppImage, and the website exposes both raw Linux files side by side.

**Note:** The ZIPs are for website/Nexus human downloads only. There are no `latest*.yml` feed files — `build.publish` was removed for Nexus Mods ToS compliance.

The HUD ZIP is a separate, explicit opt-in install for the in-game HUD track. HUDModLoader 72
or newer is a required prerequisite; its own `Data/hudmodloader.ini` already registers
`FCMChatWidget`, so the HUD and bridge ZIPs ship no loader file. `package.py` reads the widget version from
`FCMChatWidget.hx` and refuses to package a stale BA2 or a `FCMChat.ini` without exactly one
`xscalInputMode=native`. Every HUD export ships this default in both provider folders;
an update preserves a user's edited INI, so an existing `shared` setting must be changed
locally to use native input. Use `-HudTarget dev` when producing a
hosted-dev package; use the default `prod` target for production. Never copy a stamped package
between environments.

The [UNN-Devotek Quick Configuration 2 fork](qc2-package-contract.md) accepts the complete
production HUD ZIP through Mods > Install mod or drag-and-drop, detects the provider, and merges
the applicable INIs. Upstream Quick Configuration 2 and NukaMods should import the selected provider's extracted
`Data (drag the contents into data folder)/FCMChatWidget.ba2`, not the two-provider ZIP. The manager deploys the BA2 and maintains
its archive-list entry; the selected `INSTALL.txt` explains the manual HUDModLoader and INI
merges. Check that deployment leaves exactly one BA2 and one archive-list entry, and that an
update preserves any edited `FCMChat.ini` or ZFE fragment.
For manual installs, open the selected labeled Data folder and drag its contents into the
game's `Data/` folder; do not copy the labeled folder itself or replace edited INIs.

**Parameters:**
- `-Version` (required) — e.g. `1.3.73`
- `-DistDir` (optional) — defaults to `<repo>/cross-platform-overlay/dist-electron`
- `-AssetsDir` (optional) — defaults to `<repo>/cross-platform-overlay/assets`
- `-HudModDir` (optional) — defaults to `<repo>/game-mods/FCMBridge/hudmodloader-chat`
- `-HudTarget` (optional) — `prod` (default) or `dev`; stamps the HUD relay/link configuration and instructions

---

## Packaging/publish-nexus-release.ps1

**Purpose:** Orchestrate the full Nexus publish + VirusTotal upload for a built release. This is the main entry point for the Nexus step of the release pipeline.

**Usage:**
```powershell
.\Packaging\publish-nexus-release.ps1 -Version X.Y.Z [-HudModDir path] [-DryRun]
```

**What it does:**
1. Builds `FCM HUD Mod-<widget-version> (PROD)-Nexus.zip` with `--distribution nexus`, excluding scripts/executables. The separate Nexus validation remains required even though the main website ZIP is also script-free.
2. Runs the completed VirusTotal gate before any Nexus upload; the release operator must already have passed the packaged-app smoke gate. Then calls `publish-nexus.ps1` for the Linux AppImage, `.deb`, and HUD ZIPs as Main files. HUD is the primary download; previous Linux/HUD versions are archived after the new upload is available.
3. Uses the desktop version for both Linux Nexus files and the current `FCMChatWidget.hx` version for the HUD Nexus file
4. After publishing, refreshes the Windows scan permalink metadata (the mandatory completed scan gate has already run). Computes the SHA-256 permalink and POSTs it to `POST https://falloutchatmod.com/admin/virustotal-url` so the `/virustotal` redirect always points at the latest scan

Windows is an explicit, support-gated path because Nexus may quarantine `.exe` uploads. To upload
a new Windows ZIP alongside the existing live Windows file for review, run:

```powershell
.\Packaging\publish-nexus-release.ps1 -Version X.Y.Z -PublishWindowsForReview
```

The review path sends `archive_existing_file: false`, so approved standard and portable Windows
installers remain in Main files. A configured `NEXUS_MOD_FILE_ID_WINDOWS_PORTABLE` uploads the
portable ZIP too. The owner handles approved Windows files manually; automation never archives
or removes them. File descriptions are copied unchanged from the existing Nexus entries.
The canonical `release.ps1` path uploads standard Windows for support review unless
`-SkipWindowsNexus` is set. The standalone wrapper requires `-PublishWindowsForReview`.

**Required env vars** (Windows: set as USER env vars so they persist across PowerShell sessions. Linux/`pwsh`: put them in the repo-root `.env`/`.env.local` — `release.ps1` auto-loads them via `Import-DotEnv` — or `export` them before running):
- `NEXUS_API_KEY` — personal API key from nexusmods.com/settings/api-keys
- `NEXUS_MOD_FILE_ID_WINDOWS` — stable v3 mod-file ID for Windows (required only with `-PublishWindowsForReview`)
- `NEXUS_MOD_FILE_ID_WINDOWS_PORTABLE` — optional stable v3 mod-file ID for portable Windows
- `NEXUS_MOD_FILE_ID_LINUX` — stable v3 mod-file ID for the Linux AppImage
- `NEXUS_MOD_FILE_ID_LINUX_DEB` — stable v3 mod-file ID for the Linux `.deb`
- `NEXUS_MOD_FILE_ID_HUD` — stable v3 mod-file ID for the HUD Main ZIP
- `VT_API_KEY` — VirusTotal personal API key
- `PROD_ADMIN_RELEASE_TOKEN` — backend admin release token (from `backend/.env`)

The HUD file is uploaded as a separate Main Nexus file group and set as the primary download.
Set `NEXUS_MOD_FILE_ID_HUD` to the stable ID created for the HUD package in the
Nexus Files tab. The wrapper builds the separate `FCM HUD Mod-<widget-version> (PROD)-Nexus.zip` from the
validated local HUD artifacts; the website ZIP is not its upload input. It archives the previous
HUD file only when the new Nexus file reaches `available` state. The low-level uploader
defaults to preserving the previous file; the wrapper opts into archiving for the normal Linux,
`.deb`, and HUD replacement paths. Move any existing Old files entries to Archived manually in
the Nexus management UI; this upload path cannot recategorize them. Metadata preflight checks
every configured group and blocks a Nexus publish while an Old files entry remains.

**ASCII-only rule:** This script must remain ASCII-only. PowerShell 5.1 via `-File` mis-tokenizes non-ASCII characters (em-dashes, smart quotes, etc.) inside double-quoted strings and throws a misleading `Unexpected token '}'` parse error. Use plain hyphens (`-`), never Unicode dashes.

---

## Packaging/publish-nexus.ps1

**Purpose:** Low-level Nexus v3 Upload API wrapper. Called by `publish-nexus-release.ps1`; not normally invoked directly during a release.

Nexus overlay archives use artifact-specific `*-NEXUS.txt` guides. These guides refer only to the
Nexus Files tab for updates and must not direct users to external binary downloads. The Nexus HUD
archive similarly contains manual provider configuration without helper-download redirects.

`Packaging/package-nexus-downloads.ps1` builds four self-contained overlay archives: Windows
installer, Windows portable, Linux AppImage, and Linux `.deb`. Every archive includes the exact
validated PROD `FCMServerBridge` package under `Optional FCM Bridge/`, verifies both the
locked bridge-ZIP and BA2 hashes, and keeps installation manual and optional. The visible HUD is
never included in these overlay archives.

**What it does (6-step Nexus v3 flow):**
1. `POST /uploads/multipart` — open a multipart upload session, receive presigned S3 part URLs
2. `PUT <presigned part urls>` — upload each chunk to S3 (no API key on these calls — auth is baked into the URLs)
3. `POST <complete presigned url>` — complete the S3 multipart upload (XML body with ETags)
4. `POST /uploads/{id}/finalise` — hand the upload back to Nexus
5. `GET /uploads/{id}` (poll) — wait until state is `available` (Nexus virus-scans the file)
6. `POST /mod-files/{id}/versions` — attach as a new version of the stable mod file, with
   `archive_existing_file` explicitly set by the caller

There is no standalone archive/delete endpoint on Nexus; the previous file is archived as a side
effect of posting a replacement only when `archive_existing_file: true`. The low-level wrapper
defaults this field to `false` so support-review uploads cannot retire the existing live file by
accident. Pass `-ArchiveExisting:$true` only for an approved replacement.

**Windows curl.exe / Schannel TLS note:** All Nexus API calls use `curl.exe` (not `Invoke-RestMethod`) with `--ssl-revoke-best-effort` to avoid a hard-revocation handshake failure. Windows curl is built against Schannel, which does a hard OCSP/CRL check. When the Nexus/Cloudflare revocation responder is slow or unreachable, the TLS handshake never completes (HTTP 000, `time_appconnect = 0`). The `--ssl-revoke-best-effort` flag tolerates an unreachable responder without disabling revocation entirely. Calls also carry `--connect-timeout 15 --max-time 120` and retry up to 4 times on transient failures (HTTP 0 or 5xx).

**Parameters:** `-FilePath`, `-Version`, `-ModFileId`, `-ZipAs` (wrap in a zip before upload), `-Description`, `-IncludeFiles` (extra files to bundle in the zip), `-ArchiveExisting`, `-DryRun`. API keys and IDs are trimmed and may be quoted in dotenv files.

---

## Packaging/patch-setup-manifest.ps1

**Purpose:** Post-build patch for the embedded Windows manifest in a compiled `.exe`. Rewrites `level="asInvoker"` to `level="requireAdministrator"` in the PE's `RT_MANIFEST` resource using the Win32 `UpdateResource` API.

**Usage:**
```powershell
.\Packaging\patch-setup-manifest.ps1 -Path "path\to\executable.exe"
```

**Why it exists:** The Inno Setup compiler (used for Windows installer builds) and some .NET publish profiles emit `asInvoker` manifests. For the setup/uninstall executables that must show a UAC elevation prompt, the manifest needs `requireAdministrator`. This script patches the resource in place without recompiling.

The patch preserves the original byte length by trimming excess whitespace inside the `uiAccess` attribute — necessary because Windows PE loaders can be sensitive to manifest size changes.

---

## Packaging/windows/

| File | Purpose |
|------|---------|
| `install.ps1` | CLI one-liner installer: `irm https://falloutchatmod.com/install.ps1 \| iex`. Queries `GET /api/releases` to discover the current version, downloads the raw `.exe`, and runs it silently (per-user, no UAC). Doubles as the **update/patch path**: reads the installed exe's `VersionInfo.ProductVersion`, fast-forwards from any older version, and when already on the latest **prompts reinstall-or-cancel** (`Read-Host`); the NSIS hook also migrates the pre-v1.3.62 `Fallout ChatMod` per-user install and stops its legacy process before installation; checks the NSIS exit code and only reports success on `0`. |

---

## Packaging/linux/

| File | Purpose |
|------|---------|
| `install.sh` | CLI one-liner installer: `curl -fsSL https://falloutchatmod.com/install.sh \| bash`. Detects distro family, session/compositor, FUSE2, package manager, and Linux helpers before choosing a path: per-user `.AppImage` by default, `--appimage-extract-and-run` when FUSE2 is unavailable, or an explicitly confirmed Debian-family `.deb` (`--format deb`). It never installs helpers or invokes `sudo` silently. Before either package path it stops the overlay and removes only FCM-owned KWin rule groups, preserving user rules; the cleanup supports KWin 5 and KWin 6 tools. The AppImage path is downloaded to a stable version-agnostic path (`$XDG_DATA_HOME/FalloutChatMod/Fallout Chat Mod.AppImage`), makes it executable, rewrites the `.desktop` launcher, and writes a `.fcm-version` marker. `--print-plan` reports detection without downloading. Doubles as the **update/patch path**: overwrites in place (fast-forwards from any older version) and when the `.fcm-version` marker shows the latest is already installed **prompts reinstall-or-cancel** from `/dev/tty` (piped/non-interactive → defaults to Cancel). |
| `uninstall.sh` | Removes the per-user AppImage, `.fcm-version` marker, and desktop launcher entry. It also removes only FCM-owned KWin rules using either the KWin 5 or KWin 6 config tools, preserving user-owned rules. A `.deb` install is owned by apt/dpkg and should be removed with the package manager. |

---

## cross-platform-overlay/assets/ (referenced by packaging scripts)

| Path | Used by |
|------|---------|
| `assets/install/INSTALL-WINDOWS.txt` | Bundled into Windows ZIP by `package-downloads.ps1` and `publish-nexus-release.ps1` |
| `assets/install/INSTALL-LINUX.txt` | Bundled into Linux ZIP |
| `assets/fallout-chatmod-keepabove.kwinrule` | Bundled into Linux ZIP; required by KDE Plasma (Wayland) users for always-on-top behavior |

## Optional background bridge package

`game-mods/FCMBridge/hudmodloader-bridge/package.py --target dev|prod --output <zip>` compiles
and validates FCMServerBridge separately from the visible HUD widget and desktop installer.
It writes one BA2 child movie, append snippets, provider examples and a target/hash manifest.
No HUDMenu, native binaries, auto-installer or credentials are bundled. The matching backend and
shared desktop renderer must be deployed before hosted testing. See the
[background build guide](../../game-mods/FCMBridge/hudmodloader-bridge/README.md).
