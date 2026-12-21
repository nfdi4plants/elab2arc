/**
 * Prompt Editor & Version History Service (Phase 2b modular extraction).
 *
 * Extracted from elab2arc-core20260504.js so the ~2,050 lines of prompt templates,
 * seed migrations, version diffing, and Prompt Editor UI handlers live in a dedicated module.
 */
(function (root) {
  'use strict';

  const showSuccessToast = (msg, dur) => (typeof root.showSuccessToast === 'function' ? root.showSuccessToast(msg, dur) : console.log(msg));
  const showErrorToast = (msg, dur) => (typeof root.showErrorToast === 'function' ? root.showErrorToast(msg, dur) : console.error(msg));
  const showWarningToast = (msg, dur) => (typeof root.showWarningToast === 'function' ? root.showWarningToast(msg, dur) : console.warn(msg));
  const showInfoToast = (msg, dur) => (typeof root.showInfoToast === 'function' ? root.showInfoToast(msg, dur) : console.info(msg));

  function escapeHtml(s) {
    if (root && root.Elab2ArcTables && typeof root.Elab2ArcTables.escapeHtml === 'function') {
      return root.Elab2ArcTables.escapeHtml(s);
    }
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function initPromptEditorModule() {
    // =============================================================================
    // PROMPT EDITOR FUNCTIONALITY
    // =============================================================================

    // Superseded default prompt (kept verbatim, unused directly, only so it
    // can be seeded into Version History as "Original Default" - see the
    // one-time promptEditorVisited migration below). Was out of sync with
    // llm-service20260504.js's actual embedded default (still recommended
    // wildcards like '*.fastq' for dataFiles, which that file's real prompt
    // explicitly forbids, and predates the Example 6 file-count-mismatch fix)
    // - anyone who opened the Prompt Editor and clicked Save/Reset would have
    // had this inferior prompt silently written to customLLMPrompt, overriding
    // the better embedded default every real (non-editor) user gets for free.
    const LEGACY_DEFAULT_PROMPT = {
      systemRole: `You are a scientific data extraction assistant. Analyze this experimental protocol and extract structured information.`,

      jsonSchema: `Extract and return ONLY a JSON object (no markdown, no explanation) with this structure:
{
  "samples": [
    {
      "name": "Sample identifier or name (e.g., Sample_1, Blood_Sample_A, Patient_001)",
      "organism": "Organism or source (e.g., Homo sapiens, E. coli, Arabidopsis)",
      "characteristics": [
        {
          "category": "Characteristic category (e.g., age, tissue type, genotype, treatment, location, collection date)",
          "value": "Characteristic value (actual value, not a description)",
          "unit": "Unit if applicable (e.g., years, °C, mg/L) or empty string",
          "termSource": "Ontology source (e.g., NCIT, OBI, EFO) or empty string if unknown",
          "termAccession": "Ontology term ID or empty string if unknown"
        }
      ]
    }
  ],
  "protocols": [
    {
      "name": "Protocol step name (e.g., Sample Preparation, Measurement, Analysis)",
      "description": "Brief description of this protocol step",
      "inputs": ["array of input sample/material names - ONE VALUE PER ROW. For 3 samples, use 3 entries: ['Sample_1', 'Sample_2', 'Sample_3']"],
      "parameters": [
        {
          "name": "parameter name (e.g., temperature, incubation time, buffer concentration)",
          "value": "actual value if specified in protocol (e.g., '37', '60', '100'), empty string if not specified",
          "unit": "measurement unit (e.g., °C, min, mM, µL) or empty string",
          "description": "what this parameter represents"
        }
      ],
      "outputs": ["array of output sample/material names - ONE VALUE PER ROW. Length MUST match inputs. For 3 input samples, use 3 output entries: ['Output_1', 'Output_2', 'Output_3']"],
      "dataFiles": ["array of data file names - ONE VALUE PER ROW. MUST match length of inputs/outputs. Can repeat filenames if multiple samples share the same file. Use empty string for rows with no data files. Examples: 'results.csv', '*.fastq', 'plot.png'"]
    }
  ]
}`,

      extractionRules: `CRITICAL - PARAMETER EXTRACTION RULES:
1. **Extract ALL parameters mentioned in the protocol**, including:
   - Software/tool names and versions (e.g., "FastQC version", "SPAdes assembler version")
   - Command-line arguments and flags (e.g., "SLIDINGWINDOW parameter", "k-mer size")
   - File paths and directories (e.g., "output directory", "reference database path")
   - Thresholds and cutoffs (e.g., "quality score threshold", "coverage cutoff")
   - Settings and configurations (e.g., "thread count", "memory allocation")
   - Physical measurements (e.g., "temperature", "incubation time", "volume")
   - Chemical concentrations (e.g., "NaCl concentration", "DNA concentration")
   - Equipment settings (e.g., "centrifuge speed", "voltage")

2. **For bioinformatics/computational protocols**, extract:
   - Software tool names (e.g., "Trimmomatic", "FastQC", "SPAdes")
   - Version numbers (even if not specified, include as parameter)
   - Algorithm parameters (e.g., "minimum read length", "quality threshold")
   - Reference databases (e.g., "NCBI RefSeq", "UniProt database")
   - File format specifications (e.g., "FASTQ format", "GFF3 format")

3. **If a parameter value is mentioned**, include it in the description field
4. **If a parameter is implied but not detailed**, still include it with empty unit
5. **Even if parameters array would be empty**, try to infer at least 2-3 key parameters from context

IMPORTANT - SAMPLE EXTRACTION:
1. **Extract sample information** from protocol:
   - Sample names/identifiers mentioned in the protocol
   - Organism or source material (human, bacteria, plant, cell line, etc.)
   - Sample characteristics (age, tissue type, genotype, treatment, condition, etc.)
   - If no specific samples mentioned, create generic samples (e.g., "Sample_1", "Sample_2")

IMPORTANT - PROTOCOL LINKING:
1. **Link protocols sequentially** - CRITICAL:
   - The OUTPUT of one protocol MUST EXACTLY MATCH the INPUT of the next protocol
   - Example: Protocol 1 outputs "Trimmed reads" → Protocol 2 inputs "Trimmed reads" (exact match!)
   - DO NOT use generic terms like "data" or "result" - be specific
2. **Protocol naming**:
   - Use clear names (e.g., "Quality Control", "Trimming", "Assembly", "Annotation")
   - If multiple steps, create separate protocol objects
3. **First protocol inputs**:
   - Should reference sample names from the samples array
   - Or use specific material names (e.g., "Raw sequencing data from Sample_1")
4. **Tools/software are parameters**, NOT outputs

IMPORTANT - DATA FILE LINKING:
1. **Array length rule** - CRITICAL:
   - dataFiles array MUST have SAME LENGTH as inputs/outputs arrays
   - If 3 inputs → 3 dataFiles entries (one per row/sample)
   - If 2 outputs → 2 dataFiles entries
2. **Duplication for shared files**:
   - Multiple samples in ONE file → REPEAT the filename
   - Example: 3 samples in "measurements.xlsx" → ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]
3. **Individual files per sample**:
   - Each sample has its own file → list each filename
   - Example: ["sample1.csv", "sample2.csv", "sample3.csv"]
4. **Mixed scenarios**:
   - Some samples share a file, others don't → repeat as needed
   - Example: ["batch1.csv", "batch1.csv", "sample3_only.csv"]
5. **File name extraction**:
   - Explicit names: "saved as results.csv" → "results.csv"
   - Patterns: "FASTQ files for each sample" → ["*.fastq", "*.fastq", "*.fastq"]
   - Images: "Figure 1 (plot.png)" → "plot.png"
   - Formats: "exported to CSV" → "results.csv" or "*.csv"
6. **No data files**:
   - If no files mentioned → use empty strings: ["", "", ""]
   - Or omit dataFiles field entirely (backward compatible)`,

      examples: `EXAMPLES:
**Good parameter extraction with values and units**:
- {"name": "Temperature", "value": "37", "unit": "°C", "description": "Incubation temperature"}
- {"name": "FastQC version", "value": "0.11.9", "unit": "", "description": "Quality control tool version"}
- {"name": "Minimum read length", "value": "50", "unit": "bp", "description": "Threshold for read trimming"}

Note: Parameters are stored as free text with units combined (e.g., "37 °C"), not as ontology terms.

**Good protocol linking**:
- Protocol 1: inputs: ["Raw sequencing data"], outputs: ["Quality report", "Trimmed reads"]
- Protocol 2: inputs: ["Trimmed reads"], outputs: ["Assembled contigs"]
- Protocol 3: inputs: ["Assembled contigs"], outputs: ["Annotated genomes"]

**Good sample extraction with characteristics**:
Sample with location and collection date:
- {"name": "Sample_1", "organism": "E. coli", "characteristics": [
    {"category": "strain", "value": "K-12", "unit": "", "termSource": "NCBI", "termAccession": ""},
    {"category": "Location", "value": "Lab A", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C25341"},
    {"category": "Collection Date", "value": "2024-01-15", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C81286"}
  ]}

Sample with treatment:
- {"name": "Sample_2", "organism": "Mus musculus", "characteristics": [
    {"category": "age", "value": "8", "unit": "weeks", "termSource": "UO", "termAccession": "UO:0000034"},
    {"category": "treatment", "value": "Drug X", "unit": "mg/kg", "termSource": "", "termAccession": ""}
  ]}

**Good data file linking**:
Example 1 - Shared measurement file (3 samples, 1 file):
- Protocol: "All samples measured together in measurements.xlsx"
- inputs: ["Plant_A", "Plant_B", "Plant_C"]
- outputs: ["Measurement_A", "Measurement_B", "Measurement_C"]
- dataFiles: ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]

Example 2 - Individual sequencing files (2 samples, 2 files):
- Protocol: "Each sample sequenced separately: sample1.fastq, sample2.fastq"
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Reads_1", "Reads_2"]
- dataFiles: ["sample1.fastq", "sample2.fastq"]

Example 3 - Mixed scenario (some shared, some individual):
- Protocol: "Samples 1-2 analyzed together in batch1.csv, sample 3 processed separately as sample3.csv"
- inputs: ["S1", "S2", "S3"]
- outputs: ["Result_1", "Result_2", "Result_3"]
- dataFiles: ["batch1.csv", "batch1.csv", "sample3.csv"]

Example 4 - Wildcard pattern for multiple files:
- Protocol: "FASTQ files generated for each sample"
- inputs: ["Sample_A", "Sample_B"]
- outputs: ["Sequencing_A", "Sequencing_B"]
- dataFiles: ["*.fastq", "*.fastq"]

Example 5 - No data files mentioned:
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Processed_1", "Processed_2"]
- dataFiles: ["", ""]

Return ONLY valid JSON, no additional text.`
    };

    // Current default prompt - kept byte-for-byte in sync with the "default
    // prompt" branch of callTogetherAI() in llm-service20260504.js (the
    // template every non-customized user already gets for free). Tuned
    // around DeepSeek V4 Flash's observed behavior (forbids wildcards/URLs
    // as dataFiles values, includes NCBITaxon-style ontology examples, and
    // Example 6 below fixes a real repetition-loop failure mode where the
    // model would deliberate endlessly over "N concrete files, M sample
    // rows" mismatches instead of picking a deterministic assignment).
    // DEFAULT_PROMPT_V2: the DeepSeek-tuned prompt as it existed before the
    // rule-6 cardinality fix (one-to-many/many-to-one transformations) was
    // added to PROTOCOL LINKING below. Preserved verbatim (not derived at
    // runtime) so it stays recognizable in KNOWN_DEFAULT_PROMPTS/Version
    // History even after DEFAULT_PROMPT itself moves on again.
    const DEFAULT_PROMPT_V2 = {
      systemRole: `You are a scientific data extraction assistant. Analyze this experimental protocol and extract structured information.`,

      jsonSchema: `Extract and return ONLY a JSON object (no markdown, no explanation) with this structure:
{
  "samples": [
    {
      "name": "Sample identifier or name (e.g., Sample_1, Blood_Sample_A, Patient_001)",
      "organism": "Scientific organism name (e.g., Homo sapiens, Escherichia coli, Arabidopsis thaliana)",
      "characteristics": [
        {
          "category": "Characteristic category (e.g., age, strain, tissue type, genotype, treatment, location, collection date)",
          "value": "Characteristic value (actual value, not a description)",
          "unit": "Unit if applicable (e.g., years, °C, mg/L) or empty string",
          "termSource": "Ontology source (e.g., NCBITaxon for organisms/strains, NCIT, OBI, EFO) or empty string if unknown",
          "termAccession": "Ontology term ID (e.g., NCBITaxon:562 for E. coli, NCBITaxon:9606 for human) or empty string if unknown"
        }
      ]
    }
  ],
  "protocols": [
    {
      "name": "Protocol step name (e.g., Sample Preparation, Measurement, Analysis)",
      "description": "Brief description of this protocol step",
      "inputs": ["array of input sample/material names - ONE VALUE PER ROW. For 3 samples, use 3 entries: ['Sample_1', 'Sample_2', 'Sample_3']"],
      "parameters": [
        {
          "name": "parameter name (e.g., temperature, incubation time, buffer concentration)",
          "value": "actual value if specified in protocol (e.g., '37', '60', '100'), empty string if not specified",
          "unit": "measurement unit (e.g., °C, min, mM, µL) or empty string",
          "description": "what this parameter represents"
        }
      ],
      "outputs": ["array of output sample/material names - ONE VALUE PER ROW. Length MUST match inputs. For 3 input samples, use 3 output entries: ['Output_1', 'Output_2', 'Output_3']"],
      "dataFiles": ["array of CONCRETE data file names only - ONE VALUE PER ROW. MUST match length of inputs/outputs. Can repeat filenames if multiple samples share the same file. Use empty string when only a general description/pattern is given (not a real filename) or when there are no data files. Never use wildcards ('*.fastq') or external storage paths ('smb://...', 'https://...'). Examples: 'results.csv', 'plot.png', ''"]
    }
  ]
}`,

      extractionRules: `CRITICAL - PARAMETER EXTRACTION RULES:
1. **Extract ALL parameters mentioned in the protocol**, including:
   - Software/tool names and versions (e.g., "FastQC version", "SPAdes assembler version")
   - Command-line arguments and flags (e.g., "SLIDINGWINDOW parameter", "k-mer size")
   - File paths and directories (e.g., "output directory", "reference database path")
   - Thresholds and cutoffs (e.g., "quality score threshold", "coverage cutoff")
   - Settings and configurations (e.g., "thread count", "memory allocation")
   - Physical measurements (e.g., "temperature", "incubation time", "volume")
   - Chemical concentrations (e.g., "NaCl concentration", "DNA concentration")
   - Equipment settings (e.g., "centrifuge speed", "voltage")

2. **For bioinformatics/computational protocols**, extract:
   - Software tool names (e.g., "Trimmomatic", "FastQC", "SPAdes")
   - Version numbers (even if not specified, include as parameter)
   - Algorithm parameters (e.g., "minimum read length", "quality threshold")
   - Reference databases (e.g., "NCBI RefSeq", "UniProt database")
   - File format specifications (e.g., "FASTQ format", "GFF3 format")

3. **If a parameter value is mentioned**, include it in the description field
4. **If a parameter is implied but not detailed**, still include it with empty unit
5. **Even if parameters array would be empty**, try to infer at least 2-3 key parameters from context

IMPORTANT - SAMPLE EXTRACTION:
1. **Extract sample information** from protocol:
   - Sample names/identifiers mentioned in the protocol
   - Organism or source material (human, bacteria, plant, cell line, etc.)
   - Sample characteristics (age, tissue type, genotype, treatment, condition, etc.)
   - If no specific samples mentioned, create generic samples (e.g., "Sample_1", "Sample_2")

IMPORTANT - PROTOCOL LINKING:
1. **Link protocols sequentially** - CRITICAL:
   - The OUTPUT of one protocol MUST EXACTLY MATCH the INPUT of the next protocol
   - Example: Protocol 1 outputs "Trimmed reads" → Protocol 2 inputs "Trimmed reads" (exact match!)
   - DO NOT use generic terms like "data" or "result" - be specific
2. **Protocol naming**:
   - Use clear names (e.g., "Quality Control", "Trimming", "Assembly", "Annotation")
   - If multiple steps, create separate protocol objects
3. **First protocol inputs**:
   - Should reference sample names from the samples array
   - Or use specific material names (e.g., "Raw sequencing data from Sample_1")
4. **Tools/software are parameters**, NOT outputs
5. **Protocol REF (Reference)**:
   - Each protocol should reference the source protocol file
   - The "description" field can include: "See detailed protocol in: [protocol file path]"
   - This helps link the extracted data back to the original documentation

IMPORTANT - DATA FILE LINKING:
1. **Array length rule** - CRITICAL:
   - dataFiles array MUST have SAME LENGTH as inputs/outputs arrays
   - If 3 inputs → 3 dataFiles entries (one per row/sample)
   - If 2 outputs → 2 dataFiles entries
2. **Duplication for shared files**:
   - Multiple samples in ONE file → REPEAT the filename
   - Example: 3 samples in "measurements.xlsx" → ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]
3. **Individual files per sample**:
   - Each sample has its own file → list each filename
   - Example: ["sample1.csv", "sample2.csv", "sample3.csv"]
4. **Mixed scenarios**:
   - Some samples share a file, others don't → repeat as needed
   - Example: ["batch1.csv", "batch1.csv", "sample3_only.csv"]
5. **File name extraction - ONLY use a value when a concrete, specific filename is stated**:
   - Explicit names: "saved as results.csv" → "results.csv"
   - Images: "Figure 1 (plot.png)" → "plot.png"
   - Do NOT invent a name or pattern when only a general description is given
     (e.g. "FASTQ files generated for each sample", "exported to CSV") - use
     an empty string for that entry instead. These files are never actually
     attached to the ARC as literal "*.fastq" or "*.csv", so writing a
     wildcard/pattern here creates a reference to a file that doesn't exist.
6. **Never use a value that isn't a real, standalone filename**:
   - No wildcards or patterns: "*.fastq", "*.csv", "sample_*.txt" are NOT
     valid dataFiles values - use "" instead
   - No URLs or network paths describing where data is stored externally:
     "smb://server/path/...", "https://...", "ftp://..." are NOT valid
     dataFiles values (they describe an external storage location, not a
     file committed to this ARC) - use "" instead
7. **No data files**:
   - If no files mentioned → use empty strings: ["", "", ""]
   - Or omit dataFiles field entirely (backward compatible)`,

      examples: `EXAMPLES:
**Good parameter extraction with values and units**:
- {"name": "Temperature", "value": "37", "unit": "°C", "description": "Incubation temperature"}
- {"name": "FastQC version", "value": "0.11.9", "unit": "", "description": "Quality control tool version"}
- {"name": "Minimum read length", "value": "50", "unit": "bp", "description": "Threshold for read trimming"}

Note: Parameters are stored as free text with units combined (e.g., "37 °C"), not as ontology terms.

**Good protocol linking**:
- Protocol 1: inputs: ["Raw sequencing data"], outputs: ["Quality report", "Trimmed reads"]
- Protocol 2: inputs: ["Trimmed reads"], outputs: ["Assembled contigs"]
- Protocol 3: inputs: ["Assembled contigs"], outputs: ["Annotated genomes"]

**Good sample extraction with characteristics**:
Sample with location and collection date:
- {"name": "Sample_1", "organism": "Escherichia coli", "characteristics": [
    {"category": "strain", "value": "K-12", "unit": "", "termSource": "NCBITaxon", "termAccession": "NCBITaxon:83333"},
    {"category": "Location", "value": "Lab A", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C25341"},
    {"category": "Collection Date", "value": "2024-01-15", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C81286"}
  ]}

Sample with treatment:
- {"name": "Sample_2", "organism": "Mus musculus", "characteristics": [
    {"category": "age", "value": "8", "unit": "weeks", "termSource": "UO", "termAccession": "UO:0000034"},
    {"category": "treatment", "value": "Drug X", "unit": "mg/kg", "termSource": "", "termAccession": ""}
  ]}

**Good data file linking**:
Example 1 - Shared measurement file (3 samples, 1 file):
- Protocol: "All samples measured together in measurements.xlsx"
- inputs: ["Plant_A", "Plant_B", "Plant_C"]
- outputs: ["Measurement_A", "Measurement_B", "Measurement_C"]
- dataFiles: ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]

Example 2 - Individual sequencing files (2 samples, 2 files):
- Protocol: "Each sample sequenced separately: sample1.fastq, sample2.fastq"
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Reads_1", "Reads_2"]
- dataFiles: ["sample1.fastq", "sample2.fastq"]

Example 3 - Mixed scenario (some shared, some individual):
- Protocol: "Samples 1-2 analyzed together in batch1.csv, sample 3 processed separately as sample3.csv"
- inputs: ["S1", "S2", "S3"]
- outputs: ["Result_1", "Result_2", "Result_3"]
- dataFiles: ["batch1.csv", "batch1.csv", "sample3.csv"]

Example 4 - Only a general description, no concrete filename (leave empty):
- Protocol: "FASTQ files generated for each sample" / "Data stored on smb://server/path"
- inputs: ["Sample_A", "Sample_B"]
- outputs: ["Sequencing_A", "Sequencing_B"]
- dataFiles: ["", ""]  (no wildcard pattern, no external storage path - neither is a real filename)

Example 5 - No data files mentioned:
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Processed_1", "Processed_2"]
- dataFiles: ["", ""]

Example 6 - Number of concrete attached files does NOT equal the number of rows
(e.g. 2 screenshots attached to a protocol with 5 samples, and it's not stated
which sample each belongs to) - do not deliberate over this, just assign
files to rows in the order given and pad the rest with empty strings:
- Protocol: "Attached: plate_layout.png, results_summary.png" (5 samples, no per-sample attribution stated)
- inputs: ["Sample_1", "Sample_2", "Sample_3", "Sample_4", "Sample_5"]
- outputs: ["Output_1", "Output_2", "Output_3", "Output_4", "Output_5"]
- dataFiles: ["plate_layout.png", "results_summary.png", "", "", ""]

Return ONLY valid JSON, no additional text.`
    };

    // DEFAULT_PROMPT_V3: the prompt this editor offered until October 2026 (DeepSeek-tuned, cardinality rule 6).
    // It had drifted from the embedded prompt of llm-service20260504.js (no per-row parameter values, older
    // examples), so the Prompt Editor showed - and Save/Reset wrote - a prompt older than prompt version 6.
    // Kept verbatim so KNOWN_DEFAULT_PROMPTS can still recognise it as an unedited default and upgrade it.
    const DEFAULT_PROMPT_V3 = {
      systemRole: `You are a scientific data extraction assistant. Analyze this experimental protocol and extract structured information.`,

      jsonSchema: `Extract and return ONLY a JSON object (no markdown, no explanation) with this structure:
{
  "samples": [
    {
      "name": "Sample identifier or name (e.g., Sample_1, Blood_Sample_A, Patient_001)",
      "organism": "Scientific organism name (e.g., Homo sapiens, Escherichia coli, Arabidopsis thaliana)",
      "characteristics": [
        {
          "category": "Characteristic category (e.g., age, strain, tissue type, genotype, treatment, location, collection date)",
          "value": "Characteristic value (actual value, not a description)",
          "unit": "Unit if applicable (e.g., years, °C, mg/L) or empty string",
          "termSource": "Ontology source (e.g., NCBITaxon for organisms/strains, NCIT, OBI, EFO) or empty string if unknown",
          "termAccession": "Ontology term ID (e.g., NCBITaxon:562 for E. coli, NCBITaxon:9606 for human) or empty string if unknown"
        }
      ]
    }
  ],
  "protocols": [
    {
      "name": "Protocol step name (e.g., Sample Preparation, Measurement, Analysis)",
      "description": "Brief description of this protocol step",
      "inputs": ["array of input sample/material names - ONE VALUE PER ROW. For 3 samples, use 3 entries: ['Sample_1', 'Sample_2', 'Sample_3']"],
      "parameters": [
        {
          "name": "parameter name (e.g., temperature, incubation time, buffer concentration)",
          "value": "actual value if specified in protocol (e.g., '37', '60', '100'), empty string if not specified",
          "unit": "measurement unit (e.g., °C, min, mM, µL) or empty string",
          "description": "what this parameter represents"
        }
      ],
      "outputs": ["array of output sample/material names - ONE VALUE PER ROW. Length MUST match inputs. For 3 input samples, use 3 output entries: ['Output_1', 'Output_2', 'Output_3']"],
      "dataFiles": ["array of CONCRETE data file names only - ONE VALUE PER ROW. MUST match length of inputs/outputs. Can repeat filenames if multiple samples share the same file. Use empty string when only a general description/pattern is given (not a real filename) or when there are no data files. Never use wildcards ('*.fastq') or external storage paths ('smb://...', 'https://...'). Examples: 'results.csv', 'plot.png', ''"]
    }
  ]
}`,

      extractionRules: `CRITICAL - PARAMETER EXTRACTION RULES:
1. **Extract ALL parameters mentioned in the protocol**, including:
   - Software/tool names and versions (e.g., "FastQC version", "SPAdes assembler version")
   - Command-line arguments and flags (e.g., "SLIDINGWINDOW parameter", "k-mer size")
   - File paths and directories (e.g., "output directory", "reference database path")
   - Thresholds and cutoffs (e.g., "quality score threshold", "coverage cutoff")
   - Settings and configurations (e.g., "thread count", "memory allocation")
   - Physical measurements (e.g., "temperature", "incubation time", "volume")
   - Chemical concentrations (e.g., "NaCl concentration", "DNA concentration")
   - Equipment settings (e.g., "centrifuge speed", "voltage")

2. **For bioinformatics/computational protocols**, extract:
   - Software tool names (e.g., "Trimmomatic", "FastQC", "SPAdes")
   - Version numbers (even if not specified, include as parameter)
   - Algorithm parameters (e.g., "minimum read length", "quality threshold")
   - Reference databases (e.g., "NCBI RefSeq", "UniProt database")
   - File format specifications (e.g., "FASTQ format", "GFF3 format")

3. **If a parameter value is mentioned**, include it in the description field
4. **If a parameter is implied but not detailed**, still include it with empty unit
5. **Even if parameters array would be empty**, try to infer at least 2-3 key parameters from context

IMPORTANT - SAMPLE EXTRACTION:
1. **Extract sample information** from protocol:
   - Sample names/identifiers mentioned in the protocol
   - Organism or source material (human, bacteria, plant, cell line, etc.)
   - Sample characteristics (age, tissue type, genotype, treatment, condition, etc.)
   - If no specific samples mentioned, create generic samples (e.g., "Sample_1", "Sample_2")

IMPORTANT - PROTOCOL LINKING:
1. **Link protocols sequentially** - CRITICAL:
   - The OUTPUT of one protocol MUST EXACTLY MATCH the INPUT of the next protocol
   - Example: Protocol 1 outputs "Trimmed reads" → Protocol 2 inputs "Trimmed reads" (exact match!)
   - DO NOT use generic terms like "data" or "result" - be specific
2. **Protocol naming**:
   - Use clear names (e.g., "Quality Control", "Trimming", "Assembly", "Annotation")
   - If multiple steps, create separate protocol objects
3. **First protocol inputs**:
   - Should reference sample names from the samples array
   - Or use specific material names (e.g., "Raw sequencing data from Sample_1")
4. **Tools/software are parameters**, NOT outputs
5. **Protocol REF (Reference)**:
   - Each protocol should reference the source protocol file
   - The "description" field can include: "See detailed protocol in: [protocol file path]"
   - This helps link the extracted data back to the original documentation
6. **One-to-many or many-to-one transformations (e.g. barcoding, splitting into
   replicates, pooling)** - CRITICAL, resolve immediately, do not deliberate:
   - inputs/outputs arrays MUST still be the same length as each other (this
     rule is never relaxed) - achieve this by REPEATING an entry, never by
     omitting one side or inventing a combined placeholder name.
   - One input producing N outputs (e.g. 6 DNA samples each barcoded into 2
     libraries = 12 libraries): repeat each input entry once per output it
     produces, so both arrays end up the same longer length.
     Example: inputs: ["Sample_1","Sample_1","Sample_2","Sample_2"],
     outputs: ["Library_1a","Library_1b","Library_2a","Library_2b"]
   - N inputs producing one output (e.g. pooling 3 samples into 1 pooled
     library): repeat the single output entry once per input.
     Example: inputs: ["Sample_1","Sample_2","Sample_3"],
     outputs: ["Pooled_library","Pooled_library","Pooled_library"]

IMPORTANT - DATA FILE LINKING:
1. **Array length rule** - CRITICAL:
   - dataFiles array MUST have SAME LENGTH as inputs/outputs arrays
   - If 3 inputs → 3 dataFiles entries (one per row/sample)
   - If 2 outputs → 2 dataFiles entries
2. **Duplication for shared files**:
   - Multiple samples in ONE file → REPEAT the filename
   - Example: 3 samples in "measurements.xlsx" → ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]
3. **Individual files per sample**:
   - Each sample has its own file → list each filename
   - Example: ["sample1.csv", "sample2.csv", "sample3.csv"]
4. **Mixed scenarios**:
   - Some samples share a file, others don't → repeat as needed
   - Example: ["batch1.csv", "batch1.csv", "sample3_only.csv"]
5. **File name extraction - ONLY use a value when a concrete, specific filename is stated**:
   - Explicit names: "saved as results.csv" → "results.csv"
   - Images: "Figure 1 (plot.png)" → "plot.png"
   - Do NOT invent a name or pattern when only a general description is given
     (e.g. "FASTQ files generated for each sample", "exported to CSV") - use
     an empty string for that entry instead. These files are never actually
     attached to the ARC as literal "*.fastq" or "*.csv", so writing a
     wildcard/pattern here creates a reference to a file that doesn't exist.
6. **Never use a value that isn't a real, standalone filename**:
   - No wildcards or patterns: "*.fastq", "*.csv", "sample_*.txt" are NOT
     valid dataFiles values - use "" instead
   - No URLs or network paths describing where data is stored externally:
     "smb://server/path/...", "https://...", "ftp://..." are NOT valid
     dataFiles values (they describe an external storage location, not a
     file committed to this ARC) - use "" instead
7. **No data files**:
   - If no files mentioned → use empty strings: ["", "", ""]
   - Or omit dataFiles field entirely (backward compatible)`,

      examples: `EXAMPLES:
**Good parameter extraction with values and units**:
- {"name": "Temperature", "value": "37", "unit": "°C", "description": "Incubation temperature"}
- {"name": "FastQC version", "value": "0.11.9", "unit": "", "description": "Quality control tool version"}
- {"name": "Minimum read length", "value": "50", "unit": "bp", "description": "Threshold for read trimming"}

Note: Parameters are stored as free text with units combined (e.g., "37 °C"), not as ontology terms.

**Good protocol linking**:
- Protocol 1: inputs: ["Raw sequencing data"], outputs: ["Quality report", "Trimmed reads"]
- Protocol 2: inputs: ["Trimmed reads"], outputs: ["Assembled contigs"]
- Protocol 3: inputs: ["Assembled contigs"], outputs: ["Annotated genomes"]

**Good sample extraction with characteristics**:
Sample with location and collection date:
- {"name": "Sample_1", "organism": "Escherichia coli", "characteristics": [
    {"category": "strain", "value": "K-12", "unit": "", "termSource": "NCBITaxon", "termAccession": "NCBITaxon:83333"},
    {"category": "Location", "value": "Lab A", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C25341"},
    {"category": "Collection Date", "value": "2024-01-15", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C81286"}
  ]}

Sample with treatment:
- {"name": "Sample_2", "organism": "Mus musculus", "characteristics": [
    {"category": "age", "value": "8", "unit": "weeks", "termSource": "UO", "termAccession": "UO:0000034"},
    {"category": "treatment", "value": "Drug X", "unit": "mg/kg", "termSource": "", "termAccession": ""}
  ]}

**Good data file linking**:
Example 1 - Shared measurement file (3 samples, 1 file):
- Protocol: "All samples measured together in measurements.xlsx"
- inputs: ["Plant_A", "Plant_B", "Plant_C"]
- outputs: ["Measurement_A", "Measurement_B", "Measurement_C"]
- dataFiles: ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]

Example 2 - Individual sequencing files (2 samples, 2 files):
- Protocol: "Each sample sequenced separately: sample1.fastq, sample2.fastq"
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Reads_1", "Reads_2"]
- dataFiles: ["sample1.fastq", "sample2.fastq"]

Example 3 - Mixed scenario (some shared, some individual):
- Protocol: "Samples 1-2 analyzed together in batch1.csv, sample 3 processed separately as sample3.csv"
- inputs: ["S1", "S2", "S3"]
- outputs: ["Result_1", "Result_2", "Result_3"]
- dataFiles: ["batch1.csv", "batch1.csv", "sample3.csv"]

Example 4 - Only a general description, no concrete filename (leave empty):
- Protocol: "FASTQ files generated for each sample" / "Data stored on smb://server/path"
- inputs: ["Sample_A", "Sample_B"]
- outputs: ["Sequencing_A", "Sequencing_B"]
- dataFiles: ["", ""]  (no wildcard pattern, no external storage path - neither is a real filename)

Example 5 - No data files mentioned:
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Processed_1", "Processed_2"]
- dataFiles: ["", ""]

Example 6 - Number of concrete attached files does NOT equal the number of rows
(e.g. 2 screenshots attached to a protocol with 5 samples, and it's not stated
which sample each belongs to) - do not deliberate over this, just assign
files to rows in the order given and pad the rest with empty strings:
- Protocol: "Attached: plate_layout.png, results_summary.png" (5 samples, no per-sample attribution stated)
- inputs: ["Sample_1", "Sample_2", "Sample_3", "Sample_4", "Sample_5"]
- outputs: ["Output_1", "Output_2", "Output_3", "Output_4", "Output_5"]
- dataFiles: ["plate_layout.png", "results_summary.png", "", "", ""]

Return ONLY valid JSON, no additional text.`
    };

    // DEFAULT_PROMPT_V4: prompt version 6 (prior default before v7 ontology-verification & unitized-cell cleanup).
    // Kept verbatim so KNOWN_DEFAULT_PROMPTS upgrades unedited v4 users automatically.
    const DEFAULT_PROMPT_V4 = {
      systemRole: `You are a scientific data extraction assistant. Analyze this experimental protocol and extract structured information.`,

      jsonSchema: `Extract and return ONLY a JSON object (no markdown, no explanation) with this structure:
{
  "samples": [
    {
      "name": "Sample identifier or name (e.g., Sample_1, Blood_Sample_A, Patient_001)",
      "organism": "Scientific organism name (e.g., Homo sapiens, Escherichia coli, Arabidopsis thaliana)",
      "characteristics": [
        {
          "category": "Characteristic category (e.g., age, strain, tissue type, genotype, treatment, location, collection date)",
          "value": "Characteristic value (actual value, not a description)",
          "unit": "Unit if applicable (e.g., years, °C, mg/L) or empty string",
          "termSource": "Ontology source (e.g., NCBITaxon for organisms/strains, NCIT, OBI, EFO) or empty string if unknown",
          "termAccession": "Ontology term ID (e.g., NCBITaxon:562 for E. coli, NCBITaxon:9606 for human) or empty string if unknown"
        }
      ]
    }
  ],
  "protocols": [
    {
      "name": "Protocol step name (e.g., Sample Preparation, Measurement, Analysis)",
      "description": "Brief description of this protocol step",
      "inputs": ["array of input sample/material names - ONE VALUE PER ROW. For 3 samples, use 3 entries: ['Sample_1', 'Sample_2', 'Sample_3']"],
      "parameters": [
        {
          "name": "parameter name (e.g., temperature, incubation time, buffer concentration)",
          "value": "actual value if specified in protocol (e.g., '37', '60', '100'), empty string if not specified. If the value DIFFERS BETWEEN ROWS (e.g. an OD measured per sample), an array with ONE VALUE PER ROW, same length as inputs: ['0.27', '0.36', '0.33']",
          "unit": "measurement unit (e.g., °C, min, mM, µL) or empty string",
          "description": "what this parameter represents"
        }
      ],
      "outputs": ["array of output sample/material names - ONE VALUE PER ROW. Length MUST match inputs. For 3 input samples, use 3 output entries: ['Output_1', 'Output_2', 'Output_3']"],
      "dataFiles": ["array of CONCRETE data file names only - ONE VALUE PER ROW. MUST match length of inputs/outputs. Can repeat filenames if multiple samples share the same file. Use empty string when only a general description/pattern is given (not a real filename) or when there are no data files. Never use wildcards ('*.fastq') or external storage paths ('smb://...', 'https://...'). Examples: 'results.csv', 'plot.png', ''"]
    }
  ]
}`,

      extractionRules: `CRITICAL - PARAMETER EXTRACTION RULES:
1. **Extract ALL parameters mentioned in the protocol**, including:
   - Software/tool names and versions (e.g., "FastQC version", "SPAdes assembler version")
   - Command-line arguments and flags (e.g., "SLIDINGWINDOW parameter", "k-mer size")
   - File paths and directories (e.g., "output directory", "reference database path")
   - Thresholds and cutoffs (e.g., "quality score threshold", "coverage cutoff")
   - Settings and configurations (e.g., "thread count", "memory allocation")
   - Physical measurements (e.g., "temperature", "incubation time", "volume")
   - Chemical concentrations (e.g., "NaCl concentration", "DNA concentration")
   - Equipment settings (e.g., "centrifuge speed", "voltage")

2. **For bioinformatics/computational protocols**, extract:
   - Software tool names (e.g., "Trimmomatic", "FastQC", "SPAdes")
   - Version numbers (even if not specified, include as parameter)
   - Algorithm parameters (e.g., "minimum read length", "quality threshold")
   - Reference databases (e.g., "NCBI RefSeq", "UniProt database")
   - File format specifications (e.g., "FASTQ format", "GFF3 format")

3. **If a parameter value is mentioned**, include it in the description field
4. **If a parameter is implied but not detailed**, still include it with empty unit
5. **Even if parameters array would be empty**, try to find at least 2-3 key parameters stated in the protocol (never invent a value)
6. **Per-row values** - CRITICAL when a value differs between the rows of one protocol:
   - Use an ARRAY for "value" with exactly one entry per row, in the same order as inputs/outputs
     (e.g. the OD, concentration, volume, time or date recorded for each sample, run or library)
   - Keep a single string when the value is the same for every row
   - Put measured values here, on the step where they were measured - NOT in sample characteristics
   - Example (3 cultures washed): inputs ["WT", "Mutant", "Biosensor"],
     {"name": "OD after washing", "value": ["0.27", "0.36", "0.33"], "unit": ""}
   - A table with N rows carries every per-row value the entry recorded as an N-entry array (each
     OD, volume, time) - do not drop readings because there are many rows.

IMPORTANT - SAMPLE EXTRACTION:
1. **Extract sample information** from protocol:
   - Sample names/identifiers mentioned in the protocol
   - Organism or source material (human, bacteria, plant, cell line, etc.)
   - Sample characteristics (age, tissue type, genotype, treatment, condition, etc.)
   - If no specific samples mentioned, create generic samples (e.g., "Sample_1", "Sample_2")
2. **Record the experiment as it was performed, not only the method** - CRITICAL:
   - FIRST enumerate every run (each date/heading where the procedure was performed) x every culture
     in it: one samples entry per run x culture - NEVER one per strain (8 runs x 3 cultures = 24 samples, not 3).
   - All runs using the SAME procedure share ONE protocol per step (its rows = every run's cultures) -
     do not create one protocol per run; only an actually changed procedure is a separate protocol.
   - If the entry records the same procedure performed several times (runs, dates, batches, replicates),
     every physical sample of every run is its own sample with a unique name (e.g. add the run date or
     run ID: "2024-03-05_Sample_A", "Run2_Sample_A"), and each protocol has one row per sample per run.
   - The name prefix is the run's OWN date or label as written next to that run in the entry
     (its inoculation/start date) - NEVER the entry's creation date or title date.
   - Different versions of a procedure (e.g. a pilot run and a later modified protocol) are separate protocols.
   - Preparations described in the entry (media, reagents, dilution series) and side procedures (e.g. sending
     samples for sequencing) are protocols of their own, with the materials used as inputs.
3. **Never summarise values that differ**: do not write ranges ("20-25", "2-3 h") or "sometimes X" when the
   entry states the individual values - give each row its own value (parameter rule 6).
4. **Keep every recorded measurement** (e.g. each OD reading, volume, concentration, time, date) as written,
   on the row of the sample it was measured on. Never state a value the entry does not contain; use "" instead.
5. **Use the entry's own labels** for materials and parameters (do not rename or re-classify them).

IMPORTANT - PROTOCOL LINKING:
1. **Link protocols sequentially** - CRITICAL:
   - The OUTPUT of one protocol MUST EXACTLY MATCH the INPUT of the next protocol
   - Example: Protocol 1 outputs "Trimmed reads" → Protocol 2 inputs "Trimmed reads" (exact match!)
   - DO NOT use generic terms like "data" or "result" - be specific
   - A step's output name must DIFFER from its input name: append the step to the sample name
     (input "2024-03-05_Sample_A" -> output "2024-03-05_Sample_A_washed"), so the material
     keeps its identity but moves forward. Never copy the inputs array into outputs unchanged.
2. **Protocol naming**:
   - Use clear names (e.g., "Quality Control", "Trimming", "Assembly", "Annotation")
   - If multiple steps, create separate protocol objects
3. **First protocol inputs**:
   - Should reference sample names from the samples array
   - Or use specific material names (e.g., "Raw sequencing data from Sample_1")
4. **Tools/software are parameters**, NOT outputs
5. **Protocol REF (Reference)**:
   - Each protocol should reference the source protocol file
   - The "description" field can include: "See detailed protocol in: [protocol file path]"
   - This helps link the extracted data back to the original documentation
6. **One-to-many or many-to-one transformations (e.g. barcoding, splitting into
   replicates, pooling)** - CRITICAL, resolve immediately, do not deliberate:
   - inputs/outputs arrays MUST still be the same length as each other (this
     rule is never relaxed) - achieve this by REPEATING an entry, never by
     omitting one side or inventing a combined placeholder name.
   - One input producing N outputs (e.g. 6 DNA samples each barcoded into 2
     libraries = 12 libraries): repeat each input entry once per output it
     produces, so both arrays end up the same longer length.
     Example: inputs: ["Sample_1","Sample_1","Sample_2","Sample_2"],
     outputs: ["Library_1a","Library_1b","Library_2a","Library_2b"]
   - N inputs producing one output (e.g. pooling 3 samples into 1 pooled
     library): repeat the single output entry once per input.
     Example: inputs: ["Sample_1","Sample_2","Sample_3"],
     outputs: ["Pooled_library","Pooled_library","Pooled_library"]
7. **Gradients expand the rows** - CRITICAL: one row per sample x condition when every sample gets
   several conditions (e.g. each dilution of a treatment), repeating inputs; the condition is a
   per-row parameter. 2 cultures x 4 CCCP concentrations = 8 rows:
   inputs ["C1","C1","C1","C1","C2","C2","C2","C2"], outputs ["C1_100uM",...,"C2_0uM"],
   {"name": "CCCP concentration", "value": ["100","10","1","0","100","10","1","0"], "unit": "µM"}
8. **Order**: steps that prepare or verify the starting materials come FIRST - reagent/media
   preparation, and sequencing submission of the source strains/plasmids (that always comes first,
   before the culture/processing chain); then the experimental chain in execution order.

IMPORTANT - DATA FILE LINKING:
1. **Array length rule** - CRITICAL:
   - dataFiles array MUST have SAME LENGTH as inputs/outputs arrays
   - If 3 inputs → 3 dataFiles entries (one per row/sample)
   - If 2 outputs → 2 dataFiles entries
2. **Duplication for shared files**:
   - Multiple samples in ONE file → REPEAT the filename
   - Example: 3 samples in "measurements.xlsx" → ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]
3. **Individual files per sample**:
   - Each sample has its own file → list each filename
   - Example: ["sample1.csv", "sample2.csv", "sample3.csv"]
4. **Mixed scenarios**:
   - Some samples share a file, others don't → repeat as needed
   - Example: ["batch1.csv", "batch1.csv", "sample3_only.csv"]
5. **File name extraction - ONLY use a value when a concrete, specific filename is stated**:
   - Explicit names: "saved as results.csv" → "results.csv"
   - Images: "Figure 1 (plot.png)" → "plot.png"
   - Do NOT invent a name or pattern when only a general description is given
     (e.g. "FASTQ files generated for each sample", "exported to CSV") - use
     an empty string for that entry instead. These files are never actually
     attached to the ARC as literal "*.fastq" or "*.csv", so writing a
     wildcard/pattern here creates a reference to a file that doesn't exist.
6. **Never use a value that isn't a real, standalone filename**:
   - No wildcards or patterns: "*.fastq", "*.csv", "sample_*.txt" are NOT
     valid dataFiles values - use "" instead
   - No URLs or network paths describing where data is stored externally:
     "smb://server/path/...", "https://...", "ftp://..." are NOT valid
     dataFiles values (they describe an external storage location, not a
     file committed to this ARC) - use "" instead
7. **No data files**:
   - If no files mentioned → use empty strings: ["", "", ""]
   - Or omit dataFiles field entirely (backward compatible)`,

      examples: `EXAMPLES:
**Good parameter extraction with values and units**:
- {"name": "Temperature", "value": "37", "unit": "°C", "description": "Incubation temperature"}
- {"name": "FastQC version", "value": "0.11.9", "unit": "", "description": "Quality control tool version"}
- {"name": "Minimum read length", "value": "50", "unit": "bp", "description": "Threshold for read trimming"}
- {"name": "DNA concentration", "value": ["12.1", "15.4", "9.8"], "unit": "ng/µl", "description": "Qubit reading per library (one per row)"}

Note: Parameters are stored as free text with units combined (e.g., "37 °C"), not as ontology terms.

**Good protocol linking**:
- Protocol 1: inputs: ["Raw sequencing data"], outputs: ["Quality report", "Trimmed reads"]
- Protocol 2: inputs: ["Trimmed reads"], outputs: ["Assembled contigs"]
- Protocol 3: inputs: ["Assembled contigs"], outputs: ["Annotated genomes"]

**Good sample extraction with characteristics**:
Sample with location and collection date:
- {"name": "Sample_1", "organism": "Escherichia coli", "characteristics": [
    {"category": "strain", "value": "K-12", "unit": "", "termSource": "NCBITaxon", "termAccession": "NCBITaxon:83333"},
    {"category": "Location", "value": "Lab A", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C25341"},
    {"category": "Collection Date", "value": "2024-01-15", "unit": "", "termSource": "NCIT", "termAccession": "NCIT:C81286"}
  ]}

Sample with treatment:
- {"name": "Sample_2", "organism": "Mus musculus", "characteristics": [
    {"category": "age", "value": "8", "unit": "weeks", "termSource": "UO", "termAccession": "UO:0000034"},
    {"category": "treatment", "value": "Drug X", "unit": "mg/kg", "termSource": "", "termAccession": ""}
  ]}

**Good data file linking**:
Example 1 - Shared measurement file (3 samples, 1 file):
- Protocol: "All samples measured together in measurements.xlsx"
- inputs: ["Plant_A", "Plant_B", "Plant_C"]
- outputs: ["Measurement_A", "Measurement_B", "Measurement_C"]
- dataFiles: ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]

Example 2 - Individual sequencing files (2 samples, 2 files):
- Protocol: "Each sample sequenced separately: sample1.fastq, sample2.fastq"
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Reads_1", "Reads_2"]
- dataFiles: ["sample1.fastq", "sample2.fastq"]

Example 3 - Mixed scenario (some shared, some individual):
- Protocol: "Samples 1-2 analyzed together in batch1.csv, sample 3 processed separately as sample3.csv"
- inputs: ["S1", "S2", "S3"]
- outputs: ["Result_1", "Result_2", "Result_3"]
- dataFiles: ["batch1.csv", "batch1.csv", "sample3.csv"]

Example 4 - Only a general description, no concrete filename (leave empty):
- Protocol: "FASTQ files generated for each sample" / "Data stored on smb://server/path"
- inputs: ["Sample_A", "Sample_B"]
- outputs: ["Sequencing_A", "Sequencing_B"]
- dataFiles: ["", ""]  (no wildcard pattern, no external storage path - neither is a real filename)

Example 5 - No data files mentioned:
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Processed_1", "Processed_2"]
- dataFiles: ["", ""]

Example 6 - Number of concrete attached files does NOT equal the number of rows
(e.g. 2 screenshots attached to a protocol with 5 samples, and it's not stated
which sample each belongs to) - do not deliberate over this, just assign
files to rows in the order given and pad the rest with empty strings:
- Protocol: "Attached: plate_layout.png, results_summary.png" (5 samples, no per-sample attribution stated)
- inputs: ["Sample_1", "Sample_2", "Sample_3", "Sample_4", "Sample_5"]
- outputs: ["Output_1", "Output_2", "Output_3", "Output_4", "Output_5"]
- dataFiles: ["plate_layout.png", "results_summary.png", "", "", ""]

Return ONLY valid JSON, no additional text.`
    };

    // DEFAULT_PROMPT_V5: prompt version 7 (prior default before v8 agent-parity schema, factors, assayMetadata & mixed-unit rules).
    // Kept verbatim so KNOWN_DEFAULT_PROMPTS upgrades unedited v5/v7 users automatically.
    const DEFAULT_PROMPT_V5 = {
      systemRole: `You are a scientific data extraction assistant. Analyze this experimental protocol and extract structured information.`,

      jsonSchema: `Extract and return ONLY a JSON object (no markdown, no explanation) with this structure:
{
  "samples": [
    {
      "name": "Sample identifier or name (e.g., Sample_1, Blood_Sample_A, Patient_001)",
      "organism": "Scientific organism name (e.g., Homo sapiens, Escherichia coli, Arabidopsis thaliana)",
      "characteristics": [
        {
          "category": "Characteristic category (e.g., age, strain, tissue type, genotype, treatment, location, collection date)",
          "value": "Characteristic value (actual value, not a description)",
          "unit": "Unit if applicable (e.g., years, °C, mg/L) or empty string",
          "termSource": "Ontology source (ONLY if verified by a lookup tool; otherwise empty string — never guess from memory or attach to dates/lab names)",
          "termAccession": "Ontology term ID (ONLY if verified by a lookup tool; otherwise empty string — never guess from memory or attach to dates/lab names)"
        }
      ]
    }
  ],
  "protocols": [
    {
      "name": "Protocol step name (e.g., Sample Preparation, Measurement, Analysis)",
      "description": "Brief description of this protocol step",
      "inputs": ["array of input sample/material names - ONE VALUE PER ROW. For 3 samples, use 3 entries: ['Sample_1', 'Sample_2', 'Sample_3']"],
      "parameters": [
        {
          "name": "parameter name (e.g., temperature, incubation time, buffer concentration)",
          "value": "actual value if specified in protocol (e.g., '37', '60', '100'), empty string if not specified. If the value DIFFERS BETWEEN ROWS (e.g. an OD measured per sample), an array with ONE VALUE PER ROW, same length as inputs: ['0.27', '0.36', '0.33']",
          "unit": "measurement unit (e.g., °C, min, mM, µL) or empty string",
          "description": "what this parameter represents"
        }
      ],
      "outputs": ["array of output sample/material names - ONE VALUE PER ROW. Length MUST match inputs. For 3 input samples, use 3 output entries: ['Output_1', 'Output_2', 'Output_3']"],
      "dataFiles": ["array of CONCRETE data file names only - ONE VALUE PER ROW. MUST match length of inputs/outputs. Can repeat filenames if multiple samples share the same file. Use empty string when only a general description/pattern is given (not a real filename) or when there are no data files. Never use wildcards ('*.fastq') or external storage paths ('smb://...', 'https://...'). Examples: 'results.csv', 'plot.png', ''"]
    }
  ]
}`,

      extractionRules: `CRITICAL - PARAMETER EXTRACTION RULES:
1. **Extract ALL parameters mentioned in the protocol**, including:
   - Software/tool names and versions (e.g., "FastQC version", "SPAdes assembler version")
   - Command-line arguments and flags (e.g., "SLIDINGWINDOW parameter", "k-mer size")
   - File paths and directories (e.g., "output directory", "reference database path")
   - Thresholds and cutoffs (e.g., "quality score threshold", "coverage cutoff")
   - Settings and configurations (e.g., "thread count", "memory allocation")
   - Physical measurements (e.g., "temperature", "incubation time", "volume")
   - Chemical concentrations (e.g., "NaCl concentration", "DNA concentration")
   - Equipment settings (e.g., "centrifuge speed", "voltage")

2. **For bioinformatics/computational protocols**, extract:
   - Software tool names (e.g., "Trimmomatic", "FastQC", "SPAdes")
   - Version numbers (even if not specified, include as parameter)
   - Algorithm parameters (e.g., "minimum read length", "quality threshold")
   - Reference databases (e.g., "NCBI RefSeq", "UniProt database")
   - File format specifications (e.g., "FASTQ format", "GFF3 format")

3. **If a parameter value is mentioned**, include it in the description field
4. **If a parameter is implied but not detailed**, still include it with empty unit
5. **Even if parameters array would be empty**, try to find at least 2-3 key parameters stated in the protocol (never invent a value)
6. **Per-row values** - CRITICAL when a value differs between the rows of one protocol:
   - Use an ARRAY for "value" with exactly one entry per row, in the same order as inputs/outputs
     (e.g. the OD, concentration, volume, time or date recorded for each sample, run or library)
   - Keep a single string when the value is the same for every row
   - Put measured values here, on the step where they were measured - NOT in sample characteristics
   - Example (3 cultures washed): inputs ["WT", "Mutant", "Biosensor"],
     {"name": "OD after washing", "value": ["0.27", "0.36", "0.33"], "unit": ""}
   - A table with N rows carries every per-row value the entry recorded as an N-entry array (each
     OD, volume, time) - do not drop readings because there are many rows.

IMPORTANT - SAMPLE EXTRACTION:
1. **Extract sample information** from protocol:
   - Sample names/identifiers mentioned in the protocol
   - Organism or source material (human, bacteria, plant, cell line, etc.)
   - Sample characteristics (age, tissue type, genotype, treatment, condition, etc.)
   - If no specific samples mentioned, create generic samples (e.g., "Sample_1", "Sample_2")
2. **Record the experiment as it was performed, not only the method** - CRITICAL:
   - FIRST enumerate every run (each date/heading where the procedure was performed) x every culture
     in it: one samples entry per run x culture - NEVER one per strain (8 runs x 3 cultures = 24 samples, not 3).
   - All runs using the SAME procedure share ONE protocol per step (its rows = every run's cultures) -
     do not create one protocol per run; only an actually changed procedure is a separate protocol.
   - If the entry records the same procedure performed several times (runs, dates, batches, replicates),
     every physical sample of every run is its own sample with a unique name (e.g. add the run date or
     run ID: "2024-03-05_Sample_A", "Run2_Sample_A"), and each protocol has one row per sample per run.
   - The name prefix is the run's OWN date or label as written next to that run in the entry
     (its inoculation/start date) - NEVER the entry's creation date or title date.
   - Different versions of a procedure (e.g. a pilot run and a later modified protocol) are separate protocols.
   - Preparations described in the entry (media, reagents, dilution series) and side procedures (e.g. sending
     samples for sequencing) are protocols of their own, with the materials used as inputs.
3. **Never summarise values that differ**: do not write ranges ("20-25", "2-3 h") or "sometimes X" when the
   entry states the individual values - give each row its own value (parameter rule 6).
4. **Keep every recorded measurement** (e.g. each OD reading, volume, concentration, time, date) as written,
   on the row of the sample it was measured on. Never state a value the entry does not contain; use "" instead.
5. **Use the entry's own labels** for materials and parameters (do not rename or re-classify them).

IMPORTANT - PROTOCOL LINKING:
1. **Link protocols sequentially** - CRITICAL:
   - The OUTPUT of one protocol MUST EXACTLY MATCH the INPUT of the next protocol
   - Example: Protocol 1 outputs "Trimmed reads" → Protocol 2 inputs "Trimmed reads" (exact match!)
   - DO NOT use generic terms like "data" or "result" - be specific
   - A step's output name must DIFFER from its input name: append the step to the sample name
     (input "2024-03-05_Sample_A" -> output "2024-03-05_Sample_A_washed"), so the material
     keeps its identity but moves forward. Never copy the inputs array into outputs unchanged.
2. **Protocol naming**:
   - Use clear names (e.g., "Quality Control", "Trimming", "Assembly", "Annotation")
   - If multiple steps, create separate protocol objects
3. **First protocol inputs**:
   - Should reference sample names from the samples array
   - Or use specific material names (e.g., "Raw sequencing data from Sample_1")
4. **Tools/software are parameters**, NOT outputs
5. **Protocol REF (Reference)**:
   - Each protocol should reference the source protocol file
   - The "description" field can include: "See detailed protocol in: [protocol file path]"
   - This helps link the extracted data back to the original documentation
6. **One-to-many or many-to-one transformations (e.g. barcoding, splitting into
   replicates, pooling)** - CRITICAL, resolve immediately, do not deliberate:
   - inputs/outputs arrays MUST still be the same length as each other (this
     rule is never relaxed) - achieve this by REPEATING an entry, never by
     omitting one side or inventing a combined placeholder name.
   - One input producing N outputs (e.g. 6 DNA samples each barcoded into 2
     libraries = 12 libraries): repeat each input entry once per output it
     produces, so both arrays end up the same longer length.
     Example: inputs: ["Sample_1","Sample_1","Sample_2","Sample_2"],
     outputs: ["Library_1a","Library_1b","Library_2a","Library_2b"]
   - N inputs producing one output (e.g. pooling 3 samples into 1 pooled
     library): repeat the single output entry once per input.
     Example: inputs: ["Sample_1","Sample_2","Sample_3"],
     outputs: ["Pooled_library","Pooled_library","Pooled_library"]
7. **Gradients expand the rows** - CRITICAL: one row per sample x condition when every sample gets
   several conditions (e.g. each dilution of a treatment), repeating inputs; the condition is a
   per-row parameter. 2 cultures x 4 CCCP concentrations = 8 rows:
   inputs ["C1","C1","C1","C1","C2","C2","C2","C2"], outputs ["C1_100uM",...,"C2_0uM"],
   {"name": "CCCP concentration", "value": ["100","10","1","0","100","10","1","0"], "unit": "µM"}
8. **Order**: steps that prepare or verify the starting materials come FIRST - reagent/media
   preparation, and sequencing submission of the source strains/plasmids (that always comes first,
   before the culture/processing chain); then the experimental chain in execution order.

IMPORTANT - DATA FILE LINKING:
1. **Array length rule** - CRITICAL:
   - dataFiles array MUST have SAME LENGTH as inputs/outputs arrays
   - If 3 inputs → 3 dataFiles entries (one per row/sample)
   - If 2 outputs → 2 dataFiles entries
2. **Duplication for shared files**:
   - Multiple samples in ONE file → REPEAT the filename
   - Example: 3 samples in "measurements.xlsx" → ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]
3. **Individual files per sample**:
   - Each sample has its own file → list each filename
   - Example: ["sample1.csv", "sample2.csv", "sample3.csv"]
4. **Mixed scenarios**:
   - Some samples share a file, others don't → repeat as needed
   - Example: ["batch1.csv", "batch1.csv", "sample3_only.csv"]
5. **File name extraction - ONLY use a value when a concrete, specific filename is stated**:
   - Explicit names: "saved as results.csv" → "results.csv"
   - Images: "Figure 1 (plot.png)" → "plot.png"
   - Do NOT invent a name or pattern when only a general description is given
     (e.g. "FASTQ files generated for each sample", "exported to CSV") - use
     an empty string for that entry instead. These files are never actually
     attached to the ARC as literal "*.fastq" or "*.csv", so writing a
     wildcard/pattern here creates a reference to a file that doesn't exist.
6. **Never use a value that isn't a real, standalone filename**:
   - No wildcards or patterns: "*.fastq", "*.csv", "sample_*.txt" are NOT
     valid dataFiles values - use "" instead
   - No URLs or network paths describing where data is stored externally:
     "smb://server/path/...", "https://...", "ftp://..." are NOT valid
     dataFiles values (they describe an external storage location, not a
     file committed to this ARC) - use "" instead
7. **No data files**:
   - If no files mentioned → use empty strings: ["", "", ""]
   - Or omit dataFiles field entirely (backward compatible)`,

      examples: `EXAMPLES:
**Good parameter extraction with values and units**:
- {"name": "Temperature", "value": "37", "unit": "°C", "description": "Incubation temperature"}
- {"name": "FastQC version", "value": "0.11.9", "unit": "", "description": "Quality control tool version"}
- {"name": "Minimum read length", "value": "50", "unit": "bp", "description": "Threshold for read trimming"}
- {"name": "DNA concentration", "value": ["12.1", "15.4", "9.8"], "unit": "ng/µl", "description": "Qubit reading per library (one per row)"}

Note: Keep numeric values in "value" and their unit separately in "unit" (e.g., "value": "37", "unit": "°C") so ISA-Tab generates proper Unitized cells.

**Good protocol linking**:
- Protocol 1: inputs: ["Raw sequencing data"], outputs: ["Quality report", "Trimmed reads"]
- Protocol 2: inputs: ["Trimmed reads"], outputs: ["Assembled contigs"]
- Protocol 3: inputs: ["Assembled contigs"], outputs: ["Annotated genomes"]

**Good sample extraction with characteristics**:
Sample with location and collection date (leave termSource/termAccession empty for dates, lab names, strain codes, or any unverified term — never attach category IDs to literal values):
- {"name": "Sample_1", "organism": "Escherichia coli", "characteristics": [
    {"category": "Organism", "value": "Escherichia coli", "unit": "", "termSource": "NCBITaxon", "termAccession": "NCBITaxon:562"},
    {"category": "strain", "value": "K-12", "unit": "", "termSource": "", "termAccession": ""},
    {"category": "Location", "value": "Lab A", "unit": "", "termSource": "", "termAccession": ""},
    {"category": "Collection Date", "value": "2024-01-15", "unit": "", "termSource": "", "termAccession": ""}
  ]}

Sample with treatment:
- {"name": "Sample_2", "organism": "Mus musculus", "characteristics": [
    {"category": "age", "value": "8", "unit": "weeks", "termSource": "", "termAccession": ""},
    {"category": "treatment", "value": "Drug X", "unit": "mg/kg", "termSource": "", "termAccession": ""}
  ]}

**Good data file linking**:
Example 1 - Shared measurement file (3 samples, 1 file):
- Protocol: "All samples measured together in measurements.xlsx"
- inputs: ["Plant_A", "Plant_B", "Plant_C"]
- outputs: ["Measurement_A", "Measurement_B", "Measurement_C"]
- dataFiles: ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]

Example 2 - Individual sequencing files (2 samples, 2 files):
- Protocol: "Each sample sequenced separately: sample1.fastq, sample2.fastq"
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Reads_1", "Reads_2"]
- dataFiles: ["sample1.fastq", "sample2.fastq"]

Example 3 - Mixed scenario (some shared, some individual):
- Protocol: "Samples 1-2 analyzed together in batch1.csv, sample 3 processed separately as sample3.csv"
- inputs: ["S1", "S2", "S3"]
- outputs: ["Result_1", "Result_2", "Result_3"]
- dataFiles: ["batch1.csv", "batch1.csv", "sample3.csv"]

Example 4 - Only a general description, no concrete filename (leave empty):
- Protocol: "FASTQ files generated for each sample" / "Data stored on smb://server/path"
- inputs: ["Sample_A", "Sample_B"]
- outputs: ["Sequencing_A", "Sequencing_B"]
- dataFiles: ["", ""]  (no wildcard pattern, no external storage path - neither is a real filename)

Example 5 - No data files mentioned:
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Processed_1", "Processed_2"]
- dataFiles: ["", ""]

Example 6 - Number of concrete attached files does NOT equal the number of rows
(e.g. 2 screenshots attached to a protocol with 5 samples, and it's not stated
which sample each belongs to) - do not deliberate over this, just assign
files to rows in the order given and pad the rest with empty strings:
- Protocol: "Attached: plate_layout.png, results_summary.png" (5 samples, no per-sample attribution stated)
- inputs: ["Sample_1", "Sample_2", "Sample_3", "Sample_4", "Sample_5"]
- outputs: ["Output_1", "Output_2", "Output_3", "Output_4", "Output_5"]
- dataFiles: ["plate_layout.png", "results_summary.png", "", "", ""]

Return ONLY valid JSON, no additional text.`
    };

    // DEFAULT_PROMPT: prompt version 8 = the embedded default of llm-service20260504.js, section by section
    // (generated from it; tests/unit/prompt-editor-default.test.js fails if the two ever drift apart again).
    const DEFAULT_PROMPT = {
      systemRole: `You are a scientific data extraction assistant. Analyze this experimental protocol and extract structured information.`,

      jsonSchema: `Extract and return ONLY a JSON object (no markdown, no explanation) with this structure:
{
  "samples": [
    {
      "name": "Sample identifier or name (e.g., Sample_1, Blood_Sample_A, Patient_001)",
      "organism": "Scientific organism name (e.g., Homo sapiens, Escherichia coli, Arabidopsis thaliana) or empty string if not explicitly stated in the protocol — NEVER invent or assume an organism",
      "characteristics": [
        {
          "category": "Characteristic category (e.g., age, strain, tissue type, genotype, treatment, location, collection date)",
          "value": "Characteristic value (actual value, not a description)",
          "unit": "Unit if applicable (e.g., years, °C, mg/L) or empty string for dimensionless/mixed values",
          "termSource": "Leave empty string — deterministic SwateDB/OLS4 grounding runs automatically afterward; never guess IDs from memory or attach to dates/lab names",
          "termAccession": "Leave empty string — deterministic SwateDB/OLS4 grounding runs automatically afterward; never guess IDs from memory or attach to dates/lab names"
        }
      ]
    }
  ],
  "protocols": [
    {
      "name": "Protocol step name (e.g., Sample Preparation, Measurement, Analysis)",
      "description": "Brief description of this protocol step",
      "inputs": ["array of input sample/material names - ONE VALUE PER ROW. For 3 samples, use 3 entries: ['Sample_1', 'Sample_2', 'Sample_3']"],
      "parameters": [
        {
          "name": "parameter name (e.g., temperature, incubation time, buffer concentration)",
          "value": "actual value if specified in protocol (e.g., '37', '60', '100'), empty string if not specified. If the value DIFFERS BETWEEN ROWS (e.g. an OD measured per sample), an array with ONE VALUE PER ROW, same length as inputs: ['0.27', '0.36', '0.33']. For mixed-unit columns across rows, put '<number> <unit>' in each row entry and leave unit empty: ['15 mg/mL', '10%', '200 nM']",
          "unit": "uniform measurement unit (e.g., °C, min, h, mM, µM, µL, mL, ng/µL, rpm, %, × g), or empty string for dimensionless values (OD600, pH, ratios) and mixed-unit columns"
        }
      ],
      "factors": [
        {
          "name": "experimentally varied factor (e.g., inhibitor concentration, carbon source, treatment dose)",
          "value": "single value or per-row array matching inputs.length (use '<number> <unit>' per row with empty unit if mixed units across rows)",
          "unit": "uniform measurement unit or empty string for dimensionless/mixed-unit columns"
        }
      ],
      "outputs": ["array of output sample/material names - ONE VALUE PER ROW. Length MUST match inputs. For 3 input samples, use 3 output entries: ['Output_1', 'Output_2', 'Output_3']"],
      "dataFiles": ["optional — OMIT when no concrete local filenames appear in the protocol; when present, length MUST match inputs/outputs (repeat shared filenames; never use wildcards '*.fastq' or external paths 'smb://...', 'https://...'). Examples: 'results.csv', 'plot.png', ''"]
    }
  ],
  "assayMetadata": {
    "measurementType": { "name": "primary assay measurement type (e.g., cell viability, optical density, DNA sequencing) or empty string" },
    "technologyType": { "name": "primary technology/platform (e.g., plate spotting assay, fluorometry, Nanopore sequencing) or empty string" }
  }
}`,

      extractionRules: `CRITICAL - PARAMETER EXTRACTION RULES:
1. **Extract ALL parameters mentioned in the protocol**, including:
   - Software/tool names and versions (e.g., "FastQC version", "SPAdes assembler version")
   - Command-line arguments and flags (e.g., "SLIDINGWINDOW parameter", "k-mer size")
   - File paths and directories (e.g., "output directory", "reference database path")
   - Thresholds and cutoffs (e.g., "quality score threshold", "coverage cutoff")
   - Settings and configurations (e.g., "thread count", "memory allocation")
   - Physical measurements (e.g., "temperature", "incubation time", "volume")
   - Chemical concentrations (e.g., "NaCl concentration", "DNA concentration")
   - Equipment settings (e.g., "centrifuge speed", "voltage")

2. **For bioinformatics/computational protocols**, extract:
   - Software tool names (e.g., "Trimmomatic", "FastQC", "SPAdes")
   - Version numbers (even if not specified, include as parameter)
   - Algorithm parameters (e.g., "minimum read length", "quality threshold")
   - Reference databases (e.g., "NCBI RefSeq", "UniProt database")
   - File format specifications (e.g., "FASTQ format", "GFF3 format")

3. **Units, dimensionless values & mixed-unit columns** - CRITICAL:
   - Keep numeric values in "value" and their uniform unit separately in "unit" (e.g., {"name": "Temperature", "value": "37", "unit": "°C"}).
   - Use "unit": "" for dimensionless quantities (OD600, pH, A260/280, ratios, fold changes, counts).
   - For columns with MIXED/HETEROGENEOUS units across rows (e.g. a stock/inhibitor table mixing mg/mL, %, nM, µM in one column), leave "unit": "" and write "<number> <unit>" in each row value (e.g. {"name": "Stock concentration", "value": ["15 mg/mL", "10%", "200 nM"], "unit": ""}) so each cell is unitized individually.
   - Omit redundant parameter "description" fields to keep JSON concise.
4. **If a parameter is implied but not detailed**, still include it with empty unit
5. **Even if parameters array would be empty**, try to find at least 2-3 key parameters stated in the protocol (never invent a value)
6. **Per-row values** - CRITICAL when a value differs between the rows of one protocol:
   - Use an ARRAY for "value" with exactly one entry per row, in the same order as inputs/outputs
     (e.g. the OD, concentration, volume, time or date recorded for each sample, run or library)
   - Keep a single string when the value is the same for every row
   - Put measured values here, on the step where they were measured - NOT in sample characteristics
   - Example (3 cultures washed): inputs ["WT", "Mutant", "Biosensor"],
     {"name": "OD after washing", "value": ["0.27", "0.36", "0.33"], "unit": ""}
   - A table with N rows carries every per-row value the entry recorded as an N-entry array (each
     OD, volume, time) - do not drop readings because there are many rows.
7. **Experimental factors & assay metadata**: Put experimentally varied independent variables (treatment, dose, inhibitor/media grid, stress condition) in "factors" (empty array [] if none), and populate top-level "assayMetadata" (measurementType, technologyType) when clear from the protocol.

IMPORTANT - SAMPLE EXTRACTION:
1. **Extract sample information** from protocol:
   - Sample names/identifiers mentioned in the protocol
   - Organism or source material (human, bacteria, plant, cell line, etc.)
   - NEVER invent or assume an organism not explicitly stated in the protocol text (leave "organism": "" if unstated). Keep characteristics ATOMIC (Organism, Strain, Genotype, Plasmid, Tissue) — put measured process outputs in protocol parameters, not sample characteristics.
   - Sample characteristics (age, tissue type, genotype, treatment, condition, etc.)
   - If no specific samples mentioned, create generic samples (e.g., "Sample_1", "Sample_2")
2. **Record the experiment as it was performed, not only the method** - CRITICAL:
   - FIRST enumerate every run (each date/heading where the procedure was performed) x every culture
     in it: one samples entry per run x culture - NEVER one per strain (8 runs x 3 cultures = 24 samples, not 3).
   - All runs using the SAME procedure share ONE protocol per step (its rows = every run's cultures) -
     do not create one protocol per run; only an actually changed procedure is a separate protocol.
   - If the entry records the same procedure performed several times (runs, dates, batches, replicates),
     every physical sample of every run is its own sample with a unique name (e.g. add the run date or
     run ID: "2024-03-05_Sample_A", "Run2_Sample_A"), and each protocol has one row per sample per run.
   - The name prefix is the run's OWN date or label as written next to that run in the entry
     (its inoculation/start date) - NEVER the entry's creation date or title date.
   - Different versions of a procedure (e.g. a pilot run and a later modified protocol) are separate protocols.
   - Preparations described in the entry (media, reagents, dilution series) and side procedures (e.g. sending
     samples for sequencing) are protocols of their own, with the materials used as inputs.
3. **Never summarise values that differ**: do not write ranges ("20-25", "2-3 h") or "sometimes X" when the
   entry states the individual values - give each row its own value (parameter rule 6).
4. **Keep every recorded measurement** (e.g. each OD reading, volume, concentration, time, date) as written,
   on the row of the sample it was measured on. Never state a value the entry does not contain; use "" instead.
5. **Use the entry's own labels** for materials and parameters (do not rename or re-classify them).

IMPORTANT - PROTOCOL LINKING:
1. **Link protocols sequentially** - CRITICAL:
   - The OUTPUT of one protocol MUST EXACTLY MATCH the INPUT of the next protocol
   - Example: Protocol 1 outputs "Trimmed reads" → Protocol 2 inputs "Trimmed reads" (exact match!)
   - DO NOT use generic terms like "data" or "result" - be specific
   - A step's output name must DIFFER from its input name: append the step to the sample name
     (input "2024-03-05_Sample_A" -> output "2024-03-05_Sample_A_washed"), so the material
     keeps its identity but moves forward. Never copy the inputs array into outputs unchanged.
2. **Protocol naming**:
   - Use clear names (e.g., "Quality Control", "Trimming", "Assembly", "Annotation")
   - If multiple steps, create separate protocol objects
3. **First protocol inputs**:
   - Should reference sample names from the samples array
   - Or use specific material names (e.g., "Raw sequencing data from Sample_1")
4. **Tools/software are parameters**, NOT outputs
5. **Protocol REF (Reference)**:
   - Each protocol should reference the source protocol file
   - The "description" field can include: "See detailed protocol in: [protocol file path]"
   - This helps link the extracted data back to the original documentation
6. **One-to-many or many-to-one transformations (e.g. barcoding, splitting into
   replicates, pooling)** - CRITICAL, resolve immediately, do not deliberate:
   - inputs/outputs arrays MUST still be the same length as each other (this
     rule is never relaxed) - achieve this by REPEATING an entry, never by
     omitting one side or inventing a combined placeholder name.
   - One input producing N outputs (e.g. 6 DNA samples each barcoded into 2
     libraries = 12 libraries): repeat each input entry once per output it
     produces, so both arrays end up the same longer length.
     Example: inputs: ["Sample_1","Sample_1","Sample_2","Sample_2"],
     outputs: ["Library_1a","Library_1b","Library_2a","Library_2b"]
   - N inputs producing one output (e.g. pooling 3 samples into 1 pooled
     library): repeat the single output entry once per input.
     Example: inputs: ["Sample_1","Sample_2","Sample_3"],
     outputs: ["Pooled_library","Pooled_library","Pooled_library"]
7. **Gradients expand the rows** - CRITICAL: one row per sample x condition when every sample gets
   several conditions (e.g. each dilution of a treatment), repeating inputs; the condition is a
   per-row parameter. 2 cultures x 4 CCCP concentrations = 8 rows:
   inputs ["C1","C1","C1","C1","C2","C2","C2","C2"], outputs ["C1_100uM",...,"C2_0uM"],
   {"name": "CCCP concentration", "value": ["100","10","1","0","100","10","1","0"], "unit": "µM"}
8. **Order**: steps that prepare or verify the starting materials come FIRST - reagent/media
   preparation, and sequencing submission of the source strains/plasmids (that always comes first,
   before the culture/processing chain); then the experimental chain in execution order.

IMPORTANT - DATA FILE LINKING:
1. **Array length rule** - CRITICAL:
   - dataFiles array MUST have SAME LENGTH as inputs/outputs arrays
   - If 3 inputs → 3 dataFiles entries (one per row/sample)
   - If 2 outputs → 2 dataFiles entries
2. **Duplication for shared files**:
   - Multiple samples in ONE file → REPEAT the filename
   - Example: 3 samples in "measurements.xlsx" → ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]
3. **Individual files per sample**:
   - Each sample has its own file → list each filename
   - Example: ["sample1.csv", "sample2.csv", "sample3.csv"]
4. **Mixed scenarios**:
   - Some samples share a file, others don't → repeat as needed
   - Example: ["batch1.csv", "batch1.csv", "sample3_only.csv"]
5. **File name extraction - ONLY use a value when a concrete, specific filename is stated**:
   - Explicit names: "saved as results.csv" → "results.csv"
   - Images: "Figure 1 (plot.png)" → "plot.png"
   - Do NOT invent a name or pattern when only a general description is given
     (e.g. "FASTQ files generated for each sample", "exported to CSV") - use
     an empty string for that entry instead. These files are never actually
     attached to the ARC as literal "*.fastq" or "*.csv", so writing a
     wildcard/pattern here creates a reference to a file that doesn't exist.
6. **Never use a value that isn't a real, standalone filename**:
   - No wildcards or patterns: "*.fastq", "*.csv", "sample_*.txt" are NOT
     valid dataFiles values - use "" instead
   - No URLs or network paths describing where data is stored externally:
     "smb://server/path/...", "https://...", "ftp://..." are NOT valid
     dataFiles values (they describe an external storage location, not a
     file committed to this ARC) - use "" instead
7. **No data files**:
   - Prefer omitting the "dataFiles" field when no concrete files appear in the protocol (or use empty strings: ["", "", ""])`,

      examples: `EXAMPLES:
**Good parameter extraction with values and units**:
- {"name": "Temperature", "value": "37", "unit": "°C"}
- {"name": "FastQC version", "value": "0.11.9", "unit": ""}
- {"name": "Minimum read length", "value": "50", "unit": "bp"}
- {"name": "DNA concentration", "value": ["12.1", "15.4", "9.8"], "unit": "ng/µL"}
- {"name": "Stock concentration", "value": ["15 mg/mL", "5 mg/mL", "10%"], "unit": ""}
- {"name": "OD600", "value": ["0.27", "0.36", "0.33"], "unit": ""}

Note: Keep numeric values in "value" and their uniform unit separately in "unit" (e.g., "value": "37", "unit": "°C") so ISA-Tab generates proper Unitized cells. For mixed-unit columns across rows, leave "unit": "" and include each unit inline ("15 mg/mL", "10%", "200 nM").

**Good experimental factors and assayMetadata**:
- "factors": [{"name": "Inhibitor concentration", "value": ["150 µg", "200 nM", "0.1%"], "unit": ""}]
- "assayMetadata": {"measurementType": {"name": "cell viability"}, "technologyType": {"name": "plate spotting assay"}}

**Good protocol linking**:
- Protocol 1: inputs: ["Raw sequencing data"], outputs: ["Quality report", "Trimmed reads"]
- Protocol 2: inputs: ["Trimmed reads"], outputs: ["Assembled contigs"]
- Protocol 3: inputs: ["Assembled contigs"], outputs: ["Annotated genomes"]

**Good sample extraction with characteristics**:
Sample with location and collection date (leave termSource/termAccession empty for dates, lab names, strain codes, or any unverified term — never attach category IDs to literal values):
- {"name": "Sample_1", "organism": "Escherichia coli", "characteristics": [
    {"category": "Organism", "value": "Escherichia coli", "unit": "", "termSource": "NCBITaxon", "termAccession": "NCBITaxon:562"},
    {"category": "strain", "value": "K-12", "unit": "", "termSource": "", "termAccession": ""},
    {"category": "Location", "value": "Lab A", "unit": "", "termSource": "", "termAccession": ""},
    {"category": "Collection Date", "value": "2024-01-15", "unit": "", "termSource": "", "termAccession": ""}
  ]}

Sample with treatment:
- {"name": "Sample_2", "organism": "Mus musculus", "characteristics": [
    {"category": "age", "value": "8", "unit": "weeks", "termSource": "", "termAccession": ""},
    {"category": "treatment", "value": "Drug X", "unit": "mg/kg", "termSource": "", "termAccession": ""}
  ]}

**Good data file linking**:
Example 1 - Shared measurement file (3 samples, 1 file):
- Protocol: "All samples measured together in measurements.xlsx"
- inputs: ["Plant_A", "Plant_B", "Plant_C"]
- outputs: ["Measurement_A", "Measurement_B", "Measurement_C"]
- dataFiles: ["measurements.xlsx", "measurements.xlsx", "measurements.xlsx"]

Example 2 - Individual sequencing files (2 samples, 2 files):
- Protocol: "Each sample sequenced separately: sample1.fastq, sample2.fastq"
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Reads_1", "Reads_2"]
- dataFiles: ["sample1.fastq", "sample2.fastq"]

Example 3 - Mixed scenario (some shared, some individual):
- Protocol: "Samples 1-2 analyzed together in batch1.csv, sample 3 processed separately as sample3.csv"
- inputs: ["S1", "S2", "S3"]
- outputs: ["Result_1", "Result_2", "Result_3"]
- dataFiles: ["batch1.csv", "batch1.csv", "sample3.csv"]

Example 4 - Only a general description, no concrete filename (leave empty):
- Protocol: "FASTQ files generated for each sample" / "Data stored on smb://server/path"
- inputs: ["Sample_A", "Sample_B"]
- outputs: ["Sequencing_A", "Sequencing_B"]
- dataFiles: ["", ""]  (no wildcard pattern, no external storage path - neither is a real filename)

Example 5 - No data files mentioned:
- inputs: ["Sample_1", "Sample_2"]
- outputs: ["Processed_1", "Processed_2"]
- dataFiles: ["", ""]

Example 6 - Number of concrete attached files does NOT equal the number of rows
(e.g. 2 screenshots attached to a protocol with 5 samples, and it's not stated
which sample each belongs to) - do not deliberate over this, just assign
files to rows in the order given and pad the rest with empty strings:
- Protocol: "Attached: plate_layout.png, results_summary.png" (5 samples, no per-sample attribution stated)
- inputs: ["Sample_1", "Sample_2", "Sample_3", "Sample_4", "Sample_5"]
- outputs: ["Output_1", "Output_2", "Output_3", "Output_4", "Output_5"]
- dataFiles: ["plate_layout.png", "results_summary.png", "", "", ""]

Return ONLY valid JSON, no additional text.`
    };

    // Versioned prompt migration. Bump PROMPT_SEED_VERSION and append the
    // superseded object to KNOWN_DEFAULT_PROMPTS every time DEFAULT_PROMPT
    // changes meaningfully - this is what makes future updates actually
    // reach existing users. A first attempt at this gated seeding on
    // promptEditorVisited (a flag already true for anyone who'd ever opened
    // this modal, even in a session predating the seeding logic entirely) -
    // confirmed live via a real user's localStorage dump that this left them
    // permanently stuck on a stale prompt with no way to ever get re-seeded,
    // since that boolean flag can only ever be set once. A plain "seeded yes
    // no" boolean has the same one-shot problem; a version NUMBER compared
    // with < lets every future bump re-run for everyone still behind.
    //
    // v3 bump note: bumping this version was ALSO forgotten the first time
    // rule 6 (one-to-many/many-to-one transformations) was added below to
    // llm-service20260504.js's embedded prompt - this file's DEFAULT_PROMPT
    // went stale a second time, the exact bug this versioning exists to
    // prevent, confirmed live via a real user still hitting the
    // repetition-loop after the "fix" because their seeded customLLMPrompt
    // was frozen on the pre-rule-6 text. DEFAULT_PROMPT_V2 preserves that
    // now-superseded object so it can still be recognized as "an old
    // unedited default" and safely upgraded.
    const PROMPT_SEED_VERSION = 6; // 1 = pre-DeepSeek tuning, 2 = DeepSeek (Example 6, no wildcards), 3 = + cardinality-change rule 6, 4 = prompt version 6, 5 = prompt version 7 (verified ontologies & unitized cells), 6 = prompt version 8 (agent-parity schema, factors, assayMetadata & mixed-unit rules)
    const KNOWN_DEFAULT_PROMPTS = [LEGACY_DEFAULT_PROMPT, DEFAULT_PROMPT_V2, DEFAULT_PROMPT_V3, DEFAULT_PROMPT_V4, DEFAULT_PROMPT_V5, DEFAULT_PROMPT];

    const AGENT_PROMPTS_STORAGE_KEY = 'customAgentSystemPrompts';

    function getDefaultAgentPrompts() {
      const agent = root.Elab2ArcAgent;
      return {
        hybridFastSystemPrompt: String(agent?.DEFAULT_HYBRID_FAST_SYSTEM_PROMPT || ''),
        agentSystemPrompt: typeof agent?.getDefaultAgentSystemPrompt === 'function'
          ? String(agent.getDefaultAgentSystemPrompt(true) || '')
          : ''
      };
    }

    function normalizeAgentOverride(raw, defaultVariants) {
      if (raw === null || raw === undefined) return null;
      const text = String(raw).trim();
      if (!text) return null;
      for (const dflt of defaultVariants) {
        if (dflt && text === String(dflt).trim()) return null;
      }
      return text;
    }

    function getDefaultAgentPromptVariants() {
      const defaults = getDefaultAgentPrompts();
      const agent = root.Elab2ArcAgent;
      return {
        hybrid: [defaults.hybridFastSystemPrompt],
        agent: agent && typeof agent.getDefaultAgentSystemPrompt === 'function'
          ? [agent.getDefaultAgentSystemPrompt(true), agent.getDefaultAgentSystemPrompt(false)]
          : [defaults.agentSystemPrompt]
      };
    }

    function normalizeAgentPromptSnapshot(agentPrompts) {
      const variants = getDefaultAgentPromptVariants();
      return {
        hybridFastSystemPrompt: normalizeAgentOverride(agentPrompts?.hybridFastSystemPrompt, variants.hybrid),
        agentSystemPrompt: normalizeAgentOverride(agentPrompts?.agentSystemPrompt, variants.agent)
      };
    }

    function loadCustomAgentOverrides() {
      const agent = root.Elab2ArcAgent;
      if (agent && typeof agent.loadCustomAgentPrompts === 'function') {
        return agent.loadCustomAgentPrompts();
      }
      try {
        const raw = localStorage.getItem(AGENT_PROMPTS_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed && typeof parsed === 'object') {
          return normalizeAgentPromptSnapshot(parsed);
        }
      } catch (_) { /* ignore malformed customAgentSystemPrompts */ }
      return { hybridFastSystemPrompt: null, agentSystemPrompt: null };
    }

    function loadAgentPromptsFromStorage() {
      const defaults = getDefaultAgentPrompts();
      const custom = loadCustomAgentOverrides();
      return {
        hybridFastSystemPrompt: custom.hybridFastSystemPrompt || defaults.hybridFastSystemPrompt,
        agentSystemPrompt: custom.agentSystemPrompt || defaults.agentSystemPrompt,
        isCustomHybridFast: Boolean(custom.hybridFastSystemPrompt),
        isCustomAgentic: Boolean(custom.agentSystemPrompt)
      };
    }

    function isPromptInputCustomized(inputEl, defaultVariants, storedIsCustom) {
      if (!inputEl) return storedIsCustom;
      const hasKnownDefaults = defaultVariants.some((v) => String(v || '').trim().length > 0);
      if (hasKnownDefaults) {
        return Boolean(normalizeAgentOverride(inputEl.value, defaultVariants));
      }
      return storedIsCustom;
    }

    function updateAgentPromptCustomBadges() {
      const stored = loadAgentPromptsFromStorage();
      const variants = getDefaultAgentPromptVariants();
      const hybridBadge = document.getElementById('hybridFastCustomBadge');
      const agentBadge = document.getElementById('agenticCustomBadge');
      if (hybridBadge) {
        const isCustom = isPromptInputCustomized(document.getElementById('hybridFastPromptInput'), variants.hybrid, stored.isCustomHybridFast);
        hybridBadge.classList.toggle('d-none', !isCustom);
      }
      if (agentBadge) {
        const isCustom = isPromptInputCustomized(document.getElementById('agenticPromptInput'), variants.agent, stored.isCustomAgentic);
        agentBadge.classList.toggle('d-none', !isCustom);
      }
    }

    function saveAgentPromptsToStorage(agentPrompts = {}, options = {}) {
      const attemptSave = () => {
        const agent = root.Elab2ArcAgent;
        if (agent && typeof agent.saveCustomAgentPrompts === 'function') {
          const res = agent.saveCustomAgentPrompts(agentPrompts);
          return {
            ...res,
            persisted: res?.persisted !== false,
            error: res?.error || null
          };
        }
        const { hybridFastSystemPrompt, agentSystemPrompt } = normalizeAgentPromptSnapshot(agentPrompts);
        let persisted = true;
        let error = null;
        try {
          if (!hybridFastSystemPrompt && !agentSystemPrompt) {
            localStorage.removeItem(AGENT_PROMPTS_STORAGE_KEY);
          } else {
            localStorage.setItem(AGENT_PROMPTS_STORAGE_KEY, JSON.stringify({
              hybridFastSystemPrompt,
              agentSystemPrompt
            }));
          }
        } catch (err) {
          persisted = false;
          error = err;
        }
        return {
          hybridFastSystemPrompt,
          agentSystemPrompt,
          hasCustomHybridFast: Boolean(hybridFastSystemPrompt),
          hasCustomAgentic: Boolean(agentSystemPrompt),
          persisted,
          error
        };
      };

      let latestSaved = null;
      const reclaim = retryWithHistoryReclaim(() => {
        const res = attemptSave();
        latestSaved = res;
        if (!res.persisted) {
          throw (res.error || new Error('Storage write failed'));
        }
      }, { preserveIds: options.preserveIds });
      const saved = {
        ...(latestSaved || attemptSave()),
        persisted: reclaim.ok,
        prunedCount: reclaim.prunedCount,
        error: reclaim.ok ? null : (latestSaved?.error || reclaim.error)
      };
      updateAgentPromptCustomBadges();
      return saved;
    }

    function readAgentPromptInputs() {
      const stored = loadAgentPromptsFromStorage();
      const hybridEl = document.getElementById('hybridFastPromptInput');
      const agentEl = document.getElementById('agenticPromptInput');
      return {
        hybridFastSystemPrompt: hybridEl ? hybridEl.value : stored.hybridFastSystemPrompt,
        agentSystemPrompt: agentEl ? agentEl.value : stored.agentSystemPrompt
      };
    }

    function populateAgentPromptInputs(prompts = null) {
      const resolved = prompts || loadAgentPromptsFromStorage();
      const hybridEl = document.getElementById('hybridFastPromptInput');
      const agentEl = document.getElementById('agenticPromptInput');
      if (hybridEl) hybridEl.value = resolved.hybridFastSystemPrompt || '';
      if (agentEl) agentEl.value = resolved.agentSystemPrompt || '';
      updateAgentPromptCustomBadges();
    }

    function readFastPromptInputs() {
      return {
        systemRole: document.getElementById('systemRoleInput')?.value || '',
        jsonSchema: document.getElementById('jsonSchemaInput')?.value || '',
        extractionRules: document.getElementById('extractionRulesInput')?.value || '',
        examples: document.getElementById('examplesInput')?.value || ''
      };
    }

    // Load custom prompt from localStorage or use default
    function loadPromptFromStorage() {
      const saved = localStorage.getItem('customLLMPrompt');
      if (saved) {
        try {
          return JSON.parse(saved);
        } catch (e) {
          console.warn('[Prompt Editor] Could not parse saved prompt, using default');
          return DEFAULT_PROMPT;
        }
      }
      return DEFAULT_PROMPT;
    }

    // Save custom prompt to localStorage
    function savePromptToStorage(promptSections, agentPrompts = null, options = {}) {
      const serialized = JSON.stringify(promptSections);
      const promptReclaim = retryWithHistoryReclaim(() => {
        localStorage.setItem('customLLMPrompt', serialized);
      }, { preserveIds: options.preserveIds });

      if (!promptReclaim.ok) {
        console.error('[Prompt Editor] Could not save custom prompt to localStorage:', promptReclaim.error);
        return {
          ok: false,
          promptSaved: false,
          historySaved: false,
          promptId: null,
          prunedCount: 0,
          error: promptReclaim.error
        };
      }

      console.log('[Prompt Editor] Saved custom prompt to localStorage');

      // Also save to version history (caller surfaces any storage warning toast)
      const histRes = savePromptVersionWithStatus(promptSections, '', agentPrompts, {
        silent: true,
        preserveIds: options.preserveIds
      });
      return {
        ok: histRes.ok,
        promptSaved: true,
        historySaved: histRes.ok,
        promptId: histRes.promptId,
        prunedCount: promptReclaim.prunedCount + histRes.prunedCount,
        error: histRes.error
      };
    }

    // Assemble full prompt from sections
    function assembleFullPrompt(sections) {
      return sections.systemRole + '\n\n' +
             sections.jsonSchema + '\n\n' +
             sections.extractionRules + '\n\n' +
             sections.examples;
    }

    // ========== PROMPT VERSION HISTORY ==========

    function compactHistoryEntry(entry) {
      if (!entry || typeof entry !== 'object') return entry;
      if (!entry.sections || !('fullPrompt' in entry)) return entry;
      const { fullPrompt: _fullPrompt, ...rest } = entry;
      return rest;
    }

    function getVersionFullPrompt(version) {
      if (!version || typeof version !== 'object') return '';
      return version.fullPrompt || assembleFullPrompt(version.sections || {});
    }

    function persistPromptHistory(entries, { preserveIds = [] } = {}) {
      let list = entries.slice(0, 50).map(compactHistoryEntry);
      const originalLen = list.length;
      const protectedSet = new Set(preserveIds.filter(Boolean));
      let lastError = null;
      while (list.length > 0) {
        try {
          localStorage.setItem('promptHistory', JSON.stringify(list));
          return {
            ok: true,
            savedCount: list.length,
            prunedCount: originalLen - list.length,
            error: null
          };
        } catch (err) {
          lastError = err;
          if (list.length === 1) break;
          let dropIdx = -1;
          for (let i = list.length - 1; i >= 1; i--) {
            if (!protectedSet.has(list[i]?.promptId)) {
              dropIdx = i;
              break;
            }
          }
          if (dropIdx !== -1) {
            list.splice(dropIdx, 1);
          } else {
            list.pop();
          }
        }
      }
      return { ok: false, savedCount: 0, prunedCount: 0, error: lastError };
    }

    function retryWithHistoryReclaim(writeFn, { preserveIds = [] } = {}) {
      let lastError = null;
      try {
        writeFn();
        return { ok: true, prunedCount: 0, error: null };
      } catch (err) {
        lastError = err;
      }

      let raw = null;
      let parsed = null;
      try {
        raw = localStorage.getItem('promptHistory');
        if (!raw) return { ok: false, prunedCount: 0, error: lastError };
        parsed = JSON.parse(raw);
        if (!Array.isArray(parsed) || parsed.length === 0) {
          return { ok: false, prunedCount: 0, error: lastError };
        }
      } catch (_) {
        return { ok: false, prunedCount: 0, error: lastError };
      }

      const compacted = parsed.slice(0, 50).map(compactHistoryEntry);
      const compactJson = JSON.stringify(compacted);
      if (compactJson.length < raw.length) {
        try {
          localStorage.setItem('promptHistory', compactJson);
          writeFn();
          return { ok: true, prunedCount: 0, error: null };
        } catch (retryErr) {
          lastError = retryErr;
        }
      }

      const protectedSet = new Set(preserveIds.filter(Boolean));
      const trimmed = compacted.slice();
      let dropped = 0;
      while (trimmed.length > 0) {
        let dropIdx = -1;
        for (let i = trimmed.length - 1; i >= 0; i--) {
          if (!protectedSet.has(trimmed[i]?.promptId)) {
            dropIdx = i;
            break;
          }
        }
        if (dropIdx === -1) break;
        trimmed.splice(dropIdx, 1);
        dropped++;
        try {
          if (trimmed.length > 0) {
            localStorage.setItem('promptHistory', JSON.stringify(trimmed));
          } else {
            localStorage.removeItem('promptHistory');
          }
        } catch (_) {
          continue;
        }
        try {
          writeFn();
          return { ok: true, prunedCount: dropped, error: null };
        } catch (retryErr) {
          lastError = retryErr;
        }
      }

      try {
        localStorage.setItem('promptHistory', raw);
      } catch (rollbackErr) {
        console.warn('[Prompt History] Failed to restore promptHistory after write error:', rollbackErr);
      }
      return { ok: false, prunedCount: 0, error: lastError };
    }

    function snapshotPrimaryPromptStorage() {
      const prevAgentRaw = localStorage.getItem(AGENT_PROMPTS_STORAGE_KEY);
      const prevPromptRaw = localStorage.getItem('customLLMPrompt');
      const prevHistoryRaw = localStorage.getItem('promptHistory');
      return ({ includeHistory = false } = {}) => {
        try {
          if (prevAgentRaw === null) localStorage.removeItem(AGENT_PROMPTS_STORAGE_KEY);
          else localStorage.setItem(AGENT_PROMPTS_STORAGE_KEY, prevAgentRaw);
        } catch (rollbackErr) {
          console.warn(`[Prompt Editor] Rollback failed for ${AGENT_PROMPTS_STORAGE_KEY}:`, rollbackErr);
        }
        try {
          if (prevPromptRaw === null) localStorage.removeItem('customLLMPrompt');
          else localStorage.setItem('customLLMPrompt', prevPromptRaw);
        } catch (rollbackErr) {
          console.warn('[Prompt Editor] Rollback failed for customLLMPrompt:', rollbackErr);
        }
        if (includeHistory) {
          try {
            if (prevHistoryRaw === null) localStorage.removeItem('promptHistory');
            else localStorage.setItem('promptHistory', prevHistoryRaw);
          } catch (rollbackErr) {
            console.warn('[Prompt Editor] Rollback failed for promptHistory:', rollbackErr);
          }
        }
        updateAgentPromptCustomBadges();
      };
    }

    function formatStorageHistoryWarning(actionLabel, historySaved, prunedCount) {
      if (!historySaved && prunedCount > 0) {
        return `${actionLabel} (removed ${prunedCount} older prompt history version(s) to make room), but browser storage is full so version history could not be updated.`;
      }
      if (!historySaved) {
        return `${actionLabel}, but browser storage is full so version history could not be updated.`;
      }
      if (prunedCount > 0) {
        return `Browser storage nearly full — removed ${prunedCount} older prompt history version(s) to make room.`;
      }
      return null;
    }

    function savePromptVersionWithStatus(promptSections, description = '', agentPrompts = null, options = {}) {
      try {
        const promptId = window.Elab2ArcMetadata?.generateUUID() || Date.now().toString();
        const timestamp = new Date().toISOString();
        const hasAgentSnapshot = Boolean(agentPrompts && typeof agentPrompts === 'object');

        const version = {
          promptId: promptId,
          timestamp: timestamp,
          sections: promptSections,
          ...(hasAgentSnapshot ? { agentPrompts: normalizeAgentPromptSnapshot(agentPrompts) } : {}),
          description: description || `Saved on ${new Date(timestamp).toLocaleString()}`
        };

        // Load existing history, prepend new version, and persist with quota pruning
        const history = loadPromptHistory();
        history.unshift(version);

        const res = persistPromptHistory(history, { preserveIds: options?.preserveIds });
        if (res.ok) {
          console.log('[Prompt History] Saved version:', promptId);
          return { ok: true, promptId, prunedCount: res.prunedCount, error: null };
        }
        console.error('[Prompt History] Error saving version:', res.error);
        return { ok: false, promptId: null, prunedCount: 0, error: res.error };
      } catch (error) {
        console.error('[Prompt History] Error saving version:', error);
        return { ok: false, promptId: null, prunedCount: 0, error };
      }
    }

    /**
     * Save a prompt version to history
     * @param {Object} promptSections - Prompt sections object
     * @param {string} description - Optional description
     * @param {Object|null} agentPrompts - Optional Automatic/Thorough system prompts
     * @param {Object} options - Optional flags ({ silent })
     */
    function savePromptVersion(promptSections, description = '', agentPrompts = null, options = {}) {
      const res = savePromptVersionWithStatus(promptSections, description, agentPrompts, options);
      if (!options?.silent) {
        if (res.ok && res.prunedCount > 0) {
          showWarningToast(`Browser storage nearly full — removed ${res.prunedCount} older prompt history version(s) to make room.`);
        } else if (!res.ok) {
          showWarningToast('Browser storage is full — could not save prompt version history. Delete old versions or free site storage.');
        }
      }
      return res.ok ? res.promptId : null;
    }

    /**
     * Load prompt history from localStorage
     * @returns {Array} - Array of prompt versions
     */
    function loadPromptHistory() {
      try {
        const saved = localStorage.getItem('promptHistory');
        if (saved) {
          return JSON.parse(saved);
        }
        return [];
      } catch (error) {
        console.error('[Prompt History] Error loading history:', error);
        return [];
      }
    }

    /**
     * Restore a specific prompt version
     * @param {string} promptId - ID of the prompt to restore
     * @param {Object} options - Optional flags ({ silent })
     */
    function restorePromptVersion(promptId, options = {}) {
      try {
        const history = loadPromptHistory();
        const version = history.find(v => v.promptId === promptId);

        if (!version) {
          console.warn('[Prompt History] Version not found:', promptId);
          return false;
        }

        const rollback = snapshotPrimaryPromptStorage();
        let totalPruned = 0;

        const restoredAgentPrompts = version.agentPrompts && typeof version.agentPrompts === 'object'
          ? version.agentPrompts
          : null;
        if (restoredAgentPrompts) {
          const agentResult = saveAgentPromptsToStorage(restoredAgentPrompts, { preserveIds: [promptId] });
          totalPruned += agentResult.prunedCount || 0;
          if (agentResult.persisted === false) {
            rollback({ includeHistory: true });
            console.error('[Prompt History] Could not persist restored agent prompts:', agentResult.error);
            if (!options?.silent) {
              showWarningToast('Browser storage is full — could not restore prompt version. Delete old versions or free site storage.');
            }
            return false;
          }
        }

        // Update current prompt and record restored snapshot in history
        const saveResult = savePromptToStorage(version.sections, restoredAgentPrompts, { preserveIds: [promptId] });
        if (!saveResult.ok) {
          rollback({ includeHistory: true });
          console.error('[Prompt History] Could not persist restored version:', saveResult.error);
          if (!options?.silent) {
            showWarningToast('Browser storage is full — prompt history could not be updated. Delete old versions or free site storage.');
          }
          return false;
        }
        totalPruned += saveResult.prunedCount || 0;

        if (restoredAgentPrompts) {
          populateAgentPromptInputs(loadAgentPromptsFromStorage());
        }

        // Update UI if modal is open
        const sysEl = document.getElementById('systemRoleInput');
        if (sysEl) sysEl.value = version.sections.systemRole;
        const schemaEl = document.getElementById('jsonSchemaInput');
        if (schemaEl) schemaEl.value = version.sections.jsonSchema;
        const rulesEl = document.getElementById('extractionRulesInput');
        if (rulesEl) rulesEl.value = version.sections.extractionRules;
        const exEl = document.getElementById('examplesInput');
        if (exEl) exEl.value = version.sections.examples;

        updateFullPromptPreview();

        if (totalPruned > 0) {
          showWarningToast(`Browser storage nearly full — removed ${totalPruned} older prompt history version(s) to make room.`);
        }
        console.log('[Prompt History] Restored version:', promptId);
        return true;
      } catch (error) {
        console.error('[Prompt History] Error restoring version:', error);
        return false;
      }
    }

    /**
     * Delete a specific prompt version
     * @param {string} promptId - ID of the prompt to delete
     */
    function deletePromptVersion(promptId) {
      try {
        let history = loadPromptHistory();
        history = history.filter(v => v.promptId !== promptId).map(compactHistoryEntry);
        localStorage.setItem('promptHistory', JSON.stringify(history));
        console.log('[Prompt History] Deleted version:', promptId);
        return true;
      } catch (error) {
        console.error('[Prompt History] Error deleting version:', error);
        return false;
      }
    }

    /**
     * Compare two prompt versions
     * @param {string} promptId1 - First prompt ID
     * @param {string} promptId2 - Second prompt ID (or 'current')
     * @returns {Object} - Diff object with changes
     */
    function comparePrompts(promptId1, promptId2) {
      try {
        const history = loadPromptHistory();

        let version1, version2;

        if (promptId2 === 'current') {
          version1 = history.find(v => v.promptId === promptId1);
          version2 = {
            promptId: 'current',
            sections: loadPromptFromStorage(),
            fullPrompt: assembleFullPrompt(loadPromptFromStorage())
          };
        } else {
          version1 = history.find(v => v.promptId === promptId1);
          version2 = history.find(v => v.promptId === promptId2);
        }

        if (!version1 || !version2) {
          console.warn('[Prompt History] One or both versions not found');
          return null;
        }

        // Create simple diff object
        const diff = {
          version1: version1,
          version2: version2,
          sections: {
            systemRole: {
              changed: version1.sections.systemRole !== version2.sections.systemRole,
              v1: version1.sections.systemRole,
              v2: version2.sections.systemRole
            },
            jsonSchema: {
              changed: version1.sections.jsonSchema !== version2.sections.jsonSchema,
              v1: version1.sections.jsonSchema,
              v2: version2.sections.jsonSchema
            },
            extractionRules: {
              changed: version1.sections.extractionRules !== version2.sections.extractionRules,
              v1: version1.sections.extractionRules,
              v2: version2.sections.extractionRules
            },
            examples: {
              changed: version1.sections.examples !== version2.sections.examples,
              v1: version1.sections.examples,
              v2: version2.sections.examples
            }
          }
        };

        return diff;
      } catch (error) {
        console.error('[Prompt History] Error comparing prompts:', error);
        return null;
      }
    }

    /**
     * Export prompt version as JSON
     * @param {string} promptId - ID of the prompt to export
     */
    function exportPromptVersion(promptId) {
      try {
        const history = loadPromptHistory();
        const version = history.find(v => v.promptId === promptId);

        if (version) {
          const exportEntry = { ...version, fullPrompt: getVersionFullPrompt(version) };
          const json = JSON.stringify(exportEntry, null, 2);
          const blob = new Blob([json], { type: 'application/json' });
          const url = URL.createObjectURL(blob);

          const a = document.createElement('a');
          a.href = url;
          a.download = `prompt-${promptId}.json`;
          a.click();

          URL.revokeObjectURL(url);
          console.log('[Prompt History] Exported version:', promptId);
          return true;
        } else {
          console.warn('[Prompt History] Version not found:', promptId);
          return false;
        }
      } catch (error) {
        console.error('[Prompt History] Error exporting version:', error);
        return false;
      }
    }

    // Make functions available globally for UI
    window.PromptVersionHistory = {
      save: savePromptVersion,
      load: loadPromptHistory,
      restore: restorePromptVersion,
      delete: deletePromptVersion,
      compare: comparePrompts,
      export: exportPromptVersion
    };

    // ========== END PROMPT VERSION HISTORY ==========

    // Versioned prompt migration - see PROMPT_SEED_VERSION/KNOWN_DEFAULT_PROMPTS
    // above for why this uses a version number rather than a one-shot flag.
    //
    // Runs unconditionally on every page load (called directly below, inside
    // this DOMContentLoaded handler) rather than only from the Prompt Editor
    // modal's 'show.bs.modal' listener. It used to run ONLY on modal-open -
    // but llm-service20260504.js's callTogetherAI() reads customLLMPrompt
    // from localStorage and uses it verbatim whenever the key exists at all,
    // completely bypassing its own up-to-date built-in prompt. That means
    // any user who ever opened the Prompt Editor even once (which seeds
    // customLLMPrompt) keeps calling the LLM with whatever was seeded back
    // then, forever, until they happen to reopen that modal again - most
    // users never do. Gating a fix that's supposed to reach "everyone still
    // on an unedited default" behind a UI panel most people never open
    // defeats the point of the migration. Running it on load instead means
    // the very next page visit self-heals, no user action required.
    function runPromptSeedMigration() {
      const seededVersion = parseInt(localStorage.getItem('promptSeedVersion') || '0', 10);
      if (seededVersion >= PROMPT_SEED_VERSION) return;

      const existingRaw = localStorage.getItem('customLLMPrompt');
      let existingIsKnownDefault = !existingRaw;
      if (existingRaw) {
        try {
          const parsed = JSON.stringify(JSON.parse(existingRaw));
          existingIsKnownDefault = KNOWN_DEFAULT_PROMPTS.some(p => JSON.stringify(p) === parsed);
        } catch (e) { /* malformed saved prompt - leave existingIsKnownDefault false, don't touch it */ }
      }
      // Only promote the current default to active if there's no
      // customization at all, or the existing one exactly matches some
      // prior shipped default (i.e. the user never actually edited
      // anything, just had it auto-saved) - a real, different
      // customization is never overwritten.
      // Each entry's description is versioned (v1/v2/v3...) so a later
      // PROMPT_SEED_VERSION bump adds a genuinely new history row instead
      // of being silently skipped because a same-named but stale-content
      // entry (from a prior seeding) already satisfies the description
      // check - this exact collision (both v2 and v3 wanting the plain
      // label "DeepSeek (Recommended Default)") is why the versioning
      // migration re-firing for v3 would otherwise still leave the old
      // rule-6-less prompt as the only thing named "Recommended Default"
      // in a v2 user's history.
      const history = loadPromptHistory();
      if (!history.some(v => v.description === 'Original Default (pre-DeepSeek tuning)')) {
        savePromptVersion(LEGACY_DEFAULT_PROMPT, 'Original Default (pre-DeepSeek tuning)', null, { silent: true });
      }
      if (!history.some(v => v.description === 'DeepSeek (Recommended Default) v2')) {
        savePromptVersion(DEFAULT_PROMPT_V2, 'DeepSeek (Recommended Default) v2', null, { silent: true });
      }
      if (!history.some(v => v.description === 'DeepSeek (Recommended Default) v3')) {
        savePromptVersion(DEFAULT_PROMPT_V3, 'DeepSeek (Recommended Default) v3', null, { silent: true });
      }
      if (!history.some(v => v.description === 'Prompt version 6 (Recommended Default) v4')) {
        savePromptVersion(DEFAULT_PROMPT_V4, 'Prompt version 6 (Recommended Default) v4', null, { silent: true });
      }
      if (!history.some(v => v.description === 'Prompt version 7 (Verified Ontologies & Unitized Cells) v5')) {
        savePromptVersion(DEFAULT_PROMPT_V5, 'Prompt version 7 (Verified Ontologies & Unitized Cells) v5', null, { silent: true });
      }
      if (!history.some(v => v.description === 'Prompt version 8 (Agent-Parity Schema & Mixed-Unit Rules) v6')) {
        savePromptVersion(DEFAULT_PROMPT, 'Prompt version 8 (Agent-Parity Schema & Mixed-Unit Rules) v6', { hybridFastSystemPrompt: null, agentSystemPrompt: null }, { silent: true });
      }
      let activePromptWriteOk = true;
      if (existingIsKnownDefault) {
        try {
          localStorage.setItem('customLLMPrompt', JSON.stringify(DEFAULT_PROMPT));
          // Refresh the editor textareas too, in case the modal happens to
          // already be open (or gets opened right after) - so what's
          // displayed always matches what's now actually active.
          const systemRoleInput = document.getElementById('systemRoleInput');
          if (systemRoleInput) {
            systemRoleInput.value = DEFAULT_PROMPT.systemRole;
            document.getElementById('jsonSchemaInput').value = DEFAULT_PROMPT.jsonSchema;
            document.getElementById('extractionRulesInput').value = DEFAULT_PROMPT.extractionRules;
            document.getElementById('examplesInput').value = DEFAULT_PROMPT.examples;
            updateFullPromptPreview();
          }
        } catch (error) {
          activePromptWriteOk = false;
          console.warn('[Prompt Editor] Could not persist migrated default prompt:', error);
        }
      }
      renderVersionHistoryList();
      if (activePromptWriteOk) {
        try {
          localStorage.setItem('promptSeedVersion', String(PROMPT_SEED_VERSION));
        } catch (error) {
          console.warn('[Prompt Editor] Could not persist promptSeedVersion:', error);
        }
      }
    }
    runPromptSeedMigration();
    populateAgentPromptInputs(loadAgentPromptsFromStorage());

    // Initialize prompt editor when modal is shown
    document.getElementById('promptEditorModal')?.addEventListener('show.bs.modal', function() {
      const currentPrompt = loadPromptFromStorage();

      // Populate Fast 1-shot textareas
      document.getElementById('systemRoleInput').value = currentPrompt.systemRole;
      document.getElementById('jsonSchemaInput').value = currentPrompt.jsonSchema;
      document.getElementById('extractionRulesInput').value = currentPrompt.extractionRules;
      document.getElementById('examplesInput').value = currentPrompt.examples;

      // Populate Automatic (hybrid_fast) and Thorough (agentic) textareas + badges
      populateAgentPromptInputs(loadAgentPromptsFromStorage());

      // Update preview & opt-in memory tab
      updateFullPromptPreview();
      renderPromptMemoryTab();

      // Check if this is the first time opening the prompt editor
      const hasVisited = localStorage.getItem('promptEditorVisited');
      if (!hasVisited) {
        // Show welcome message
        const welcomeAlert = document.getElementById('promptEditorWelcome');
        if (welcomeAlert) {
          welcomeAlert.style.display = 'block';
        }
        // Mark as visited
        localStorage.setItem('promptEditorVisited', 'true');
      }

      // Migration already ran unconditionally on page load (see
      // runPromptSeedMigration() above) - re-run here too in case the modal
      // is opened extremely early (e.g. an automated/test flow triggering
      // 'show.bs.modal' before this script's own DOMContentLoaded body has
      // finished running). Cheap no-op otherwise since the version guard
      // inside short-circuits immediately.
      runPromptSeedMigration();
    });

    // Update full prompt preview when any tab or preview mode is changed
    function updateFullPromptPreview() {
      const previewMode = document.getElementById('fullPromptPreviewMode')?.value || 'fast';
      let basePrompt = '';
      if (previewMode === 'hybrid_fast') {
        const raw = document.getElementById('hybridFastPromptInput')?.value || '';
        basePrompt = raw.trim() ? raw : (loadAgentPromptsFromStorage().hybridFastSystemPrompt || '');
      } else if (previewMode === 'agentic') {
        const raw = document.getElementById('agenticPromptInput')?.value || '';
        basePrompt = raw.trim() ? raw : (loadAgentPromptsFromStorage().agentSystemPrompt || '');
      } else {
        basePrompt = assembleFullPrompt(readFastPromptInputs());
      }

      const store = root.Elab2ArcAgentSessionStore;
      const memoryBlock = store && typeof store.buildLearnedPreferencesPromptBlock === 'function'
        ? String(store.buildLearnedPreferencesPromptBlock() || '').trim()
        : '';
      const previewEl = document.getElementById('fullPromptPreview');
      if (previewEl) {
        previewEl.value = memoryBlock ? `${basePrompt}\n\n${memoryBlock}` : basePrompt;
      }
    }

    function saveCurrentEditorPrompts() {
      const sections = readFastPromptInputs();
      const agentPrompts = readAgentPromptInputs();
      const rollback = snapshotPrimaryPromptStorage();
      const savedAgent = saveAgentPromptsToStorage(agentPrompts);
      const agentSaved = savedAgent.persisted !== false;
      const normalizedAgent = {
        hybridFastSystemPrompt: savedAgent.hybridFastSystemPrompt,
        agentSystemPrompt: savedAgent.agentSystemPrompt
      };
      if (!agentSaved) {
        rollback({ includeHistory: true });
        return {
          ok: false,
          agentSaved: false,
          promptSaved: false,
          historySaved: false,
          prunedCount: 0,
          sections,
          agentPrompts: normalizedAgent
        };
      }
      const promptRes = savePromptToStorage(sections, normalizedAgent);
      if (!promptRes.promptSaved) {
        rollback({ includeHistory: true });
        return {
          ok: false,
          agentSaved: false,
          promptSaved: false,
          historySaved: false,
          prunedCount: 0,
          sections,
          agentPrompts: normalizedAgent
        };
      }
      populateAgentPromptInputs(loadAgentPromptsFromStorage());
      return {
        ok: promptRes.ok,
        agentSaved: true,
        promptSaved: true,
        historySaved: promptRes.historySaved,
        prunedCount: (savedAgent.prunedCount || 0) + promptRes.prunedCount,
        sections,
        agentPrompts: normalizedAgent
      };
    }

    function resetSingleAgentPrompt(fieldKey, inputId, label) {
      const defaults = getDefaultAgentPrompts();
      const nextPrompts = loadCustomAgentOverrides();
      nextPrompts[fieldKey] = null;
      const saved = saveAgentPromptsToStorage(nextPrompts);
      if (saved.persisted === false) {
        showErrorToast(`Browser storage is full — could not reset ${label}. Delete old versions or free site storage.`);
        return;
      }
      const inputEl = document.getElementById(inputId);
      if (inputEl) inputEl.value = defaults[fieldKey] || '';
      updateAgentPromptCustomBadges();
      updateFullPromptPreview();
      if (saved.prunedCount > 0) {
        showWarningToast(`Browser storage nearly full — removed ${saved.prunedCount} older prompt history version(s) to make room.`);
      }
      showSuccessToast(`${label} reset to built-in default.`);
    }

    // Update preview when switching to Full Prompt tab or changing preview mode
    document.getElementById('fullPrompt-tab')?.addEventListener('shown.bs.tab', updateFullPromptPreview);
    document.getElementById('fullPromptPreviewMode')?.addEventListener('change', updateFullPromptPreview);

    // Also update preview & badges when typing in any textarea (with debounce)
    let previewUpdateTimeout;
    ['systemRoleInput', 'jsonSchemaInput', 'extractionRulesInput', 'examplesInput', 'hybridFastPromptInput', 'agenticPromptInput'].forEach(id => {
      document.getElementById(id)?.addEventListener('input', function() {
        if (id === 'hybridFastPromptInput' || id === 'agenticPromptInput') {
          updateAgentPromptCustomBadges();
        }
        clearTimeout(previewUpdateTimeout);
        previewUpdateTimeout = setTimeout(updateFullPromptPreview, 500);
      });
    });

    document.getElementById('resetHybridFastPromptBtn')?.addEventListener('click', function() {
      resetSingleAgentPrompt('hybridFastSystemPrompt', 'hybridFastPromptInput', 'Automatic (Hybrid Fast) system prompt');
    });

    document.getElementById('resetAgenticPromptBtn')?.addEventListener('click', function() {
      resetSingleAgentPrompt('agentSystemPrompt', 'agenticPromptInput', 'Thorough (Agentic) system prompt');
    });

    // Save prompt button
    document.getElementById('savePromptBtn')?.addEventListener('click', function() {
      const res = saveCurrentEditorPrompts();
      updateFullPromptPreview();

      if (!res.agentSaved || !res.promptSaved) {
        showErrorToast('Browser storage is full — could not save prompt changes. Delete old versions or free site storage.');
        return;
      }
      const storageWarn = formatStorageHistoryWarning('Prompt saved', res.historySaved, res.prunedCount);
      if (storageWarn) {
        showWarningToast(storageWarn);
      }

      // Show success feedback
      const btn = this;
      const originalText = btn.textContent;
      btn.textContent = res.historySaved ? 'Saved!' : 'Saved (no history)';
      btn.classList.remove('btn-info');
      btn.classList.add('btn-success');

      setTimeout(() => {
        btn.textContent = originalText;
        btn.classList.remove('btn-success');
        btn.classList.add('btn-info');
      }, 2000);
    });

    // Save and convert button
    document.getElementById('saveAndConvertBtn')?.addEventListener('click', function() {
      const res = saveCurrentEditorPrompts();
      updateFullPromptPreview();

      if (!res.agentSaved || !res.promptSaved) {
        showErrorToast('Browser storage is full — could not save prompt changes. Delete old versions or free site storage.');
        return;
      }
      const storageWarn = formatStorageHistoryWarning('Prompt saved', res.historySaved, res.prunedCount);
      if (storageWarn) {
        showWarningToast(storageWarn);
      }

      // Close modal
      const modal = bootstrap.Modal.getInstance(document.getElementById('promptEditorModal'));
      modal?.hide();

      // Trigger conversion
      multiConvert();
    });

    // Reset to default button
    document.getElementById('resetPromptBtn')?.addEventListener('click', function() {
      if (confirm('Are you sure you want to reset all prompts (Fast, Automatic, and Thorough) to defaults? This will overwrite your custom prompts.')) {
        const rollback = snapshotPrimaryPromptStorage();
        let agentResetPersisted = true;
        if (root.Elab2ArcAgent && typeof root.Elab2ArcAgent.resetCustomAgentPrompts === 'function') {
          const agentResetRes = root.Elab2ArcAgent.resetCustomAgentPrompts();
          agentResetPersisted = agentResetRes?.persisted !== false;
        } else {
          try {
            localStorage.removeItem(AGENT_PROMPTS_STORAGE_KEY);
          } catch (_) {
            agentResetPersisted = false;
          }
        }
        if (!agentResetPersisted) {
          rollback({ includeHistory: true });
          showErrorToast('Browser storage is full — could not reset prompts. Delete old versions or free site storage.');
          return;
        }
        const resetRes = savePromptToStorage(DEFAULT_PROMPT, { hybridFastSystemPrompt: null, agentSystemPrompt: null });
        if (!resetRes.promptSaved) {
          rollback({ includeHistory: true });
          showErrorToast('Browser storage is full — could not reset prompts. Delete old versions or free site storage.');
          return;
        }

        document.getElementById('systemRoleInput').value = DEFAULT_PROMPT.systemRole;
        document.getElementById('jsonSchemaInput').value = DEFAULT_PROMPT.jsonSchema;
        document.getElementById('extractionRulesInput').value = DEFAULT_PROMPT.extractionRules;
        document.getElementById('examplesInput').value = DEFAULT_PROMPT.examples;

        const defaults = getDefaultAgentPrompts();
        populateAgentPromptInputs(defaults);
        updateFullPromptPreview();

        const storageWarn = formatStorageHistoryWarning('Prompts reset', resetRes.historySaved, resetRes.prunedCount);
        if (storageWarn) {
          showWarningToast(storageWarn);
        }

        // Show feedback
        const btn = this;
        const originalText = btn.textContent;
        btn.textContent = resetRes.historySaved ? 'Reset Complete!' : 'Reset (no history)';
        setTimeout(() => {
          btn.textContent = originalText;
        }, 2000);
      }
    });

    // Export function to get custom prompt for use in llm-service.js
    window.getCustomPromptSections = function() {
      return loadPromptFromStorage();
    };

    // ========== VERSION HISTORY UI HANDLERS ==========

    /**
     * Render version history list
     */
    function renderVersionHistoryList() {
      const versionList = document.getElementById('promptVersionList');
      const emptyState = document.getElementById('emptyVersionState');

      if (!versionList) return;

      const history = loadPromptHistory();

      if (history.length === 0) {
        versionList.innerHTML = '';
        if (emptyState) emptyState.style.display = 'block';
        return;
      }

      if (emptyState) emptyState.style.display = 'none';

      // Render version cards with compact horizontal layout
      versionList.innerHTML = history.map((version, index) => {
        const timestamp = new Date(version.timestamp);
        const dateStr = timestamp.toLocaleDateString() + ', ' + timestamp.toLocaleTimeString();
        const isFirst = index === 0;
        const versionNumber = history.length - index;
        // Named versions (e.g. "DeepSeek (Recommended Default)") were only
        // ever stored, never rendered - the description sat in a data
        // attribute nobody looked at, making named versions indistinguishable
        // from generic auto-timestamped ones in this list. Auto-generated
        // "Saved on <date>" descriptions are suppressed here since dateStr
        // is already shown right next to it - only a real custom label adds
        // information.
        const rawDesc = version.description || '';
        const hasCustomLabel = rawDesc && !rawDesc.startsWith('Saved on ');
        const escapedDesc = hasCustomLabel ? escapeHtml(rawDesc) : '';

        return `
          <div class="list-group-item" data-version-id="${version.promptId}" data-version-number="${versionNumber}" data-version-date="${dateStr}" data-version-desc="${escapedDesc}">
            <div class="d-flex w-100 justify-content-between align-items-center gap-2">
              <div class="d-flex align-items-center gap-2 flex-grow-1 flex-wrap">
                <strong class="text-nowrap">Version ${versionNumber}</strong>
                ${isFirst ? '<span class="badge bg-success">Latest</span>' : ''}
                ${escapedDesc ? `<span class="badge bg-info text-dark text-nowrap">${escapedDesc}</span>` : ''}
                <span class="text-muted small text-nowrap">${dateStr}</span>
              </div>
              <div class="btn-group btn-group-sm" role="group">
                <button class="btn btn-outline-primary btn-sm" onclick="viewPromptVersion('${version.promptId}')" title="View this version">
                  View
                </button>
                <button class="btn btn-outline-info btn-sm" onclick="comparePromptVersion('${version.promptId}')" title="Compare with current">
                  Compare
                </button>
                <button class="btn btn-outline-success btn-sm" onclick="restorePromptVersionUI('${version.promptId}')" title="Restore this version">
                  Restore
                </button>
                <button class="btn btn-outline-secondary btn-sm" onclick="exportPromptVersionUI('${version.promptId}')" title="Export as JSON">
                  Export
                </button>
                ${!isFirst ? `<button class="btn btn-outline-danger btn-sm" onclick="deletePromptVersionUI('${version.promptId}')" title="Delete this version">Delete</button>` : ''}
              </div>
            </div>
          </div>
        `;
      }).join('');

      // Update version count display
      updateVersionCount();
    }

    /**
     * Update version count display
     */
    function updateVersionCount() {
      const countDisplay = document.getElementById('versionCountDisplay');
      if (!countDisplay) return;

      const allItems = document.querySelectorAll('#promptVersionList .list-group-item');
      const visibleItems = Array.from(allItems).filter(item => item.style.display !== 'none');
      const totalCount = allItems.length;

      if (visibleItems.length === totalCount) {
        countDisplay.textContent = `${totalCount} version${totalCount !== 1 ? 's' : ''}`;
      } else {
        countDisplay.textContent = `Showing ${visibleItems.length} of ${totalCount} versions`;
      }
    }

    /**
     * Filter version list based on search query
     * @param {string} query - Search query
     */
    function filterVersionList(query) {
      const versionItems = document.querySelectorAll('#promptVersionList .list-group-item');
      const searchLower = query.toLowerCase().trim();

      if (!searchLower) {
        // Show all items if search is empty
        versionItems.forEach(item => item.style.display = '');
        updateVersionCount();
        return;
      }

      versionItems.forEach(item => {
        const versionNumber = item.dataset.versionNumber || '';
        const versionDate = item.dataset.versionDate || '';
        const versionDesc = item.dataset.versionDesc || '';

        const searchText = `${versionNumber} ${versionDate} ${versionDesc}`.toLowerCase();

        if (searchText.includes(searchLower)) {
          item.style.display = '';
        } else {
          item.style.display = 'none';
        }
      });

      updateVersionCount();
    }

    function formatVersionTextForInspector(sections, agentPrompts, includeAgentPrompts) {
      const blocks = [
        `=== SYSTEM ROLE ===\n${String(sections?.systemRole || '')}`,
        `=== JSON SCHEMA ===\n${String(sections?.jsonSchema || '')}`,
        `=== EXTRACTION RULES ===\n${String(sections?.extractionRules || '')}`,
        `=== EXAMPLES ===\n${String(sections?.examples || '')}`
      ];
      if (includeAgentPrompts && agentPrompts) {
        const defaults = getDefaultAgentPrompts();
        blocks.push(`=== AUTOMATIC (HYBRID_FAST) SYSTEM PROMPT ===\n${String(agentPrompts.hybridFastSystemPrompt || defaults.hybridFastSystemPrompt || '')}`);
        blocks.push(`=== THOROUGH (AGENTIC) SYSTEM PROMPT ===\n${String(agentPrompts.agentSystemPrompt || defaults.agentSystemPrompt || '')}`);
      }
      return blocks.join('\n\n');
    }

    /**
     * View a specific prompt version (show in modal/alert)
     */
    window.viewPromptVersion = function(promptId) {
      const history = loadPromptHistory();
      const version = history.find(v => v.promptId === promptId);

      if (version) {
        const hasAgent = Boolean(version.agentPrompts && typeof version.agentPrompts === 'object');
        const content = formatVersionTextForInspector(version.sections, version.agentPrompts, hasAgent);

        // Create a modal-like display using Bootstrap alert
        const alertDiv = document.createElement('div');
        alertDiv.className = 'alert alert-light border';
        alertDiv.style.cssText = 'max-height: 500px; overflow-y: auto; white-space: pre-wrap; font-family: monospace; font-size: 12px;';
        alertDiv.textContent = content;

        const container = document.getElementById('diffOutputContainer');
        container.innerHTML = '';
        container.appendChild(alertDiv);

        document.getElementById('diffViewerSection').style.display = 'block';
      }
    };

    /**
     * Compare prompt version with current
     */
    window.comparePromptVersion = function(promptId) {
      try {
        const history = loadPromptHistory();
        const version = history.find(v => v.promptId === promptId);
        const current = loadPromptFromStorage();

        if (!version) {
          showWarningToast('Version not found');
          return;
        }

        // Check if Diff library is available
        if (!window.Diff) {
          showWarningToast('Diff library not loaded. Please refresh the page.');
          return;
        }

        // Create unified diff for full prompt (only include Automatic/Thorough when the snapshot tracks them)
        const currentAgent = loadAgentPromptsFromStorage();
        const hasVersionAgent = Boolean(version.agentPrompts && typeof version.agentPrompts === 'object');
        const includeAgent = hasVersionAgent;
        const oldText = includeAgent
          ? formatVersionTextForInspector(version.sections, version.agentPrompts, true)
          : getVersionFullPrompt(version);
        const newText = includeAgent
          ? formatVersionTextForInspector(current, currentAgent, true)
          : assembleFullPrompt(current);

        const diff = window.Diff.createPatch(
          'prompt.txt',
          oldText,
          newText,
          `Version ${new Date(version.timestamp).toLocaleString()}`,
          'Current Version'
        );

        // Render with diff2html
        const diffContainer = document.getElementById('diffOutputContainer');

        if (window.Diff2HtmlUI) {
          const diff2htmlUi = new window.Diff2HtmlUI(diffContainer, diff, {
            drawFileList: false,
            matching: 'lines',
            outputFormat: 'side-by-side',
            highlight: true
          });
          diff2htmlUi.draw();
        } else {
          // Fallback: simple text display
          diffContainer.innerHTML = `<pre style="white-space: pre-wrap; font-size: 12px;">${diff}</pre>`;
        }

        document.getElementById('diffViewerSection').style.display = 'block';
      } catch (error) {
        console.error('[Version History] Error comparing versions:', error);
        showErrorToast('Error comparing versions. Check console for details.');
      }
    };

    /**
     * Restore prompt version with confirmation
     */
    window.restorePromptVersionUI = function(promptId) {
      const history = loadPromptHistory();
      const version = history.find(v => v.promptId === promptId);

      if (!version) {
        showWarningToast('Version not found');
        return;
      }

      const timestamp = new Date(version.timestamp).toLocaleString();
      if (confirm(`Restore prompt version from ${timestamp}?\n\nThis will replace your current prompt.`)) {
        const success = restorePromptVersion(promptId, { silent: true });

        if (success) {
          showSuccessToast('Version restored successfully!');
          // Refresh the version list
          renderVersionHistoryList();
        } else {
          showErrorToast('Error restoring version — browser storage may be full. Delete old versions or free site storage and try again.');
        }
      }
    };

    /**
     * Export prompt version as JSON
     */
    window.exportPromptVersionUI = function(promptId) {
      exportPromptVersion(promptId);
    };

    /**
     * Delete prompt version with confirmation
     */
    window.deletePromptVersionUI = function(promptId) {
      const history = loadPromptHistory();
      const version = history.find(v => v.promptId === promptId);

      if (!version) {
        showWarningToast('Version not found');
        return;
      }

      const timestamp = new Date(version.timestamp).toLocaleString();
      if (confirm(`Delete prompt version from ${timestamp}?\n\nThis action cannot be undone.`)) {
        const success = deletePromptVersion(promptId);

        if (success) {
          // Refresh the version list
          renderVersionHistoryList();
          // Hide diff viewer if it was showing the deleted version
          document.getElementById('diffViewerSection').style.display = 'none';
        } else {
          showErrorToast('Error deleting version. Please try again.');
        }
      }
    };

    /**
     * Export all prompt versions as a single JSON file
     */
    function exportAllVersions() {
      try {
        const history = loadPromptHistory();

        if (history.length === 0) {
          showInfoToast('No version history to export.');
          return;
        }

        const exportData = {
          exportedAt: new Date().toISOString(),
          exportedBy: 'elab2arc-prompt-editor',
          versionCount: history.length,
          versions: history.map(v => ({ ...v, fullPrompt: getVersionFullPrompt(v) }))
        };

        const json = JSON.stringify(exportData, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = url;
        a.download = `prompt-history-all-${Date.now()}.json`;
        a.click();

        URL.revokeObjectURL(url);
        console.log('[Prompt History] Exported all versions:', history.length);
        return true;
      } catch (error) {
        console.error('[Prompt History] Error exporting all versions:', error);
        showErrorToast('Error exporting versions. Check console for details.');
        return false;
      }
    }

    /**
     * Import a single prompt version from JSON file
     * @param {File} file - JSON file to import
     */
    function importSingleVersion(file) {
      try {
        const reader = new FileReader();

        reader.onload = function(e) {
          let importedData;
          try {
            importedData = JSON.parse(e.target.result);
          } catch (parseError) {
            console.error('[Prompt History] Error parsing imported file:', parseError);
            showErrorToast('Error parsing JSON file. Please check the file format.');
            return;
          }

          // Validate structure
          if (!importedData.promptId || !importedData.sections) {
            showErrorToast('Invalid prompt version file. Missing required fields.');
            return;
          }

          // Load existing history
          let history = loadPromptHistory();

          // Check if this version already exists
          const existingIndex = history.findIndex(v => v.promptId === importedData.promptId);
          if (existingIndex >= 0) {
            if (!confirm('A version with this ID already exists. Replace it?')) {
              return;
            }
            // Remove existing version
            history.splice(existingIndex, 1);
          }

          // Add imported version at the beginning
          history.unshift(importedData);

          // Persist compacted history with quota pruning
          const saveRes = persistPromptHistory(history);
          if (!saveRes.ok) {
            console.error('[Prompt History] Error saving imported version:', saveRes.error);
            showErrorToast('Browser storage is full — could not import prompt version. Delete old versions or free site storage.');
            return;
          }
          if (saveRes.prunedCount > 0) {
            showWarningToast(`Browser storage nearly full — removed ${saveRes.prunedCount} older prompt history version(s) to make room.`);
          }

          console.log('[Prompt History] Imported single version:', importedData.promptId);
          showSuccessToast('Version imported successfully!');

          // Refresh the version list
          renderVersionHistoryList();
        };

        reader.readAsText(file);
      } catch (error) {
        console.error('[Prompt History] Error importing single version:', error);
        showErrorToast('Error importing version. Check console for details.');
      }
    }

    /**
     * Import all prompt versions from JSON file (with auto-backup)
     * @param {File} file - JSON file to import
     */
    function importAllVersions(file) {
      try {
        const reader = new FileReader();

        reader.onload = function(e) {
          let importedData;
          try {
            importedData = JSON.parse(e.target.result);
          } catch (parseError) {
            console.error('[Prompt History] Error parsing imported file:', parseError);
            showErrorToast('Error parsing JSON file. Please check the file format.');
            return;
          }

          // Validate structure
          if (!importedData.versions || !Array.isArray(importedData.versions)) {
            showErrorToast('Invalid prompt history file. Missing or invalid "versions" array.');
            return;
          }

          // Confirm replacement
          const currentHistory = loadPromptHistory();
          if (currentHistory.length > 0) {
            const confirmMsg = `This will replace your current ${currentHistory.length} version(s) with ${importedData.versions.length} imported version(s).\n\nYour current history will be automatically downloaded as a backup.\n\nContinue?`;
            if (!confirm(confirmMsg)) {
              return;
            }

            // Auto-backup current history before replacing
            const backupData = {
              exportedAt: new Date().toISOString(),
              exportedBy: 'elab2arc-prompt-editor-auto-backup',
              versionCount: currentHistory.length,
              versions: currentHistory.map(v => ({ ...v, fullPrompt: getVersionFullPrompt(v) }))
            };

            const backupJson = JSON.stringify(backupData, null, 2);
            const backupBlob = new Blob([backupJson], { type: 'application/json' });
            const backupUrl = URL.createObjectURL(backupBlob);

            const backupLink = document.createElement('a');
            backupLink.href = backupUrl;
            backupLink.download = `prompt-history-backup-${Date.now()}.json`;
            backupLink.click();

            URL.revokeObjectURL(backupUrl);
            console.log('[Prompt History] Auto-backup created before import');
          }

          // Persist compacted history with quota pruning
          const saveRes = persistPromptHistory(importedData.versions);
          if (!saveRes.ok) {
            console.error('[Prompt History] Error saving imported versions:', saveRes.error);
            showErrorToast('Browser storage is full — could not import prompt versions. Delete old versions or free site storage.');
            return;
          }
          if (saveRes.prunedCount > 0) {
            showWarningToast(`Browser storage nearly full — removed ${saveRes.prunedCount} older prompt history version(s) to make room.`);
          }

          console.log('[Prompt History] Imported all versions:', saveRes.savedCount);
          showSuccessToast(`Successfully imported ${saveRes.savedCount} version(s)!${currentHistory.length > 0 ? '<br><br>Your previous history has been downloaded as a backup.' : ''}`);

          // Refresh the version list
          renderVersionHistoryList();
        };

        reader.readAsText(file);
      } catch (error) {
        console.error('[Prompt History] Error importing all versions:', error);
        showErrorToast('Error importing versions. Check console for details.');
      }
    }

    // Load version history when Version History tab is shown
    document.getElementById('versionHistory-tab')?.addEventListener('shown.bs.tab', function() {
      renderVersionHistoryList();

      // Check if this is the first time viewing version history
      const hasVisitedVersionHistory = localStorage.getItem('versionHistoryVisited');
      if (!hasVisitedVersionHistory) {
        // Show welcome message for version history
        const versionWelcome = document.getElementById('versionHistoryWelcome');
        if (versionWelcome) {
          versionWelcome.style.display = 'block';
        }
        // Mark as visited
        localStorage.setItem('versionHistoryVisited', 'true');
      }
    });

    // Close diff viewer button
    document.getElementById('closeDiffBtn')?.addEventListener('click', function() {
      document.getElementById('diffViewerSection').style.display = 'none';
    });

    // Search input event listener
    document.getElementById('versionSearchInput')?.addEventListener('input', function(e) {
      filterVersionList(e.target.value);
    });

    // Export All button
    document.getElementById('exportAllVersionsBtn')?.addEventListener('click', function() {
      exportAllVersions();
    });

    // Import Single button
    document.getElementById('importSingleVersionBtn')?.addEventListener('click', function() {
      document.getElementById('importSingleFileInput')?.click();
    });

    // Import All button
    document.getElementById('importAllVersionsBtn')?.addEventListener('click', function() {
      document.getElementById('importAllFileInput')?.click();
    });

    // File input handlers
    document.getElementById('importSingleFileInput')?.addEventListener('change', function(e) {
      const file = e.target.files[0];
      if (file) {
        importSingleVersion(file);
        // Reset file input
        e.target.value = '';
      }
    });

    document.getElementById('importAllFileInput')?.addEventListener('change', function(e) {
      const file = e.target.files[0];
      if (file) {
        importAllVersions(file);
        // Reset file input
        e.target.value = '';
      }
    });

    // ========== OPT-IN MEMORY & PROMPT HISTORY TAB ==========

    function getAgentMemoryStore() {
      return root.Elab2ArcAgentSessionStore && typeof root.Elab2ArcAgentSessionStore.getLearnedInstructions === 'function'
        ? root.Elab2ArcAgentSessionStore
        : null;
    }

    function persistPromptEditorProjectMemory(store) {
      if (!store || typeof store.saveProjectMemoryToArcMemfs !== 'function') return;
      const activeFs = (root.FS && root.FS.fs) || root.fs || null;
      if (!activeFs) return;
      const meta = typeof store.getActiveProjectMemoryMeta === 'function' ? store.getActiveProjectMemoryMeta() : null;
      let gitRoot = meta && meta.gitRoot ? String(meta.gitRoot) : '';
      if (!gitRoot) {
        const arcName = String(
          root.Elab2ArcAppState?.getSelectedArcName?.()
          || document.getElementById('arcNameInput')?.value
          || ''
        ).trim();
        if (arcName) {
          const cand = arcName.endsWith('/') ? arcName : `${arcName}/`;
          try {
            if (typeof activeFs.existsSync === 'function' && activeFs.existsSync(cand)) {
              gitRoot = cand;
            }
          } catch (_) {}
        }
      }
      if (gitRoot) {
        try {
          store.saveProjectMemoryToArcMemfs({ fs: activeFs, gitRoot });
        } catch (err) {
          console.warn('[Prompt Memory] Could not persist project memory to ARC:', err);
        }
      }
    }

    function formatWarningImpactBadge(item) {
      if (!item || typeof item !== 'object') return null;
      if (typeof item.warningsBefore === 'number' && typeof item.warningsAfter === 'number') {
        const delta = item.warningsAfter - item.warningsBefore;
        if (delta < 0) {
          return {
            text: `✓ ${item.warningsBefore}→${item.warningsAfter} warnings (${delta})`,
            cls: 'badge bg-success-subtle text-success-emphasis border'
          };
        }
        if (item.warningsAfter === 0) {
          return {
            text: '✓ 0 warnings',
            cls: 'badge bg-success-subtle text-success-emphasis border'
          };
        }
        if (delta > 0) {
          return {
            text: `⚠ ${item.warningsBefore}→${item.warningsAfter} warnings (+${delta})`,
            cls: 'badge bg-warning-subtle text-warning-emphasis border'
          };
        }
        return {
          text: `${item.warningsAfter} warning${item.warningsAfter === 1 ? '' : 's'}`,
          cls: 'badge bg-secondary-subtle text-secondary border'
        };
      }
      if (item.warningNote) {
        const isImproved = typeof item.warningDelta === 'number' && item.warningDelta < 0;
        return {
          text: String(item.warningNote),
          cls: isImproved
            ? 'badge bg-success-subtle text-success-emphasis border'
            : 'badge bg-info-subtle text-info-emphasis border'
        };
      }
      return null;
    }

    function buildMemoryRuleRow(rule, store) {
      const isProject = rule.scope === 'project';
      const card = document.createElement('div');
      card.className = `prompt-memory-item border rounded p-2 mb-2 bg-white ${isProject ? 'scope-project' : 'scope-personal'}`;
      card.dataset.memoryId = String(rule.id || '');
      card.dataset.memoryScope = isProject ? 'project' : 'personal';

      const header = document.createElement('div');
      header.className = 'd-flex flex-wrap align-items-center justify-content-between gap-1 mb-1';

      const badgesWrap = document.createElement('div');
      badgesWrap.className = 'd-flex flex-wrap align-items-center gap-1';
      const scopeBadge = document.createElement('span');
      scopeBadge.className = `badge ${isProject ? 'bg-success-subtle text-success-emphasis border' : 'bg-info-subtle text-info-emphasis border'}`;
      scopeBadge.textContent = isProject ? 'Project (ARC)' : 'Personal (Browser)';
      badgesWrap.appendChild(scopeBadge);

      const impact = formatWarningImpactBadge(rule);
      if (impact) {
        const impactBadge = document.createElement('span');
        impactBadge.className = impact.cls;
        impactBadge.textContent = impact.text;
        badgesWrap.appendChild(impactBadge);
      }

      const actions = document.createElement('div');
      actions.className = 'd-flex align-items-center gap-1';

      if (typeof store.setLearnedInstructionScope === 'function') {
        const scopeBtn = document.createElement('button');
        scopeBtn.type = 'button';
        scopeBtn.className = 'btn btn-outline-secondary btn-xs prompt-memory-scope-btn';
        scopeBtn.textContent = isProject ? '→ Personal' : '→ Project ARC';
        scopeBtn.title = isProject
          ? 'Move rule to Personal (browser localStorage only)'
          : 'Move rule to Project ARC (elab2arc-metadata/project-memory.json)';
        scopeBtn.addEventListener('click', () => {
          const nextScope = isProject ? 'personal' : 'project';
          store.setLearnedInstructionScope(rule.id, nextScope);
          persistPromptEditorProjectMemory(store);
          renderPromptMemoryTab();
          updateFullPromptPreview();
        });
        actions.appendChild(scopeBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-outline-danger btn-xs prompt-memory-delete-btn';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => {
        store.deleteLearnedInstruction?.(rule.id);
        persistPromptEditorProjectMemory(store);
        renderPromptMemoryTab();
        updateFullPromptPreview();
      });
      actions.appendChild(delBtn);

      header.append(badgesWrap, actions);

      const editRow = document.createElement('div');
      editRow.className = 'd-flex align-items-center gap-1';
      const editInput = document.createElement('input');
      editInput.type = 'text';
      editInput.className = 'form-control form-control-sm prompt-memory-edit-input';
      editInput.value = String(rule.instruction || '');
      editInput.setAttribute('aria-label', 'Edit memory rule');

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn-outline-primary btn-xs prompt-memory-save-btn flex-shrink-0';
      saveBtn.textContent = 'Save';
      const commitEdit = () => {
        const nextText = editInput.value.trim();
        if (!nextText) {
          showWarningToast('Memory rule cannot be empty.');
          editInput.value = String(rule.instruction || '');
          return;
        }
        if (typeof store.updateLearnedInstruction === 'function') {
          store.updateLearnedInstruction(rule.id, { instruction: nextText });
          persistPromptEditorProjectMemory(store);
          updateFullPromptPreview();
          showSuccessToast('Memory rule updated.');
          renderPromptMemoryTab();
        }
      };
      saveBtn.addEventListener('click', commitEdit);
      editInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitEdit();
        }
      });

      editRow.append(editInput, saveBtn);
      card.append(header, editRow);

      const metaParts = [rule.entryTitle, rule.quotesSummary].filter(Boolean);
      if (metaParts.length > 0) {
        const metaLine = document.createElement('div');
        metaLine.className = 'small text-muted mt-1 text-truncate';
        metaLine.textContent = metaParts.join(' · ');
        card.appendChild(metaLine);
      }

      return card;
    }

    function buildPromptHistoryRow(item, store, activeRuleIds) {
      const card = document.createElement('div');
      card.className = 'prompt-memory-history-item border rounded p-2 mb-2 bg-light';
      card.dataset.historyId = String(item.id || '');

      const textEl = document.createElement('div');
      textEl.className = 'small fw-medium text-dark mb-1';
      textEl.textContent = String(item.text || '');
      card.appendChild(textEl);

      const metaRow = document.createElement('div');
      metaRow.className = 'd-flex flex-wrap align-items-center justify-content-between gap-1';

      const infoWrap = document.createElement('div');
      infoWrap.className = 'd-flex flex-wrap align-items-center gap-1';
      const impact = formatWarningImpactBadge(item);
      if (impact) {
        const badge = document.createElement('span');
        badge.className = impact.cls;
        badge.textContent = impact.text;
        infoWrap.appendChild(badge);
      }
      if (item.entryTitle) {
        const entrySpan = document.createElement('span');
        entrySpan.className = 'small text-muted';
        entrySpan.textContent = String(item.entryTitle).slice(0, 48);
        infoWrap.appendChild(entrySpan);
      }

      const btnWrap = document.createElement('div');
      btnWrap.className = 'd-flex flex-wrap align-items-center gap-1';
      const alreadySaved = Boolean(item.savedToMemoryId && activeRuleIds.has(item.savedToMemoryId));
      if (alreadySaved) {
        const savedBadge = document.createElement('span');
        savedBadge.className = 'badge bg-success-subtle text-success-emphasis border';
        savedBadge.textContent = item.savedScope === 'project' ? '✓ In Project Memory' : '✓ In Personal Memory';
        btnWrap.appendChild(savedBadge);
      } else if (typeof store.promotePromptHistoryToMemory === 'function') {
        const addPersonalBtn = document.createElement('button');
        addPersonalBtn.type = 'button';
        addPersonalBtn.className = 'btn btn-outline-primary btn-xs prompt-history-save-personal-btn';
        addPersonalBtn.textContent = '+ Personal';
        addPersonalBtn.title = 'Save this prompt to Personal browser memory';
        addPersonalBtn.addEventListener('click', () => {
          store.promotePromptHistoryToMemory(item.id, { scope: 'personal' });
          renderPromptMemoryTab();
          updateFullPromptPreview();
        });

        const addProjectBtn = document.createElement('button');
        addProjectBtn.type = 'button';
        addProjectBtn.className = 'btn btn-outline-success btn-xs prompt-history-save-project-btn';
        addProjectBtn.textContent = '+ Project ARC';
        addProjectBtn.title = 'Save this prompt to Project ARC memory (elab2arc-metadata/project-memory.json)';
        addProjectBtn.addEventListener('click', () => {
          store.promotePromptHistoryToMemory(item.id, { scope: 'project' });
          persistPromptEditorProjectMemory(store);
          renderPromptMemoryTab();
          updateFullPromptPreview();
        });
        btnWrap.append(addPersonalBtn, addProjectBtn);
      }

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'btn btn-link btn-xs text-muted p-0 px-1 text-decoration-none';
      rmBtn.textContent = '×';
      rmBtn.title = 'Remove from prompt history';
      rmBtn.setAttribute('aria-label', 'Remove from prompt history');
      rmBtn.addEventListener('click', () => {
        store.deletePromptHistoryItem?.(item.id);
        renderPromptMemoryTab();
      });
      btnWrap.appendChild(rmBtn);

      metaRow.append(infoWrap, btnWrap);
      card.appendChild(metaRow);
      return card;
    }

    function renderPromptMemoryTab() {
      const store = getAgentMemoryStore();
      const rules = store ? store.getLearnedInstructions() : [];
      const history = store && typeof store.getPromptHistory === 'function' ? store.getPromptHistory() : [];

      const tabBadge = document.getElementById('promptMemoryTabBadge');
      if (tabBadge) tabBadge.textContent = String(rules.length);
      const countText = document.getElementById('promptMemoryCountText');
      if (countText) countText.textContent = String(rules.length);
      const histCountText = document.getElementById('promptMemoryHistoryCountText');
      if (histCountText) histCountText.textContent = String(history.length);

      const clearMemBtn = document.getElementById('promptMemoryClearAllBtn');
      if (clearMemBtn) clearMemBtn.disabled = rules.length === 0;
      const clearHistBtn = document.getElementById('promptMemoryHistoryClearBtn');
      if (clearHistBtn) clearHistBtn.disabled = history.length === 0;

      const listEl = document.getElementById('promptMemoryList');
      if (listEl) {
        if (rules.length === 0) {
          const empty = document.createElement('p');
          empty.className = 'text-muted small mb-0';
          empty.textContent = 'No saved memory rules yet. Add one above or promote a prompt from Recent Prompts Used.';
          listEl.replaceChildren(empty);
        } else {
          listEl.replaceChildren(...rules.map((r) => buildMemoryRuleRow(r, store)));
        }
      }

      const histListEl = document.getElementById('promptMemoryHistoryList');
      if (histListEl) {
        if (history.length === 0) {
          const empty = document.createElement('p');
          empty.className = 'text-muted small mb-0';
          empty.textContent = 'Prompts you enter during conversions or refinements appear here so you can explicitly save helpful ones to memory.';
          histListEl.replaceChildren(empty);
        } else {
          const activeRuleIds = new Set(rules.map((r) => r.id));
          histListEl.replaceChildren(...history.map((item) => buildPromptHistoryRow(item, store, activeRuleIds)));
        }
      }
    }

    function openPromptEditorMemoryTab() {
      const modalEl = document.getElementById('promptEditorModal');
      if (modalEl && root.bootstrap?.Modal) {
        root.bootstrap.Modal.getOrCreateInstance(modalEl).show();
      }
      const memTab = document.getElementById('promptMemory-tab');
      if (memTab && root.bootstrap?.Tab) {
        root.bootstrap.Tab.getOrCreateInstance(memTab).show();
      }
      renderPromptMemoryTab();
    }

    function handleAddPromptMemoryRule() {
      const inputEl = document.getElementById('promptMemoryNewInput');
      const scopeEl = document.getElementById('promptMemoryNewScope');
      const store = getAgentMemoryStore();
      if (!inputEl || !store) return;
      const text = inputEl.value.trim();
      if (!text) {
        showWarningToast('Enter a memory rule first.');
        inputEl.focus();
        return;
      }
      const scope = scopeEl && scopeEl.value === 'project' ? 'project' : 'personal';
      store.recordLearnedInstruction({
        instruction: text,
        scope,
        phase: 'prompt_editor'
      });
      if (scope === 'project') persistPromptEditorProjectMemory(store);
      inputEl.value = '';
      renderPromptMemoryTab();
      updateFullPromptPreview();
      showSuccessToast(`Saved rule to ${scope === 'project' ? 'Project (ARC)' : 'Personal (Browser)'} memory.`);
    }

    document.getElementById('promptMemoryAddBtn')?.addEventListener('click', handleAddPromptMemoryRule);
    document.getElementById('promptMemoryNewInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleAddPromptMemoryRule();
      }
    });
    document.getElementById('promptMemoryClearAllBtn')?.addEventListener('click', () => {
      const store = getAgentMemoryStore();
      if (!store) return;
      store.clearLearnedInstructions?.();
      persistPromptEditorProjectMemory(store);
      renderPromptMemoryTab();
      updateFullPromptPreview();
    });
    document.getElementById('promptMemoryHistoryClearBtn')?.addEventListener('click', () => {
      const store = getAgentMemoryStore();
      if (!store) return;
      store.clearPromptHistory?.();
      renderPromptMemoryTab();
    });
    document.getElementById('promptMemory-tab')?.addEventListener('shown.bs.tab', renderPromptMemoryTab);

    const initialMemStore = getAgentMemoryStore();
    if (initialMemStore && typeof initialMemStore.subscribe === 'function') {
      initialMemStore.subscribe((ev) => {
        if (!ev || ev.type === 'learned' || ev.type === 'prompt_history' || ev.type === 'project_memory') {
          const tabBadge = document.getElementById('promptMemoryTabBadge');
          if (tabBadge) tabBadge.textContent = String(initialMemStore.getLearnedInstructions().length);
          const pane = document.getElementById('promptMemory');
          const activeEl = document.activeElement;
          const isEditingRule = Boolean(activeEl && activeEl.classList?.contains('prompt-memory-edit-input'));
          if (pane && pane.classList.contains('active') && !isEditingRule) {
            renderPromptMemoryTab();
          }
        }
      });
    }
    renderPromptMemoryTab();
    root.openPromptEditorMemoryTab = openPromptEditorMemoryTab;

    // ========== END OPT-IN MEMORY & PROMPT HISTORY TAB ==========

    // ========== END VERSION HISTORY UI HANDLERS ==========

    root.Elab2ArcPromptEditor = {
      DEFAULT_PROMPT,
      DEFAULT_PROMPT_V3,
      DEFAULT_PROMPT_V4,
      DEFAULT_PROMPT_V5,
      KNOWN_DEFAULT_PROMPTS,
      PROMPT_SEED_VERSION,
      loadPromptFromStorage,
      savePromptToStorage,
      assembleFullPrompt,
      loadPromptHistory,
      savePromptVersion,
      restorePromptVersion,
      deletePromptVersion,
      comparePrompts,
      runPromptSeedMigration,
      renderPromptMemoryTab,
      openPromptEditorMemoryTab,
      getDefaultAgentPrompts,
      loadAgentPromptsFromStorage,
      saveAgentPromptsToStorage,
      updateFullPromptPreview
    };
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initPromptEditorModule);
    } else {
      initPromptEditorModule();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
