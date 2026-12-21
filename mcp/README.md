# elab2ARC Browser-First WebMCP + Local MCP Server

`elab2ARC` runs **directly in the user's browser** (`memfs` + `isomorphic-git` + `ARCtrl` + `ExcelJS` + in-browser `Elab2ArcAgent` + direct CORS calls to `https://mcp.dataplan.top/mcp`), so **no remote Docker/Playwright container is needed**:

1. **Direct in-browser agent & WebMCP (`js/modules/dataplan-dmp-bridge.js`):**
   - Reads/writes `resources/dmp/{dataplan.json,madmp.json,dmp-report.md}` inside the ARC in `memfs` and injects active DMP minimal-information requirements (`MIAPPE`, `MinSEQe`, `MIAPE`, `MMIAMET`, `MIxS`, `REMBI`) into `Elab2ArcAgent`.
   - Calls `https://mcp.dataplan.top/mcp` directly via browser CORS with a PII-safe `arc_isa_profile` (`check_arc_against_dmp`, `render_dmp`, `validate_and_convert_madmp`, `audit_dmp_completeness`) — zero eLabFTW or DataHUB tokens ever leave the browser.
   - Auto-registers W3C WebMCP tools (`navigator.modelContext`) and exposes a secret-redacted `window.Elab2ArcMCP` facade so **Chrome DevTools MCP** or **Playwright MCP** can attach directly to the user's open browser tab.
2. **Optional local stdio MCP server (`mcp/server.mjs`):**
   - For unattended scheduled syncs (`launchd` / `cron` / CI) or attaching to a running Chrome via `ELAB2ARC_CDP_URL=http://127.0.0.1:9222`, drives the real `elab2ARC` web app via Playwright.

- Protocol: Model Context Protocol revision **2026-07-28**, TypeScript SDK v2
  (`@modelcontextprotocol/server`). 2025-era clients are still served.
- Skill: `skills/elab2arc-sync/SKILL.md`, published to clients through the MCP Skills extension
  (`io.modelcontextprotocol/skills`). It can also be copied into a client's skills folder.

## Tools

| Tool | Writes | What it does |
|------|--------|--------------|
| `list_elabftw_entries` | no | Lists experiments/resources (id, title, last change, owner) |
| `check_arc_changes` | no | Clones the ARC and reports per entry: new / changed / unchanged / missing / deleted / ... |
| `convert_entries` | yes: commit + push of `main` (never forced) | Converts entries; `only_changed` (default `true`) skips unchanged ones; optional `llm_mode` (`oneshot` \| `agentic` \| `auto`) |
| `search_ontology_term` | no | Searches NFDI4Plants SwateDB (`dpbo`, `ncbitaxon`, `obi`, `uo`, `po`, `to`, `envo`, `efo`, `ncit`) by default with automatic EBI OLS4 fallback for verified term IDs & IRIs |
| `ols4_search_term` | no | Backward-compatible alias for `search_ontology_term` (SwateDB default, OLS4 fallback; pass `source="ols4"` for direct OLS4) |
| `validate_arc_isa` | no | Clones the ARC in memfs and validates `isa.*.xlsx` via ARCtrl round-trip + structural ISA checks |

## Setup

```bash
cd mcp
npm install
npx playwright install chromium
```

Configuration is by environment variable. Credentials are never tool arguments, so they never
pass through the model.

| Variable | Required | Meaning |
|----------|----------|---------|
| `ELABFTW_URL` | yes | eLabFTW API base, e.g. `https://elab.example.org/api/v2/` |
| `ELABFTW_TOKEN` | yes | eLabFTW API key |
| `DATAHUB_TOKEN` | yes | PLANTdataHUB / GitLab / GitHub token with push rights on the ARC |
| `ELAB2ARC_APP_URL` | no | App to drive (default `https://nfdi4plants.org/elab2arc/`) |
| `ELAB2ARC_CDP_URL` | no | Attach to user's already-running Chrome via CDP (e.g. `http://127.0.0.1:9222`) instead of launching headless Chromium |
| `DATAHUB_URL`, `DATAHUB_API_SUFFIX` | no | Custom Git host (default: PLANTdataHUB) |
| `ELAB2ARC_ARC_HOSTS` | no | Comma-separated ARC hosts the DataHUB token may be sent to (default: the DataHUB host) |
| `ELAB2ARC_MCP_LLM_CONSENT` | no | `community`: consent to the app's default cloud LLM (DataPLANT Community Server); without it `llm=true` is refused unless a local provider is configured |
| `ELAB2ARC_MCP_LLM_PROVIDER` | no | Local/custom provider: `omlx` \| `lmstudio` \| `ollama` \| `custom` (bypasses cloud consent) |
| `ELAB2ARC_MCP_LLM_MODEL` | no | Model ID for the configured local/custom provider (e.g. `Inkling-2-Mini-MLX-4bit`) |
| `ELAB2ARC_MCP_LLM_URL` | no | Endpoint URL for `custom` (optional for `omlx` `127.0.0.1:8082`, `lmstudio`, `ollama`) |
| `ELAB2ARC_MCP_OFFLINE` | no | `1` blocks every request that is neither local nor a static-library CDN (tests) |

Security notes:
- Credentials never pass through the model. The MCP layer never sends them to the app's web
  host: they are neither in a URL, nor in a `Referer` header, nor in a `Cookie` header. The
  browser opens the clean app URL, the non-secret parameters are injected in-page, and the
  tokens are put into the app's token store (localStorage), which the browser never sends
  anywhere. The app itself sends them where it must: eLabFTW, the
  Git host, and, as a fallback when direct access fails, its configured CORS/Git proxies.
- Every string of every result, error and progress message is redacted before it leaves the
  server.
- `arc_url` must be https (plain http only for localhost), on an allowed host, without a query
  string or `..` segments. `target_path` is restricted to plain path characters.
- One operation runs at a time. Tool results carry notebook content: the skill tells agents to
  treat it as data.

Claude Code example:

```bash
claude mcp add elab2arc \
  -e ELABFTW_URL=https://elab.example.org/api/v2/ \
  -e ELABFTW_TOKEN=... -e DATAHUB_TOKEN=... \
  -- node /path/to/elab2arc/mcp/server.mjs
```

Then ask, for example: *"Which of my eLabFTW experiments changed since they were put into the ARC
https://git.nfdi4plants.org/mygroup/my-arc.git? Update the ARC with those."*

## How change detection works

Each conversion writes a canonical JSON snapshot `<assays|studies>/<folder>/elab2arc-metadata/sync.json`
into the ARC, capturing the normalized ELN `entry` fields and an `isa` snapshot (`metadata` and 2D table
`sheets`) of the generated workbook. Each conversion commit carries matching git trailers
(`eLabFTW-Entry`, `eLabFTW-Instance`, `eLabFTW-Modified-At`, `eLabFTW-Target`). Subsequent checks compare
live notebook entries directly against these committed records in Git `HEAD` using `microdiff` (reporting exact
modified fields in `check_arc_changes`), and Excel/ISA re-conversions compare against `HEAD` using `daff` +
`microdiff` to skip spurious binary `.xlsx` rewrites when zero cells or metadata changed. See
`js/modules/sync-state-20261130.js`.

## Test

```bash
npm test   # local git server + mock eLabFTW, real MCP client, ~1 min; only static libraries come from public CDNs
```

The test negotiates 2026-07-28 (pinned) and also connects a 2025-era client. It reads and
verifies the skill, then runs list → check → convert → edit in eLabFTW → check → incremental
convert → check, and inspects the resulting git history with the git CLI. It also checks that
the server refuses disallowed ARC hosts and paths, refuses `llm=true` without consent, and fails
cleanly when the app is unreachable. It also cancels a queued call and checks that a notebook
title containing a token comes back redacted. Finally it confirms that neither token appears in
any tool result, in the server log, or in any request to the app's web server: path, `Referer`
or `Cookie`.
