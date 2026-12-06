# elab2ARC

**elab2ARC** is a private, zero-install **workspace in your browser** that creates a smooth data flow from free-text laboratory notebooks (**eLabFTW, Kadi4Mat, `.eln` RO-Crate, Markdown/HTML/ZIP**) into rich, FAIR, reusable scientific assets (**Annotated Research Contexts — ARCs** on **PLANTdataHUB**).

🚀 **One-Click Instant Test (Demo Tokens Included):** [e2a.dataplan.top](https://e2a.dataplan.top) · **Production App:** [nfdi4plants.github.io/elab2arc/](https://nfdi4plants.github.io/elab2arc/) · [nfdi4plants.org/elab2arc/](https://nfdi4plants.org/elab2arc/)

🎥 **[Watch the 7:15 Agentic & ISA-Tab Documentary (Live Stream + Captions)](https://elab2arc-review.dataplan.top/video/)** · [MP4 in Repo](https://github.com/nfdi4plants/elab2arc/blob/main/images/full_v2/elab2arc_agentic_tutorial.mp4) · [Subtitles (`.srt`)](https://github.com/nfdi4plants/elab2arc/blob/main/images/full_v2/elab2arc_agentic_tutorial.srt) · [Legacy v1 Walkthrough](https://github.com/nfdi4plants/elab2arc/blob/main/images/full_v1/elab2arc_full_v1.mp4)

---

## 🔍 Why elab2ARC? From Messy Lab Notes to Reproducible Digital Twins

Everyday lab notebooks compress real physical experiments into free text. Even when the same scientist repeats the same experiment on Monday and Thursday, the two notes quickly drift apart — steps end up in a **different order**, equipment gets **swapped nicknames** (*"Flask · 37°C LB"* vs. *"O/N Culture"*), and key numbers are written with **missing units**. Hand those notes to a colleague in another lab, and repeating the benchwork becomes guesswork.

**elab2ARC** turns that bottleneck into a smooth, **100% in-browser workflow** (`memfs` + `isomorphic-git` + `ARCtrl` + `ExcelJS`):
1. **Extract & Ground:** Pulls everyday equipment and protocol terms out of free-text notes and matches them live against **NFDI4Plants SwateDB** and **EBI OLS4** ontology databases.
2. **Unify Exact Biological Flow:** Drops informal weekday dates and merges multi-day runs into a unified, ontology-grounded **Input → Output** ISA-Tab table (`isa.investigation.xlsx`, `isa.study.xlsx`, `isa.assay.xlsx`).
3. **Rebuild Reproducible Assets:** Packages protocols, data files, Git/LFS history, and **DataPLAN DMP (`mcp.dataplan.top`)** compliance checks into a FAIR **ARC Digital Twin** that both human researchers and laboratory robots can trust and repeat.

### 🔒 Privacy-First In-Browser Workspace
- **Zero Middleman Server:** Everything runs locally inside your browser tab — unpublished lab notes never sit on a third-party backend.
- **Optional Local Private AI (`$0`, Zero Cloud Uploads):** Connect **oMLX**, **Ollama**, or **LM Studio** running directly on your own laptop.
- **Human-in-the-Loop Control:** Watch ISA tables build live and use **⚡ Interrupt & Steer** anytime to redirect the helper agents in plain English.

### 🧩 Three Universal Scientific-AI Challenges — Solved in elab2ARC

| Universal AI Challenge | What Goes Wrong in Naive Extraction | How elab2ARC Solves It |
|---|---|---|
| **1. Collapsing Multi-Run Samples into 1 Row** | Squishing 31 cultures × 5 treatment doses into a single summary row or mixing independent side-branches | **Exact Sequential `Input → Output` Chaining** (`materializeSequentialIO` + `rowDesign`) preserves all 155 treatment rows and keeps the 6 Sanger sequencing tubes cleanly separate |
| **2. Invented Units & Full-Table Rewrites** | Attaching fake physical units to dimensionless readings (`OD600`, `pH`) or rewriting a 12k-token table for one typo | **Unit Guard** strips invalid pseudo-units on dimensionless quantities, and **Single-Tile Surgical Patching** (`isa_patch_draft`) edits only the exact cell or parameter needed |
| **3. Turn Limits on Massive Multi-Day Logs** | Long multi-day notebooks exhausting agent turn/tool budgets mid-run and losing extracted work | **Live Interrupt & Steer** plus **Last-Valid-Draft Recovery** (`finalizeCachedDraftOrFallback`) catches and grounds the latest verified table with **zero lost work** |

---

## 🎯 Aligning AI Extraction to Sabrina's Target ISA-Tab Metadata Standard

To ensure AI-generated ISA workbooks match human-curated DataPLANT data stewardship rather than superficial summaries, elab2arc's agentic pipeline and ARCtrl serializer were aligned against **six hand-curated Golden Standard ISA assays** created by **Sabrina Zander (DataPLANT)**:

| Accession | Experiment | Golden Sheets | Golden Rows | ISA Columns | Key Structural Challenges |
|---|---|---:|---:|---:|---|
| **`#63609` / `#70`** | Glucose & CCCP treatment in *E. coli* | 7 | 304 | 75 | 31 multi-run cultures, per-row OD600/volumes, `×5` CCCP dose expansion (`145` rows), Sanger sequencing side-branch (`6` rows) |
| **`#85318`** | Bacteriophage Sequencing (`EXP001_BAS33`) | 6 | 45 | 41 | One-to-many barcoding splits (`6 → 12`), many-to-one pooling (`12 → 2`), per-library Qubit/NanoDrop measurements |
| **`#73918`** | BioLector-034 (`Pima1_Malt_Glc`) | 6 | 92 | 44 | Multi-stage preculture → BioLector cultivation → measurement (`42` rows) + data visualization |
| **`#51585`** | SDY1 Phenotyping (`SSD1`) | 5 | 186 | 17 | Compact protocol expanding across phenotypic replicates |
| **`#71968`** | Generation of `pUX782–787` | 10 | 113 | 74 | 10-step molecular cloning chain (Golden Gate, transformation, colony PCR, gel, miniprep, sequencing) |
| **`#72729`** | Generation of `UX511–523` | 10 | 468 | 67 | 13-strain yeast engineering workflow (`156` streak-outs, Southern blot lanes, glycerol stocks) |

### How elab2arc Aligns AI Output to Sabrina's Standard

1. **Per-Row Parameter Arrays (No Lossy Summarization):** Uniform settings (`37 °C`, `200 rpm`) broadcast across all rows, while measurements that vary per sample/run (each culture's `OD600`, Qubit concentration, dilution volume, cold-phase duration) are preserved as exact **per-row arrays** (`reconcileProtocolIO` + `normalizeDraftParameterValues`).
2. **Chained `Input [Sample Name]` & Protocol Sheet Names:** `resolveProtocolInputs()` and `materializeSequentialIO()` chain `Output [Sample Name]` → `Input [Sample Name]` across linear steps, name sheets after each protocol (`Overnight_culture`, `Washing_in_M9`, `CCCP_treatment`, Excel-safe `≤ 31` chars), and synthesize outputs when omitted so downstream per-row arrays never collapse into comma-joined strings.
3. **Side-Branch & Combinatorial Integrity:** Independent branches (Sanger sequencing, reagent/buffer prep) keep their own starting materials (`Input [Source Name]`) without clobbering the main sample chain; one-to-many splits and treatment gradients expand via `rowDesign` (`Factor [...]`) without artificial row explosions.
4. **SI / UO Units & Dimensionless Hygiene:** Physical units automatically ground in **Unit Ontology (UO)** (`UO:0000027`, `UO:0000098`, etc.), while dimensionless quantities (`OD600`, `pH`, `A260/280`) are normalized to `unit: ""` so ARCtrl emits clean term cells rather than invalid `Unit` columns.
5. **SwateDB Primary Grounding (with EBI OLS4 Fallback):** Organism, assay, instrument, and chemical terms resolve against **NFDI4Plants SwateDB** (`DPBO`, `NCBITaxon`, `OBI`, `UO`, `CHEBI`, `EFO`, `PO`, `TO`, `ENVO`) with canonical ISA prefix casing (`NCBITaxon:562`, `DPBO:0000116`, `EFO:0008863`) and automatic fallback to EBI OLS4.
6. **ARCtrl Contact & Performer Fidelity:** `createPerson()` maps fields to ARCtrl 3's positional `(orcid, lastName, firstName, …)` signature, writes assay contacts to `Performers`, and repairs previously swapped investigation contacts via `repairSwappedContacts()`.

### Evaluation Criteria & Live Production Benchmark

Extractions are evaluated automatically against Sabrina's Golden Standard workbooks using four orthogonal criteria:
- **Column Header F1 (`Col F1`)**: 1-to-1 fuzzy token match on `Parameter [...]`, `Factor [...]`, and `Characteristic [...]` headers.
- **Value + Unit Cell F1 (`Cell F1`) & Numeric Recall**: Exact normalized `(value, unit)` set matching across all assay sheets (plus Hungarian row-aligned Record F1 in `golden_standard/`).
- **Structural & ARCtrl Round-Trip Validity**: Zero ARCtrl serialization errors, verified sheet/row cardinality, and intact `Input → Output` chains.
- **Ontology Grounding & Efficiency**: Live SwateDB/OLS4 resolution rate, zero-token exact-match auto-grounding, output tokens, and wall-clock latency.

**Live Production Results (`https://nfdi4plants.github.io/elab2arc/`, 5 held-out real eLabFTW accessions × 4 models = 20/20 completed runs):**

| Model (Live on Production) | Provider | Completion | Avg `Col F1` | Avg `Cell F1` | Avg Time | Avg Out Tok | SwateDB / OLS4 (+Auto) |
|---|---|---:|---:|---:|---:|---:|---|
| **`glm-5.3-flash`** *(default)* | Remote (`h.dataplan.top`) | **5/5** | 0.544 | 0.602 | 135.8s | 10,399 | **22 / 2 (+181)** |
| **`glm-5.3`** | Remote (`h.dataplan.top`) | **5/5** | **0.561** | 0.526 | 126.2s | 9,637 | 19 / 2 (+266) |
| **`kimi-k3.1-pro`** | Remote (`h.dataplan.top`) | **5/5** | 0.538 | 0.613 | **121.3s** | 9,180 | 21 / 2 (+144) |
| **`Inkling-2-Mini-MLX-4bit`** | Local `oMLX` (\$0) | **5/5** | 0.369 | **0.616** | 151.7s | **7,824** | 10 / 12 (+72) |

*On the 54 KB `#70` Glucose & CCCP benchmark against Sabrina's Golden Standard, `glm-5.3-flash` achieves **`Cell F1 = 0.697`** (`97.3%` precision), **`Col F1 = 0.496`**, and exact sheet row counts (`6` Sanger sequencing, `31` across every culture/wash/plate step, `155` expanded CCCP rows vs Sabrina's `145`).*

---

## 🧠 Direct In-Browser Agentic Workflow

elab2arc runs a full **multi-turn OpenAI-compatible `tool_use` agent** directly inside the browser — zero backend server required:

- **Smart Auto-Agentic Threshold (`shouldAutoUseAgentic`):**
  - **Small/simple entries** (`< 8,000` chars, no tables, no linked ELN entries, `< 3` dated runs) run fast, low-token **One-Shot** extraction by default.
  - **Large/complex entries** (`>= 8,000` chars, structured tables, linked ELN IDs, `>= 3` dated runs, or active ARC DMP guidance) automatically upgrade to **Agentic Mode** with an explicit user notice (Status timeline + toast). Users can always override via the **Agentic Mode** switch.
- **Deterministic Tool Loop (`maxTurns = 8`, `maxToolCalls = 24`):**
  1. `ontology_search` — parallel SwateDB primary lookups with automatic EBI OLS4 fallback.
  2. `eln_get_linked_entry` — dynamically exposed only when linked ELN IDs and a fetcher exist, scoped strictly to referenced IDs with secret scrubbing.
  3. `isa_validate_draft` — materializes tables, `rowDesign`, sequential I/O, and dimensionless units; checks structural alignment and source-derived numeric coverage (`LOW_NUMERIC_COVERAGE`).
  4. `isa_patch_draft` — applies small targeted deltas (`inputs`, `outputs`, `addParameters`, `updateParameters`, `factors`, `setFactorNames`, `rowDesign`) with fail-loud diagnostics and a revision-level regression guard so models never re-type a 12k-token draft.
  5. `submit_extraction({ useLastValidated: true })` — runs parallel zero-token exact-match SwateDB auto-grounding and finalizes the ISA workbook.
  6. **Zero-Loss Budget Exhaustion:** If any turn/tool budget or mid-run API error is hit, `finalizeCachedDraftOrFallback()` automatically grounds and saves the last valid cached draft (`completedFromCachedDraft: true`) so no extracted work is ever lost.
- **Live Agent Workspace (`#statusModal`):**
  - Real-time turn & tool activity timeline with live streaming deltas.
  - **All-Sheet Live ISA Table Preview** (`.excel-preview` / `.sheet-tabs`) updated on every validation/patch turn.
  - **Human-in-the-Loop Steering:** `Send` (soft-steer next turn), `⚡ Interrupt & Steer` (immediate mid-stream abort & redirect), and `⏹ Stop`.
  - **Surgical Files Changed Diff Viewer:** Side-by-side ISA table (`daff`) and metadata (`microdiff`) diffs before pushing.
  - **Compact ARC Trace Archiving:** Secret-scrubbed agent traces (`≤ 16 KB`) archived alongside conversion metadata in `{assayPath}/elab2arc-metadata/`.
- **Flexible LLM Providers (Cloud, BYO, or 100% Local):**
  - **DataPLANT Community Server** (`https://h.dataplan.top`, default `glm-5.3-flash` with `glm-5.3` / `kimi-k3.1-pro` fallbacks, no API key needed).
  - **BYO OpenAI-Compatible Endpoint (`custom` + Bearer key)** or **Together.AI**.
  - **Local Inference (`oMLX`, LM Studio, Ollama):** Run `Inkling-2-Mini-MLX-4bit` or any local model directly from `https://nfdi4plants.github.io/elab2arc/` with zero cloud data transfer.
- **Full-App Mobile & Tablet Responsive Layout:** Adapted across `375px–1440px` viewports including Agent Workspace, ISA tables, Files Changed diff viewer, and MEMfs File Explorer.

---

## 🌐 Connection & Interactions with `mcp.dataplan.top` & Local MCP

elab2arc participates in the **DataPLANT Model Context Protocol (MCP `2026-07-28`)** ecosystem in two complementary ways:

### 1. Direct Browser ↔ `https://mcp.dataplan.top/mcp` (DataPLAN DMP Bridge)
Implemented in [`js/modules/dataplan-dmp-bridge.js`](js/modules/dataplan-dmp-bridge.js) over stateless HTTPS/CORS with **zero Docker and zero credential transmission**:

- **ARC-Resident DMP Storage:** Reads and writes `resources/dmp/{dataplan.json, madmp.json, dmp-report.md}` directly inside the ARC's in-memory filesystem (`memfs`), so DMP compliance travels with Git commits.
- **DMP-Guided Agentic Extraction:** Extracts active Minimum Information (MI) standards (**MIAPPE v1.1**, **MinSEQe**, **MIAME**, **MIAPE**, **MMIAMET/MSI**, **MIxS**, **REMBI**) and required ontology prefixes from the ARC's DMP and injects them into `Elab2ArcAgent` (`dmpGuidance`).
- **PII-Safe Live Compliance Auditing:** Builds a secret-scrubbed `ArcIsaProfile` from `memfs` ISA workbooks and calls `mcp.dataplan.top` tools directly from the browser:
  - `check_arc_against_dmp` — audits ISA workbooks against project DMP commitments
  - `audit_dmp_completeness` — identifies missing metadata fields & MI requirements
  - `render_dmp` — generates human-readable `dmp-report.md`
  - `validate_and_convert_madmp` — exports RDA maDMP JSON
- **Browser Automation & W3C WebMCP:** Exposes a secret-scrubbed `window.Elab2ArcMCP` facade (for Chrome DevTools MCP / Playwright MCP) and registers **10 W3C WebMCP tools** on `navigator.modelContext` (including live agent state & steering).

### 2. Standalone Local MCP Server (`mcp/` v0.4.0)
For external AI coding/research agents (Claude, Kimi, Cursor, Antigravity), [`mcp/server.mjs`](mcp/server.mjs) provides a stdio MCP server (protocol `2026-07-28`) with the digest-verified `skill://elab2arc-sync/SKILL.md` skill and 6 tools:
- `list_elabftw_entries`, `check_arc_changes`, `convert_entries`, `search_ontology_term` (SwateDB default → EBI OLS4 fallback), `ols4_search_term` (legacy alias), and `validate_arc_isa`.
See [`mcp/README.md`](mcp/README.md) for setup.

---

## 🏗️ Architecture & Ecosystem

```mermaid
flowchart LR
    subgraph Sources["🔬 ELN & File Sources"]
        ELN["eLabFTW · Kadi4Mat<br/>.eln (RO-Crate) · MD/HTML/ZIP"]
    end

    subgraph elab2arc["🔄 elab2arc (100% Browser SPA)"]
        direction TB
        UI["Responsive SPA + Live Agent Workspace<br/>(Vanilla JS · Bootstrap 5 · Steering)"]
        AGENT["In-Browser Agentic Engine<br/>(Auto-Threshold · isa_validate · isa_patch)"]
        ISA["Sabrina-Aligned ISA-Tab / ISA-JSON<br/>(ARCtrl 3 · Per-Row Arrays · UO Units)"]
        GIT["Client-Side Git + LFS + Sync Diff<br/>(isomorphic-git · memfs · daff · microdiff)"]
        DMP["DataPLAN DMP Bridge<br/>(W3C WebMCP · ArcIsaProfile)"]
    end

    subgraph External["☁️ Inference, Ontologies & MCP"]
        direction TB
        LLM["LLM Inference<br/>(h.dataplan.top · BYO · Local oMLX)"]
        SWATE["NFDI4Plants SwateDB<br/>(Primary) + EBI OLS4 (Fallback)"]
        MCP["mcp.dataplan.top<br/>(MIAPPE/MinSEQe/maDMP Audit)"]
        HUB["PLANTdataHUB / DataHUB<br/>(GitLab ARC + LFS)"]
    end

    ELN -->|"REST API / Archive"| UI
    UI --> AGENT
    AGENT <-->|"SSE tool_use"| LLM
    AGENT <-->|"CORS ontology_search"| SWATE
    DMP <-->|"MCP 2026-07-28 (CORS)"| MCP
    DMP -->|"MI guidance"| AGENT
    AGENT --> ISA
    ISA --> GIT
    GIT -->|"Git push + LFS"| HUB
```

---

## 📦 Quick Start

1. **Open**: [nfdi4plants.github.io/elab2arc/](https://nfdi4plants.github.io/elab2arc/)
2. **Connect**: Enter your **eLabFTW** (or **Kadi4Mat**) token and log in to **DataHUB** (or import a `.eln` / Markdown / ZIP file under **Other ELNs & Files**).
3. **Choose LLM Provider (Tokens tab)**:
   - **DataPLANT Community Server** (`glm-5.3-flash`, ready out of the box)
   - **Local oMLX / LM Studio / Ollama** (zero cloud transfer)
   - **BYO OpenAI-Compatible Endpoint / Together.AI**
4. **Convert & Steer**: Enable **LLM Annotation Table** (Agentic Mode activates automatically with a notice on large/complex entries, or toggle manually). Watch tables build live in the **Agent Workspace**, steer mid-run if needed, inspect the **Files Changed** diff & **MEMfs File Explorer**, and push directly to your ARC on PLANTdataHUB.

### Additional Built-In Workflows
- **Incremental Sync & `HEAD` Cell/Field Diff**: Canonical snapshots in `.elab2arc/sync/` + Git trailers (`eLabFTW-Entry`, `eLabFTW-Instance`, `eLabFTW-Modified-At`, `eLabFTW-Target`), `microdiff`/`daff` diffing, and skip-unchanged conversion.
- **Two-Phase ARC README Generation**: Generates per-study/assay `README.md` files and a deterministic root `README.md` with LLM abstract.
- **ISA-JSON Export**: Reconstructs full investigation → study → assay linkages in memory and runs `Elab2ArcEnrich.enrichIsaJson()`.
- **File Explorer & Excel Preview**: Browse `memfs`, preview `.xlsx`/Markdown/JSON/images, diff vs `HEAD`, or download as ZIP.

---

## 🛠️ Development & Testing

```bash
# Serve static SPA locally
python3 -m http.server 8000

# Run all 26 unit test suites
npm --prefix tests/unit test

# Run all 16 MCP E2E integration tests
npm --prefix mcp test

# Run Playwright browser E2E suites (mobile, selection-sync, agentic)
cd tests/e2e && npx playwright test sync/mobile-responsive.spec.mjs sync/selection-sync.spec.mjs
```

### Project Structure

```
elab2arc/
├── index.html                        # Responsive SPA entry point
├── css/                              # Bootstrap 5 + mobile-adapted styles
├── js/
│   ├── arctrl.bundle.js              # ARCtrl 3 + memfs webpack bundle
│   ├── elab2arc-core20260504.js      # Core conversion, auto-agentic & Git/LFS
│   └── modules/
│       ├── arc-agent-20261202.js     # In-browser agentic loop, SwateDB, isa_patch_draft
│       ├── agent-ui.js               # Live Agent Workspace, steering & ISA preview
│       ├── dataplan-dmp-bridge.js    # mcp.dataplan.top DMP bridge & W3C WebMCP
│       ├── isa-generation-*.js       # Sabrina-aligned ARCtrl ISA-Tab serializer
│       ├── isa-enrichment-*.js       # ISA-JSON post-processing
│       ├── llm-service*.js           # Community Server, BYO, oMLX, LM Studio, Ollama
│       ├── sync-state-20261130.js    # Canonical sync, microdiff/daff HEAD diff
│       ├── eln-adapter-20261201.js   # eLabFTW & Kadi4Mat REST connectors
│       └── alt-input-*.js            # .eln RO-Crate, Markdown, HTML, ZIP parsers
├── mcp/                              # Standalone MCP v0.4.0 server & elab2arc-sync skill
├── images/full_v2/                   # Blender 3D + HyperFrames agentic tutorial video
├── tests/                            # 26 unit suites + Playwright E2E + mobile tests
└── docs/                             # Deployment & CORS/LFS proxy guides
```

---

## 🍴 Fork & Self-Host

- **Recommended (Docker with bundled CORS/Git/LFS proxy):**
  ```bash
  git clone https://github.com/nfdi4plants/elab2arc.git && cd elab2arc && docker compose up
  ```
  See [`docker/README.md`](docker/README.md) and [`docs/Deployment-Guide-LFS-Proxy.md`](docs/Deployment-Guide-LFS-Proxy.md).
- **GitHub Pages fork:** Enable **Settings → Pages → `main` / `/ (root)`** (note: static-only forks still need a CORS proxy for eLabFTW/GitLab/LFS API calls; use Docker for self-contained hosting).

---

## 📄 License, Acknowledgements & Creative Commons Credits

- **Software License:** **elab2ARC** is open-source under **GNU General Public License v3.0** ([LICENSE](LICENSE)).
- **Acknowledgements:** Funded and supported by **NFDI4Plants / DataPLANT** (DFG). Golden Standard ISA-Tab benchmarks curated by **Sabrina Zander (DataPLANT)**. Built with open scientific infrastructure including **eLabFTW**, **Kadi4Mat**, **ARCtrl**, **SwateDB**, **EBI OLS4**, **PLANTdataHUB**, and **DataPLAN MCP** (`mcp.dataplan.top`). Questions or issues: [GitHub Issues](https://github.com/nfdi4plants/elab2arc/issues).
- **Tutorial Video 3D Asset Credits (CC-BY 3.0 via [Poly.pizza](https://poly.pizza)):** *Erlenmeyer flask*, *Beaker*, and *Laptop* by Poly by Google; *Science Tubes* by Ryan Donaldson; *Test tube (blue/red liquid)* by Jakob Hippe; *DNA* by Zoe XR; *Microscope* by Colonel Cthulu; *server rack* by Jeremy Eyring. Studio HDRI & architectural textures (**CC0** via [Poly Haven](https://polyhaven.com/)).
