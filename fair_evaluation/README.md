# Multi-Layer FAIR Evaluation Suite (`fair_evaluation/`)

Reproducible 3-layer FAIR evaluation of `elab2ARC`-generated ARCs across **20 distinct ARCs** (**115 assays**, **1,059 processes**, **5,663 parameter values**, **3,160 unit annotations** [`2,941` grounded UO/QUDT], **757 term annotations**, plus `13` paired deterministic baseline builds = **33 total ISA-JSON packages**):
- **3 live-exported eLabFTW ARCs** (`isa_validation/*_isa.json`)
- **7 domain-stratified microbiology ARCs** (`70` real protocols from `protocol-eva` `test_set_1`, built in both deterministic and LLM-assisted modes)
- **6 curated eLabFTW ARCs** (`phage`, `sdy1`, `ux511`, `biolector034`, `pux782`, `glucose_cccp`, paired deterministic and LLM-assisted)
- **4 multi-ELN / alternative-input ARCs** (eLabFTW `.eln`, RSpace `.eln` RO-Crate, Kadi4Mat REST API, generic Markdown/HTML vault)

For extraction accuracy benchmarks (`v8†`, `oMLX†`, `#70` stress test) and publication figures, see [`usadellab/protocol-eva/s11-v8-evaluation`](https://github.com/usadellab/protocol-eva/tree/main/s11-v8-evaluation) and [`usadellab/protocol-eva/fair-evaluation`](https://github.com/usadellab/protocol-eva/tree/main/fair-evaluation).

## Summary of Results (Symmetric 5-Level Rubric)

| Layer | Scope | Key Outcome |
|---|---|---|
| **Layer 1 (`isatools.isajson.validate`)** | All `33/33` ISA-JSON packages | **`0`** validation errors across every package |
| **Layer 2 (`ARC 2.0` / `invenio@3.2.0`)** | All `17/17` newly built ARCs | **`17/17`** pass canonical ARC skeleton & Invenio validation checks (`0/17` auto-LICENSE, reserving explicit author choice) |
| **Layer 3 (5-level RDA FAIR Maturity)** | `15` indicators (`9` intrinsic content + `6` hosting) | Curated 5 ELNs: **`36.1% → 47.2% → 82.8%`** intrinsic (**`83.0%`** live DataHUB); Full 20-ARC corpus: **`76.3%`** live (`81.4%` across `13` paired LLM builds) |

## Reproduce

Requires Node.js + `tests/unit/node_modules/jsdom` (plus Python 3 with `isatools` for `evaluate_fair.py`; `PROTOCOL_EVA_DIR` defaults to `../../protocol-eva` if checked out beside `elab2arc`):

```bash
cd elab2arc/fair_evaluation
node build_and_evaluate.js
python3 evaluate_fair.py
```

Verify exact `33/33` parity between [`evaluate_fair.py`](evaluate_fair.py) and the browser self-assessment engine [`js/modules/fair-evaluator.js`](../js/modules/fair-evaluator.js):

```bash
node tests/unit/fair-evaluator.test.js
```

Outputs:
- `generated/` — sanitized exported `*_isa.json` files and `manifest.json`
- `fair_evaluation_results.json` — machine-readable per-ARC and aggregate metrics
- `FAIR_EVALUATION_REPORT.md` — Markdown report across all three evaluation layers
