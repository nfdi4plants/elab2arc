# ELN Consortium (`.eln` RO-Crate) Dialect Reference

Verified against all 13 `TheELNFileFormat/examples/` files in `js/modules/alt-input-parsers-20260730.js`:

- **Kadi4Mat:** Dereference `@id` `TextObject` nodes in `description`/`text` so protocol text never renders as `"[object Object]"`; extract `variableMeasured` (`PropertyValue`).
- **SampleDB:** Extract all `variableMeasured` (`PropertyValue`) and `Comment` nodes into structured Markdown sections and recurse into nested `versions/0/` Datasets.
- **SciLog:** Recurse into nested `["Message","Dataset"]` / `["Comment","Dataset"]` children for body text, tags, and attachments; preserve email-only authors.
- **RSpace:** Parse `doc_*.xml` (`<name>`, `<field>` `<name>`/`<content>`) into Markdown and skip the shared technical `./resources` folder so it does not become an assay.
- **datalab:** Render `metadata.json` (`chemform`, `synthesis_constituents`, `date`, `type`) when body text is empty, and fall back to `CreateAction.agent` for authors.
- **PASTA-ELN & Chemotion (`goldStandard.eln`):** Fold child Datasets referenced inside another child Dataset's `hasPart` into their parent project entry (avoiding flat duplicate assays), prefer non-`Person` `sdPublisher`/`publisher` for `sourceEln`, ignore external `http(s)://` URIs in `hasPart` without warnings, and resolve `measurementTechnique` OBO IRIs (e.g. `CHMO:0000593`) into `Assay Measurement Type`.
- **eLabFTW `.eln`:** Extract `HowToStep`/`HowToDirection`, unpack `elabftw_metadata.extra_fields`, format `MolecularEntity` array `identifier` objects (`CAS: ...`), and fall back to `item['@id']` for external license URIs (`CC-BY-NC-SA-4.0`).
- **ARCtrl ISA generation:** `Person.create(orcid, ...)` already serializes `Comment[ORCID]` and throws on invalid ORCID checksums—pass `orcid || undefined` with a fallback that only adds `Comment[ORCID]` if `Person.create` rejects the ORCID. Skip LLM/agentic calls on trivially short stubs (`< 40` chars).
