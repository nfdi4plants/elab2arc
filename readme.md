# elab2arc

**elab2arc** is a web-based Single Page Application (SPA) that bridges **eLabFTW** (an electronic lab notebook) and **PLANTdataHUB** (a GitLab-based Annotated Research Context (ARC) repository), enabling seamless synchronization of experimental metadata and raw data into **FAIR-compliant ARCs**.

🎥 [Watch the tutorial video](https://github.com/nfdi4plants/elab2arc/blob/main/images/full_v1/elab2arc_full_v1.mp4) (opens on GitHub)

🔗 **Try it now**: [nfdi4plants.org/elab2arc/](https://nfdi4plants.org/elab2arc/)

---

## 🔍 Overview

Modern microbiological and life sciences research generates vast amounts of both metadata and raw datasets. Managing these across different tools — like ELNs for documentation and Git-based platforms for version control — can lead to fragmentation, manual errors, and poor compliance with FAIR (Findable, Accessible, Interoperable, Reusable) principles.

**elab2arc** automates the transformation of eLabFTW experiments into structured ARCs, ensuring reproducibility, traceability, and long-term data stewardship — all while requiring minimal user input.

---

## 🚀 Key Features

- ✅ **Web-based & Ready-to-use**: No installation needed — just open in your browser.
- 🔗 **Seamless Integration**: Connects **eLabFTW** and **PLANTdataHUB / DataHUB**.
- 📁 **Structured Data Conversion**: Converts experiments into standardized ARC format.
- 🧾 **ISA-Tab Metadata Generation**: Produces compliant metadata sheets for traceability.
- 🌐 **Dynamic URL Rewriting**: Ensures embedded image links work inside the ARC structure.
- 📁 **File Handling**: Manages binary files (images, FASTQs, etc.) and normalizes paths.
- 📥 **Batch Processing**: Select and convert multiple experiments at once.
- 💡 **Client-Side Git Operations**: Uses `isomorphic-git` for full Git functionality without backend dependencies.
- 🖥️ **Offline Filesystem Simulation**: Uses `memfs` for temporary file handling before committing.
- 🔐 **DataHUB Token Login**: Users can now log in via the NFDI4Plants DataHUB and get an access token directly within the app.
- 🤖 **LLM-Assisted Metadata Enrichment**: Optional AI-powered extraction of structured protocol metadata (samples, parameters, inputs/outputs) from free-text experiment descriptions.
- 📝 **Automated README Generation**: Generates README.md files for ARCs using LLM summarization.
- 📦 **Git LFS Support**: Automatically tracks all files under `dataset/` directories via Git Large File Storage.
- 🔄 **Incremental Sync**: Detects which eLabFTW entries are new, changed or unchanged since their last conversion into an ARC, and converts only those; the sync state lives in the ARC itself and in git commit trailers.
- 🔌 **Multi-ELN & Alternative Input Support**: Direct REST API connectors for **eLabFTW** and **Kadi4Mat**, full ELN Consortium `.eln` (RO-Crate) archive import across ELN dialects, and standalone Markdown/HTML/ZIP/Obsidian vault import.
- 🧠 **Agent Integration (MCP)**: An MCP server (protocol 2026-07-28) and agent skill let AI agents check and sync ARCs through the real app (see [`mcp/`](mcp/README.md)).

---

## 📦 How to Use

### Quick Start

1. **Open the Tool**: Go to [nfdi4plants.org/elab2arc/](https://nfdi4plants.org/elab2arc/)
2. **Login**:
   - Enter your **eLabFTW API token**
   - Log in to **DataHUB** via the app to get your GitLab personal access token
3. **Select Experiments**:
   - Browse and select one or more experiments from your eLabFTW instance
4. **Transform to ARC**:
   - Let elab2arc automatically structure your metadata and files into a FAIR-compliant ARC
5. **Commit & Push**:
   - Review changes and push directly to your GitLab repository

A detailed user guide can be found in the [DataPLANT Knowledge Base](https://nfdi4plants.github.io/nfdi4plants.knowledgebase/resources/elab2arc/).

### Optional: Enable LLM Annotation

1. In the **Token** tab, configure an LLM provider:
   - **DataPLANT Community Server** (default, no key required)
   - **Together.AI** (requires API key)
   - **Local LLM** (LM Studio or Ollama)
2. During conversion, enable the **"LLM Annotation Table"** checkbox
3. The tool will extract structured protocol steps and generate multi-sheet ISA annotation tables

### File Explorer & Preview

Before committing changes, you can inspect the entire ARC structure inside the browser using the built-in **file explorer**.

- **Browse** the in-memory filesystem (powered by `memfs`) just like a local folder tree
- **Preview** files directly in the browser: Markdown renders as HTML, images display inline, and text files (JSON, CSV, ISA-Tab) open in a code viewer
- **Diff view** — Compare incoming changes against the remote ARC to see exactly what will be added, modified, or deleted before pushing
- **Download** individual files or the entire ARC as a ZIP archive

This lets you verify that metadata, protocols, and datasets were structured correctly without leaving the application.

### ARC README Generation

elab2arc can automatically generate `README.md` files for your ARC using an LLM. This produces human-readable documentation that summarizes the purpose, methods, and data overview of your experiments.

**Two-phase generation:**

1. **Child READMEs** — The LLM generates individual `README.md` files for each study and assay folder, based on the ISA metadata, protocol text, and file listings found in that folder.
2. **Root README** — The LLM produces a 2–3 sentence abstract for the entire ARC. elab2arc then assembles the root `README.md` deterministically by combining that abstract with a structured data overview and links to the child READMEs.

**Usage:** Click the **"📝 Generate READMEs"** button in the ARC tab after conversion. The generated files are staged in git alongside the ISA metadata and can be pushed with the rest of the ARC.

### Incremental Sync & `HEAD` Cell/Field Diff (convert only what changed)

Every conversion records a compact canonical JSON snapshot of what each converted entry (and its generated ARC workbook) looked like inside the ARC itself:

- a small JSON record per entry in `.elab2arc/sync/<host>/<experiment|resource>-<id>.json` holding canonicalized ELN input fields (title, body, extra fields, owner, attachment hashes/sizes), an `isa` snapshot (`metadata` + 2D table `sheets`), target folder, and conversion time;
- four standard git trailers on the conversion commit (`eLabFTW-Entry`, `eLabFTW-Instance`, `eLabFTW-Modified-At`, `eLabFTW-Target`), so plain git can query source provenance (`git log --format='%h %(trailers:key=eLabFTW-Entry,valueonly)'`) and native `git diff` directly shows exact field/cell edits;
- field-level JSON diffing (`microdiff`) and table cell/row/column diffing (`daff`) against Git `HEAD`: skipping spurious binary `.xlsx` rewrites when zero cells or metadata changed, showing modified ELN fields directly in **🔍 Check for changes**, and offering **🔍 Diff vs. HEAD** in the File Explorer preview for `.xlsx` and `.json` files.

Because the state lives in the ARC, it travels with every clone and is shared by all collaborators. Shallow clones (`depth: 1`) work directly against `HEAD`.

**Usage (ARC tab):**

1. **🔍 Check for changes** clones the selected ARC and lists every recorded entry, plus your current selection, as *new*, *changed* (showing the exact modified fields), *unchanged*, *missing* (ARC folder deleted) or *deleted* (gone from eLabFTW). It is read-only. One click selects the entries that need conversion.
2. **Only convert new or changed entries**: with this switch on, a conversion skips entries that are unchanged since their last conversion into the same ARC folder. Entries edited in the preview, or converted earlier without LLM annotation while the LLM switch is now on, are always converted.

For links and scripts, the switch can also be set with the URL parameter `incrementalSync=true`.

### Multi-ELN & Alternative Input

Beyond eLabFTW, elab2ARC supports heterogeneous ELN ecosystems through the **Other ELNs & Files** tab (`#extensionTab`):

- **Direct Kadi4Mat REST API v1 connector**: Connect to a Kadi4Mat instance via instance URL and Personal Access Token (stored in browser `localStorage`), browse records, automatically serialize typed `extras` metadata sheets into Markdown sections, download file attachments, preserve `CC-*` / SPDX license metadata, and track sync state under `.elab2arc/sync/`.
- **ELN Consortium `.eln` (RO-Crate) import**: Parses `ro-crate-metadata.json` across ELN dialects (eLabFTW, RSpace, Kadi4Mat, SampleDB, Labfolder, openBIS), resolving external HTML/Markdown notes as protocol bodies without duplicating them as binary attachments, and extracting authors (with ORCID/affiliation), keywords, and license metadata into `isa.investigation.xlsx`.
- **Standalone files & vaults**: Import standalone Markdown (`.md`/`.markdown`) or HTML (`.html`/`.htm`) protocol files as well as plain ZIP archives and Obsidian vaults containing nested notes and images.

---

## 🏗️ Architecture & Ecosystem

elab2arc is part of the [NFDI4Plants](https://nfdi4plants.org/) / [DataPLANT](https://nfdi4plants.org/) research data management ecosystem. It sits between the electronic lab notebook (eLabFTW) and the ARC repository infrastructure (PLANTdataHUB), acting as a metadata bridge that ensures FAIR compliance without manual copy-pasting.

### Upstream Dependencies

| Component | Role | Repository / URL |
|-----------|------|-----------------|
| **eLabFTW** | Electronic Lab Notebook — source of experimental metadata | https://www.elabftw.net/ |
| **ARCtrl** | ISA-Tab/ARC data model and Excel serialization | https://github.com/nfdi4plants/ARCtrl |
| **isomorphic-git** | Client-side Git implementation for browser | https://isomorphic-git.org/ |
| **memfs** | In-memory filesystem for temporary ARC construction | https://github.com/streamich/memfs |
| **turndown** | HTML-to-Markdown conversion for protocol text | https://github.com/domchristie/turndown |

### Downstream / Related DataPLANT Repositories

| Component | Role | Repository / URL |
|-----------|------|-----------------|
| **PLANTdataHUB** / **DataHUB** | GitLab-based ARC repository for storage and versioning | https://git.nfdi4plants.org/ |
| **ARC Specification** | Standard defining the Annotated Research Context structure | https://nfdi4plants.github.io/arc-specification/ |
| **Swate** | Excel add-in for ISA-Tab annotation (can edit elab2arc outputs) | https://github.com/nfdi4plants/Swate |
| **ARCitect** | Desktop application for ARC creation and management | https://github.com/nfdi4plants/ARCitect |

### Ecosystem Diagram

```mermaid
flowchart LR
    subgraph Sources["🔬 Data Sources"]
        ELN["eLabFTW / Kadi4Mat / .eln<br/>(ELNs & RO-Crate)"]
    end

    subgraph elab2arc["🔄 elab2arc (This Repository)"]
        direction TB
        UI["Browser SPA<br/>(Vanilla JS + Bootstrap)"]
        ISA["ISA-Tab Generation<br/>(ARCtrl + ExcelJS)"]
        GIT["Client-Side Git<br/>(isomorphic-git + memfs)"]
        LLM["LLM Enrichment<br/>(Optional AI metadata)"]
        LFS["Git LFS Handler<br/>(dataset/ files)"]
    end

    subgraph Infrastructure["☁️ DataPLANT Infrastructure"]
        direction TB
        CORS["CORS Proxies<br/>(corsproxy / gitcors / lfsproxy)"]
        HUB["PLANTdataHUB<br/>(GitLab ARC Repository)"]
    end

    subgraph Consumers["📊 Downstream Tools"]
        SWATE["Swate<br/>(ISA-Tab Editor)"]
        ARCITECT["ARCitect<br/>(ARC Manager)"]
        ARCSPEC["ARC Specification<br/>(Validation & Standards)"]
    end

    ELN -->|"REST API<br/>experiment metadata"| UI
    UI --> ISA
    UI --> LLM
    ISA --> GIT
    LLM --> ISA
    GIT --> LFS
    GIT -->|"HTTP + CORS"| CORS
    LFS -->|"PUT uploads"| CORS
    CORS -->|"Git push"| HUB
    HUB -->|"isa.assay.xlsx<br/>isa.study.xlsx"| SWATE
    HUB -->|"ARC structure"| ARCITECT
    HUB -->|"Standards compliance"| ARCSPEC
```

---

## 🛠️ Development

### Prerequisites

- A modern web browser (Chrome, Firefox, Edge, Safari)
- Python 3.x **or** Node.js (for local HTTP server)
- (Optional) npm — for rebuilding the ARCtrl bundle

### Local Development Setup

Since elab2arc is a client-side SPA with no backend, you only need to serve the static files:

```bash
# Using Python
python -m http.server 8000

# Or using Node.js
npx serve

# Or using any static file server of your choice
```

Then open: http://localhost:8000/elab2arc/

> **Note:** For full functionality (Git push/pull, LFS uploads), the CORS proxies must be accessible. For local development without internet proxies, see the [CORS proxy setup notes](docs/Deployment-Guide-LFS-Proxy.md).

### Building the ARCtrl Bundle

The `js/arctrl.bundle.js` file is a webpack bundle that includes ARCtrl 3.0.1, memfs, and browser polyfills. To rebuild it after dependency updates:

```bash
cd js
npm install
npm run build
```

The bundle exposes these globals:
- `window.arctrl` — ARCtrl library (ARC, ArcAssay, ArcTable, Comment, etc.)
- `window.Xlsx` — Excel file handling (`fromXlsxFile`, `toFile`)
- `window.FS` — memfs in-memory filesystem (`{ fs }`)
- `window.ARC2JSON`, `window.newAssay`, `window.fullAssay` — Helper functions

> **Note:** memfs is pinned to `3.6.0` because v4+ uses `node:` prefixed imports that webpack 5 cannot resolve in browser environments.

### ISA-JSON Export

In addition to producing ARC-standard Excel files (`isa.investigation.xlsx`, `isa.study.xlsx`, `isa.assay.xlsx`), elab2arc can export a single combined **ISA-JSON** file that packages the entire investigation with all studies and assays in one JSON document.

**How it works:**

1. **Read investigation** — Loads the existing `isa.investigation.xlsx` from the in-memory ARC.
2. **Create overarching study** — Builds a single study object whose identifier matches the ARC name.
3. **Attach assays** — Reads every `isa.assay.xlsx` found under `assays/` and adds them to the overarching study.
4. **Register linkages** — Temporarily registers the study and its assays in the investigation (in memory only; the original Excel files are **not** modified).
5. **Serialize** — Converts the complete object graph to an ISA-JSON string using ARCtrl's `JsonController`.
6. **Post-process** — Runs `Elab2ArcEnrich.enrichIsaJson()` to fix common structural issues:
   - Ensures `publications`, `ontologySourceReferences`, `characteristicCategories`, `factors`, and `unitCategories` arrays exist
   - Infers missing `protocolType` annotations
   - Populates missing `executesProtocol` references on processes
   - Declares undeclared protocol parameters and material IDs
   - Removes orphaned or unused protocols, materials, and parameters

**Why this two-step approach?**

ARCtrl's Excel serializer has known issues when full study/assay objects (with nested materials and processes) are added directly to an investigation and then written back to `.xlsx`. To keep the ARC Excel files stable and valid, elab2arc **never** writes those complex linkages into `isa.investigation.xlsx`. The ISA-JSON export reconstructs those linkages on demand purely for the JSON output, leaving the underlying ARC unchanged.

**Usage:** Click the **"Export ISA-JSON"** button in the ARC tab after conversion. The JSON can be downloaded for submission to repositories, validation pipelines, or external tools that consume ISA-JSON natively.

### Project Structure

```
elab2arc/
├── index.html                    # Main SPA entry point
├── css/                          # Bootstrap 5 + custom styles
├── js/
│   ├── arctrl.bundle.js          # ARCtrl + memfs webpack bundle
│   ├── elab2arc-core20260504.js  # Core conversion orchestration
│   ├── git.js                    # Git operations wrapper
│   ├── http.js                   # HTTP utilities
│   ├── src/                      # ARCtrl bundle source
│   ├── vendor/                   # Offline-safe diff libs (daff.min.js, microdiff.js)
│   └── modules/
│       ├── eln-adapter-20261201.js     # Pluggable ELN adapter + Kadi4Mat REST API v1
│       ├── alt-input-parsers-20260730.js # .eln RO-Crate, Markdown, HTML, ZIP parsers
│       ├── alt-input-convert-20260730.js # Multi-ELN conversion & Git/LFS push
│       ├── sync-state-20261130.js      # Canonical JSON sync, microdiff/daff HEAD diff, trailers
│       ├── git-safe-push-20261130.js   # Safe merge-on-reject git push
│       ├── isa-generation-*.js         # ISA-Tab/ISA-JSON generation
│       ├── isa-enrichment-*.js         # ISA-JSON post-processing fixes
│       ├── llm-service*.js             # LLM provider integration
│       ├── readme-generator*.js        # ARC README.md generation
│       ├── git-lfs-service.js          # Large file upload handling
│       ├── conversion-metadata.js      # Conversion tracking
│       └── extra-fields-handler.js     # Custom field processing
├── mcp/                          # MCP server (rev 2026-07-28) & elab2arc-sync skill
├── fair_evaluation/              # Multi-layer FAIR evaluation suite (20 ARCs / 115 assays)
├── tests/                        # Unit, browser E2E, and MCP integration test suites
├── templates/                    # ISA Excel templates
├── docs/                         # Deployment & architecture docs
└── TESTING.md                    # Detailed testing guide
```

---

## 🍴 Fork & Self-Host

elab2arc is a static client-side app, so forking it and hosting your own copy is
straightforward - the only extra piece you need is a CORS proxy, explained below.

### 1. Fork and deploy via GitHub Pages

1. Fork [nfdi4plants/elab2arc](https://github.com/nfdi4plants/elab2arc) on GitHub.
2. In your fork, go to **Settings → Pages** and set **Source** to **Deploy from a
   branch**, branch `main`, folder `/ (root)`. This is the same mechanism the
   official hosted instance uses - every push to `main` deploys automatically,
   with no separate build step.
3. Your fork is now live at `https://<your-github-username>.github.io/elab2arc/`.
   To use a custom domain instead (e.g. `xrzhou.com/elab2arc`), add a `CNAME`
   record at your DNS provider pointing to `<your-github-username>.github.io`,
   then set that domain under **Settings → Pages → Custom domain** - standard
   GitHub Pages custom-domain setup, nothing elab2arc-specific.

### 2. You'll need a CORS proxy

Browsers block a page from calling eLabFTW/GitLab/GitHub APIs directly unless
those APIs send CORS headers allowing your specific origin - most self-hosted
eLabFTW and GitLab instances don't. The hosted `nfdi4plants.org/elab2arc/`
instance works around this with the maintainer's own proxy infrastructure,
which **your fork can't use** - it only allows the official production origin.
elab2arc detects at load time whether it's running on a known production
origin and automatically falls back to a proxy path on your own origin
otherwise, so you just need something answering at that path. Two options:

**Option A - Self-hosted with Docker (recommended):**

```bash
git clone https://github.com/nfdi4plants/elab2arc.git
cd elab2arc
docker compose up
```

This bundles the CORS/git/LFS proxy alongside the static site - see
[`docker/README.md`](docker/README.md) for details. Zero dependency on the
original maintainer's infrastructure, and it works automatically regardless
of what origin/port you're running on.

**Option B - Static hosting without a server of your own (e.g. GitHub Pages
alone):** ⚠️ **this option is incomplete and will not give you a fully working
app - read this before following it.** elab2arc needs two different proxies:
one for git clone/push, and a separate one for general eLabFTW/GitLab/GitHub
REST API calls and LFS uploads. There's a client-side override
(`localStorage.setItem('gitProxyURL', ...)`) for the *first* one only - the
general proxy's URL is hardcoded to a same-origin path with no override
available. So on a GitHub-Pages-only fork (no server of your own to run
anything), you can redirect git operations to an external proxy, but eLabFTW
browsing, ARC listing, and LFS uploads have **nowhere to point** and will
stay broken no matter what you run elsewhere. **Use Option A instead unless
you specifically only need git clone/push for some other purpose** - this
path does not add up to a working elab2arc on its own.

If that narrower use case is genuinely what you want: GitHub Pages can't run
the bundled proxy itself, so run a git-protocol proxy somewhere else you
control and point elab2arc at it with
`localStorage.setItem('gitProxyURL', 'https://your-proxy-host')` in the
browser console. The
[`cors-proxy-py`](https://github.com/xiaoranzhou/git-cors-proxy-py) project's
own README has standalone Docker/local instructions for running exactly that
proxy - but again, it only covers git protocol operations, not the rest of
what the app needs.

---

## 🧩 Built With

- **JavaScript**, **HTML5**, **CSS3**, **Bootstrap 5**
- **ARCtrl** – ISA-Tab metadata handling and ARC data model
- **isomorphic-git** – Client-side Git operations
- **memfs** – In-memory filesystem simulation
- **ExcelJS** – Excel file processing
- **turndown** – HTML-to-Markdown conversion

---

## 📄 License

This project is licensed under the **GNU General Public License v3.0** – see the [LICENSE](LICENSE) file for details.

---

## 📬 Contact

For questions, bug reports, or feature requests, please [open an issue](https://github.com/nfdi4plants/elab2arc/issues) on GitHub or reach out via [nfdi4plants.org](https://nfdi4plants.org).

---

## 🚀 Future Improvements

- Direct REST API connectors for additional ELN systems beyond eLabFTW and Kadi4Mat (via the pluggable ELN adapter interface)
- Scheduled (unattended) sync, e.g. via the MCP server or a CI job
- Enhanced LLM-assisted metadata structuring (multi-provider support already implemented)
- Bidirectional `.eln` / RO-Crate export alongside existing `.eln` import
- Enhanced user authentication and error handling

---

**elab2arc** empowers researchers to streamline their workflows while adhering to modern data management standards. Start converting your experiments into FAIR-compliant ARCs today using the hosted version at [nfdi4plants.org/elab2arc/](https://nfdi4plants.org/elab2arc/)!
