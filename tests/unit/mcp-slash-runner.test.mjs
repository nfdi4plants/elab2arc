import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const _mcpReq = require('../../js/modules/mcp-slash-runner.js');
const McpSlash = _mcpReq && _mcpReq.parseSlashCommand ? _mcpReq : globalThis.Elab2ArcMcpSlash;

describe('Elab2ArcMcpSlash: parsing, autocomplete, argument binding & real-time execution', () => {
  it('parses /tool_name, /mcp-tool-name, /mcp tool_name, hyphen aliases, and /mcp help', () => {
    assert.equal(McpSlash.isSlashCommandInput('/get_ontology_term_suggestions drought'), true);
    assert.equal(McpSlash.isSlashCommandInput('normal instruction'), false);

    const p1 = McpSlash.parseSlashCommand('/get_ontology_term_suggestions drought stress');
    assert.equal(p1.kind, 'tool');
    assert.equal(p1.toolName, 'get_ontology_term_suggestions');
    assert.equal(p1.rawArgs, 'drought stress');

    const p2 = McpSlash.parseSlashCommand('/mcp-get-ontology-term-suggestions salt tolerance');
    assert.equal(p2.toolName, 'get_ontology_term_suggestions');
    assert.equal(p2.rawArgs, 'salt tolerance');

    const p3 = McpSlash.parseSlashCommand('/mcp link_and_validate_arc_workflow');
    assert.equal(p3.toolName, 'link_and_validate_arc_workflow');
    assert.equal(p3.rawArgs, '');

    const help1 = McpSlash.parseSlashCommand('/mcp');
    assert.equal(help1.kind, 'help');
    const help2 = McpSlash.parseSlashCommand('/help');
    assert.equal(help2.kind, 'help');
  });

  it('filters built-in 17-tool catalog for autocomplete including mcp- prefix and hyphens', () => {
    assert.equal(McpSlash.BUILTIN_MCP_TOOLS.length, 17);
    const all = McpSlash.filterToolsForAutocomplete('/');
    assert.ok(all.length >= 10);

    const byPrefix = McpSlash.filterToolsForAutocomplete('/mcp-fair');
    assert.ok(byPrefix.some((t) => t.name === 'evaluate_arc_fair_maturity'));

    const afterSpace = McpSlash.filterToolsForAutocomplete('/get_ontology_term_suggestions drought');
    assert.deepEqual(afterSpace, [], 'autocomplete hides once arguments begin');
  });

  it('builds arguments from JSON, key=value, free text, quotes, and active session draft/protocol', async () => {
    const jsonRes = await McpSlash.buildToolArguments({
      toolName: 'estimate_data_volume',
      tool: McpSlash.BUILTIN_MCP_TOOLS.find((t) => t.name === 'estimate_data_volume'),
      rawArgs: '{"modality":"RNA-seq","samples":12}'
    });
    assert.deepEqual(jsonRes.args, { modality: 'RNA-seq', samples: 12 });

    const kvRes = await McpSlash.buildToolArguments({
      toolName: 'get_PLANTdataHub_projects',
      tool: McpSlash.BUILTIN_MCP_TOOLS.find((t) => t.name === 'get_PLANTdataHub_projects'),
      rawArgs: 'search="arabidopsis" limit=5'
    });
    assert.deepEqual(kvRes.args, { search: 'arabidopsis', limit: 5 });

    const quoteRes = await McpSlash.buildToolArguments({
      toolName: 'get_ontology_term_suggestions',
      tool: McpSlash.BUILTIN_MCP_TOOLS.find((t) => t.name === 'get_ontology_term_suggestions'),
      rawArgs: '',
      quotes: [{ kind: 'cell', sheet: 'Sample Table', row: 1, col: 'Organism', value: 'Arabidopsis thaliana' }]
    });
    assert.deepEqual(quoteRes.args, { query: 'Arabidopsis thaliana' });

    const draft = { samples: [{ name: 'S1' }], protocols: [{ name: 'Step1', inputs: ['S1'], outputs: ['O1'] }] };
    const draftRes = await McpSlash.buildToolArguments({
      toolName: 'link_and_validate_arc_workflow',
      tool: McpSlash.BUILTIN_MCP_TOOLS.find((t) => t.name === 'link_and_validate_arc_workflow'),
      rawArgs: '',
      session: { draft }
    });
    assert.deepEqual(draftRes.args, { draft });
  });

  it('emits real-time progress phases, extracts returned draft, and handles AbortController cancellation', async () => {
    const phases = [];
    const linkedDraft = {
      samples: [{ name: 'S1' }],
      protocols: [{ name: 'Cultivation', inputs: ['S1'], outputs: ['S1_grown'] }]
    };

    const res = await McpSlash.executeSlashCommand({
      rawInput: '/link_and_validate_arc_workflow',
      session: { draft: linkedDraft },
      callToolImpl: async (name, args) => {
        assert.equal(name, 'link_and_validate_arc_workflow');
        assert.deepEqual(args.draft, linkedDraft);
        return {
          draft: linkedDraft,
          issues: [],
          repaired: 1
        };
      },
      onProgress: (ev) => phases.push(ev.phase)
    });

    assert.equal(res.ok, true);
    assert.ok(phases.includes('connecting'));
    assert.ok(phases.includes('calling'));
    assert.ok(phases.includes('completed'));
    assert.deepEqual(res.extractedDraft, linkedDraft);

    // AbortController cancellation emits 'aborted' phase
    const abortPhases = [];
    const ac = new AbortController();
    await assert.rejects(
      McpSlash.executeSlashCommand({
        rawInput: '/get_ontology_term_suggestions drought',
        signal: ac.signal,
        callToolImpl: async (_name, _args, { signal }) => new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            const err = new Error('Cancelled');
            err.name = 'AbortError';
            reject(err);
          });
          setTimeout(() => ac.abort(), 15);
        }),
        onProgress: (ev) => abortPhases.push(ev.phase)
      }),
      /Cancelled/
    );
    assert.ok(abortPhases.includes('aborted'));
  });
});
