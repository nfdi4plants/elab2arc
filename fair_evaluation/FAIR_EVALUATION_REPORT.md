# Multi-Layer FAIR Evaluation Report for elab2ARC

Evaluated **20 distinct ARCs** (**115 assays**, **980 processes**, **4440 parameter values**, **2526 unit annotations**, **349 ontology term annotations**, plus 13 paired deterministic baseline builds = **33 total ISA-JSON packages**).

## 1. Layer 1 — Structural & Semantic ISA-API Validation (`isatools.isajson.validate`)

- **Total ISA-API validation errors across all 33 packages:** **0** (0 errors in every ARC).

| ARC Package | Source Group | Mode | Assays | Processes | Params (Units / Terms) | ISA Errors | ISA Warnings (Codes) |
|---|---|---|---:|---:|---:|---:|---|
| `live_genomics` | eLabFTW (live DataHUB ARC) | llm | 5 | 10 | 13 (10 / 14) | 0 | 4 (`[1017]`: 1, `[1020]`: 1, `[3007]`: 1, `[4004]`: 1) |
| `live_review_test` | eLabFTW (live DataHUB ARC) | llm | 9 | 20 | 34 (23 / 26) | 0 | 6 (`[1020]`: 1, `[4004]`: 5) |
| `live_elabftw_demo_test` | eLabFTW (live DataHUB ARC) | llm | 15 | 17 | 4 (0 / 38) | 0 | 9 (`[1020]`: 1, `[4004]`: 8) |
| `domain_Bacterial_Cultivation_det` | eLabFTW / protocols.io corpus | deterministic | 10 | 0 | 0 (0 / 21) | 0 | 1 (`[1020]`: 1) |
| `domain_Bacterial_Cultivation_llm` | eLabFTW / protocols.io corpus | llm | 10 | 93 | 235 (129 / 31) | 0 | 11 (`[1020]`: 1, `[4004]`: 10) |
| `domain_Bioinformatics_det` | eLabFTW / protocols.io corpus | deterministic | 10 | 0 | 0 (0 / 21) | 0 | 1 (`[1020]`: 1) |
| `domain_Bioinformatics_llm` | eLabFTW / protocols.io corpus | llm | 10 | 77 | 252 (140 / 31) | 0 | 11 (`[1020]`: 1, `[4004]`: 10) |
| `domain_DNA_Extraction_det` | eLabFTW / protocols.io corpus | deterministic | 10 | 0 | 0 (0 / 21) | 0 | 1 (`[1020]`: 1) |
| `domain_DNA_Extraction_llm` | eLabFTW / protocols.io corpus | llm | 10 | 105 | 213 (122 / 31) | 0 | 2 (`[1020]`: 1, `[4004]`: 1) |
| `domain_PCR_det` | eLabFTW / protocols.io corpus | deterministic | 10 | 0 | 0 (0 / 21) | 0 | 1 (`[1020]`: 1) |
| `domain_PCR_llm` | eLabFTW / protocols.io corpus | llm | 10 | 74 | 276 (204 / 31) | 0 | 5 (`[1020]`: 1, `[4004]`: 4) |
| `domain_RNA_Extraction_det` | eLabFTW / protocols.io corpus | deterministic | 10 | 0 | 0 (0 / 21) | 0 | 1 (`[1020]`: 1) |
| `domain_RNA_Extraction_llm` | eLabFTW / protocols.io corpus | llm | 10 | 97 | 234 (164 / 31) | 0 | 10 (`[1020]`: 1, `[4004]`: 9) |
| `domain_Sequencing_det` | eLabFTW / protocols.io corpus | deterministic | 10 | 0 | 0 (0 / 21) | 0 | 1 (`[1020]`: 1) |
| `domain_Sequencing_llm` | eLabFTW / protocols.io corpus | llm | 10 | 92 | 288 (179 / 31) | 0 | 7 (`[1020]`: 1, `[4004]`: 6) |
| `domain_Transformation_det` | eLabFTW / protocols.io corpus | deterministic | 10 | 0 | 0 (0 / 21) | 0 | 1 (`[1020]`: 1) |
| `domain_Transformation_llm` | eLabFTW / protocols.io corpus | llm | 10 | 82 | 277 (169 / 31) | 0 | 11 (`[1020]`: 1, `[4004]`: 10) |
| `curated_phage_det` | eLabFTW (curated benchmark) | deterministic | 1 | 0 | 0 (0 / 3) | 0 | 1 (`[1020]`: 1) |
| `curated_phage_llm` | eLabFTW (curated benchmark) | llm | 1 | 44 | 148 (100 / 4) | 0 | 2 (`[1020]`: 1, `[4004]`: 1) |
| `curated_sdy1_det` | eLabFTW (curated benchmark) | deterministic | 1 | 0 | 0 (0 / 3) | 0 | 1 (`[1020]`: 1) |
| `curated_sdy1_llm` | eLabFTW (curated benchmark) | llm | 1 | 10 | 47 (14 / 4) | 0 | 2 (`[1020]`: 1, `[4004]`: 1) |
| `curated_ux511_det` | eLabFTW (curated benchmark) | deterministic | 1 | 0 | 0 (0 / 3) | 0 | 1 (`[1020]`: 1) |
| `curated_ux511_llm` | eLabFTW (curated benchmark) | llm | 1 | 14 | 38 (15 / 4) | 0 | 3 (`[1020]`: 1, `[3007]`: 1, `[4004]`: 1) |
| `curated_biolector034_det` | eLabFTW (curated benchmark) | deterministic | 1 | 0 | 0 (0 / 3) | 0 | 1 (`[1020]`: 1) |
| `curated_biolector034_llm` | eLabFTW (curated benchmark) | llm | 1 | 49 | 278 (130 / 4) | 0 | 2 (`[1020]`: 1, `[4004]`: 1) |
| `curated_pux782_det` | eLabFTW (curated benchmark) | deterministic | 1 | 0 | 0 (0 / 3) | 0 | 1 (`[1020]`: 1) |
| `curated_pux782_llm` | eLabFTW (curated benchmark) | llm | 1 | 22 | 147 (117 / 4) | 0 | 2 (`[1020]`: 1, `[4004]`: 1) |
| `curated_glucose_det` | eLabFTW (golden standard) | deterministic | 1 | 0 | 0 (0 / 3) | 0 | 1 (`[1020]`: 1) |
| `curated_glucose_llm` | eLabFTW (golden standard) | llm | 1 | 174 | 1956 (1010 / 8) | 0 | 2 (`[1020]`: 1, `[4004]`: 1) |
| `multieln_elabftw_eln` | eLabFTW (.eln RO-Crate) | deterministic | 2 | 0 | 0 (0 / 6) | 0 | 1 (`[1020]`: 1) |
| `multieln_rspace_eln` | RSpace (.eln RO-Crate) | deterministic | 2 | 0 | 0 (0 / 5) | 0 | 1 (`[1020]`: 1) |
| `multieln_kadi4mat_api` | Kadi4Mat (REST API v1) | deterministic | 3 | 0 | 0 (0 / 7) | 0 | 1 (`[1020]`: 1) |
| `multieln_markdown_vault` | Markdown/HTML Note Vault | deterministic | 3 | 0 | 0 (0 / 8) | 0 | 1 (`[1020]`: 1) |

## 2. Layer 2 — DataPLANT ARC 2.0 & `invenio@3.2.0` Publication-Readiness Audit (17 Built ARCs)

- Canonical ARC skeleton (`assays/`, `studies/`, `workflows/`, `runs/`): **17/17**
- `.arc/validation_packages.yml` (`invenio 3.2.0`) & `.arc/arc_summary.yml`: **17/17**
- Investigation Title & Description populated: **17/17**
- Investigation Contact with Email, Affiliation & ORCID: **15/17** (missing only where the input source lacked ORCID, e.g., generic Markdown vault or anonymous `.eln`)
- Assay `isa.assay.xlsx` + linked Markdown protocols: **17/17**
- Root `LICENSE` file present: **0/17** (honest user-action boundary: elab2ARC preserves license metadata from Kadi4Mat/`CC-BY-4.0`, but researchers choose and add a repository `LICENSE` file prior to PLANTdataHUB/Invenio DOI release).

## 3. Layer 3 — 15-Indicator RDA FAIR Data Maturity Assessment (Raw vs. Deterministic vs. LLM-Assisted)

| FAIR Pillar | Raw Input Baseline | Deterministic ARC | LLM-Assisted ARC | Full 20-ARC Corpus |
|---|---:|---:|---:|---:|
| Findable (F) | 11.0% | 75.0% | 87.5% | 83.1% |
| Accessible (A) | 21.3% | 100.0% | 100.0% | 100.0% |
| Interoperable (I) | 5.9% | 66.7% | 100.0% | 92.5% |
| Reusable (R) | 8.1% | 63.2% | 75.0% | 73.1% |
| **Overall (15 RDA indicators)** | **11.9%** | **76.9%** | **90.0%** | **86.8%** |

### Per-Indicator Breakdown (Mean Score, 0.0 = Fail, 0.5 = Partial, 1.0 = Pass)

| Indicator | Description | Raw Input | Deterministic ARC | LLM-Assisted ARC |
|---|---|---:|---:|---:|
| **F1** | Globally unique & persistent identifier | 0.27 | 0.50 | 0.50 |
| **F2** | Rich metadata describes the data | 0.09 | 1.00 | 1.00 |
| **F3** | Metadata explicitly identifies data/protocols | 0.09 | 0.50 | 1.00 |
| **F4** | Metadata packaged for indexed FAIR repository | 0.00 | 1.00 | 1.00 |
| **A1** | Metadata & data retrievable via standard protocol | 0.09 | 1.00 | 1.00 |
| **A1.1** | Protocol is open, free, universally implementable | 0.59 | 1.00 | 1.00 |
| **A1.2** | Protocol allows authentication & authorization | 0.18 | 1.00 | 1.00 |
| **A2** | Metadata remains accessible independently | 0.00 | 1.00 | 1.00 |
| **I1** | Formal, shared knowledge representation language | 0.09 | 1.00 | 1.00 |
| **I2** | Uses FAIR-compliant vocabularies / ontologies | 0.00 | 0.50 | 1.00 |
| **I3** | Includes qualified references to other data | 0.09 | 0.50 | 1.00 |
| **R1** | Plurality of accurate, relevant attributes | 0.09 | 0.50 | 1.00 |
| **R1.1** | Clear & accessible data usage license | 0.06 | 0.03 | 0.00 |
| **R1.2** | Detailed provenance associated with data | 0.09 | 1.00 | 1.00 |
| **R1.3** | Meets domain-relevant community standards | 0.09 | 1.00 | 1.00 |

### Honest Boundaries Captured by the Evaluation
- **F1 (0.50 -> 1.00):** elab2ARC generates unique ELN/ARC identifiers, UUIDs, and git SHA records, while globally persistent DOIs are minted externally upon PLANTdataHUB/Invenio release.
- **R1.1 (0.00-0.50):** Unless the upstream ELN provides a machine-readable license (e.g., Kadi4Mat `CC-BY-4.0` -> 0.50), researchers select the legal `LICENSE` file in their ARC before publication.
- **I2 & R1 (0.50 -> 1.00):** Deterministic conversion establishes base structural vocabulary declarations (`SCORO`, `OBI`), while LLM-assisted structuring populates sample tables, process chains, structured parameter unit annotations (serialized by ARCtrl as `#UserTerm_*` unit references ready for optional downstream QUDT/UO grounding in Swate), and domain ontology accessions (`NCBITaxon`, `CHEBI`, `EFO`), with human review preserved.
