# elab2arc - AI Assistant Guide

## Project Overview

**elab2arc** is a client-side Single Page Application (SPA) that bridges eLabFTW (electronic lab notebook) with ARC (Annotated Research Context) repositories on GitLab. It automates the transformation of eLabFTW experiments into FAIR-compliant ARCs with minimal user input.

**Repository:** https://github.com/nfdi4plants/elab2arc
**License:** GPL v3.0
**Organization:** NFDI4Plants / DataPLANT

## Key Architecture Points

### Client-Side Only
- No backend server required: all processing happens in the browser
- Data never leaves the user's session except for:
  - API calls to eLabFTW (via CORS proxy)
  - Git operations to DataHUB (via CORS proxy)
  - LLM API calls to the selected cloud LLM provider (optional, only with the user's consent)
- The MCP server in `mcp/` is optional and separate from the app: it drives this app from
  outside in a headless browser and holds the credentials on the operator's machine

### Core Technologies
- **Frontend:** Vanilla JavaScript, HTML5, CSS3, Bootstrap 5
- **Git Operations:** isomorphic-git (client-side Git)
- **File System:** memfs (in-memory filesystem)
- **ISA-Tab Generation:** ARCtrl library
- **Markdown Conversion:** turndown
- **Excel Processing:** ExcelJS

## Project Structure

```
elab2arc/
├── index.html              # Main entry point, SPA navigation
├── css/
│   ├── bootstrap.min.css
│   ├── custom0929.css      # Custom styling
│   ├── bs5-intro-tour.css  # Tour/guide styling
│   ├── MEMfsGUI0929.css    # File system GUI
│   └── elabGUI1305.css     # eLabFTW UI styling
├── js/
│   ├── arctrl.bundle.js        # ARCtrl bundle (webpack, ~2.5MB)
│   ├── package.json             # Bundle dependencies
│   ├── webpack.config.cjs       # Webpack configuration
│   ├── src/index.js             # Bundle entry point
│   ├── src/Xlsx.js              # Xlsx wrapper module
│   ├── elab2arc-core20260504.js    # Core conversion functionality
│   ├── git.js                   # Git operations wrapper
│   ├── http.js                  # HTTP utilities (ES6 module)
│   ├── MEMfsGUI1006.js          # File system GUI manager
│   ├── turndown.js              # HTML to Markdown converter
│   ├── exceljs.min.js           # Excel file handling
│   ├── bootstrap.bundle.min.js  # Bootstrap components
│   └── bs5-intro-tour.js        # User tour functionality
├── js/vendor/
│   ├── daff.min.js              # Table cell/row/col diff library (v1.4.2 core, IIFE)
│   └── microdiff.js             # Lightweight JSON field diff library (v1.6.0 UMD)
├── js/modules/
│   ├── conversion-metadata.js   # Conversion tracking/metadata
│   ├── isa-generation-20260422-1145.js  # ISA-Tab generation logic
│   ├── llm-service20260504.js           # LLM/AI integration (multi-provider)
│   ├── extra-fields-handler.js  # Custom field processing
│   ├── git-lfs-service.js       # Git LFS (every file under dataset/)
│   ├── readme-generator20260504.js      # ARC README generation via LLM
│   ├── llm-consent-store.js     # Zustand store: cloud-LLM consent state
│   ├── sync-state-20261130.js   # Canonical JSON sync, microdiff/daff HEAD diffs, 4 git trailers
│   ├── git-safe-push-20261130.js  # Push without force (merge the remote on a rejection)
│   ├── eln-adapter-20261201.js  # Pluggable ELN source adapter registry + Kadi4Mat REST API v1
│   ├── arc-agent-20261202.js    # In-browser agentic tool_use loop (OLS4, linked entry, ISA validate)
│   ├── alt-input-parsers-20260730.js # .eln RO-Crate dialects, standalone .md/.html, ZIP/vaults
│   └── alt-input-convert-20260730.js # Multi-ELN conversion, ARC skeleton, LFS/safe push, sync
├── mcp/                   # MCP server v0.4.0 + agent skill (Node; drives the real app with Playwright)
│   ├── server.mjs         # Five tools (list, check, convert, ols4_search_term, validate_arc_isa) + MCP Skills
│   ├── lib/app-driver.mjs # Headless-Chromium driver for the real app
│   └── skills/elab2arc-sync/SKILL.md  # The agent skill
├── fair_evaluation/       # Multi-layer FAIR evaluation pipeline (ISA-API, ARC/Invenio, 15 RDA indicators)
├── tests/                 # unit (node), e2e (Playwright) and MCP test suites
├── templates/              # Excel templates for ISA metadata
├── images/               # Static assets (logo, help images)
└── LICENSE               # GPL v3.0
```

## Application Flow

### User Journey
1. **Home Tab:** Introduction and video tutorial
2. **Token Tab:** Configure API keys
   - eLabFTW API key
   - DataHUB (GitLab) personal access token
   - Optional: Together.AI API key for LLM features
3. **eLabFTW Tab:** Browse and select experiments/resources
4. **ARC Tab:** Choose target ARC repository and start conversion

### Conversion Process
```
eLabFTW Experiment → Fetch → Process → Generate ISA-Tab → Git Commit → Push to DataHUB
```

## Key Concepts

### ARC (Annotated Research Context)
A standardized research data structure with:
- `isa.assay.xlsx` - Assay metadata
- `isa.investigation.xlsx` - Investigation metadata
- `isa.study.xlsx` - Study metadata
- `assays/` - Assay directories with data
- `studies/` - Study directories
- `resources/` - Additional resources

### LLM Annotation Output
When LLM annotation is enabled, the extracted structured data is saved with a descriptive filename matching the protocol markdown. Both MD and JSON files are stored in the `protocols/` folder:
- **Studies:** `studies/[study-name]/protocols/eLabFTW_protocol_[ID]_[Title].elab2arc.json`
- **Assays:** `assays/[assay-name]/protocols/eLabFTW_protocol_[ID]_[Title].elab2arc.json`

Example: `eLabFTW_protocol_40_Experiment_1_Bacterial_Cultiva.elab2arc.json`

This file contains the LLM-extracted protocol information including samples, inputs, parameters, and outputs.

### ISA-Tab Format
Standard metadata format for multi-omics studies. Generated using ARCtrl library.

**Investigation Flow (Fixed March 2026):**
The investigation is now created BEFORE processing experiments to ensure proper linkages:

1. **Before experiments:** `Elab2ArcISA.readOrCreateInvestigation()` - Load existing or create new investigation
2. **During processing:** Each study/assay registers itself to the investigation:
   - `Elab2ArcISA.registerStudyToInvestigation()` - Register study
   - `Elab2ArcISA.registerAssayToInvestigation()` - Register assay (with optional parent study)
3. **After all experiments:** `Elab2ArcISA.saveInvestigation()` - Save and commit/push

**ARCtrl Linkages Used:**
- `arcInvestigation.AddStudy(arcStudy)` - Add study object to investigation
- `arcInvestigation.RegisterStudy(studyName)` - Register study reference
- `arcInvestigation.AddAssay(arcAssay)` - Add assay object to investigation
- `arcInvestigation.RegisterAssay(studyName, assayName)` - Register assay under study

**Key Functions:** `js/modules/isa-generation-20260422-1145.js`
- `readOrCreateInvestigation()` - Initialize investigation at start
- `saveInvestigation()` - Save investigation to file
- `registerStudyToInvestigation()` - Register study during conversion
- `registerAssayToInvestigation()` - Register assay during conversion

**Flow:** Initialize → Process (register) → Save → Commit → Push (see `js/elab2arc-core20260504.js` ~lines 3006+)

**ARCtrl Serialization Issue (Fixed March 2026):**
When reading full study objects from xlsx files and adding them to the investigation, ARCtrl's `toFsWorkbook()` had serialization issues (error: "Could not write investigation to spreadsheet: source").

**Solution:** Create minimal study/assay objects for registration instead of reading full objects from xlsx:
```javascript
// Create minimal study for registration (avoids serialization issues)
const arcStudy = window.arctrl.ArcStudy.create(studyName);
arcStudy.Identifier = studyName;
arcStudy.Name = studyName;
arcStudy.Title = studyName;
investigation.AddStudy(arcStudy);
investigation.RegisterStudy(studyName);
```

**ISA-JSON Export (Fixed May 2026):**
During conversion, `registerStudyToInvestigation()` and `registerAssayToInvestigation()` are no-ops (registration code commented out) to avoid ARCtrl serialization issues. The investigation xlsx is saved without study/assay linkages.

At export time (`handleExportIsaJson()` → `downloadIsaJson()`), the `buildIsaJsonDirectly()` function creates the linkages temporarily in memory:
1. Reads the investigation xlsx
2. Creates an overarching study (identifier = ARC name)
3. Reads all assay xlsx files from `assays/` and adds them to the overarching study
4. Registers the study and assays in the investigation
5. Serializes to ISA-JSON string (never writes back to xlsx)

This ensures the exported ISA-JSON has proper study/assay nesting without modifying the investigation file.

After serialization, `Elab2ArcEnrich.enrichIsaJson()` (from `js/modules/isa-enrichment-20260504.js`) post-processes the JSON to fix structural issues. It enriches investigation, study, and assay levels:

**Investigation level:**
- Adds `publications: []` if missing
- Ensures `ontologySourceReferences` includes SCORO, OBI, EFO, UO

**Study level:**
- Adds `title`, `description`, `materials`, `protocols`, `processSequence`, `publications`, `characteristicCategories`, `factors`, `unitCategories` if missing
- Enriches protocols: adds `parameters`, infers `protocolType`, extracts `parameterName`
- Enriches processes: adds `inputs`, `outputs`, `parameterValues`, infers `executesProtocol`
- Removes undeclared data file references from process outputs
- Aggregates materials and protocols from assays to study level

**Assay level:**
- Sets `measurementType` and `technologyType` defaults (metagenome sequencing / nucleotide sequencing)
- Ensures `materials`, `processSequence`, `characteristicCategories` arrays exist
- Enriches processes: adds `inputs`, `outputs`, `parameterValues`, infers `executesProtocol`
- Aggregates undeclared protocol references from assay processes into study
- Declares undeclared material IDs and protocol parameters

**Testing:** See `TESTING.md` for detailed test cases and verification steps.

**Sample/process table preservation on LLM-disabled re-conversion (added August 2026):**
`generateIsaAssayElab2arcWithDatamap()` / `generateIsaStudy()` build a fresh in-memory
`ArcAssay`/`ArcStudy` and write the whole `isa.assay.xlsx`/`isa.study.xlsx` workbook every
conversion - this is ARCtrl's own xlsx serialization model (same as ARCitect on every save, not
an elab2arc shortcut; see "Independent audit" above and `TODOs.md`'s E11 discussion for the full
history of this). Previously, `Tables` (the sample table + per-protocol process tables, which
carry any parameter-character and ontology-annotation columns) were set to `[]` whenever
`llmData` was empty for that run - meaning **re-converting the same entry with the LLM toggle
off after a prior LLM-enabled run silently wiped those tables**, even though nothing else about
that conversion asked for it. Reproduced and confirmed real, not theoretical.

Fixed: when `llmData` is empty, the function now checks whether `isa.assay.xlsx` /
`isa.study.xlsx` already exists at that path and, if so, reads it back
(`Xlsx.fromXlsxFile` → `XlsxController.Assay.fromFsWorkbook()` /
`XlsxController.Study.fromFsWorkbook()[0]` - **note the `[0]`**: unlike the Assay reader, which
returns the `ArcAssay` directly, the Study reader returns a 2-tuple `[ArcStudy, assaysList]`,
confirmed by inspection, not assumed from the Assay pattern - a genuinely different shape that a
naive symmetric implementation would get wrong) and reuses its `Tables` as-is. Everything else
(Title/Description/Contacts/Comments) is still recomputed fresh from the current eLabFTW data
every run, exactly as before - so the net effect is a merge: **the LLM-generated table content
is preserved verbatim, while the surrounding metadata reflects whatever eLabFTW currently says.**
If no LLM data is available AND no existing file is there yet (first-ever conversion with LLM
off), the behavior is unchanged: an empty `Tables` array, same as before this fix.

When LLM *is* enabled, behavior is unchanged: the tables are always rebuilt fresh from that run's
`llmData`, intentionally - this preservation logic only applies to the LLM-disabled branch.

**Verified** (not just code-reviewed) via a full write→read→reassign→rewrite→read round trip for
both functions: an initial LLM-enabled run's ontology-annotated characteristic (`Term` cell with
`_termSourceREF`/`_termAccessionNumber` intact) and unit-annotated parameter (`Unitized` cell)
both survived byte-for-byte into a second, LLM-disabled run with deliberately different
`protocolInfo`, while that run's `Title` correctly picked up the new value - confirming both the
preservation and the merge. Also verified the cold-start case (LLM off, no prior file) still
correctly produces zero tables without erroring, for both functions.
Both studies and assays support multi-sheet annotation tables when LLM data is available:

| Feature | Assays (`isa.assay.xlsx`) | Studies (`isa.study.xlsx`) |
|---------|---------------------------|----------------------------|
| Sample table from LLM | ✅ Yes | ✅ Yes |
| Process tables from LLM protocols | ✅ Yes (multi-sheet) | ✅ Yes (multi-sheet) |
| Basic metadata (title, description) | ✅ Yes | ✅ Yes |
| Contact/person info | ✅ Yes (`ArcAssay.Performers`; before September 2026 the code set `myAssay.Contacts`, which ARCtrl ignores, so assay xlsx files had no performer) | ✅ Yes (`ArcStudy.Contacts`) |

**Person name order (fixed September 2026):** ARCtrl 3.0.1's signature is `Person.create(orcid, lastName, firstName, …)` (`src/Core/Person.fs`). All 10 elab2arc calls used to pass firstName first, so the names were swapped in every ISA file. Always create people through `Elab2ArcISA.createPerson({ firstName, lastName, email, affiliation, roles, comments })`, never with a positional `Person.create`. Investigation contacts written before the fix are repaired on read: `readOrCreateInvestigation()` calls `repairSwappedContacts()` for the converting user, and `saveInvestigation()` persists the repair. Assay and study files are rewritten on every conversion. Regression test: `tests/unit/person-order.test.js` (run `npm test` in `tests/unit/`).

**Generated Excel Structure:**
| Sheet | Name | Columns |
|-------|------|---------|
| 1 | "samples" | Input [Source Name], Characteristics... |
| 2 | "process nr. 1" | Input, Protocol REF, Parameters, Output |
| 3+ | "process nr. N" | Input, Protocol REF, Parameters, Output |

**Process Linking:** `resolveProtocolInputs(llmData)` (`isa-generation-20260422-1145.js`, shared by the xlsx paths and both graph renderers in core) resolves each input against the upstream materials: sample names, the outputs of *any* earlier protocol, and earlier rows of the same protocol. It does not assume one linear chain. Unknown names that match exactly one known material after normalisation (case, punctuation, plural "s") are repaired. Other unknown names stay as new starting materials. Only a protocol with *no* inputs inherits the previous protocol's outputs. The old rule, "inputs = previous outputs whenever the sets differ", corrupted multi-chain entries and partial consumption (fixed September 2026; regression test `tests/unit/resolve-protocol-inputs.test.js`).

**Per-row parameter values:** `parameters[k].value` is a string (same on every row) or an array with one entry per row (e.g. an OD per sample; prompt parameter rule 6). `reconcileProtocolIO()` returns `paramValues` (each parameter as a rowCount-long column; a 1-entry array is broadcast, any other length is written joined on every row with a warning) and `createProcessTable()` writes one cell per row. Test: `tests/unit/per-row-parameters.test.js`. Known gap: the chunk merge in `llm-service` (multi-chunk entries) de-duplicates inputs/outputs and keeps only the first chunk's parameters, so rows can misalign.

**Key Functions:** `js/modules/isa-generation-20260422-1145.js`
- `createSampleTable(samples)` - Create sample table from LLM-extracted data
- `createProcessTable(protocol, processNr, protocolInfo)` - Create process table
- `createDefaultProcessTable(protocolInfo)` - Fallback when no LLM data

### Assay Title and Description (Fixed April 2026)
Previously, assays only stored metadata in Comment fields, leaving Title and Description empty. This has been fixed to set proper Title and Description properties on ArcAssay objects.

**Title Fallback Chain:**
| Scenario | Title Source |
|----------|-------------|
| LLM enabled, single protocol | `llmData.protocols[0].name` |
| LLM enabled, multiple protocols | `assayName` (experiment identifier) |
| LLM disabled, protocol file exists | `protocolInfo.title` (filename) |
| LLM disabled, no protocol file | `assayName` |

**Description Fallback Chain:**
| Scenario | Description Source |
|----------|-------------------|
| LLM enabled | Combined protocol descriptions (` | ` separator) |
| LLM disabled, protocol file exists | `protocolInfo.description` (markdown excerpt) |
| LLM disabled, no protocol file | Dataset file list description |
| No data | Empty string |

**Key Functions:** `js/modules/isa-generation-20260422-1145.js`
- `generateIsaAssayElab2arcWithDatamap()` - Sets Title and Description with fallback logic (lines 681-722)

### README Generator (Added April 2026)
`js/modules/readme-generator20260504.js` (v`20260504`) generates README.md files for the entire ARC using LLM.

**Public API:** `window.Elab2ArcReadmeGen`
- `generateARCReadmes(gitRoot, options)` - Main entry point; options: `{ stageGit: true, onProgress: fn }`
- `collectRepoData(gitRoot)` - Collect repo structure/file contents
- `buildPrompt(repoData)` - Build LLM prompt from repo data
- `buildRootReadme(arcName, abstract, dataOverview, childReadmes, allImages)` - Build root README deterministically

**Two-phase generation:**
1. **Phase 1:** LLM generates JSON with `{ studies: {...}, assays: {...} }` — each value is the README.md markdown for that study/assay
2. **Phase 2:** Reads back written child READMEs, calls LLM again for a 2-3 sentence abstract, then builds root `README.md` deterministically

**Triggered from UI:** "📝 Generate READMEs" button in ARC tab (`generateARCReadmesFromModal()` in core); also `generateARCReadmesUI()` for post-conversion flow.

**Dependencies:** Requires `window.Elab2ArcLLM.callTogetherAI` (from `llm-service20260504.js`) and `window.FS.fs` (memfs).

**Console prefix:** `[ReadmeGen]`

### Incremental Sync & `HEAD` Diffing (no duplicate SHA-256)
`js/modules/sync-state-20261130.js` (`window.Elab2ArcSync`) stores canonical JSON snapshots in `HEAD`
and computes field-level (`microdiff`) and Excel/ISA cell/row/column-level (`daff`) diffs against
Git `HEAD`. It is pure functions plus an injected `fs` (`memfs` in browser, `node:fs` in Node).

**Record path:** `.elab2arc/sync/<instanceKey>/<experiment|resource>-<id>.json` inside the ARC
(`recordRelativePath()`). `<instanceKey>` is the ELN host with every character outside
`[A-Za-z0-9.-]` encoded as `_xx` (`instanceKey()`), so two instances can never share a folder.
A `elab2arc-sync/2` record holds `source` (instance, type, id, URL), `entry` (canonical JSON of
the normalized ELN entry), optional `isa` (`metadata` + 2D table `sheets` extracted from the
generated ARC workbook), `sourceModifiedAt`, `target`, `convertedAt`, `tool`, `llm`, and `llmRequested`.
Legacy `elab2arc-sync/1` (SHA-256) records still parse safely and classify as `'changed'` so they
upgrade cleanly on re-conversion.

**Normalized Entry Scope & Field Diffing** (`normalizeEntry()`, `diffEntry()`, `diffJson()`):
title, body, extra fields (`metadata` / `metadata_decoded`), owner (name, ORCID, team, and resolved
email), and uploads (id, names, hash, algorithm, size). Object keys and upload arrays are sorted
canonical-JSON style (with `Object.create(null)` so `__proto__` keys stay safe); views, tags,
comments, and `modified_at` are excluded. `microdiff` reports exact `{ type, path, oldValue, newValue }`
changes between stored and live entries, and diffs `.json` files in File Explorer against `HEAD`.

**ISA / Excel Workbook Cell Diffing** (`extractIsaSnapshot()`, `extractExcelJsSnapshot()`, `diffIsa()`, `diffSheets()`):
projects ARCtrl `ArcAssay`/`ArcStudy`/`ArcInvestigation` or `ExcelJS` workbooks into `{ metadata, sheets }`
and uses `daff`'s `compareTables().align()` + `TableDiff` (`Alignment.toOrder()` row/col pairing)
to report added/removed sheets, rows, columns, and exact cell edits (`oldValue → newValue`).
During re-conversion in `js/elab2arc-core20260504.js`, if `diffIsa` finds zero metadata or cell
changes vs. `HEAD`, `HEAD`'s `.xlsx` bytes are restored so Git commits no binary re-zip noise.
`MEMfsGUI1006.js` also exposes a **🔍 Diff vs. HEAD** button on `.xlsx` and `.json` previews using
HTML-escaped renderers (`renderIsaDiffHtml`, `renderJsonDiffHtml`, `renderSheetDiffHtml`).

**Statuses** (`classify()`, `collectStatuses()`): `new`, `changed`, `unchanged`, `missing`,
`retargeted`, `invalid-record`, `deleted`, `not-found`, `other-instance`, and `error`, plus UI
policy statuses `edited` and `llm-requested`. Check fails open on broken/missing records.

**Git trailers** (`buildTrailers()`, `appendTrailers()`): four trailers on each conversion commit —
`eLabFTW-Entry`, `eLabFTW-Instance`, plus `eLabFTW-Modified-At` and `eLabFTW-Target` when known
(no redundant `eLabFTW-Fingerprint` trailer).

**UI (core, `js/elab2arc-core20260504.js`):**
- "🔍 Check for changes" (`#syncCheckBtn` → `window.checkArcForChanges()`) clones the ARC and
  renders statuses plus inline field-level changes in `#syncCheckModal` (read-only).
- "Only convert new or changed entries" (`#incrementalSyncSwitch`, `?incrementalSync=true`) skips
  unchanged entries via `checkIncrementalSync()`.
- `window._lastConversionResult` reports `{ finishedAt, arcName, converted[], skippedUnchanged[], failed[], agentReports[] }`.

### Agentic Extraction & Local LLM Providers (Added December 2026)
- **Local / Custom LLM providers (`js/modules/llm-service20260504.js`):** Supports `lmstudio`, `ollama`, and `custom` OpenAI-compatible endpoints (e.g. oMLX) with model discovery (`#llmCustomModel`), 900s local request timeout (`180s` cloud), dynamic `getDefaultMaxTokens(model) = Math.floor(contextWindow / 2)`, thinking-block stripping (`<think>`, `<|content_thinking|>`), and `Elab2ArcLLM.chatCompletion()` for multi-turn `tools`/`tool_calls` (SSE + non-streaming + inline Inkling tool-call fallback).
- **In-browser agentic loop (`js/modules/arc-agent-20261202.js`, `window.Elab2ArcAgent`):** Enabled via `#enableAgenticModeSwitch` or `?llmMode=agentic|auto`. Runs a bounded `tool_use` loop (`maxTurns = 6`, `maxToolCalls = 12`, `maxOlsLookups = 5`) with 4 tools: `ols4_search` (host-pinned `https://www.ebi.ac.uk/ols4/api/search`, LRU 100 cache), `eln_get_linked_entry` (scoped to IDs referenced in the current protocol, 4 KB cap, secret scrubbing), `isa_validate_draft` (pre-commit structural/unit/IO check), and terminal `submit_extraction` (with explicit nested `characteristics` and `parameters` schemas). Automatically falls back to one-shot extraction if the model rejects `tools` or exhausts turns without submitting.
- **MCP server v0.4.0 (`mcp/server.mjs`):** Adds `llm_mode` (`oneshot|agentic|auto`) + `agent_report` to `convert_entries`, read-only `ols4_search_term` and `validate_arc_isa` tools, and local/custom LLM env vars (`ELAB2ARC_MCP_LLM_PROVIDER`, `_URL`, `_MODEL`, `_KEY`, all redacted by `driver.redact()`).

### CORS Proxy System
Due to browser security restrictions, the app uses proxy fallback (`proxyConfig` in
`js/elab2arc-core20260504.js`), deliberately spanning **two different physical hosts** so the
fallback is real host-level redundancy, not just a second domain on the same box. All proxy
domains are the maintainer's own personal infrastructure, not nfdi4plants-org-shared infra and
not a general-purpose CORS-bypass service - do not point local dev/testing traffic at them (run
your own local proxy instead, see below).
- CORS proxy (eLabFTW/GitLab/GitHub API calls): primary `proxy.wb-e.com`, backup `proxy2.wb-e.com`
- Git proxy (isomorphic-git clone/push): primary `gitproxy.wb-e.com`, backup `gitproxy2.wb-e.com`
- **LFS proxy**: the general CORS proxy (`getCorsProxy()` → `proxyConfig.corsProxy.current`,
  primary `proxy.wb-e.com`), used for the LFS batch API and for the PUT uploads. It is read at
  three call sites: `getLfsProxy()` in `js/modules/git-lfs-service.js` (which reads
  `window.getCorsProxy()` lazily at call time), and two
  `const lfsProxy = getCorsProxyNoTrailingSlash()` in `js/elab2arc-core20260504.js` — one in
  `commitPush()`'s `gitAddAll` staging sweep, one in `processUploadsAndReplaceUrls()`. It
  therefore follows the CORS proxy's primary/backup switch like every other CORS call.

Both origin hosts are fronted by Cloudflare with an Origin CA certificate, trusted **only** by
Cloudflare's edge, not by real browsers - Cloudflare proxying ("orange cloud") must stay enabled
on all of these DNS records, or TLS breaks for every user immediately.

The CORS proxy tries direct access first (`tryDirectFirst: true`) before falling back to the proxy.

All proxy domains allowlist by client `Origin` header, not by target host — only
`https://nfdi4plants.org` (prod) and `http://localhost:3000`/`5173`/`8080` (plus the
`127.0.0.1` equivalents) are allowed; any other origin gets a bare
`403 {"error": "Forbidden: Origin not allowed"}` with no CORS headers, which the browser reports
as an opaque CORS/`TypeError: Failed to fetch` error indistinguishable from the proxy being
down. If your local dev server isn't already on one of the allowlisted ports, run your own local
proxy instead (see below) rather than asking for your port to be added to the allowlist.

#### Local Python CORS Proxy (cors-proxy-py)
A Python port of the Node.js CORS proxy is available at `/Users/xr/git/elab2arc/cors-proxy-py/` for local development — run your own instance rather than relying on the production `wb-e.com` proxies above:

```bash
# Install and run locally
cd cors-proxy-py
pip install -e .
cors-proxy start -p 8333

# Configure in browser console
localStorage.setItem('gitProxyURL', 'http://localhost:8333')
```

**Git Protocol Support:** Handles OPTIONS preflight, GET info/refs, POST git-upload-pack (fetch), and POST git-receive-pack (push) with proper CORS headers and request filtering. Pass GitLab PAT via `onAuth` in isomorphic-git — the proxy forwards the `Authorization` header as-is without modification.

**Note:** `gitProxyURL` (above) only overrides the *git* proxy (`getGitProxy()`). There is no
equivalent localStorage override for the general CORS proxy (`getCorsProxy()` always reads
`proxyConfig.corsProxy.current`) — to point the eLabFTW/GitLab API proxy at a local instance
too, edit `proxyConfig.corsProxy` in `js/elab2arc-core20260504.js` locally, or add matching
`nginx`/`cors-proxy-py`-style rules of your own and edit that constant to point at them. An nginx
alternative: write your own origin-allowlist map + the two `location ~ ^/(?<proto>https?)://...`
and git-proxy blocks, matching the shape of `cors-proxy-py`, if you'd rather run nginx than the
Python proxy.

### Git LFS (Large File Storage)
**All** files in `dataset/` directories are uploaded to Git LFS, regardless of size — this matches the blanket `.gitattributes` pattern elab2arc writes (see below), so every file `.gitattributes` promises is LFS-tracked actually is, **except** when the LFS upload itself fails for a specific attachment (see "LFS upload failure fallback" below) — that's a known, surfaced-to-the-user exception to this guarantee, not a silent one.

**Why unconditional (fixed August 2026):** LFS conversion used to be gated on a 10MB threshold (`shouldUseLFS()` in `git-lfs-service.js`), so small `dataset/` files (e.g. auto-generated `README.elab2arc.md`) were committed as plain blobs while `.gitattributes` still claimed them as LFS. Downstream tools that assume the promise holds — notably DataPLANT's `arc-export` in `-lfs` mode, used by the ARC RO-Crate CI job — crash reading a non-pointer file where an LFS pointer was expected (`Internal Error: Value cannot be null. (Parameter 'array')`), failing the pipeline on any push, not just ones that add new large files.

**How it works:**
1. Any file being staged under a `dataset/` directory is detected during the conversion process (both the live eLabFTW pipeline and the `#extension` alt-input plugin funnel through the same `commitPush` → `gitAddAll` staging sweep, which is LFS-aware — see `gitAddAll`'s `lfsCtx` param in `elab2arc-core20260504.js`)
2. File content is uploaded to GitLab LFS storage via the LFS Batch API
3. A small pointer file (SHA-256 reference) is committed to the git repository instead
4. The LFS proxy handles PUT requests with proper CORS headers

**LFS Pattern:**
```
**/dataset/** filter=lfs diff=lfs merge=lfs -text
```
All files in any `dataset/` directory are tracked by LFS, regardless of extension or size.

**LFS Configuration:**
- Config file: `.gitattributes` (auto-generated with dataset pattern)
- Upload timeout: 5 minutes
- LFS Batch API: `/info/lfs/objects/batch` (GitLab endpoint)

**Testing LFS:**
LFS upload behavior and the per-file plain-blob fallback are covered in the unit test suite (`tests/unit/`).

**LFS upload failure fallback (added August 2026):** if a single attachment's LFS upload
throws (`processUploadsAndReplaceUrls` → `GitLFSService.addFileWithLFS`, e.g. GitHub rejecting
a fine-grained PAT for LFS - see "GitHub Support" above), it no longer aborts the whole
experiment. It falls back to a plain `git.add` for that one file and continues, and surfaces a
warning toast (`showWarningToast`) naming the file, since this is exactly the
`.gitattributes`-promises-LFS-but-file-is-a-plain-blob mismatch the unconditional-LFS fix above
was written to prevent — the toast exists so this doesn't happen silently. This fallback applies
to any host, not just GitHub: a genuine transient LFS failure against PLANTdataHUB/GitLab would
hit the same fallback and toast rather than aborting the experiment. `gitAddAll`'s blanket
`dataset/` staging sweep (used by every `commitPush`) already had an equivalent try/catch before
this fix; this brings the per-attachment upload path in `processUploadsAndReplaceUrls` in line
with it.

**Where LFS is applied:**
- `gitAddAll(gitRoot, lfsCtx)` (core) is the blanket staging sweep every `commitPush()` uses:
  any changed file under a `dataset/` directory is routed through
  `GitLFSService.addFileWithLFS()` instead of a plain `git.add`.
- **LFS-failure fallback in `gitAddAll()`:** if the LFS upload of one file fails, that file is
  staged with a plain `git.add` and a warning toast names it (a missing file would be worse
  than a plain blob - `.gitattributes` promises LFS for `dataset/`). The same fallback exists
  in the per-attachment path `processUploadsAndReplaceUrls()` → `addFileWithLFS`.

### Git Push (never force)
`js/modules/git-safe-push-20261130.js` (`window.Elab2ArcGitPush`) pushes to the DataHUB.
`pushWithoutForce()` only ever does a normal (fast-forward) push: **there is no force-push
anywhere in this app.** When the remote moved on, the push is rejected, the remote changes are
fetched and merged into the local branch, and the push is repeated (up to 3 attempts). A
conversion touches only its own entry folder and its sync record, so that merge normally has
no conflict; if it has one, nothing is pushed and the user is asked to convert again
(`CONFLICT_CODE` = `Elab2ArcPushConflict`) - never a force push as a way out. The merge moves
HEAD, so the worktree and the index are brought back in sync with it afterwards (a local
`git.checkout` with `force: true`, which is not a push).

**Commits are only made when something changed:**
- LFS init: `.gitattributes` is staged after the clone, but the "chore: initialize Git LFS"
  commit is only made when the file really changed - otherwise every run pushed an empty one.
- Investigation: `isa.investigation.xlsx` is only committed when it is not `unmodified`, and a
  run in which no entry was converted leaves the investigation alone (the workbook is re-zipped
  on every save, so it would never compare as unmodified and every no-op run would push a
  content-free investigation commit).

### Error Handling & Robustness Fixes (August 2026)

**Per-entry conversion isolation:** `processElabEntries`'s experiment/resource loops now wrap
each `processExperiment()` call in its own try/catch (`elab2arc-core20260504.js`). Previously
one bad entry threw uncaught, aborted the *entire* batch (all remaining experiments skipped),
and surfaced only a generic "An unexpected error occurred" toast. Now a failing entry logs +
toasts its specific ID (`Skipped eLabFTW experiment <id>: <reason>`) and the batch continues.

**Empty eLabFTW body handling:** eLabFTW returns `body: null` (not `""`) for an experiment with
no content. `processExperiment` used to do `res.body.replace(...)` directly, which threw a
TypeError on that null - previously this was exactly the kind of error the per-entry isolation
above now catches, but it's fixed at the source too: `res.body || ''`, so an empty-content entry
produces an empty protocol instead of erroring at all.

**LLM extraction failure reason:** `callTogetherAI()` (`llm-service20260504.js`) used to swallow
every failure reason internally and return bare `null`, so the caller's toast was a fixed string
regardless of cause. It now tracks the reason (`lastLLMError`, exposed via
`Elab2ArcLLM.getLastLLMError()`) - missing API key, empty protocol content (now checked
explicitly, before ever calling the API), no parseable model output, or the caught
exception/API-error message - and the toast reads
`LLM extraction failed (<reason>), using default structure for: <assayId>` instead of a fixed
string with no indication of why.

**`commitPush()` proxy-fallback scoping bug:** the retry-via-proxy logic in `commitPush()`'s
push failure handler referenced `pushProxy`/`pushProxyStrategy`, which were `const`-declared
inside the sibling `try` block - out of scope in `catch`, so *any* push failure (for *any* host,
not just GitHub) threw `ReferenceError: pushProxy is not defined` instead of running the
intended direct→proxy fallback, masking the real error. Fixed by declaring them with `let`
above the `try`.

**Hardcoded "PLANTDataHUB"/"GitLab URL" messages (fixed September 2026):** push-progress,
success, and error messages (`commitPush()`, `handleError()`, README-push toasts) used to say
"PLANTDataHUB" or "GitLab URL" unconditionally, which was only ever accurate for the default
`git.nfdi4plants.org` host - misleading for anyone using a custom GitLab, GitHub, or other
DataHub instance. Added `getShortHostLabel(url)` (`elab2arc-core20260504.js`, next to
`isGitHubHost()`) - protocol-stripped `host` via `new URL(...).host`, falling back to a regex
strip if the URL doesn't parse - and routed every such message through it (using the specific
push target `datahubURL` where in scope, `getDatahubURL()` otherwise). Generic messages that
referenced the app's own `gitlabURL` variable (which can hold a GitHub or custom-instance URL,
not just GitLab) were reworded from "GitLab URL" to "ARC URL" instead - the sentinel-string
comparisons against the literal placeholder text `'GitLab URL'` (matching `#gitlabInfo`'s
default DOM content) were left untouched since those aren't user-facing.

## Deployment

`nfdi4plants.org/elab2arc/` is deployed via GitHub Pages, auto-built from every push to
`origin/main` (legacy build, source branch `main`, path `/`, no separate CI step). Whatever is on
`main` goes live automatically once pushed - a push to `main` is a real production deploy, not
just a repo update, so confirm scope with the user before pushing unrelated in-progress work.

A separate, unrelated landing-page deployment (reviewer/poster access pages for manuscript review)
exists outside this repo on private infrastructure the maintainer runs - not GitHub Pages, not
triggered by this repo's git push, and not documented here since it isn't part of this codebase.

**DataHUB token scoping for demo/review links (August 2026):** one-click demo links embed a
DataHUB (GitLab) personal access token as a URL parameter, and the app's ARC list is simply
whatever `GET /projects?membership=true` returns for that token - the app has no way to filter
which ARCs are shown beyond what the token itself can see. A GitLab **Personal Access Token**
is always account-wide: if the underlying account is a member (even Owner) of several ARCs, the
token can read/write all of them regardless of which one a demo link is "supposed" to target -
confirmed this the hard way when a demo token meant for one test ARC turned out to also have
Owner access to unrelated ARCs including a real manuscript one. The fix is a GitLab **Project
Access Token** created directly on the target project (Settings → Access Tokens) - this creates
an isolated bot user whose only membership, anywhere, is that one project, so both the write
access and the ARC list are correctly scoped with no code change needed. When rotating a demo
token, verify scope empirically before distributing it (check `/personal_access_tokens/self` for
its scopes, `/projects?membership=true` for what it can see, and ideally a real write-permission
probe like creating and immediately deleting a throwaway branch on a project it should *not* be
able to touch) - don't assume a "different token string" is the same as "differently scoped."

**Gotcha - Project Access Tokens default to Developer, which can't push to a protected default
branch:** if the target project's `main` requires Maintainer to push (a common protected-branch
setting), a newly-created Project Access Token needs `access_level=40` (Maintainer) set
explicitly at creation, or the token's push will fail even though it's correctly scoped. This
was caught by actually running a real conversion end-to-end (not just checking link shape) after
rotating one of these tokens - the mismatch only shows up as a push failure at conversion time.
Also: protected branches commonly have `allow_force_push: false`, so cleaning up a real test
conversion's pushed commits can't be done with a force-push/reset - use GitLab's revert-commit
API (`POST /projects/:id/repository/commits/:sha/revert`) instead, newest commit first, and
verify via tree/blob hash equality against the pre-test commit that the working state is back to
byte-identical.

## Multi-ELN & Alternative Input (`#extensionTab`)

- `js/modules/eln-adapter-20261201.js` (`window.Elab2ArcElnAdapter`, CommonJS export for Node tests): defines a pluggable source-adapter registry (`elabftw`, `kadi4mat`) and direct **Kadi4Mat REST API v1** integration (`normalizeBaseUrl`, `authHeaders`, `checkConnection`, `listRecords`, `fetchRecord`, `convertKadiExtrasToMarkdown`, `normalizeKadiRecordToExperiment`, `kadiRecordToSyncEntry`). Credentials for Kadi4Mat live only in `localStorage` (`elab2arc_kadi_url`, `elab2arc_kaditoken`), never in cookies or URLs.
- `js/modules/alt-input-parsers-20260730.js` (`window.AltInputParsers`, CommonJS export with injectable `opts.JSZip`): parses **ELN Consortium `.eln` (RO-Crate)** archives across ELN dialects (eLabFTW, RSpace, Kadi4Mat, SampleDB, Labfolder, openBIS) — supporting array `@type` values, root `about` + `hasPart` `Dataset` discovery with single-root fallback, external HTML/Markdown note resolution without duplicating the note in `dataset/`, array `author`/`creator` with ORCID/email/affiliation, keywords, license, and `sourceEln`. Also provides `parseSingleFile()` for standalone `.md`/`.markdown`/`.html`/`.htm` files alongside ZIP archives and Obsidian vaults.
- `js/modules/alt-input-convert-20260730.js`: converts selected parsed entries or live Kadi4Mat records into ARC studies/assays using self-contained `escapeHtml()`, `window.TokenStore`, `Uint8Array` attachment writes (no Node `Buffer`), `Elab2ArcSkeleton.ensureArcSkeleton()`, investigation contact/license updates committed and pushed alongside assays, `.elab2arc/sync/` records for Kadi4Mat API entries, and `window.safePushToRemote` (never `force: true`).

## MCP Server and Agent Skill (`mcp/`)

`mcp/` is a Node MCP server (`server.mjs`, package `@modelcontextprotocol/server` v2.4.0) that
lets an AI agent keep an ARC in sync with eLabFTW. It does not re-implement the conversion: it
drives the **real app** in headless Chromium (Playwright, `lib/app-driver.mjs`), so an agent
gets exactly the conversion a user gets. See `mcp/README.md` for the client setup.

**Protocol:** Model Context Protocol revision **2026-07-28**. A 2025-era client is still served
(the test connects one and gets `2025-11-25`).

**Tools** (three):

| Tool | Writes | What it does |
|------|--------|--------------|
| `list_elabftw_entries` | no | Lists eLabFTW experiments/resources (id, title, last change, owner) |
| `check_arc_changes` | no | Clones the ARC and reports the status of every recorded entry plus the given IDs |
| `convert_entries` | yes: commit + push of `main` | Converts entries; `only_changed` (default `true`) skips unchanged ones |

Annotations: `list_elabftw_entries` and `check_arc_changes` carry `readOnlyHint: true`,
`convert_entries` carries `readOnlyHint: false` and `destructiveHint: true`. `llm: true` is
refused unless the server operator consented to the cloud LLM.

**Skill:** `mcp/skills/elab2arc-sync/SKILL.md`, published to clients through the MCP Skills
extension (`io.modelcontextprotocol/skills`); the test verifies its digest. It can also be
copied into a client's skills folder.

**Environment variables** (credentials are never tool arguments, so they never pass through the
model): `ELABFTW_URL`, `ELABFTW_TOKEN`, `DATAHUB_TOKEN` (all required); `ELAB2ARC_APP_URL`
(default `https://nfdi4plants.org/elab2arc/`), `DATAHUB_URL`, `DATAHUB_API_SUFFIX` (custom Git
host), `ELAB2ARC_ARC_HOSTS` (the hosts the DataHUB token may be sent to), `ELAB2ARC_MCP_LLM_CONSENT`
(`community`), `ELAB2ARC_MCP_OFFLINE=1` (block every non-local request except static CDN GETs).

**How the driver passes parameters and tokens:** the browser opens the clean app URL and an
init script (running before the app's own scripts) writes the non-secret parameters into the
address with `history.replaceState`, where `softRoute()` reads them. The same script saves the
configured Git host in `localStorage` (so the app does not ask the user to confirm the host of
the link) and puts the two tokens into the app's token store (`elab2arc_elabtoken`,
`elab2arc_datahubtoken`); the app reads its tokens from there when the link has none. The
tokens are therefore never in a URL, never in a `Referer` and never in a `Cookie` header. Every
result, error and progress message is redacted (`driver.redact()`) before it leaves the server.

Run it: `cd mcp && npm install && npx playwright install chromium && npm test`.

## Security Model and Safe Rendering

Rules for new code. All helpers live in `js/elab2arc-core20260504.js` unless stated otherwise.

- **Never put eLabFTW or link data into `innerHTML` unescaped.** The eLabFTW protocol body is
  user-written HTML rendered in this app's origin, where the tokens live. Use `escapeSyncHtml()`
  for plain text, `formatMessageHtml()` for text with the app's own formatting tags (`br`, `b`,
  `strong`, `em`, `code`, `i`) and `sanitizeProtocolHtml()` for a protocol body.
- `showToast(message)` escapes its message (through `formatMessageHtml()`); `showToastHtml(html)`
  takes **trusted** markup only - a literal of the core file, never data from eLabFTW, a git
  host or a link. The same split applies to any other `innerHTML` write.
- `sanitizeProtocolHtml()` runs a protocol body through DOMPurify (`USE_PROFILES: { html: true }`,
  `target` allowed, `rel="noopener noreferrer"` added to `target="_blank"` links, only
  http(s)/mailto/... URIs kept). DOMPurify is loaded from jsdelivr with an SRI hash
  (`index.html`); without it the body is shown as plain text, never as markup - it fails closed.
- **Tokens live in the token store, not in cookies.** `TokenStore` (`window.TokenStore`) reads
  and writes the localStorage keys `elab2arc_elabtoken` and `elab2arc_datahubtoken`. A cookie is
  sent to the app's web host with every request, a localStorage entry is not.
  `migrateTokensFromCookies()` moves a token of an older version out of its cookie into the
  store and deletes the cookie. Never write a token into a cookie or a URL.
- **A link may not point the DataHUB token at another host.** `evaluateLinkDatahubHosts()`
  compares the Git host and the SSO URL of a link with the saved ones and asks the user to
  confirm a different one; `resolveLinkArcURL()` does the same for the ARC URL of a one-click
  link and refuses an unsafe URL outright. An unsafe URL is never taken, not even after a
  confirmation.
- The **`no-referrer` meta tag** (`index.html`) keeps the tokens out of `Referer` headers.
- **Tokens are stripped from the address bar:** after a one-click link has been read,
  `softRoute()` removes `elabtoken` and `datahubtoken` from the URL with `history.replaceState`,
  so they do not stay in the browser history.
- **The LLM consent gate fails closed:** `callTogetherAI()` (`js/modules/llm-service20260504.js`)
  checks `providerConsentGiven(provider)` before it sends anything; without the recorded
  consent nothing leaves the browser and the LLM step is skipped.

## Development Guidelines

### Running Locally
```bash
# Serve static files (any HTTP server)
python -m http.server 8000
# or
npx serve
```
Then open http://localhost:8000

### Building the ARCtrl Bundle

The `js/arctrl.bundle.js` file is a webpack bundle containing ARCtrl 3.0.1, memfs, and helper functions. To rebuild:

```bash
cd js
npm install
npm run build
```

**Key files in `js/`:**
- `package.json` - Dependencies (arctrl 3.0.1, memfs 3.6.0)
- `src/index.js` - Entry point with helper functions
- `src/Xlsx.js` - Wrapper for FsSpreadsheet Xlsx module
- `webpack.config.cjs` - Build configuration with polyfills

**Bundle exposes:**
- `window.arctrl` - ARCtrl library (ARC, ArcAssay, Comment, etc.)
- `window.Xlsx` - Excel file handling (fromXlsxFile, toFile)
- `window.FS` - memfs filesystem ({ fs })
- `window.ARC2JSON`, `window.newAssay`, `window.fullAssay` - Helper functions

**Note:** memfs 3.6.0 is used (not 4.x) because v4 uses `node:` imports that webpack doesn't support.

### File Versioning
Files use cache-busting query parameters: `?v=<version stamp>`. The stamp is a date
(`YYYYMMDD`, e.g. `20261130` for `js/modules/sync-state-20261130.js`) or a full timestamp
(`YYYYMMDDHHMMSS`, e.g. `20260304120101` for `js/bootstrap.bundle.min.js`). Bump the stamp of
a file when its content changes, otherwise the browser keeps the old copy.

### Code Style
- Functional JavaScript patterns
- Bootstrap 5 for UI components
- Modular organization in `/js/modules/`
- ARCtrl bundle requires webpack build (`js/arctrl.bundle.js`)

### Filesystem Consistency (CRITICAL)
The project uses multiple filesystem-like systems:
- `window.FS.fs` - memfs in-memory filesystem (for directories, git operations)
- `window.Xlsx.toFile()` / `window.Xlsx.fromXlsxFile()` - ARCtrl's Excel file handling

**Important:** Always use ARCtrl methods for Excel files. Do NOT mix `fs.existsSync()` with `Xlsx.fromXlsxFile()` - they may use different internal filesystems.

**Correct pattern for Excel files:**
```javascript
// Read: Use Xlsx.fromXlsxFile with try-catch
try {
  const workbook = await window.Xlsx.fromXlsxFile(path);
  // Process workbook...
} catch (readError) {
  console.warn('File not found or unreadable:', readError.message);
}

// Write: Use Xlsx.toFile
await window.Xlsx.toFile(path, spreadsheet);
```

**Only use `fs` for:**
- Directory operations: `fs.readdirSync()`, `fs.statSync()`, `fs.existsSync(dirPath)`
- Git operations

**Key file:** `js/modules/isa-generation-20260422-1145.js` - `readOrCreateInvestigation()`, `saveInvestigation()`, `registerStudyToInvestigation()`, `registerAssayToInvestigation()` functions

### Filesystem Instance Consistency (CRITICAL - March 2026)

**The Problem:**
The application uses multiple filesystem references that must all point to the same `window.FS.fs` instance. When different `fs` instances are used, directories created in one filesystem are not visible to another, causing ENOENT errors.

**Fix Location:**
- `js/elab2arc-core20260504.js` line 10: `var fs = window.FS.fs;` (NOT `var fs = FS.fs;`)
- `js/src/Xlsx.js` line 29-35: `getFs()` function that returns `window.FS.fs`
- `js/src/Xlsx.js` line 60-67: Added directory creation before file write

**Verification:**
```javascript
// In console, verify filesystems are unified:
fs === window.FS.fs  // Should return: true
```

**If ISA files fail to create:**
1. Check console for "[Xlsx.js] Creating directory:" messages
2. Verify `fs === window.FS.fs` in browser console
3. Rebuild arctrl.bundle.js if source files were modified: `cd js && npm run build`

### ARCtrl 3.0.1 Migration Notes (March 2026)

**GetHashCode TypeError Fix + name order:**
ARCtrl 3.0.1's internal F# hashing fails when `undefined` values are passed to constructors, and `Person.create` is positional with **lastName before firstName**. Both pitfalls are handled by one helper, so always use it:

```javascript
// CORRECT - named fields; createPerson() maps them to ARCtrl's
// (orcid, lastName, firstName, midInitials, email, ...) order and adds '' fallbacks
const person = Elab2ArcISA.createPerson({
  firstName: metadata.firstName,
  lastName: metadata.familyName,
  email: metadata.email,
  affiliation: metadata.affiliation,
  roles: [roles],
  comments: [comments_p]
});

// INCORRECT - positional call: firstName lands in LastName (and undefined -> GetHashCode error)
const person = window.arctrl.Person.create(void 0, metadata.firstName, metadata.familyName /* ... */);
```

**Directory Creation Before Write:**
When saving ISA files, ensure parent directories exist before writing:

```javascript
async function saveInvestigation(gitRoot, investigation) {
  const isaPath = memfsPathJoin(gitRoot, 'isa.investigation.xlsx');

  // Ensure directory exists before writing
  const fs = window.FS.fs;
  if (!fs.existsSync(gitRoot)) {
    fs.mkdirSync(gitRoot, { recursive: true });
  }

  const spreadsheet = window.arctrl.XlsxController.Investigation.toFsWorkbook(investigation);
  await window.Xlsx.toFile(isaPath, spreadsheet);
}
```

**Files modified for 3.0.1 compatibility:**
- `js/modules/isa-generation-20260422-1145.js` - `createPerson()` helper (named fields, `|| ''` fallbacks, correct lastName/firstName order)
- `js/modules/isa-generation-20260422-1145.js` - Added directory creation in saveInvestigation()
- `js/src/index.js` - Uses `Comment.create` (not `Comment$`) for ARCtrl 3.0.1

## Core Function Parameters

### `params` Object
The `params` object is returned by `getParameters()` and contains all authentication and configuration data. **Always use `params.datahubtoken` instead of `window.localStorage.getItem('datahubtoken')`** for consistency.

**Structure:**
```javascript
{
  elabidList: {
    elabExperimentid: [...],  // Array of experiment IDs
    elabResourceid: [...]     // Array of resource IDs
  },
  elabtoken: string,          // eLabFTW API token
  datahubtoken: string,       // DataHUB/GitLab token (use this, not localStorage)
  instance: string            // eLabFTW instance URL (e.g., "https://elabftw.hhu.de/api/v2/")
}
```

**Key Functions Using `params`:**
- `processElabEntries(params, users, gitlabURL, arcName)` - Main conversion orchestrator
- `processExperiment(...)` - Per-experiment processing
- `commitPush(params.datahubtoken, ...)` - Git commit and push

**Token Retrieval:**
- Use `params.datahubtoken` within conversion functions
- Use `getDatahubToken()` / `getElabToken()` (both read the token store) in other contexts
- Avoid direct `window.localStorage.getItem('datahubtoken')` calls - the token store key is
  `elab2arc_datahubtoken`, and `extractCookie()` is only used to migrate a token of an older
  version out of its cookie and into the store

## Key Files for Modification

| Task | File |
|------|------|
| Main UI flow | `index.html` |
| Core conversion logic | `js/elab2arc-core20260504.js` |
| ISA-Tab generation | `js/modules/isa-generation-20260422-1145.js` |
| LLM integration | `js/modules/llm-service20260504.js` |
| README generation | `js/modules/readme-generator20260504.js` |
| Cloud LLM consent state | `js/modules/llm-consent-store.js` |
| Git operations | `js/git.js` |
| Git LFS | `js/modules/git-lfs-service.js` |
| Git push without force | `js/modules/git-safe-push-20261130.js` |
| Change detection / sync records | `js/modules/sync-state-20261130.js` |
| MCP server and agent skill | `mcp/server.mjs`, `mcp/lib/app-driver.mjs`, `mcp/skills/elab2arc-sync/SKILL.md` |
| Browser E2E and MCP test harnesses | `tests/e2e/sync/`, `mcp/test/mcp-e2e.test.mjs` |
| ARCtrl bundle | `js/arctrl.bundle.js` |
| UI styling | `css/custom0929.css`, `css/elabGUI1305.css` |

## Configuration

### API Endpoints
- eLabFTW instances configured in `index.html` (the instance dropdown, ~lines 272-283)
- CORS proxies defined in JavaScript files

### LLM Providers
Configured in Token tab (index.html, ~line 411). Multi-provider support:

| Provider ID | Name | Requires Key | Endpoint |
|-------------|------|-------------|---------|
| `dataplan` | Community Server (default) | No | `https://h.dataplan.top/v1/chat/completions` |
| `dataplan-gemma` | Community Server gemma | No | `https://h.dataplan.top/v1/chat/completions` |
| `lmstudio` | LM Studio (Local) | No | `http://localhost:1234/v1/chat/completions` |
| `together` | Together.AI | Yes | `https://api.together.xyz/v1/chat/completions` |
| `ollama` | Ollama (Local) | No | `http://localhost:11434/v1/chat/completions` |
| `custom` | Custom API | No | User-configured |

Default provider: `dataplan`. The `dataplan` and `dataplan-gemma` providers hard-wire their model in `getSelectedModel()` (`js/modules/llm-service20260504.js`) regardless of `togetherAIModel`:
- `dataplan` → `deepseek-ai/DeepSeek-V4.1-Flash` (October 2026, with the prompt v6 deployment; before that `deepseek-ai/DeepSeek-V4-Flash-0731`, which in September 2026 replaced `openai/gpt-oss-20b` after gpt-oss-20b was scheduled for removal from the DataPLANT Community Server; `openai/gpt-oss-20b` itself replaced `Qwen/Qwen3-235B-A22B-Instruct-2507-tput` in July 2026, matching the same change in `dmp-eva`). DeepSeek-V4-Flash is a reasoning model that streams `reasoning_content` separately from `content` in each SSE delta — the streaming parser in `callTogetherAI()` only reads `delta.content`, so reasoning text never leaks into the extracted JSON. Verified live against `h.dataplan.top` with a realistic multi-protocol extraction prompt: reasoning + completion together used ~8.6K of the 16K token budget with `finish_reason: "stop"` (not truncated), producing valid, well-linked JSON across 10 chained protocol steps.
- `dataplan-gemma` → `google/gemma-4-31B-it`

Valid Together.AI models (from `VALID_MODELS`, used only for the `together` provider's model dropdown):
- `Qwen/Qwen3-235B-A22B-Instruct-2507-tput` (default)
- `openai/gpt-oss-120b`

**Cloud LLM privacy consent (added August 2026):** `dataplan`/`dataplan-gemma`/`together` send
protocol text off the browser to a remote server; `lmstudio`/`ollama`/`custom` don't. A Bootstrap
modal (`#llmConsentModal` in `index.html`) names the specific service (Together.AI /
DataPLANT Community Server) and endpoint host, gated behind a checkbox that must be ticked
before "Accept & Continue" is enabled. It's shown by `window.requestCloudLlmConsent(provider)`
(`js/elab2arc-core20260504.js`), triggered from `saveApiProvider()` (dropdown onchange) and
`toggleTogetherAPIKeyField()` (turning "Enable LLM Annotation Table" on) — both only when
`providerConsentGiven(provider)` is false. Consent is remembered per provider-group in
localStorage (`llmCloudConsent_together`, `llmCloudConsent_community` — dataplan and
dataplan-gemma share one group since both hit `h.dataplan.top`).

**State model (Zustand, added August 2026):** current provider + per-group consent live in a
single vanilla Zustand store (`js/modules/llm-consent-store.js`, loaded as a `<script
type="module">` in `index.html` before `elab2arc-core20260504.js` - module scripts always finish
executing before `DOMContentLoaded` fires, the same ordering the pre-existing `http.js` module
import already relies on, so `window.Elab2ArcConsentStore` is guaranteed to exist by the time any
consent code runs). `createStore` is pulled from `https://cdn.jsdelivr.net/npm/zustand@5/vanilla/+esm`,
consistent with this app's existing pattern of loading libraries from CDN `<script>` tags
(jsdelivr/unpkg, no bundler). The store has exactly two mutators, each the *only* place that
writes the corresponding localStorage key:
- `setProvider(provider)` - mirrors the `<select>`'s value; `saveApiProvider()` calls this
  *synchronously, before* awaiting the consent-gate promise, so every subscriber re-renders off
  the newly-selected provider immediately, even while a consent decision for it is still pending.
  (Older versions of this code called it only after the gate resolved, which is why the status
  checkbox could briefly show a *different* provider's consent state while the modal for the
  newly-selected one was still open - fixed by moving this call earlier.)
- `setConsent(group, granted)` - the one write path for a consent flag.

`providerConsentGiven(provider)` reads `window.Elab2ArcConsentStore.getState().consent[group]`.
`renderConsentStatusUI()` is the *only* function that touches `#llmConsentStatusRow`'s DOM, and
is registered once as a store subscriber (in the `DOMContentLoaded` handler, alongside an initial
call) rather than being invoked manually from each place that changes provider/consent - so no
call site can forget to keep the status row in sync.

**Status checkbox is a real, revocable toggle**, following the same pattern as
`#enableDatamapSwitch` (plain `onchange`, not `onclick`+`preventDefault`): the browser flips
`#llmConsentStatusCheckbox` immediately on click in either direction, and
`window.handleConsentStatusCheckboxChange()` reacts afterward. Ticking it **on** routes through
`requestCloudLlmConsent()` (still requires reading the full notice) and reverts the checkbox if
declined. Ticking it **off** is a direct, immediate revoke - no modal - calling
`setConsent(group, false)`, and also switches off "Enable LLM Annotation Table" if it was
actively on for the now-revoked provider. Reviewing the notice text without changing anything is
a separate `(view details)` button (`showCloudLlmPrivacyNotice()`), not wrapped by the
checkbox's `<label for>`, so viewing and toggling are two independent actions.

**Gotcha - modal hide/accept ordering:** `#llmConsentModal` has the Bootstrap `fade` class (most
modals in this app do; `loadingModal`/`folderModal` are the only other exceptions). Even so, the
Accept/Cancel handlers call `finish(accepted)` *before* `modal.hide()`, not after - `finish()`
sets a `decided` guard and removes its own `hidden.bs.modal` listener as part of its cleanup.
Do not reorder this to `hide(); finish(...)`: an unanimated modal (no `fade` class, or
`prefers-reduced-motion` active even *with* `fade` - `Modal._isAnimated()` checks
`classList.contains("fade")`, and reduced-motion makes Bootstrap skip the transition regardless)
dispatches `hidden.bs.modal` **synchronously** inside `hide()`, which would let the modal's own
"any other close path counts as decline" safety-net handler race ahead of and win over the
intended `finish(true)` - i.e. Accept would silently record a decline. (This was a real,
previously-shipped bug: the modal lacked `fade` and called `hide()` first, so clicking "Accept &
Continue" never actually granted consent - only pre-seeded localStorage state ever showed as
granted. Root-caused via a live click-through in Playwright, not by inspection alone.)

**Site-wide "under active revision" banner (added August 2026, browser-tested):** `#revisionBanner`
in `index.html` is a fixed, full-width, closable notice above the also-fixed `#mainNavbar`.
`initRevisionBanner()`/`window.dismissRevisionBanner()` (`js/elab2arc-core20260504.js`) measure
its real rendered height and push `#mainNavbar` (`nav.style.top`), the page body
(`body.style.paddingTop`), and `#toastContainer` down by that amount, recalculated on window
resize (banner text wraps to more lines on narrow viewports). Dismissal is remembered via a
dated localStorage key (`elab2arcBannerDismissed_v20260819`); bump the date suffix when the
banner's message changes so users who already dismissed the old one see the new one.
**Gotcha:** `#toastContainer` uses Bootstrap's `.top-0` utility class, which is `!important` and
silently wins over a plain `element.style.top` — the offset code removes that class before
setting the inline style (and restores it on dismiss).

### localStorage Keys
- Selected eLabFTW instance (`instance`)
- API tokens, via the token store: `elab2arc_elabtoken`, `elab2arc_datahubtoken`
- Together.AI API key (`togetherAPIKey`) and the selected LLM provider (`llmApiProvider`)
- LLM model preferences
- User prompts
- Cloud-LLM consent per provider group (`llmCloudConsent_together`, `llmCloudConsent_community`)
- The Git host the app talks to (`datahubURL`, `datahubAPISuffix`, `datahubSSOURL`)

## Common Tasks

### Adding a New eLabFTW Instance
Edit `index.html` (~line 273, the instance dropdown), add new dropdown item:
```html
<li><button class="dropdown-item" onclick="setelabURL('YOUR_URL/api/v2/')"
    type="button">eLabFTW Instance: NAME</button></li>
```

Current instances: DataPLANT (`elab.dataplan.top`), HHU (`elabftw.hhu.de`), a hidden Demo entry
(`demo.elabftw.net`), and a custom input field.

### Custom DataHub/GitLab Instance
Users can configure a custom DataHub/GitLab instance via the Token tab UI (checkbox "Use custom DataHub/GitLab instance"):
- **GitLab URL** - Base URL (e.g. `https://gitlab.com`), no API suffix
- **API Suffix** - Default `/api/v4`
- **SSO/Token URL** - URL to obtain a personal access token

### GitHub Support (added August 2026)
The DataHub connector also supports GitHub, detected via `isGitHubHost()`
(`getDatahubURL()` containing `github.com`) in `elab2arc-core20260504.js`. Set
**GitLab URL** to `https://api.github.com` and leave **API Suffix** empty - GitHub's
API is unversioned at the host root, and `getDatahubAPIURL()` skips the suffix
entirely for GitHub hosts (an empty custom suffix would otherwise fall back to the
GitLab default `/api/v4` via `setDatahubAPISuffix()`).

`checkGitLabConnection()`, `fetchUserProjects()`, `createGitLabRepo()`, and
`fetchUser()` all branch on `isGitHubHost()` to use GitHub's `/user` and
`/user/repos` endpoints instead of GitLab's `/user`/`/projects`, and
`mapGitHubRepoToProject()` maps GitHub's repo/user field names (`clone_url`,
`full_name`, `private`, `login`) onto the GitLab-shaped fields
(`http_url_to_repo`, `path_with_namespace`, `visibility`, `username`) the rest of
the app consumes.

**Verified fully working end-to-end, including a real push of real converted
content** (live, real GitHub PAT, real eLabFTW data): connection check, user
info, repo listing, `cloneARC()`/`datahubClone()`, and a full
`processElabEntries()` run converting 5 real eLabFTW demo experiments
(`elab.dataplan.top` IDs 40-44) into ARC assays and pushing them - all through
the actual production functions, not a synthetic test. Result:
`github.com/xiaoranzhou/elab2arc-github-test` now has real assay content
(`isa.assay.xlsx`, protocol markdown, dataset attachments, `isa.investigation.xlsx`)
across 5 real commits plus the investigation-linkage commit.

GitHub's git-over-HTTPS endpoints send no CORS headers (confirmed via direct
header inspection), so a browser can't reach them directly - the existing git
proxy (`getGitProxy()` → `gitproxy.wb-e.com`) handles this with no
target-domain allowlist at all. Its `{"error": "Forbidden: Origin not allowed"}`
response is a **client-Origin** allowlist check (`https://nfdi4plants.org`,
`localhost:3000`/`5173`/`8080`) unrelated to the target host - production
traffic from `https://nfdi4plants.org/elab2arc/` (per `readme.md`, the actual
hosting URL) satisfies it. Testing from a different local dev port will hit
that same 403 and can look like a GitHub-specific block - it isn't one.

**Token permission matters, independent of everything above:** a GitHub PAT
that can list/fetch but not push looks identical to a working setup right up
until the actual push - `git-receive-pack` and the REST Contents API both
return the same `403 Resource not accessible by personal access token` for a
read-only-scoped fine-grained PAT. Confirmed by testing a REST API write
directly (`PUT /repos/.../contents/...`) independent of git/proxy entirely,
before concluding it was a permissions issue rather than a code/infra one.
Fine-grained PATs need "Contents: Read and write" explicitly granted.

**Four real bugs found and fixed** (bugs 1-2 via the end-to-end push run; bug 3
via a follow-up review checking every field the repo-selection table reads
against what the GitHub mapping actually provides; bug 4 via an independent
audit by a second model, Kimi K3, run in a separate tmux session against the
committed diff - see "Independent audit" below):
1. `commitPush()`'s proxy-fallback retry: `pushProxy`/`pushProxyStrategy` were
   `const`-scoped inside the initial `try` block, so the `catch` block's
   fallback logic threw `ReferenceError: pushProxy is not defined` on any push
   failure, masking the real error. Now declared outside the `try`. (Applies to
   any host, not just GitHub - see "Error Handling & Robustness Fixes" below.)
2. A single attachment's LFS upload failure (`processUploadsAndReplaceUrls` →
   `addFileWithLFS`) aborted the entire experiment, unlike `gitAddAll`'s
   blanket sweep which already degrades gracefully. Now falls back to a plain
   `git.add` for that file, continues, and surfaces a warning toast (see "LFS
   upload failure fallback" below - also host-agnostic, not GitHub-only).
3. `mapGitHubRepoToProject()` didn't map `web_url` (GitHub's `html_url`) - the
   repo-selection table (`fetchUserProjects`'s rendered `<tr>`) reads
   `project.web_url` for both the repo-name link and the "View" link, so for
   every GitHub repo both rendered as `href="undefined"`. Fixed by adding
   `web_url: repo.html_url` to the mapping; verified live that the rendered
   table now shows real `github.com/...` links and that "Select assay"/"Select
   study"/"Select a specific ARC folder" all still set the correct target path
   and clone URL, matching GitLab's rendering exactly.
4. `fetchUser()`'s GitHub normalization mapped `username`/`commit_email` but
   not `name` - GitHub's `GET /user` returns `name: null` for any account with
   no display name set (a common state), and `createNewArc()` does
   `window.userId.name.split(" ")` unguarded, so "Create a new ARC" would
   throw for those users. Fixed: `userJSON.name = userJSON.name || userJSON.login`.

### Independent audit (Kimi K3, August 2026)

The commit adding GitHub support was independently audited by a second model
(Kimi K3, via `kimi-code`, run in a separate tmux session with no context from
the authoring session) against the committed diff, cross-checking every
touched function's pre-commit vs post-commit behavior. Confirmed correct: the
`pushProxy` fix, all GitLab paths unchanged, the `mapGitHubRepoToProject()`
field mapping, the LFS fallback's ordering (pointer only written after a
successful upload, so the fallback's plain `git.add` can't stage a broken
pointer), the null-body fix, and the `lastLLMError` mechanism. Found bug 4
above (fixed) plus two gaps, both since fixed and live-verified (real
GitHub account, real test repo, plus one synthetic-pagination check):

- **`updateGitLabProjectDescription()` now branches on `isGitHubHost()`**:
  `PATCH {base}/repos/{owner}/{repo}` with `{ description }` (GitHub's
  documented endpoint - confirmed via its own `documentation_url` in the
  error response) instead of GitLab's `PUT /projects/:id`. `projectPath` was
  already being derived by both call sites as an unencoded `"owner/repo"`
  string, which is exactly the two path segments GitHub's endpoint needs
  (GitLab instead needs the whole string as one percent-encoded ID). **Code
  verified correct independently via raw `curl` with the real PAT** (same
  403 as the app, and GitHub's error pointed at
  `docs.github.com/rest/repos/repos#update-a-repository` - the exact
  endpoint implemented) - **but blocked on token scope**: this operation
  needs "Administration: Read and write" on a fine-grained PAT, a *third*
  distinct scope dimension from "Contents" (needed for push/LFS, see
  above). The PAT used for this session's testing only has Contents scope.
  Not a code bug - noted here so a future session doesn't waste time
  re-diagnosing the same 403.
- **`fetchUserProjects()`'s GitHub branch now paginates** (loops
  `page=1,2,3...` at the API's `per_page=100` max until a short page
  confirms the end, capped at 20 pages/2,000 repos) and **filters
  client-side by the `search=` term** pulled back out of `apiParameter`
  (GitHub's `/user/repos` has no server-side name-search; its actual search
  endpoint, `GET /search/repositories`, has a different response shape, so
  filtering the already-paginated list avoids a second endpoint-shape
  special case). **Verified live against the real account**: real repo
  count went from 90 (first push-testing session) to 120 now, correctly
  spanning 2 real pages (`page=1` returning 100, `page=2` returning 20,
  confirmed via network trace) - not a synthetic test, this account
  genuinely exceeds 100 repos. Search filter verified too (`?search=elab2arc`
  correctly returned exactly the 3 real repos matching that substring).

**GitLab had the identical latent bug, fixed the same session** (not part of
the Kimi audit - found by asking "does GitLab pagination need the same fix?"
after fixing GitHub's). `fetchUserProjects()`'s GitLab branch did a single
fetch with no pagination loop either. Confirmed empirically against
gitlab.com (unauthenticated, public `/projects`) that GitLab silently caps
`per_page` at 100 regardless of what's requested - the previous default
`per_page=200` was doing nothing; the response came back with
`x-per-page: 100`, only 100 items, and a real `Link: rel="next"` header
proving more existed. Any GitLab/PLANTdataHUB user with >100 projects was
silently missing results, identically to the GitHub gap.

Fixed the same way as GitHub (page-looping, `per_page=100`) rather than
using GitLab's keyset pagination mode + the `Link` header, for two
independently-confirmed reasons: (1) `pagination=keyset` combined with an
explicit `page=N` **silently ignores the page param and re-returns page 1
every time** - confirmed empirically (`page=1` and `page=2` returned
byte-identical results with keyset mode on), which would have made the loop
fetch the same 100 projects up to 20 times instead of paginating; (2) even
in plain offset mode, this app's CORS proxy (`proxy.wb-e.com`) doesn't
forward the `Link` header via `Access-Control-Expose-Headers`
(`Content-Length, Content-Range, Content-Type` only), so it wouldn't be
readable from browser JS through the proxy regardless. Dropped `pagination=keyset` from both real
`apiParameter` sources (this function's default, and
`window.updateARCList`'s search-query construction) and switched both to
explicit `per_page=100`.

**Verified**: the exact page-looping shape now used was run directly
against real, live, multi-page `gitlab.com` public project data (3 pages of
100, 300 total, all IDs confirmed unique - i.e. genuinely advancing, not
re-fetching the same page). Could not verify the *authenticated* path
end-to-end (no real GitLab/PLANTdataHUB PAT available in this session) -
but the auth mechanism itself (`Authorization: Bearer <token>` via
`fetchWithProxyFallback`) is unchanged from the pre-existing, already-working
single-fetch version; only the page-looping wrapper around it is new.

A third, lower-severity finding (a rare edge case where a failed push mid-batch
can leave a dangling assay reference registered in the investigation object,
since registration happens before push inside `processExperiment()`) was
judged an acceptable trade-off of the per-entry batch-isolation fix and not
actioned - see `TODOs.md` for the full writeup if picking it up later.

**Known trade-off from fix #2:** GitHub's Git LFS does not support
fine-grained PATs at all (a GitHub platform limitation, not fixable here) -
confirmed live, `.git/info/lfs/objects/batch` returns 403 regardless of the
token's granted permissions. Fix #2's fallback means the conversion no longer
*crashes* on this, but the files it falls back for land as plain git blobs
while `.gitattributes` still promises `filter=lfs` for anything under
`dataset/` - confirmed on the real pushed repo (a `dataset/*.png` file is a raw
PNG blob, not an LFS pointer). This is the *exact* failure mode the August 2026
"unconditional LFS" fix (see Git LFS section below) was written to prevent for
the 10MB-threshold case - it resurfaces here specifically for
GitHub-plus-fine-grained-PAT, where LFS structurally cannot succeed regardless
of file size. Not fixable from this repo's code (would need a classic PAT
(`ghp_...`) or a GitHub App installation token, which do support LFS) - the
warning toast from fix #2 is the mitigation actually shipped, not a follow-up.

**Test repo:** a disposable GitHub repo for exercising this connector,
`https://github.com/xiaoranzhou/elab2arc-github-test` - now has real pushed ARC
content per above. Use a personal GitHub PAT with "Contents: Read and write" to
test writes against it; do not commit tokens to this file or anywhere else in
the repo - set them via the Token tab UI (stored in `localStorage` only, same
as any other DataHub token) or pass them ephemerally in a test script.

### Modifying ISA-Tab Templates
Templates stored in `/templates/` directory. ExcelJS processes these.

### Customizing LLM Prompts
Use the Prompt Editor modal (UI-based) or modify `js/modules/llm-service20260504.js`

### Debugging Git Operations
Browser DevTools → Network tab shows proxied Git requests to `gitproxy.wb-e.com` (backup: `gitproxy2.wb-e.com`)

## External Dependencies (CDN)

| Library | Purpose | Source |
|---------|---------|--------|
| diff.min.js | Version comparison | jsdelivr |
| diff2html-ui.min.js | Diff visualization | jsdelivr |
| ARCtrl | ISA-Tab handling | Loaded via script tag |

## Testing

**Detailed testing guide:** See `TESTING.md` for comprehensive test cases, known issues, and debugging tips.

### The test and evaluation suites
Run them one at a time.

| Suite | Command | What it covers |
|-------|---------|-----------------|
| Unit | `cd tests/unit && npm test` | Pure functions, no browser and no network (**20/20** suites): change detection (`sync-state.test.js`), git round-trip (`sync-git-roundtrip.test.js`), `.eln`/`.md`/`.html` parsers (`alt-input-eln.test.js`), Kadi4Mat API adapter (`eln-adapter-kadi4mat.test.js`), local LLM provider (`llm-local-provider.test.js`), agentic tool loop & ISA validation (`arc-agent.test.js`), LFS fallback, token store, link-host confirmation, HTML escaping/sanitising, safe push, ISA generation |
| Browser E2E (sync) | `cd tests/e2e && npx playwright test sync/incremental-sync.spec.mjs --reporter=line` | The real app (`index.html`) in Chromium: incremental conversion, "Check for changes", one-click links, the token migration |
| Browser E2E (multi-ELN) | `cd tests/e2e && npx playwright test sync/multi-eln.spec.mjs --reporter=line` | The real app (`index.html`) in Chromium: RSpace `.eln` RO-Crate import, direct Kadi4Mat REST API conversion via local mock server, and standalone `.md`/`.html` import into real Git ARCs |
| Browser E2E (agentic) | `cd tests/e2e && npx playwright test sync/agentic-local-llm.spec.mjs --reporter=line` | In-browser `tool_use` loop with live EBI OLS4 lookup, linked-entry fetch, ISA validation, and optional live local LLM run |
| Browser E2E (local LLM) | `cd tests/e2e && npx playwright test sync/omlx-local-llm.spec.mjs --reporter=line` | End-to-end conversion against local OpenAI-compatible servers (LM Studio / oMLX) with incremental skip and change tracing |
| MCP | `cd mcp && node test/mcp-e2e.test.mjs` | The MCP server v0.4.0 end to end (**16/16**): protocol negotiation, all five tools (`list_elabftw_entries`, `check_arc_changes`, `convert_entries`, `ols4_search_term`, `validate_arc_isa`) and annotations, the `elab2arc-sync` skill, list → check → convert → edit → check → incremental convert → check, and credential redaction |
| FAIR Evaluation | `cd fair_evaluation && node build_and_evaluate.js && /Users/xr/git/elab2arc/isa-api/.venv/bin/python3 evaluate_fair.py` | Builds deterministic + LLM-assisted + multi-ELN ARCs across 20 distinct ARCs (115 assays / 33 packages) and validates with `isatools.isajson.validate`, ARC 2.0 / `invenio@3.2.0` checks, and 15 RDA FAIR maturity indicators |

**Harness files** (`tests/e2e/sync/`, shared by the E2E and MCP suites): `elabftw_mock_server.py` (mock eLabFTW API), `kadi4mat_mock_server.py` (mock Kadi4Mat REST API v1), `git_http_server.py` (local bare git repo served over smart HTTP), and `static_server.py` (serves the app and logs path, `Referer`, and `Cookie` of every request). The browser E2E starts the git and static servers (and `kadi4mat_mock_server.py` for multi-ELN tests) and mocks eLabFTW inside the browser with Playwright routes; the MCP test starts `elabftw_mock_server.py`, `git_http_server.py`, and `static_server.py`.

**Hermetic:** both the browser E2E and the MCP test talk to nothing but local servers and a
mocked notebook. The only requests that leave the machine are static library GETs from public
CDNs (`cdn.jsdelivr.net`, `unpkg.com`, `nfdi4plants.github.io`); every other non-local request
is aborted (`ELAB2ARC_MCP_OFFLINE=1` in the MCP driver). Neither suite writes to a real ARC.

### Quick Test Workflow

1. **Start local server:** `python -m http.server 8000`
2. **Open application:** http://localhost:8000/elab2arc/
3. **Configure tokens:** eLabFTW API key + DataHUB token
4. **Select experiments:** Choose from eLabFTW list
5. **Select target ARC:** Click "Select study" or "Select assay"
6. **Start conversion:** Monitor console logs for progress

### Console Log Verification

All ISA-related logs are prefixed with `[ISA Gen]`. Key logs to verify:
```
[ISA Gen] Investigation initialized: loaded/created
[ISA Gen] Registered study to investigation: <study_name>
[ISA Gen] Saved investigation to: <path>
[ISA Gen] Committed investigation: <sha>
[ISA Gen] Pushed investigation to remote
```

### Chrome DevTools MCP Testing

For automated browser testing, use Chrome DevTools MCP:
```javascript
// Navigate and interact
mcp__chrome-devtools__navigate_page({ type: "url", url: "http://localhost:8000/elab2arc/" })
mcp__chrome-devtools__take_snapshot()  // Get element UIDs
mcp__chrome-devtools__click({ uid: "button_uid" })
mcp__chrome-devtools__list_console_messages({ types: ["log", "warn"] })
```

### Test Data

**Demo Experiments (elab.dataplan.top):**
- IDs 40-44: Bacterial Cultivation through Bioinformatic Analysis workflow
- Test ARC: https://git.nfdi4plants.org/elab/123123

## Important Notes

### Security
- The eLabFTW and DataHUB tokens are stored in `localStorage` by the token store
  (`elab2arc_elabtoken`, `elab2arc_datahubtoken`), never in a cookie - a cookie is sent to the
  app's web host with every request, a localStorage entry is not
- The rules for rendering eLabFTW and link data safely are in "Security Model and Safe Rendering"
- CORS proxies required for cross-origin requests
- Never commit tokens to repository

### Browser Compatibility
Modern browsers with ES6+ support required
- Chrome/Edge: Full support
- Firefox: Full support
- Safari: Full support

### Limitations
- Every file under a `dataset/` directory is stored in Git LFS (requires an LFS-enabled Git
  host); when an LFS upload fails, the file is committed as a plain file and a toast says so
- CORS proxy dependencies for cross-origin requests
- No offline mode (requires API access)
- Browser memory constraints for very large conversions

## Related Resources

- **DataPLANT Knowledge Base:** https://nfdi4plants.github.io/nfdi4plants.knowledgebase/resources/elab2arc/
- **ARC Specification:** https://nfdi4plants.github.io/arc-specification/
- **ISA-Tab Format:** https://isa-specs.readthedocs.io/

## Git Workflow

Main branch: `main`. A push to `main` of this repository is a production deploy (see
"Deployment").

The app never force-pushes an ARC: see "Git Push (never force)".
