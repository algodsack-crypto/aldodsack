@RTK.md

# Token-efficient project workflow

- Keep RTK enabled for supported shell commands. Use `rtk bypass` whenever condensed output is incomplete, ambiguous, or needed for diagnosis/review.
- Apply the installed `ponytail` skill in **full** mode to coding work: prefer the smallest complete change, while preserving validation, tests, security, accessibility, data integrity, and every requested feature.
- Apply the installed `caveman` skill in legacy **full** mode (`caveman`) to chat/status prose only. Never shorten code, commands, paths, errors, test failures, security findings, or persisted documentation.
- Skills are pinned under `.agents/skills/`. Do not download or silently upgrade them during a task.
- Use the `headroom` skill only when application code itself needs in-process LLM-context compression; do not route this Codex session through Headroom.
- Do not stack traffic compressors. RTK owns command-output condensation. Headroom and Caveman proxy/routing remain disabled because this Codex Cloud session uses ChatGPT sign-in and official OpenAI routing.
- Never change provider endpoints, authentication, proxy variables, or send repository content to an external service without explicit user authorization.
- If local tool binaries are missing, run `bash .codex/setup-token-tools.sh`, then verify with `bash .codex/test-token-tools.sh`.
