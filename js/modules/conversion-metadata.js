// =============================================================================
// CONVERSION METADATA MODULE
// Tracks and saves LLM conversion process data for troubleshooting
// =============================================================================

(function(window) {
  'use strict';

  const DEFAULT_TOOL_VERSION = '2026-12-21-0c4f143';
  const DEFAULT_GIT_COMMIT = '0c4f143';
  const DEFAULT_REPOSITORY_URL = 'https://github.com/nfdi4plants/elab2arc';

  function clonePromptMetadata(prompt) {
    if (!prompt || typeof prompt !== 'object') return null;
    return {
      ...prompt,
      ...(Array.isArray(prompt.tools) ? { tools: [...prompt.tools] } : {})
    };
  }

  /**
   * Resolve the prompt metadata that was actually sent to the LLM across all modes:
   * hybrid_fast, hybrid_fast_custom, agentic, agentic_custom, oneshot_fallback,
   * oneshot_default, oneshot_custom, or raw.
   * Never misattributes the one-shot Prompt Editor sections to hybrid_fast or agentic runs.
   * @param {Object} [options]
   * @returns {Object|null}
   */
  function resolvePromptMetadata(options = {}) {
    const {
      llmEnabled = false,
      llmMode = null,
      agentReport = null,
      telemetry = null,
      customPromptSections = null
    } = options || {};
    if (!llmEnabled) return null;
    if (agentReport && agentReport.prompt && agentReport.prompt.full) {
      return clonePromptMetadata(agentReport.prompt);
    }
    if (telemetry && telemetry.prompt && telemetry.prompt.full) {
      return clonePromptMetadata(telemetry.prompt);
    }
    if (customPromptSections && llmMode !== 'hybrid_fast' && llmMode !== 'agentic') {
      const systemRole = String(customPromptSections.systemRole || '');
      const jsonSchema = String(customPromptSections.jsonSchema || '');
      const extractionRules = String(customPromptSections.extractionRules || '');
      const examples = String(customPromptSections.examples || '');
      return {
        source: 'oneshot_custom_editor',
        systemRole,
        jsonSchema,
        extractionRules,
        examples,
        full: [systemRole, jsonSchema, extractionRules, examples].filter(Boolean).join('\n\n')
      };
    }
    return {
      source: llmMode || 'unknown',
      systemRole: '',
      jsonSchema: '',
      extractionRules: '',
      examples: '',
      full: ''
    };
  }

  /**
   * Generate a simple UUID v4
   * @returns {string} - UUID string
   */
  function generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
      const r = Math.random() * 16 | 0;
      const v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    });
  }

  /**
   * Create comprehensive conversion metadata
   * @param {Object} options - All conversion data
   * @returns {Object} - Structured metadata object
   */
  function createConversionMetadata(options) {
    const {
      // Source information
      elabftw = {},

      // LLM information
      llmEnabled = false,
      llmProvider = null,
      llmMode = null,
      llmModel = null,
      llmModelUsed = null,
      prompt = null,
      promptSections = null,
      fullPrompt = null,
      apiParams = {},
      chunkInfo = {},
      tokenInfo = {},

      // Results
      results = {},

      // File paths
      files = {},

      // Optional compact agentic conversation trace (storage-bounded <= 16 KB)
      agentTrace = null,

      // Optional tool version info override
      tool = null,

      // Timing
      startTime = null,
      endTime = null
    } = options;

    const conversionId = generateUUID();
    const timestamp = new Date().toISOString();

    const normalizedApiParams = {
      temperature: apiParams.temperature !== undefined && apiParams.temperature !== null ? apiParams.temperature : 0.1,
      max_tokens: apiParams.max_tokens !== undefined && apiParams.max_tokens !== null ? apiParams.max_tokens : 65536,
      ...(apiParams.context_window !== undefined && apiParams.context_window !== null ? { context_window: apiParams.context_window } : {}),
      ...(apiParams.top_p !== undefined && apiParams.top_p !== null ? { top_p: apiParams.top_p } : {}),
      ...(apiParams.repetition_penalty !== undefined && apiParams.repetition_penalty !== null ? { repetition_penalty: apiParams.repetition_penalty } : {}),
      ...(apiParams.reasoning_effort !== undefined && apiParams.reasoning_effort !== null ? { reasoning_effort: apiParams.reasoning_effort } : {}),
      ...(apiParams.reasoning_split !== undefined ? { reasoning_split: Boolean(apiParams.reasoning_split) } : {}),
      ...(apiParams.thinking && typeof apiParams.thinking === 'object' ? { thinking: { ...apiParams.thinking } } : {}),
      stream: apiParams.stream !== undefined ? Boolean(apiParams.stream) : true
    };

    const normalizedTokens = {
      estimated: Number(tokenInfo.estimated) || 0,
      actual: Number(tokenInfo.actual) || 0,
      ...(Number(tokenInfo.prompt) > 0 ? { prompt: Number(tokenInfo.prompt) } : {}),
      ...(Number(tokenInfo.completion) > 0 ? { completion: Number(tokenInfo.completion) } : {})
    };

    const metadata = {
      conversionId: conversionId,
      timestamp: {
        start: startTime ? new Date(startTime).toISOString() : timestamp,
        end: endTime ? new Date(endTime).toISOString() : timestamp,
        duration: endTime && startTime ? endTime - startTime : 0
      },

      source: {
        elabftw: {
          experimentId: elabftw.experimentId || '',
          title: elabftw.title || '',
          author: elabftw.author || '',
          team: elabftw.team || '',
          instance: elabftw.instance || '',
          type: elabftw.type || 'experiment' // experiment or resource
        }
      },

      llm: llmEnabled ? {
        enabled: true,
        ...(llmProvider ? { provider: llmProvider } : {}),
        ...(llmMode ? { mode: llmMode } : {}),
        model: llmModel || 'unknown',
        modelUsed: llmModelUsed || llmModel || 'unknown',
        prompt: prompt && typeof prompt === 'object' ? (() => {
          const isAgentPrompt = /^(?:hybrid_fast|agentic)/.test(String(prompt.source || ''));
          return {
            ...(prompt.source ? { source: prompt.source } : {}),
            ...(prompt.systemPrompt ? { systemPrompt: prompt.systemPrompt } : {}),
            systemRole: isAgentPrompt ? (prompt.systemRole || '') : (prompt.systemRole || promptSections?.systemRole || ''),
            jsonSchema: isAgentPrompt ? (prompt.jsonSchema || '') : (prompt.jsonSchema || promptSections?.jsonSchema || ''),
            extractionRules: isAgentPrompt ? (prompt.extractionRules || '') : (prompt.extractionRules || promptSections?.extractionRules || ''),
            examples: isAgentPrompt ? (prompt.examples || '') : (prompt.examples || promptSections?.examples || ''),
            ...(prompt.userContextHeader ? { userContextHeader: prompt.userContextHeader } : {}),
            ...(prompt.refinementContext ? { refinementContext: prompt.refinementContext } : {}),
            ...(prompt.userInstruction ? { userInstruction: prompt.userInstruction } : {}),
            ...(Array.isArray(prompt.tools) && prompt.tools.length > 0 ? { tools: [...prompt.tools] } : {}),
            ...(prompt.oneShotFallbackPrompt ? { oneShotFallbackPrompt: prompt.oneShotFallbackPrompt } : {}),
            ...(prompt.usedOneShotFallback ? { usedOneShotFallback: true } : {}),
            ...(prompt.repairPrompt ? { repairPrompt: prompt.repairPrompt } : {}),
            full: prompt.full || fullPrompt || ''
          };
        })() : {
          systemRole: promptSections?.systemRole || '',
          jsonSchema: promptSections?.jsonSchema || '',
          extractionRules: promptSections?.extractionRules || '',
          examples: promptSections?.examples || '',
          full: fullPrompt || ''
        },
        apiParams: normalizedApiParams,
        chunking: {
          required: Boolean(chunkInfo.required),
          chunkCount: Number(chunkInfo.chunkCount) || 1,
          chunkSizes: Array.isArray(chunkInfo.chunkSizes) ? chunkInfo.chunkSizes : []
        },
        tokens: normalizedTokens
      } : {
        enabled: false,
        reason: 'LLM datamap generation was disabled for this conversion'
      },

      results: {
        status: results.status || 'unknown',
        samplesExtracted: results.samplesExtracted || 0,
        protocolsExtracted: results.protocolsExtracted || 0,
        errors: Array.isArray(results.errors) ? results.errors : [],
        warnings: Array.isArray(results.warnings) ? results.warnings : []
      },

      files: {
        protocolPath: files.protocolPath || '',
        isaPath: files.isaPath || '',
        dataFiles: Array.isArray(files.dataFiles) ? files.dataFiles : []
      },

      ...(agentTrace ? { agentTrace } : {}),

      tool: {
        name: (tool && tool.name) || 'elab2arc',
        version: (tool && tool.version) || window.ELAB2ARC_VERSION || window.version || DEFAULT_TOOL_VERSION,
        commit: (tool && tool.commit) || window.ELAB2ARC_GIT_COMMIT || DEFAULT_GIT_COMMIT,
        repository: (tool && tool.repository) || DEFAULT_REPOSITORY_URL,
        coreFile: (tool && tool.coreFile) || 'elab2arc-core20260504.js',
        modules: (tool && Array.isArray(tool.modules)) ? tool.modules : [
          'llm-service20260504.js',
          'arc-agent-20261202.js',
          'entry-extraction-runner.js',
          'conversion-pipeline.js',
          'conversion-metadata.js',
          'isa-generation-20260422-1145.js'
        ]
      }
    };

    return metadata;
  }

  /**
   * Save metadata to ARC filesystem
   * Creates elab2arc-metadata folder and saves metadata JSON files
   * Automatically cleans up old conversions (keeps last 10)
   * @param {Object} metadata - Metadata object
   * @param {string} assayPath - Path to assay folder
   * @returns {Promise<string>} - Path to saved metadata file (conversion-{UUID}.json)
   *
   * Creates two files:
   * - conversion-{UUID}.json: Unique historical record
   * - latest.json: Always contains most recent conversion
   */
  async function saveMetadataToARC(metadata, assayPath) {
    try {
      if (!window.FS || !window.FS.fs) {
        console.warn('[Metadata] window.FS.fs not available, cannot save metadata');
        return null;
      }

      const fs = window.FS.fs;

      // Validate and log the assayPath input
      console.log(`[Metadata] AssayPath parameter received: ${assayPath}`);

      // Create elab2arc-metadata directory if it doesn't exist (visible, not hidden)
      const metadataDir = `${assayPath}/elab2arc-metadata`;
      console.log(`[Metadata] Computed metadata directory: ${metadataDir}`);

      if (!fs.existsSync(metadataDir)) {
        console.log(`[Metadata] Directory does not exist, attempting to create: ${metadataDir}`);

        try {
          fs.mkdirSync(metadataDir, { recursive: true });
        } catch (mkdirError) {
          console.error(`[Metadata] Failed to create directory`);
          console.error(`[Metadata]   AssayPath: ${assayPath}`);
          console.error(`[Metadata]   Target directory: ${metadataDir}`);
          console.error(`[Metadata]   Error:`, mkdirError);
          throw new Error(`Failed to create metadata directory ${metadataDir}: ${mkdirError.message}`);
        }

        // VERIFY directory was created successfully
        if (!fs.existsSync(metadataDir)) {
          console.error(`[Metadata] CRITICAL: Directory creation did not fail but directory does not exist`);
          console.error(`[Metadata]   AssayPath: ${assayPath}`);
          console.error(`[Metadata]   Expected directory: ${metadataDir}`);
          throw new Error(`Directory creation appeared to succeed but directory does not exist: ${metadataDir}`);
        }

        console.log(`[Metadata] ✓ Successfully created and verified directory: ${metadataDir}`);
      } else {
        console.log(`[Metadata] ✓ Directory already exists: ${metadataDir}`);
      }

      // Save primary metadata file with conversion ID
      const metadataFilename = `conversion-${metadata.conversionId}.json`;
      const metadataPath = `${metadataDir}/${metadataFilename}`;
      const metadataJSON = JSON.stringify(metadata, null, 2);

      fs.writeFileSync(metadataPath, metadataJSON, 'utf8');

      // Verify file was written successfully
      if (!fs.existsSync(metadataPath)) {
        throw new Error(`Failed to write metadata file: ${metadataPath}`);
      }
      console.log(`[Metadata] Saved metadata to: ${metadataPath}`);

      // Also save as latest.json for easy access
      const latestPath = `${metadataDir}/latest.json`;
      fs.writeFileSync(latestPath, metadataJSON, 'utf8');

      // Verify latest.json was written
      if (!fs.existsSync(latestPath)) {
        console.warn(`[Metadata] Warning: latest.json not found after write: ${latestPath}`);
      } else {
        console.log(`[Metadata] Saved latest metadata to: ${latestPath}`);
      }

      // Clean up old conversion files (keep last 10 conversions)
      const cleanupStats = cleanupOldConversions(metadataDir, 10);
      if (cleanupStats.deleted > 0) {
        console.log(`[Metadata] Cleanup removed ${cleanupStats.deleted} old conversion(s)`);
      }

      return metadataPath;

    } catch (error) {
      console.error('[Metadata] Error saving metadata:', error);
      return null;
    }
  }

  /**
   * Clean up old conversion files, keeping only the most recent N conversions
   * @param {string} metadataDir - Path to elab2arc-metadata folder
   * @param {number} keepCount - Number of recent conversions to keep (default: 10)
   * @returns {Object} - Cleanup statistics {deleted: number, kept: number}
   */
  function cleanupOldConversions(metadataDir, keepCount = 10) {
    try {
      if (!window.FS || !window.FS.fs) {
        console.warn('[Metadata] window.FS.fs not available, skipping cleanup');
        return { deleted: 0, kept: 0 };
      }

      const fs = window.FS.fs;

      if (!fs.existsSync(metadataDir)) {
        return { deleted: 0, kept: 0 };
      }

      // Get all conversion files (exclude latest.json)
      const files = fs.readdirSync(metadataDir);
      const conversionFiles = files.filter(f => f.startsWith('conversion-') && f.endsWith('.json'));

      // If we have fewer files than the limit, no cleanup needed
      if (conversionFiles.length <= keepCount) {
        console.log(`[Metadata] Cleanup: ${conversionFiles.length} conversion(s), no cleanup needed (limit: ${keepCount})`);
        return { deleted: 0, kept: conversionFiles.length };
      }

      // Parse files to get timestamps
      const filesWithTimestamps = conversionFiles.map(filename => {
        try {
          const filePath = `${metadataDir}/${filename}`;
          const content = fs.readFileSync(filePath, 'utf8');
          const metadata = JSON.parse(content);
          return {
            filename: filename,
            path: filePath,
            timestamp: new Date(metadata.timestamp?.start || 0)
          };
        } catch (error) {
          console.error(`[Metadata] Error reading ${filename} for cleanup:`, error);
          return null;
        }
      }).filter(f => f !== null);

      // Sort by timestamp (newest first)
      filesWithTimestamps.sort((a, b) => b.timestamp - a.timestamp);

      // Determine which files to keep and which to delete
      const filesToKeep = filesWithTimestamps.slice(0, keepCount);
      const filesToDelete = filesWithTimestamps.slice(keepCount);

      // Delete old files
      let deletedCount = 0;
      for (const file of filesToDelete) {
        try {
          fs.unlinkSync(file.path);
          deletedCount++;
          console.log(`[Metadata] Cleanup: Deleted old conversion: ${file.filename}`);
        } catch (error) {
          console.error(`[Metadata] Error deleting ${file.filename}:`, error);
        }
      }

      console.log(`[Metadata] Cleanup: Deleted ${deletedCount} old conversion(s), kept ${filesToKeep.length}`);
      return { deleted: deletedCount, kept: filesToKeep.length };

    } catch (error) {
      console.error('[Metadata] Error during cleanup:', error);
      return { deleted: 0, kept: 0 };
    }
  }

  /**
   * Load conversion history for an assay
   * @param {string} assayPath - Path to assay folder
   * @returns {Array<Object>} - Array of metadata objects
   */
  function loadConversionHistory(assayPath) {
    try {
      if (!window.FS || !window.FS.fs) {
        console.warn('[Metadata] window.FS.fs not available');
        return [];
      }

      const fs = window.FS.fs;
      const metadataDir = `${assayPath}/elab2arc-metadata`;

      if (!fs.existsSync(metadataDir)) {
        return [];
      }

      const files = fs.readdirSync(metadataDir);
      const metadataFiles = files.filter(f => f.startsWith('conversion-') && f.endsWith('.json'));

      const history = metadataFiles.map(filename => {
        try {
          const filePath = `${metadataDir}/${filename}`;
          const content = fs.readFileSync(filePath, 'utf8');
          return JSON.parse(content);
        } catch (error) {
          console.error(`[Metadata] Error loading ${filename}:`, error);
          return null;
        }
      }).filter(m => m !== null);

      // Sort by timestamp (newest first)
      history.sort((a, b) => new Date(b.timestamp.start) - new Date(a.timestamp.start));

      return history;

    } catch (error) {
      console.error('[Metadata] Error loading conversion history:', error);
      return [];
    }
  }

  /**
   * Load the latest conversion metadata
   * @param {string} assayPath - Path to assay folder
   * @returns {Object|null} - Latest metadata object or null
   */
  function loadLatestMetadata(assayPath) {
    try {
      if (!window.FS || !window.FS.fs) {
        return null;
      }

      const fs = window.FS.fs;
      const latestPath = `${assayPath}/elab2arc-metadata/latest.json`;

      if (!fs.existsSync(latestPath)) {
        return null;
      }

      const content = fs.readFileSync(latestPath, 'utf8');
      return JSON.parse(content);

    } catch (error) {
      console.error('[Metadata] Error loading latest metadata:', error);
      return null;
    }
  }

  /**
   * Export metadata as downloadable JSON
   * @param {Object} metadata - Metadata object
   * @returns {string} - Data URL for download
   */
  function exportMetadataAsJSON(metadata) {
    try {
      const json = JSON.stringify(metadata, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      return URL.createObjectURL(blob);
    } catch (error) {
      console.error('[Metadata] Error exporting metadata:', error);
      return null;
    }
  }

  /**
   * Find conversion metadata by experiment ID
   * Searches all assays in the ARC
   * @param {string} elabId - eLabFTW experiment ID
   * @param {string} arcRoot - Root path of ARC
   * @returns {Array<Object>} - Array of matching metadata objects
   */
  function findConversionByExperimentId(elabId, arcRoot) {
    try {
      if (!window.FS || !window.FS.fs) {
        return [];
      }

      const fs = window.FS.fs;
      const results = [];

      // Recursively search for elab2arc-metadata folders
      function searchDirectory(dirPath) {
        try {
          if (!fs.existsSync(dirPath)) return;

          const entries = fs.readdirSync(dirPath);

          for (const entry of entries) {
            const fullPath = `${dirPath}/${entry}`;
            const stat = fs.statSync(fullPath);

            if (stat.isDirectory()) {
              if (entry === 'elab2arc-metadata') {
                // Found metadata directory, check files
                const metadataFiles = fs.readdirSync(fullPath);
                for (const file of metadataFiles) {
                  if (file.startsWith('conversion-') && file.endsWith('.json')) {
                    try {
                      const content = fs.readFileSync(`${fullPath}/${file}`, 'utf8');
                      const metadata = JSON.parse(content);
                      if (metadata.source?.elabftw?.experimentId === elabId) {
                        results.push(metadata);
                      }
                    } catch (e) {
                      console.error(`[Metadata] Error reading ${file}:`, e);
                    }
                  }
                }
              } else if (!entry.startsWith('.')) {
                // Recurse into subdirectories (skip hidden folders)
                searchDirectory(fullPath);
              }
            }
          }
        } catch (error) {
          console.error(`[Metadata] Error searching ${dirPath}:`, error);
        }
      }

      searchDirectory(arcRoot);
      return results;

    } catch (error) {
      console.error('[Metadata] Error finding conversion:', error);
      return [];
    }
  }

  /**
   * Validate metadata structure
   * @param {Object} metadata - Metadata object to validate
   * @returns {Object} - Validation result with issues array
   */
  function validateMetadata(metadata) {
    const issues = [];

    if (!metadata) {
      issues.push({ severity: 'error', message: 'Metadata is null or undefined' });
      return { valid: false, issues };
    }

    // Check required fields
    if (!metadata.conversionId) {
      issues.push({ severity: 'error', message: 'Missing conversionId' });
    }
    if (!metadata.timestamp?.start) {
      issues.push({ severity: 'error', message: 'Missing start timestamp' });
    }
    if (!metadata.source?.elabftw?.experimentId) {
      issues.push({ severity: 'warning', message: 'Missing eLabFTW experiment ID' });
    }

    // Check LLM data if enabled
    if (metadata.llm?.enabled) {
      if (!metadata.llm.model) {
        issues.push({ severity: 'warning', message: 'Missing LLM model name' });
      }
      if (!metadata.llm.prompt?.full) {
        issues.push({ severity: 'error', message: 'Missing full prompt text' });
      }
      if (metadata.llm.tokens?.estimated === 0) {
        issues.push({ severity: 'info', message: 'Token count not estimated' });
      }
    }

    // Check results
    if (metadata.llm?.enabled && metadata.results?.samplesExtracted === 0 && metadata.results?.protocolsExtracted === 0) {
      issues.push({ severity: 'warning', message: 'No samples or protocols extracted by LLM' });
    }

    return {
      valid: issues.filter(i => i.severity === 'error').length === 0,
      issues: issues
    };
  }

  /**
   * Generate a troubleshooting report
   * @param {Object} metadata - Metadata object
   * @returns {string} - Formatted report text
   */
  function generateTroubleshootingReport(metadata) {
    const validation = validateMetadata(metadata);

    let report = `# elab2ARC Conversion Troubleshooting Report\n\n`;
    report += `## Conversion ID: ${metadata.conversionId}\n`;
    report += `## Date: ${new Date(metadata.timestamp?.start).toLocaleString()}\n`;
    report += `## Duration: ${(metadata.timestamp?.duration / 1000).toFixed(2)}s\n\n`;

    report += `## Source\n`;
    report += `- **Experiment ID**: ${metadata.source?.elabftw?.experimentId}\n`;
    report += `- **Title**: ${metadata.source?.elabftw?.title}\n`;
    report += `- **Author**: ${metadata.source?.elabftw?.author}\n`;
    report += `- **Instance**: ${metadata.source?.elabftw?.instance}\n\n`;

    if (metadata.llm?.enabled) {
      report += `## LLM Configuration\n`;
      if (metadata.llm.provider) report += `- **Provider**: ${metadata.llm.provider}\n`;
      if (metadata.llm.mode) report += `- **Mode**: ${metadata.llm.mode}\n`;
      report += `- **Model**: ${metadata.llm.model}\n`;
      report += `- **Model Used**: ${metadata.llm.modelUsed}\n`;
      report += `- **Temperature**: ${metadata.llm.apiParams?.temperature}\n`;
      if (metadata.llm.apiParams?.top_p !== undefined) {
        report += `- **Top P**: ${metadata.llm.apiParams.top_p}\n`;
      }
      if (metadata.llm.apiParams?.reasoning_effort !== undefined) {
        report += `- **Reasoning Effort**: ${metadata.llm.apiParams.reasoning_effort}\n`;
      }
      const ctxWin = metadata.llm.apiParams?.context_window;
      const maxTok = metadata.llm.apiParams?.max_tokens;
      const ctxLabel = ctxWin
        ? (maxTok === Math.floor(ctxWin / 2) ? ` (half of ${ctxWin} context)` : ` (of ${ctxWin} context)`)
        : '';
      report += `- **Max Tokens**: ${maxTok}${ctxLabel}\n`;
      report += `- **Chunking**: ${metadata.llm.chunking?.required ? 'Yes' : 'No'}\n`;
      if (metadata.llm.chunking?.required) {
        report += `- **Chunk Count**: ${metadata.llm.chunking.chunkCount}\n`;
      }
      report += `- **Tokens Estimated**: ${metadata.llm.tokens?.estimated || 0}\n`;
      if (metadata.llm.tokens?.actual > 0) {
        const pTok = metadata.llm.tokens.prompt;
        const cTok = metadata.llm.tokens.completion;
        const detail = (pTok || cTok) ? ` (${pTok || 0} prompt + ${cTok || 0} completion)` : '';
        report += `- **Tokens Actual**: ${metadata.llm.tokens.actual}${detail}\n`;
      }
      report += `\n`;
    }

    report += `## Results\n`;
    report += `- **Status**: ${metadata.results?.status}\n`;
    report += `- **Samples Extracted**: ${metadata.results?.samplesExtracted}\n`;
    report += `- **Protocols Extracted**: ${metadata.results?.protocolsExtracted}\n`;

    if (metadata.results?.errors?.length > 0) {
      report += `\n### Errors\n`;
      metadata.results.errors.forEach((err, i) => {
        report += `${i + 1}. ${err}\n`;
      });
    }

    if (metadata.results?.warnings?.length > 0) {
      report += `\n### Warnings\n`;
      metadata.results.warnings.forEach((warn, i) => {
        report += `${i + 1}. ${warn}\n`;
      });
    }

    report += `\n## Validation\n`;
    report += `- **Valid**: ${validation.valid ? 'Yes' : 'No'}\n`;
    if (validation.issues.length > 0) {
      report += `\n### Issues\n`;
      validation.issues.forEach((issue, i) => {
        report += `${i + 1}. [${issue.severity.toUpperCase()}] ${issue.message}\n`;
      });
    }

    report += `\n## Files Generated\n`;
    report += `- **Protocol**: ${metadata.files?.protocolPath}\n`;
    report += `- **ISA File**: ${metadata.files?.isaPath}\n`;
    if (metadata.files?.dataFiles?.length > 0) {
      report += `- **Data Files**: ${metadata.files.dataFiles.length} file(s)\n`;
    }

    report += `\n## Tool Version\n`;
    report += `- **Name**: ${metadata.tool?.name}\n`;
    report += `- **Version**: ${metadata.tool?.version}\n`;
    if (metadata.tool?.commit) report += `- **Commit**: ${metadata.tool.commit}\n`;
    report += `- **Core File**: ${metadata.tool?.coreFile}\n`;

    report += `\n---\n*Generated by elab2ARC Metadata Module*\n`;

    return report;
  }

  // Export public API
  window.Elab2ArcMetadata = {
    createConversionMetadata: createConversionMetadata,
    resolvePromptMetadata: resolvePromptMetadata,
    saveMetadataToARC: saveMetadataToARC,
    cleanupOldConversions: cleanupOldConversions,
    loadConversionHistory: loadConversionHistory,
    loadLatestMetadata: loadLatestMetadata,
    exportMetadataAsJSON: exportMetadataAsJSON,
    findConversionByExperimentId: findConversionByExperimentId,
    validateMetadata: validateMetadata,
    generateTroubleshootingReport: generateTroubleshootingReport,
    generateUUID: generateUUID
  };

})(window);
