# Release and automatic update runbook

## Preconditions

Use the protected GitHub `production` environment. Configure these secrets there, never in source or chat:

- `VITE_SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_SERVICE_ROLE_KEY`
- `TAURI_UPDATER_PUBLIC_KEY`
- `TAURI_SIGNING_PRIVATE_KEY`, optionally `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`

The updater public key is compiled into the app; its matching private key stays only in GitHub. The backend project must be the E-commerce project and the workflow must run from current `main`.

Backend deployment prerequisites (`SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, provider/worker Edge secrets) are separate from release prerequisites. The backend script automatically deploys migrations/functions and rotates `SYNC_SCHEDULER_KEY`; it does not create provider applications, supply ML/MP/Shopee credentials, rotate token-encryption keys, create signing keys or perform marketplace/live-upgrade acceptance. Those remain manual external gates.

## Version and policy

1. Choose SemVer `X.Y.Z` and update both `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`/lock state.
2. Choose `stable` or `beta`.
3. Set `minimum_version` no higher than the release version.
4. Set `mandatory=true` only when older clients cannot safely continue.
5. Write release notes without secrets or customer data.

## Windows tray and manual installation

Closing the main window with X or Alt+F4 hides it in the notification area. The same WebView keeps its route and running tasks. A left click on the icon, **Abrir Gerenciador** from its menu, or launching the shortcut again restores the existing window. If the tray cannot be created, the window still closes normally.

Use **Encerrar Gerenciador** from the tray before running a manual installer, after pending work finishes. The in-app **Instalar e reiniciar** action handles its own exit. Signing out of the ERP remains a separate action.

For acceptance, hide the window during a queue refresh, restore it and confirm the same session and results. Check that **Encerrar Gerenciador** removes the process and that opening the shortcut again starts normally.

## Live update notices

After promotion, the Windows workflow sends an empty public Realtime broadcast on
`desktop-updates-stable` or `desktop-updates-beta`. The desktop ignores the payload
and queries its authenticated updater feed. Only a compatible release from that feed
can produce an update notice. Downloads and installation still require user action.

Clients also check once per minute, on focus, when the window becomes visible and
when connectivity returns. A failed broadcast does not undo a published release.
To test delivery, keep a previous live-capable desktop version open on the same
channel during publication. Verify the notice above IA and confirm that an active
download or an installer awaiting restart is preserved.

## Publication

Dispatch **Publicar aplicativo Windows** or merge an eligible version change to `main`. The workflow:

1. deploys migrations/functions and performs failure-safe scheduler rotation;
2. validates release inputs and secrets;
3. builds and signs the NSIS updater bundle;
4. checks installation over the previous stable version;
5. reads the NSIS `.exe.sig` and uploads the same signed executable to the private release bucket and the public installer bucket;
6. calls `promote_desktop_release`, which validates artifact path, version, channel, architecture, minimum version and signature before activating it.

After the Windows install check, the stable workflow retains the installer and its detached signature for seven days as a GitHub Actions artifact. If storage is unavailable, verify the installer against the app's pinned updater key before distributing it manually. This backup does not activate a release.

The authenticated `windows-updates` feed uses the version-specific public installer for stable Windows x64. This URL remains usable after the notification has been open for five minutes. Never use the mutable `latest.exe` link for a manifest. Beta and legacy paths still use temporary links. Tauri verifies the package signature in both cases. A registry outage returns HTTP 503 so clients can distinguish it from no newer version (204).

The active feed is served by `windows-updates`; the raw service-role storage URL is never exposed. Stable/beta are independent. Release rows are retained indefinitely.

## Client behavior

- Checks run at startup and after changing update channel.
- Optional updates show release notes, progress and **Atualizar agora** / **Lembrar depois**. Deferral expires automatically after 24 hours while the app remains open.
- If installed version is below `minimum_version`, normal content is blocked and deferral is unavailable.
- Tauri verifies the signature, downloads, installs in passive mode and restarts in place. User settings and Supabase data are not removed.
- A platform, architecture, channel, signature or feed mismatch fails closed with recovery guidance.

## Verification before promotion

Automated checks validate the feed contract, mandatory policy and UI states. With real secrets, additionally verify:

1. GitHub artifact contains `.exe`, `.nsis.zip`, matching `.sig` and release metadata.
2. Supabase Storage path is `<channel>/<version>/<artifact>` and the active row matches it.
3. Feed response contains Tauri fields `version`, `url`, `signature` and release notes, plus the enforced minimum/mandatory policy used by the client.
4. Install the previous signed version on a clean Windows VM, update through the app, restart and confirm the current version, local preferences and login flow.
5. Test an intentionally invalid signature in staging and confirm installation is rejected.

Do not claim a signed release or in-place upgrade passed when real signing/release secrets are unavailable. Repository tests prove structure, not production activation.

## Recovery

- **Build/sign failure:** no release is promoted; fix and rerun.
- **Upload succeeds, promotion fails:** the orphan object is inactive; investigate and remove it through an approved storage maintenance change.
- **Bad active release:** publish a new compatible forward-fix. Database rollback is not automatic.
- **Client cannot update:** provide the same signed installer from the protected release channel; installing over the current version preserves data. Never ask users to uninstall first unless Tauri/vendor support explicitly requires it.
- **Schema incompatibility:** keep migrations expanded and publish a client compatible with that schema. A client rollback is allowed only while `minimum_version` and schema remain compatible.

See [backup/recovery](backup-recovery.md) and [troubleshooting](troubleshooting.md).
