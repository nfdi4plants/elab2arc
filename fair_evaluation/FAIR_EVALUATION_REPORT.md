# Multi-Layer FAIR Evaluation Report for elab2ARC (Symmetric 5-Level Rubric)

Evaluated **20 distinct ARCs** (**115 assays**, **1059 processes**, **5663 parameter values**, **3160 unit annotations** [2941 grounded UO/QUDT], **757 ontology term annotations**, plus 13 paired deterministic baseline builds = **33 total ISA-JSON packages**).

## 1. Layer 1 — Structural & Semantic ISA-API Validation (`isatools.isajson.validate`)

- **Total ISA-API validation errors across all 33 packages:** **0** (0 errors in every ARC).

| ARC Package | Source Group | Mode | Assays | Processes | Params (Units / Grounded / Terms) | ISA Errors |
|---|---|---|---:|---:|---:|---:|
| `live_genomics` | eLabFTW (live DataHUB ARC) | llm | 5 | 10 | 13 (10 / 0 / 14) | 0 |
| `live_review_test` | eLabFTW (live DataHUB ARC) | llm | 9 | 20 | 34 (23 / 0 / 26) | 0 |
| `live_elabftw_demo_test` | eLabFTW (live DataHUB ARC) | llm | 15 | 17 | 4 (0 / 0 / 38) | 0 |
| `domain_Bacterial_Cultivation_det` | eLabFTW / protocols.io corpus | deterministic | 10 | 0 | 0 (0 / 0 / 21) | 0 |
| `domain_Bacterial_Cultivation_llm` | eLabFTW / protocols.io corpus | llm | 10 | 93 | 235 (130 / 100 / 62) | 0 |
| `domain_Bioinformatics_det` | eLabFTW / protocols.io corpus | deterministic | 10 | 0 | 0 (0 / 0 / 21) | 0 |
| `domain_Bioinformatics_llm` | eLabFTW / protocols.io corpus | llm | 10 | 77 | 252 (140 / 111 / 58) | 0 |
| `domain_DNA_Extraction_det` | eLabFTW / protocols.io corpus | deterministic | 10 | 0 | 0 (0 / 0 / 21) | 0 |
| `domain_DNA_Extraction_llm` | eLabFTW / protocols.io corpus | llm | 10 | 105 | 213 (122 / 99 / 59) | 0 |
| `domain_PCR_det` | eLabFTW / protocols.io corpus | deterministic | 10 | 0 | 0 (0 / 0 / 21) | 0 |
| `domain_PCR_llm` | eLabFTW / protocols.io corpus | llm | 10 | 74 | 276 (205 / 182 / 65) | 0 |
| `domain_RNA_Extraction_det` | eLabFTW / protocols.io corpus | deterministic | 10 | 0 | 0 (0 / 0 / 21) | 0 |
| `domain_RNA_Extraction_llm` | eLabFTW / protocols.io corpus | llm | 10 | 97 | 234 (164 / 144 / 60) | 0 |
| `domain_Sequencing_det` | eLabFTW / protocols.io corpus | deterministic | 10 | 0 | 0 (0 / 0 / 21) | 0 |
| `domain_Sequencing_llm` | eLabFTW / protocols.io corpus | llm | 10 | 92 | 288 (179 / 152 / 59) | 0 |
| `domain_Transformation_det` | eLabFTW / protocols.io corpus | deterministic | 10 | 0 | 0 (0 / 0 / 21) | 0 |
| `domain_Transformation_llm` | eLabFTW / protocols.io corpus | llm | 10 | 82 | 277 (166 / 134 / 63) | 0 |
| `curated_phage_det` | eLabFTW (curated benchmark) | deterministic | 1 | 0 | 0 (0 / 0 / 3) | 0 |
| `curated_phage_llm` | eLabFTW (curated benchmark) | llm | 1 | 41 | 288 (130 / 130 / 15) | 0 |
| `curated_sdy1_det` | eLabFTW (curated benchmark) | deterministic | 1 | 0 | 0 (0 / 0 / 3) | 0 |
| `curated_sdy1_llm` | eLabFTW (curated benchmark) | llm | 1 | 26 | 157 (162 / 162 / 21) | 0 |
| `curated_ux511_det` | eLabFTW (curated benchmark) | deterministic | 1 | 0 | 0 (0 / 0 / 3) | 0 |
| `curated_ux511_llm` | eLabFTW (curated benchmark) | llm | 1 | 90 | 668 (305 / 305 / 18) | 0 |
| `curated_biolector034_det` | eLabFTW (curated benchmark) | deterministic | 1 | 0 | 0 (0 / 0 / 3) | 0 |
| `curated_biolector034_llm` | eLabFTW (curated benchmark) | llm | 1 | 34 | 394 (150 / 148 / 21) | 0 |
| `curated_pux782_det` | eLabFTW (curated benchmark) | deterministic | 1 | 0 | 0 (0 / 0 / 3) | 0 |
| `curated_pux782_llm` | eLabFTW (curated benchmark) | llm | 1 | 27 | 374 (223 / 223 / 15) | 0 |
| `curated_glucose_det` | eLabFTW (golden standard) | deterministic | 1 | 0 | 0 (0 / 0 / 3) | 0 |
| `curated_glucose_llm` | eLabFTW (golden standard) | llm | 1 | 174 | 1956 (1051 / 1051 / 137) | 0 |
| `multieln_elabftw_eln` | eLabFTW (.eln RO-Crate) | deterministic | 2 | 0 | 0 (0 / 0 / 6) | 0 |
| `multieln_rspace_eln` | RSpace (.eln RO-Crate) | deterministic | 2 | 0 | 0 (0 / 0 / 5) | 0 |
| `multieln_kadi4mat_api` | Kadi4Mat (REST API v1) | deterministic | 3 | 0 | 0 (0 / 0 / 7) | 0 |
| `multieln_markdown_vault` | Markdown/HTML Note Vault | deterministic | 3 | 0 | 0 (0 / 0 / 8) | 0 |

## 2. Layer 2 — DataPLANT ARC 2.0 & `invenio@3.2.0` Publication-Readiness Audit (17 Built ARCs)

- Canonical ARC skeleton (`assays/`, `studies/`, `workflows/`, `runs/`): **17/17**
- `.arc/validation_packages.yml` (`invenio 3.2.0`) & `.arc/arc_summary.yml`: **17/17**
- Investigation Title & Description populated: **17/17**
- Investigation Contact with Email, Affiliation & ORCID: **15/17**
- Assay `isa.assay.xlsx` + linked Markdown protocols: **17/17**
- Root `LICENSE` file present: **0/17**

## 3. Layer 3 — Symmetric 5-Level RDA FAIR Maturity (0.00 / 0.25 / 0.50 / 0.75 / 1.00)

| Subset / Metric | Raw Input | Det. ARC (Local) | Det. ARC (Live DataHUB) | LLM ARC (Local) | LLM ARC (Live DataHUB) |
|---|---:|---:|---:|---:|---:|
| **Curated 5 eLabFTW Entries (v8): Intrinsic Content (9 ind.)** | 36.1% | 47.2% | 47.2% | 80.0% | **82.8%** |
| **Curated 5 eLabFTW Entries (v8): Full 15 RDA Indicators** | 50.0% | 35.0% | 61.7% | 54.7% | **83.0%** |
| **Full 20-ARC Corpus: Intrinsic Content (9 ind.)** | 26.8% | 48.0% | 48.0% | 77.3% | **80.1%** |
| **Full 20-ARC Corpus: Full 15 RDA Indicators** | 30.1% | 35.5% | 62.2% | 53.1% | **81.4%** |

### Per-Indicator Breakdown (Mean Score across Corpus & Curated S13 v8; Scale: 0.00, 0.25, 0.50, 0.75, 1.00)

| Indicator | Description | Raw (Curated eLabFTW) | Det. (Local / Live) | LLM v8 (Local / Live) | Corpus LLM (Local / Live) |
|---|---|---:|---:|---:|---:|
| **F1** | Globally unique & persistent identifier | 0.75 | 0.50 / 0.75 | 0.50 / 0.75 | 0.50 / 0.75 |
| **F2** | Rich metadata describes the data | 0.50 | 0.75 / 0.75 | 1.00 / 1.00 | 1.00 / 1.00 |
| **F3** | Metadata explicitly identifies data/protocols | 0.50 | 0.75 / 0.75 | 0.75 / 1.00 | 0.75 / 1.00 |
| **F4** | Metadata packaged for indexed FAIR repository | 0.25 | 0.00 / 0.75 | 0.00 / 0.75 | 0.00 / 0.75 |
| **A1** | Metadata & data retrievable via standard protocol | 1.00 | 0.25 / 1.00 | 0.25 / 1.00 | 0.25 / 1.00 |
| **A1.1** | Protocol is open, free, universally implementable | 1.00 | 0.00 / 1.00 | 0.00 / 1.00 | 0.00 / 1.00 |
| **A1.2** | Protocol allows authentication & authorization | 0.75 | 0.00 / 1.00 | 0.00 / 1.00 | 0.00 / 1.00 |
| **A2** | Metadata remains accessible independently | 0.50 | 0.25 / 0.50 | 0.25 / 0.50 | 0.25 / 0.50 |
| **I1** | Formal, shared knowledge representation language | 0.50 | 0.75 / 0.75 | 1.00 / 1.00 | 1.00 / 1.00 |
| **I2** | Uses FAIR-compliant vocabularies / ontologies | 0.00 | 0.00 / 0.00 | 0.55 / 0.55 | 0.52 / 0.52 |
| **I3** | Includes qualified references to other data | 0.50 | 0.50 / 0.50 | 1.00 / 1.00 | 1.00 / 1.00 |
| **R1** | Plurality of accurate, relevant attributes | 0.50 | 0.50 / 0.50 | 0.95 / 0.95 | 0.85 / 0.85 |
| **R1.1** | Clear & accessible data usage license | 0.00 | 0.07 / 0.07 | 0.00 / 0.00 | 0.00 / 0.00 |
| **R1.2** | Detailed provenance associated with data | 0.50 | 0.50 / 0.50 | 1.00 / 1.00 | 1.00 / 1.00 |
| **R1.3** | Meets domain-relevant community standards | 0.25 | 0.50 / 0.50 | 0.95 / 0.95 | 0.85 / 0.85 |
