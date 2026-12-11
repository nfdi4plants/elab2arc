// =============================================================================
// REAL-TIME /mcp-tool-name SLASH COMMAND RUNNER FOR AGENT WORKSPACE
// =============================================================================
// Lets users invoke DataPLAN / elab2ARC MCP tools directly from the Agent
// Workspace input bar (e.g. `/get_ontology_term_suggestions drought stress`,
// `/mcp-link_and_validate_arc_workflow`, `/evaluate_arc_fair_maturity`, `/mcp`)
// with autocomplete discovery (`tools/list`), smart auto-binding of current
// session draft/ARC context, AbortController cancellation, and live progress
// monitoring.
//
// Exposed as window.Elab2ArcMcpSlash (browser) and module.exports (Node).
// =============================================================================

(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Elab2ArcMcpSlash = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (root) {
  'use strict';

  const DEFAULT_MCP_URL = 'https://mcp.dataplan.top/mcp';
  const MCP_PROTOCOL_VERSION = '2026-07-28';
  const CATALOG_TTL_MS = 10 * 60 * 1000;

  /**
   * Built-in catalog mirroring https://mcp.dataplan.top/mcp so autocomplete
   * works instantaneously before live tools/list completes or while offline.
   */
  const BUILTIN_MCP_TOOLS = Object.freeze([
    {
      name: 'get_ontology_term_suggestions',
      title: 'Search Ontology Terms (SwateDB + OLS4)',
      description: 'Look up matching ontology terms via SwateDB with OLS4 fallback.',
      required: ['query'],
      primaryArg: 'query',
      usage: '/get_ontology_term_suggestions drought stress'
    },
    {
      name: 'resolve_ontology_terms',
      title: 'Batch-Resolve Ontology Terms',
      description: 'Batch-resolve comma-separated or JSON array of terms via SwateDB -> OLS4.',
      required: ['queries'],
      primaryArg: 'queries',
      usage: '/resolve_ontology_terms Arabidopsis thaliana, NaCl, 22 C'
    },
    {
      name: 'link_and_validate_arc_workflow',
      title: 'Link & Validate ARC Workflow (ARCtrl)',
      description: 'Auto-uses current session ISA draft to check & repair Input -> Output chains.',
      required: ['draft'],
      contextKind: 'draft',
      usage: '/link_and_validate_arc_workflow'
    },
    {
      name: 'verify_and_ground_isa_annotations',
      title: 'Verify & Ground ISA Annotations',
      description: 'Auto-uses current session ISA draft to verify ontology accessions and SI units.',
      required: [],
      contextKind: 'draft',
      usage: '/verify_and_ground_isa_annotations'
    },
    {
      name: 'enrich_and_validate_isa_json',
      title: 'Enrich & Validate ISA-JSON',
      description: 'Run 28 structural & semantic ISA-JSON fixes on active ARC or JSON payload.',
      required: ['isa_json'],
      contextKind: 'isa_json',
      usage: '/enrich_and_validate_isa_json'
    },
    {
      name: 'evaluate_arc_fair_maturity',
      title: 'Evaluate ARC 3-Layer FAIR Maturity',
      description: 'Evaluate active ARC or PLANTdataHUB repo across 15 RDA FAIR indicators.',
      required: [],
      primaryArg: 'project_ref',
      contextKind: 'arc_fair',
      usage: '/evaluate_arc_fair_maturity'
    },
    {
      name: 'check_arc_against_dmp',
      title: 'Audit ARC Against DMP Standards',
      description: 'Check active ARC against DMP MI standards and required ontologies.',
      required: [],
      contextKind: 'arc_dmp',
      usage: '/check_arc_against_dmp'
    },
    {
      name: 'get_PLANTdataHub_projects',
      title: 'Search PLANTdataHUB Projects',
      description: 'Search public PLANTdataHUB ARC repositories by keyword or organism.',
      required: ['query'],
      primaryArg: 'query',
      usage: '/get_PLANTdataHub_projects Arabidopsis'
    },
    {
      name: 'get_PLANTdataHub_arc_metadata',
      title: 'Inspect PLANTdataHUB ARC Metadata',
      description: 'Fetch structure, README, and isa.investigation.xlsx metadata of an ARC.',
      required: ['project_ref'],
      primaryArg: 'project_ref',
      usage: '/get_PLANTdataHub_arc_metadata owner/repo'
    },
    {
      name: 'list_funder_templates',
      title: 'List DataPLAN Funder Templates',
      description: 'List supported funder DMP templates (DFG, Horizon Europe, BMBF, NSF, etc.).',
      required: [],
      usage: '/list_funder_templates'
    },
    {
      name: 'estimate_data_volume',
      title: 'Estimate Raw & Derived Data Volume',
      description: 'Estimate storage volume (GB) from an experimental description.',
      required: ['experiment_description'],
      primaryArg: 'experiment_description',
      usage: '/estimate_data_volume 24 RNA-seq samples paired-end 150bp'
    },
    {
      name: 'convert_text_to_dmp',
      title: 'Convert Proposal Text to DMP JSON',
      description: 'Convert proposal or protocol text into DataPLAN DMP JSON.',
      required: ['proposal_text'],
      primaryArg: 'proposal_text',
      contextKind: 'protocol',
      usage: '/convert_text_to_dmp'
    },
    {
      name: 'draft_dmp_from_arc',
      title: 'Draft DMP from PLANTdataHUB ARC',
      description: 'Auto-draft or merge a funder DMP from a PLANTdataHUB ARC project ref.',
      required: ['project_ref'],
      primaryArg: 'project_ref',
      usage: '/draft_dmp_from_arc owner/repo'
    },
    {
      name: 'audit_dmp_completeness',
      title: 'Audit DMP FAIR Completeness',
      description: 'Score a DataPLAN DMP JSON for FAIR and funder completeness.',
      required: [],
      contextKind: 'arc_dmp',
      usage: '/audit_dmp_completeness'
    },
    {
      name: 'render_dmp',
      title: 'Render Funder-Specific DMP Document',
      description: 'Render a funder DMP document from template_id and replacement JSON.',
      required: ['template_id', 'replace'],
      usage: '/render_dmp {"template_id":"dfg-dmp","replace":{}}'
    },
    {
      name: 'validate_and_convert_madmp',
      title: 'Validate & Convert RDA maDMP 1.2',
      description: 'Validate or convert RDA maDMP JSON.',
      required: ['mode'],
      usage: '/validate_and_convert_madmp {"mode":"validate","data":{}}'
    },
    {
      name: 'build_elab2arc_url',
      title: 'Build Credential-Free elab2ARC URL',
      description: 'Build a clean credential-free elab2ARC launch link.',
      required: [],
      usage: '/build_elab2arc_url {"arc_url":"https://git.nfdi4plants.org/owner/arc"}'
    }
  ]);

  let cachedTools = null;
  let cachedAt = 0;
  let inFlightListPromise = null;

  function getMcpEndpoint(overrideUrl) {
    if (overrideUrl && String(overrideUrl).trim()) return String(overrideUrl).trim();
    if (root?.Elab2ArcDmpBridge && typeof root.Elab2ArcDmpBridge.getConfiguredMcpUrl === 'function') {
      return root.Elab2ArcDmpBridge.getConfiguredMcpUrl();
    }
    return DEFAULT_MCP_URL;
  }

  function scrub(val) {
    if (root?.Elab2ArcAgentSessionStore && typeof root.Elab2ArcAgentSessionStore.scrubSensitiveText === 'function') {
      if (typeof val === 'string') return root.Elab2ArcAgentSessionStore.scrubSensitiveText(val);
      try {
        return JSON.parse(root.Elab2ArcAgentSessionStore.scrubSensitiveText(JSON.stringify(val)));
      } catch (_) {}
    }
    return val;
  }

  function mergeToolCatalog(remoteTools) {
    const byName = new Map();
    for (const t of BUILTIN_MCP_TOOLS) {
      byName.set(t.name, { ...t, source: 'builtin' });
    }
    if (Array.isArray(remoteTools)) {
      for (const rt of remoteTools) {
        if (!rt || typeof rt.name !== 'string' || !rt.name.trim()) continue;
        const name = rt.name.trim();
        const base = byName.get(name) || {};
        const req = Array.isArray(rt.inputSchema?.required) ? rt.inputSchema.required : (base.required || []);
        const props = rt.inputSchema?.properties && typeof rt.inputSchema.properties === 'object'
          ? Object.keys(rt.inputSchema.properties)
          : [];
        byName.set(name, {
          ...base,
          name,
          title: rt.title || base.title || name,
          description: rt.description || base.description || '',
          required: req,
          primaryArg: base.primaryArg || (req.length === 1 ? req[0] : (props.length === 1 ? props[0] : '')),
          inputSchema: rt.inputSchema || base.inputSchema || null,
          usage: base.usage || `/${name}${req.length ? ` ${req.map((r) => `<${r}>`).join(' ')}` : ''}`,
          source: 'live'
        });
      }
    }
    return Array.from(byName.values());
  }

  function getCachedTools() {
    return Array.isArray(cachedTools) && cachedTools.length > 0
      ? cachedTools.slice()
      : BUILTIN_MCP_TOOLS.map((t) => ({ ...t, source: 'builtin' }));
  }

  async function fetchMcpTools({ mcpUrl = '', fetchImpl = null, forceRefresh = false } = {}) {
    const now = Date.now();
    if (!forceRefresh && cachedTools && (now - cachedAt) < CATALOG_TTL_MS) {
      return cachedTools.slice();
    }
    if (!forceRefresh && inFlightListPromise) return inFlightListPromise;

    const fn = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fn) return getCachedTools();

    const endpoint = getMcpEndpoint(mcpUrl);
    inFlightListPromise = (async () => {
      try {
        const resp = await fn(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            'MCP-Protocol-Version': MCP_PROTOCOL_VERSION
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/list', params: {} })
        });
        if (!resp || !resp.ok) return getCachedTools();
        const text = typeof resp.text === 'function' ? await resp.text() : JSON.stringify(await resp.json());
        let parsed = null;
        const trimmed = String(text || '').trim();
        if (trimmed.startsWith('data:') || trimmed.startsWith('event:')) {
          for (const line of trimmed.split(/\r?\n/)) {
            if (line.trim().startsWith('data:')) {
              try { parsed = JSON.parse(line.trim().slice(5).trim()); } catch (_) {}
            }
          }
        } else {
          parsed = JSON.parse(trimmed);
        }
        const tools = parsed?.result?.tools;
        if (Array.isArray(tools) && tools.length > 0) {
          cachedTools = mergeToolCatalog(tools);
          cachedAt = Date.now();
          return cachedTools.slice();
        }
      } catch (_) {
        // Offline or CORS failure -> serve built-in catalog cleanly
      } finally {
        inFlightListPromise = null;
      }
      return getCachedTools();
    })();

    return inFlightListPromise;
  }

  function isSlashCommandInput(raw) {
    return /^\/[A-Za-z0-9_-]/.test(String(raw || '').trim());
  }

  function resolveToolEntry(rawToken, catalog) {
    const tools = Array.isArray(catalog) && catalog.length > 0 ? catalog : getCachedTools();
    const token = String(rawToken || '').trim();
    if (!token) return null;
    const lower = token.toLowerCase();
    const stripped = lower.startsWith('mcp-') ? lower.slice(4) : (lower.startsWith('mcp:') ? lower.slice(4) : lower);

    const exact = tools.find((t) => t.name.toLowerCase() === lower || t.name.toLowerCase() === stripped);
    if (exact) return exact;

    // Allow hyphenated aliases (e.g. /mcp-get-ontology-term-suggestions)
    const underscored = stripped.replace(/-/g, '_');
    const alias = tools.find((t) => t.name.toLowerCase() === underscored);
    return alias || null;
  }

  /**
   * Parse `/tool-name [args]` or `/mcp-tool-name [args]` or `/mcp <tool> [args]`.
   */
  function parseSlashCommand(rawInput, catalog) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed.startsWith('/')) return null;
    const m = trimmed.match(/^\/([A-Za-z0-9_.:-]+)(?:\s+([\s\S]*))?$/);
    if (!m) return null;

    let cmd = m[1];
    let rest = (m[2] || '').trim();

    if (cmd.toLowerCase() === 'help' || (cmd.toLowerCase() === 'mcp' && !rest)) {
      return { kind: 'help', rawCommand: cmd, toolName: '', rawArgs: rest, tool: null };
    }
    if (cmd.toLowerCase() === 'mcp' && rest) {
      const sub = rest.match(/^([A-Za-z0-9_.:-]+)(?:\s+([\s\S]*))?$/);
      if (sub) {
        cmd = sub[1];
        rest = (sub[2] || '').trim();
      }
    }

    const tool = resolveToolEntry(cmd, catalog);
    const strippedName = cmd.toLowerCase().startsWith('mcp-')
      ? cmd.slice(4).replace(/-/g, '_')
      : cmd;
    return {
      kind: 'tool',
      rawCommand: cmd,
      toolName: tool ? tool.name : strippedName,
      rawArgs: rest,
      tool
    };
  }

  function filterToolsForAutocomplete(rawInput, catalog) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed.startsWith('/')) return [];
    // Only show autocomplete while typing the command token (before first space)
    if (/\s/.test(trimmed)) return [];
    const needle = trimmed.slice(1).toLowerCase();
    const stripped = needle.startsWith('mcp-') ? needle.slice(4) : needle;
    const underscored = stripped.replace(/-/g, '_');
    const tools = Array.isArray(catalog) && catalog.length > 0 ? catalog : getCachedTools();
    if (!needle || needle === 'mcp' || needle === 'mcp-') {
      return tools.slice(0, 12);
    }
    return tools
      .filter((t) => {
        const n = t.name.toLowerCase();
        const title = String(t.title || '').toLowerCase();
        return n.includes(needle) || n.includes(stripped) || n.includes(underscored) || title.includes(stripped);
      })
      .slice(0, 10);
  }

  function parseKeyValuePairs(rawArgs) {
    const pairs = {};
    const regex = /([A-Za-z_][A-Za-z0-9_]*)=("([^"]*)"|'([^']*)'|(\S+))/g;
    let match;
    let count = 0;
    while ((match = regex.exec(rawArgs)) !== null) {
      const key = match[1];
      const rawVal = match[3] !== undefined ? match[3] : (match[4] !== undefined ? match[4] : match[5]);
      if (/^(true|false)$/i.test(rawVal)) {
        pairs[key] = rawVal.toLowerCase() === 'true';
      } else if (/^-?\d+(?:\.\d+)?$/.test(rawVal)) {
        pairs[key] = Number(rawVal);
      } else {
        pairs[key] = rawVal;
      }
      count += 1;
    }
    return count > 0 ? pairs : null;
  }

  async function buildToolArguments({ toolName, tool, rawArgs, session, quotes }) {
    const notes = [];
    const trimmed = String(rawArgs || '').trim();

    // 1. Explicit JSON object or array
    if (trimmed.startsWith('{')) {
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          return { args: obj, notes: ['Parsed JSON object arguments'] };
        }
      } catch (err) {
        throw new Error(`Invalid JSON arguments for /${toolName}: ${err.message}`);
      }
    }
    if (trimmed.startsWith('[') && tool?.primaryArg) {
      try {
        const arr = JSON.parse(trimmed);
        return { args: { [tool.primaryArg]: arr }, notes: [`Bound JSON array to "${tool.primaryArg}"`] };
      } catch (err) {
        throw new Error(`Invalid JSON array for /${toolName}: ${err.message}`);
      }
    }

    // 2. Explicit key=value pairs
    if (trimmed && trimmed.includes('=')) {
      const kv = parseKeyValuePairs(trimmed);
      if (kv) {
        return { args: kv, notes: [`Parsed ${Object.keys(kv).length} key=value argument(s)`] };
      }
    }

    // 3. Free-text primary argument
    if (trimmed) {
      if (toolName === 'resolve_ontology_terms') {
        const list = trimmed.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
        return { args: { queries: list }, notes: [`Resolved ${list.length} query term(s)`] };
      }
      if (tool?.primaryArg) {
        return { args: { [tool.primaryArg]: trimmed }, notes: [`Bound input text to "${tool.primaryArg}"`] };
      }
    }

    // 4. Smart context auto-binding from current session / quotes / ARC memfs
    const args = {};
    const quotedTexts = Array.isArray(quotes)
      ? quotes.map((q) => String(q?.value || q?.col || q?.text || '').trim()).filter(Boolean)
      : [];

    if (toolName === 'get_ontology_term_suggestions' && quotedTexts.length > 0) {
      args.query = quotedTexts[0];
      notes.push(`Bound quoted term "${args.query}"`);
      return { args, notes };
    }
    if (toolName === 'resolve_ontology_terms' && quotedTexts.length > 0) {
      args.queries = quotedTexts.slice(0, 10);
      notes.push(`Bound ${args.queries.length} quoted term(s)`);
      return { args, notes };
    }

    if (tool?.contextKind === 'draft' || toolName === 'link_and_validate_arc_workflow' || toolName === 'verify_and_ground_isa_annotations') {
      if (session && session.draft) {
        args.draft = session.draft;
        const sCount = Array.isArray(session.draft.samples) ? session.draft.samples.length : 0;
        const pCount = Array.isArray(session.draft.protocols) ? session.draft.protocols.length : 0;
        notes.push(`Bound active session draft (${sCount} samples, ${pCount} protocols)`);
      } else {
        throw new Error(`/${toolName} needs an ISA draft (convert or select an entry first, or pass JSON).`);
      }
      return { args, notes };
    }

    if (tool?.contextKind === 'protocol' && session?.protocolText) {
      args[tool.primaryArg || 'proposal_text'] = session.protocolText.slice(0, 8000);
      notes.push('Bound active session protocol text');
      return { args, notes };
    }

    if (tool?.contextKind === 'arc_fair' || tool?.contextKind === 'arc_dmp') {
      const bridge = root?.Elab2ArcDmpBridge;
      const fsImpl = root?.FS?.fs;
      const repoRoot = session?.arcContext?.gitRoot || '';
      if (bridge && fsImpl && repoRoot && typeof bridge.buildArcIsaProfileFromMemfs === 'function') {
        try {
          const profile = await bridge.buildArcIsaProfileFromMemfs({ fsImpl, repoRoot });
          if (profile) {
            args.arc_profile = profile;
            notes.push(`Built ARC profile from memfs (${repoRoot})`);
          }
        } catch (_) {}
      }
      const gitUrl = session?.arcContext?.gitlabURL || root?.Elab2ArcStore?.getState?.()?.arc?.gitUrl || '';
      if (!args.arc_profile && gitUrl) {
        args.project_ref = gitUrl.replace(/\.git$/i, '');
        notes.push(`Bound active ARC repository URL`);
      }
      if (tool?.contextKind === 'arc_dmp' && bridge && fsImpl && repoRoot && typeof bridge.readArcDmpFromMemfs === 'function') {
        try {
          const dmpInfo = bridge.readArcDmpFromMemfs({ fsImpl, repoRoot });
          if (dmpInfo?.found && dmpInfo.dataplan) {
            args.dmp = dmpInfo.dataplan;
            notes.push('Attached resources/dmp/dataplan.json');
          }
        } catch (_) {}
      }
      return { args, notes };
    }

    if (tool?.required && tool.required.length > 0) {
      throw new Error(`Missing required argument(s) for /${toolName}: ${tool.required.join(', ')}. Example: ${tool.usage || `/${toolName} <args>`}`);
    }
    return { args, notes };
  }

  function unwrapMcpResultData(result) {
    if (!result || typeof result !== 'object') return result;
    if (result.structured && typeof result.structured === 'object') return result.structured;
    if (result.data && typeof result.data === 'object') return result.data;
    if (typeof result.text === 'string' && result.text.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(result.text);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch (_) {}
    }
    return result;
  }

  function summarizeMcpResult(toolName, result) {
    if (!result || typeof result !== 'object') return String(result ?? 'Completed');
    const data = unwrapMcpResultData(result);
    const termList = Array.isArray(data.terms) ? data.terms : (Array.isArray(data.suggestions) ? data.suggestions : null);
    if (termList) {
      const top = termList.slice(0, 4).map((t) => {
        const label = t.name || t.label || t.term || '';
        const acc = t.accession || t.id || t.iri || '';
        return acc ? `${label} [${acc}]` : label;
      }).filter(Boolean).join(', ');
      return `${termList.length} term(s)${top ? `: ${top}` : ''}`;
    }
    if (Array.isArray(data.results) && toolName === 'resolve_ontology_terms') {
      return `Resolved ${data.results.length} term group(s)`;
    }
    if (Array.isArray(data.projects)) {
      const top = data.projects.slice(0, 3).map((p) => p.path_with_namespace || p.name).join(', ');
      return `Found ${data.projects.length} PLANTdataHUB ARC(s)${top ? `: ${top}` : ''}`;
    }
    if (Array.isArray(data.templates)) {
      return `Available funder templates (${data.templates.length}): ${data.templates.slice(0, 5).map((t) => t.id || t.name || t).join(', ')}`;
    }
    if (typeof data.overall_score === 'number' || typeof data.fair_score === 'number') {
      const score = data.overall_score ?? data.fair_score;
      return `FAIR score: ${score}%${data.summary ? ` · ${String(data.summary).slice(0, 140)}` : ''}`;
    }
    if (Array.isArray(data.errors) || Array.isArray(data.warnings)) {
      const errs = Array.isArray(data.errors) ? data.errors.length : 0;
      const warns = Array.isArray(data.warnings) ? data.warnings.length : 0;
      return `Validation: ${errs} error(s), ${warns} warning(s)${data.ok === true ? ' (OK)' : ''}`;
    }
    if (typeof result.text === 'string' && result.text.trim()) {
      return result.text.trim().slice(0, 220);
    }
    try {
      return JSON.stringify(data).slice(0, 220);
    } catch (_) {
      return 'MCP call completed';
    }
  }

  function extractDraftFromMcpResult(result) {
    const data = unwrapMcpResultData(result);
    if (!data || typeof data !== 'object') return null;
    const candidate = data.linked_draft || data.draft || data.grounded_draft || data.llmData || null;
    if (candidate && typeof candidate === 'object' && (Array.isArray(candidate.samples) || Array.isArray(candidate.protocols))) {
      return candidate;
    }
    return null;
  }

  /**
   * Execute a `/tool-name [args]` or `/mcp-tool-name [args]` command against DataPLAN MCP
   * with live elapsed monitoring and AbortController cancellation.
   */
  async function executeSlashCommand({
    rawInput = '',
    session = null,
    quotes = [],
    mcpUrl = '',
    fetchImpl = null,
    callToolImpl = null,
    onProgress = null,
    signal = null
  } = {}) {
    const emit = (ev) => {
      if (typeof onProgress === 'function') {
        try { onProgress(ev); } catch (_) {}
      }
    };

    const catalog = getCachedTools();
    const parsed = parseSlashCommand(rawInput, catalog);
    if (!parsed) {
      throw new Error('Not a valid /mcp command');
    }

    const endpoint = getMcpEndpoint(mcpUrl);
    if (parsed.kind === 'help') {
      const liveCatalog = await fetchMcpTools({ mcpUrl: endpoint, fetchImpl });
      const lines = liveCatalog.map((t) => `/${t.name} — ${t.title || t.description || ''}`);
      const out = {
        kind: 'help',
        endpoint,
        tools: liveCatalog,
        summary: `${liveCatalog.length} MCP tools available on ${endpoint} (also supports /mcp-<tool_name>)`,
        text: lines.join('\n')
      };
      emit({ phase: 'completed', toolName: 'mcp', endpoint, elapsedMs: 0, summary: out.summary, result: out });
      return out;
    }

    const { toolName, tool, rawArgs } = parsed;
    const startTs = Date.now();
    emit({
      phase: 'connecting',
      toolName,
      endpoint,
      elapsedMs: 0,
      message: `Preparing /${toolName} on ${endpoint}…`
    });

    const { args, notes } = await buildToolArguments({ toolName, tool, rawArgs, session, quotes });
    const safeArgs = scrub(args);
    const argsPreview = (() => {
      try { return JSON.stringify(safeArgs).slice(0, 260); } catch (_) { return '{}'; }
    })();

    emit({
      phase: 'calling',
      toolName,
      endpoint,
      elapsedMs: Date.now() - startTs,
      message: notes.length ? notes.join(' · ') : `Calling ${toolName}…`,
      argsPreview
    });

    const bgGuard = root && root.Elab2ArcBackgroundGuard;
    const useBgInterval = Boolean(bgGuard && typeof bgGuard.setInterval === 'function' && typeof bgGuard.clearInterval === 'function');
    let tickTimer = null;
    if (useBgInterval || typeof setInterval === 'function') {
      const tickFn = () => {
        emit({
          phase: 'running',
          toolName,
          endpoint,
          elapsedMs: Date.now() - startTs,
          message: `Waiting for ${toolName} response…`
        });
      };
      tickTimer = useBgInterval ? bgGuard.setInterval(tickFn, 300) : setInterval(tickFn, 300);
      if (tickTimer && typeof tickTimer.unref === 'function') tickTimer.unref();
    }

    const invokeTool = async () => {
      if (typeof callToolImpl === 'function') {
        return callToolImpl(toolName, safeArgs, { mcpUrl: endpoint, fetchImpl, signal });
      }
      if (root?.Elab2ArcDmpBridge && typeof root.Elab2ArcDmpBridge.callDataplanMcpTool === 'function') {
        return root.Elab2ArcDmpBridge.callDataplanMcpTool(toolName, safeArgs, { mcpUrl: endpoint, fetchImpl, signal });
      }
      throw new Error('DataPLAN MCP client (Elab2ArcDmpBridge.callDataplanMcpTool) is not loaded');
    };

    try {
      const rawResult = (bgGuard && typeof bgGuard.runWithBackgroundGuard === 'function')
        ? await bgGuard.runWithBackgroundGuard(`mcp-${toolName}`, invokeTool)
        : await invokeTool();

      const safeResult = scrub(rawResult);
      const summary = summarizeMcpResult(toolName, safeResult);
      const extractedDraft = extractDraftFromMcpResult(safeResult);
      const elapsedMs = Date.now() - startTs;
      const donePayload = {
        kind: 'tool',
        ok: true,
        toolName,
        endpoint,
        elapsedMs,
        args: safeArgs,
        summary,
        result: safeResult,
        extractedDraft
      };
      emit({
        phase: 'completed',
        toolName,
        endpoint,
        elapsedMs,
        summary,
        result: safeResult,
        extractedDraft
      });
      return donePayload;
    } catch (err) {
      const elapsedMs = Date.now() - startTs;
      const aborted = Boolean(signal?.aborted || err?.code === 'MCP_ABORTED' || err?.name === 'AbortError');
      const errMsg = scrub(String(err?.message || err || 'MCP tool call failed'));
      emit({
        phase: aborted ? 'aborted' : 'error',
        toolName,
        endpoint,
        elapsedMs,
        error: errMsg
      });
      throw err;
    } finally {
      if (tickTimer !== null) {
        if (useBgInterval) bgGuard.clearInterval(tickTimer);
        else clearInterval(tickTimer);
      }
    }
  }

  return {
    DEFAULT_MCP_URL,
    BUILTIN_MCP_TOOLS,
    getMcpEndpoint,
    getCachedTools,
    fetchMcpTools,
    isSlashCommandInput,
    parseSlashCommand,
    filterToolsForAutocomplete,
    buildToolArguments,
    summarizeMcpResult,
    executeSlashCommand
  };
});
