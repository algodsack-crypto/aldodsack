# Token-efficiency tooling

Pinned versions:

- RTK `1.2.1` — active for Codex shell-command rewriting through `.codex/hooks.json`.
- Headroom `0.45.0` — CLI and MCP capability installed locally; provider proxy inactive.
- Caveman `5.0.0` — CLI, signed local runtime binaries and skills installed; legacy `full` maps to `caveman` and is the project default. Provider routing remains inactive.
- Ponytail `5.3.3` — skills installed; `full` is active through `AGENTS.md`.

## Persistence

Run `bash .codex/setup-token-tools.sh` from the repository checkout during Cloud environment preparation. The script pins every version, verifies RTK's official installer checksum, disables optional telemetry/beacons, installs tools under ignored `.tools/`, creates user-level command symlinks, and runs the smoke test.

The compatible Headroom, Caveman and Ponytail skills are committed under `.agents/skills/`. RTK's awareness instructions and project hook are committed as `RTK.md` and `.codex/hooks.json`. RTK's repository-maintainer skills are intentionally not copied because they target RTK's own Rust codebase rather than this application.

## Compression ownership and safety

RTK is the sole automatic command-output condenser. Use `rtk bypass` for raw output when condensation is insufficient. Test failures, security findings, exact errors, commands, paths, and code must never be omitted.

Headroom's Codex provider integration and Caveman's proxy routing can compress model traffic, but both require changing Codex routing to a local endpoint. They are intentionally not activated in this project because the environment uses ChatGPT sign-in and project policy forbids endpoint/authentication changes without separate authorization. Headroom's local compression library and Caveman's signed binaries are installed and tested without wiring them into provider traffic.

No tool may upload prompts, source, command output, credentials, or repository data to an external service. RTK telemetry is disabled. Headroom beacon and telemetry are disabled. Caveman Cloud/setup is not enabled.

## Verification

```bash
bash .codex/setup-token-tools.sh
bash .codex/test-token-tools.sh
```

RTK hooks are loaded by a new Codex session after the project hook is trusted. The current session is not proof that a newly written lifecycle hook was reloaded.
