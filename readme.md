# elab2ARC

**Turn free-text lab notes into FAIR, ontology-grounded Annotated Research Contexts (ARCs) with AI — 100% in your browser, zero install.**

🚀 **Try elab2ARC Now (Demo Tokens Included):** [e2a.dataplan.top](https://e2a.dataplan.top)

[![elab2ARC Demo Preview — click to watch the full video with audio and captions](images/full_v2/elab2arc_landing_fast_cover.jpg)](https://elab2arc-review.dataplan.top/video/)

🎥 **[Watch Full 7:45 Video (Audio + Captions)](https://elab2arc-review.dataplan.top/video/)** · [1-min Overview MP4](images/full_v2/elab2arc_landing_fast.mp4) · [2-min Walkthrough MP4](images/full_v2/elab2arc_landing_compact.mp4) · [Subtitles (`.srt`)](images/full_v2/elab2arc_agentic_tutorial.srt)

---

## What It Does

elab2ARC bridges everyday electronic lab notebooks and standardized **DataPLANT ARCs** so you don't have to hand-build ISA-Tab spreadsheets from prose notes.

| Stage | Supported |
|---|---|
| **Inputs** | **eLabFTW** (REST API), **Kadi4Mat** (REST API), **`.eln` RO-Crate** archives, **Markdown / HTML / PDF / ZIP** |
| **AI Extraction & Grounding** | Extracts samples, chained `Input → Output` processes, per-row parameters/factors, and SI/UO units; grounds terms live via **SwateDB** (primary) and **EBI OLS4** (fallback) |
| **Outputs** | Canonical **ARC 2.0** (`isa.investigation.xlsx`, `isa.study.xlsx`, `isa.assay.xlsx`, `protocols/`, `dataset/`, `elab2arc-metadata/` provenance & `sync.json`), ready for **ARCitISA / Swate** |
| **Sync & Export** | Client-side **Git + LFS** push to **PLANTdataHUB**, GitLab, or GitHub — with incremental change detection and cell-level diff before push — or ZIP download |

---

## Quick Start (4 Steps)

1. **Open** [nfdi4plants.org/elab2arc/](https://nfdi4plants.org/elab2arc/) (or launch the preloaded demo at [e2a.dataplan.top](https://e2a.dataplan.top)).
2. **Connect** your **eLabFTW** / **Kadi4Mat** API token and **DataHUB** token — or drop `.eln`, Markdown, HTML, PDF, or ZIP files directly.
3. **Choose an AI provider** (Tokens tab):
   - **DataPLANT Community Server (free, no key needed):** `MiniMax-M3.1-Flash` (`1M`-token context, automatic fallbacks to `MiniMax-M4`, `glm-5.3-flash`, `glm-5.3`, `kimi-k3.1-pro`, `DeepSeek-V4.1-Flash`).
   - **Bring your own API key:** Claude, Gemini, MiniMax, Together.AI, or any OpenAI-compatible endpoint.
   - **100% private local AI (`$0`, zero cloud uploads):** **oMLX**, **LM Studio**, or **Ollama** running on your machine.
4. **Convert, review, and push:** Enable **LLM Annotation Table** (leave **No LLM** for deterministic packaging only), inspect the live ISA tables, refine in plain English (with optional `/mcp-tool-name` checks), review cell diffs vs. `HEAD`, and push. Conversions continue running uninterrupted even in inactive browser tabs.

---

## AI Modes & Privacy

| Mode | How It Works | Best For |
|---|---|---|
| **No LLM** | Deterministic metadata & file packaging only | Zero-AI baselines, fast ARC skeletons |
| **Fast** | Single LLM call | Short, straightforward protocols |
| **Automatic** *(default)* | One call for short notes; structured/agentic path for tables, linked entries, or multi-run logs | Everyday use — best speed/accuracy balance |
| **Thorough** | Multi-turn tool-calling agent with iterative validation and ontology lookup | Long multi-month or dense tabular notebooks |

- **Runs in your browser:** No intermediate backend stores your unpublished lab notes (`memfs` + `isomorphic-git` + `ARCtrl`).
- **Local-only option:** Connect `oMLX`, `LM Studio`, or `Ollama` for zero cloud data transfer.
- **Human-in-the-loop:** Live table preview, mid-stream **Interrupt & Redirect**, opt-in project/personal rules memory, and compact provenance records (`conversion-{UUID}.json`) saved inside each assay.

---

## Accuracy & FAIR Evaluation

Benchmarked on **5 real eLabFTW notebooks** (`Strict Cell F1` on unique `(value, unit)` pairs against expert-curated Golden Standard ISA-Tab workbooks; `n = 1` per entry, prompt v8):

| Model | Provider | Mode | Strict Cell F1 | Mean Time |
|---|---|---|---:|---:|
| **Claude Opus 5.5** | Commercial API (BYO key) | Fast | **0.940** | 128 s |
| **Gemini-4-Neon** | Commercial API (BYO key) | Fast | 0.927 | 187 s |
| **MiniMax-M4** | Open-weight API (BYO key) | Fast | 0.892 | 319 s |
| **MiniMax-M3.1-Flash** *(default)* | DataPLANT Community Server | **Automatic** | **0.880** | **49 s** |
| **Inkling-2-Mini-MLX-4bit** | Local `oMLX` (`$0`, on-device) | Automatic | 0.806 | 72 s |

**3-layer FAIR audit** across **20 distinct ARCs** (`33` validated ISA-JSON packages): **`0/33`** `isatools` validation errors, **`17/17`** newly built ARCs satisfy **ARC 2.0 / `invenio@3.2.0`** layout checks, and 9-indicator intrinsic content FAIR maturity improves from **`36.1%` → `47.2%` → `82.8%`** across the curated 5 ELNs (**`83.0%`** live on DataHUB). Full data and figures: [`fair_evaluation/README.md`](fair_evaluation/README.md) · [`usadellab/protocol-eva`](https://github.com/usadellab/protocol-eva).

---

## MCP & DataPLANT Ecosystem

- **In-browser DataPLAN DMP Bridge ([`js/modules/dataplan-dmp-bridge.js`](js/modules/dataplan-dmp-bridge.js)):** Connects directly over HTTPS/CORS to `https://mcp.dataplan.top/mcp` to check ARCs against **MIAPPE**, **MinSEQe**, **MIAME**, **MIAPE**, **MMIAMET/MSI**, **MIxS**, **REMBI**, and **RDA maDMP** standards — callable inline via `/mcp-tool-name` during refinement.
- **Standalone Local MCP Server ([`mcp/README.md`](mcp/README.md)):** Exposes `elab2ARC` tools (`list_elabftw_entries`, `check_arc_changes`, `convert_entries`, `search_ontology_term`, `validate_arc_isa`) to external AI assistants such as Claude, Codex, Cursor, or Kimi.

```mermaid
flowchart LR
    ELN["eLabFTW · Kadi4Mat<br/>.eln · MD / HTML / PDF / ZIP"] --> APP["elab2ARC<br/>(Browser SPA · memfs · ARCtrl)"]
    APP <-->|"Automatic / Fast / Thorough"| LLM["MiniMax-M3.1-Flash (Community)<br/>BYO API · Local oMLX / Ollama / LM Studio"]
    APP <-->|"Live grounding"| ONT["SwateDB (primary)<br/>+ EBI OLS4 (fallback)"]
    APP <-->|"MCP (CORS)"| DMP["mcp.dataplan.top<br/>(MI & maDMP checks)"]
    APP -->|"Git + LFS / ZIP"| HUB["PLANTdataHUB · GitLab · GitHub<br/>(ARC 2.0 · ARCitISA / Swate)"]
```

---

<details>
<summary><strong>Self-Hosting, Development & Project Structure</strong></summary>

### Self-Host with Docker (Recommended)
Includes a bundled CORS/Git/LFS proxy so all APIs work out of the box:
```bash
git clone https://github.com/nfdi4plants/elab2arc.git && cd elab2arc && docker compose up
```
See [`docker/README.md`](docker/README.md) and [`docs/Deployment-Guide-LFS-Proxy.md`](docs/Deployment-Guide-LFS-Proxy.md). Forking via GitHub Pages works too (**Settings → Pages → `main` / `/ (root)`**), though static-only forks still need a CORS proxy for eLabFTW/GitLab/LFS calls.

### Local Development & Tests
```bash
python3 -m http.server 8000             # Serve SPA locally
npm --prefix tests/unit test            # Typecheck + 43 unit test suites
npm --prefix mcp test                   # MCP server integration tests
cd tests/e2e && npx playwright test sync/mobile-responsive.spec.mjs sync/selection-sync.spec.mjs
```

### Project Layout
```text
elab2arc/
├── index.html                  # Browser SPA entry point
├── css/                        # Bootstrap 5 + responsive styles
├── js/
│   ├── arctrl.bundle.js        # ARCtrl 3 + memfs bundle
│   ├── elab2arc-core*.js       # Conversion pipeline & Git/LFS sync
│   └── modules/                # Agent loop, UI, DMP bridge, ISA builder, LLM & ELN adapters
├── mcp/                        # Local MCP server (v0.3.0) & skill
├── fair_evaluation/            # 20-ARC 3-layer FAIR evaluation suite
├── images/full_v2/             # Landing & tutorial MP4 videos, cover image, and subtitles
├── tests/                      # Unit tests & Playwright E2E suites
└── docs/                       # Deployment & CORS/LFS proxy guides
```

</details>

---

## License, Acknowledgements & Credits

- **License:** [GNU General Public License v3.0](LICENSE).
- **Acknowledgements:** Funded by **NFDI4Plants / DataPLANT** (DFG). Golden Standard ISA-Tab benchmarks curated by **DataPLANT data stewards**. Built with **eLabFTW**, **Kadi4Mat**, **ARCtrl**, **SwateDB**, **EBI OLS4**, **PLANTdataHUB**, and **DataPLAN MCP**. Issues & feedback: [GitHub Issues](https://github.com/nfdi4plants/elab2arc/issues).
- **Tutorial Video 3D Asset Credits (CC-BY 3.0 via [Poly.pizza](https://poly.pizza)):** *Erlenmeyer flask*, *Beaker*, and *Laptop* by Poly by Google; *Science Tubes* by Ryan Donaldson; *Test tube (blue/red liquid)* by Jakob Hippe; *DNA* by Zoe XR; *Microscope* by Colonel Cthulu; *server rack* by Jeremy Eyring. Studio HDRI & architectural textures (**CC0** via [Poly Haven](https://polyhaven.com/)).
