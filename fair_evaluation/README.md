# Multi-Layer FAIR Evaluation Suite (`fair_evaluation/`)

Reproducible evaluation of elab2ARC's generated ARCs across 20 distinct ARCs (115 assays, 980 processes, 4,440 parameter values, 2,526 unit annotations, 349 ontology term annotations):
- **3 live-exported eLabFTW ARCs** (`isa_validation/*.json`)
- **7 domain-stratified microbiology ARCs** (70 real protocols from `test_set_1`, built in both deterministic and LLM-assisted modes)
- **6 curated eLabFTW ARCs** (`phage`, `sdy1`, `ux511`, `biolector034`, `pux782`, `glucose_cccp`, deterministic and LLM-assisted)
- **4 multi-ELN / alternative-input ARCs** (real eLabFTW `.eln`, RSpace `.eln` RO-Crate, Kadi4Mat REST API, generic Markdown/HTML vault)

## Reproduce

```bash
cd elab2arc/fair_evaluation
node build_and_evaluate.js
/Users/xr/git/elab2arc/isa-api/.venv/bin/python3 evaluate_fair.py
```

Outputs:
- `generated/` — exported ISA-JSON files and `manifest.json`
- `fair_evaluation_results.json` — machine-readable per-ARC & aggregate metrics
- `FAIR_EVALUATION_REPORT.md` — Markdown report across all three evaluation layers (ISA-API validation, ARC/Invenio 3.2.0 readiness, and 15-indicator RDA FAIR Data Maturity Model)
