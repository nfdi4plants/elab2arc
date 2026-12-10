// Comprehensive unit tests for:
// 1. Elab2ArcAgentSessionStore (CRUD, strict bounds, LRU eviction preserving running sessions,
//    loadSessionsFromArcMemfs, formatQuotedInstruction, bounded persistent UserFeedbackMemory)
// 2. Elab2ArcAgent iterative refinement (existingDraft, refinementInstruction, learnedPreferences,
//    auto-population from session store, hybrid_fast & agentic tool-loop, runRefinementPass)
// 3. Elab2ArcEntryExtraction (preview cache bypass on existingDraft/refinementInstruction/bypassPreviewCache,
//    forwarding to agentic mode, and refinement/preferences appendix in oneshot fallback)

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const MODULES_DIR = path.join(ROOT, 'js', 'modules');

const _storeReq = require(path.join(MODULES_DIR, 'agent-session-store.js'));
const SessionStoreMod = _storeReq && _storeReq.createSessionStore ? _storeReq : globalThis.Elab2ArcAgentSessionStore;
const _extReq = require(path.join(MODULES_DIR, 'entry-extraction-runner.js'));
const EntryExtMod = _extReq && _extReq.runEntryExtraction ? _extReq : globalThis.Elab2ArcEntryExtraction;

function createMockStorage(init = {}) {
  const map = new Map(Object.entries(init));
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    dump() { return Object.fromEntries(map.entries()); }
  };
}

function loadAgentBrowserWindow(storageInit = {}) {
  const w = new JSDOM('<!doctype html><html><body></body></html>', {
    runScripts: 'outside-only',
    url: 'http://127.0.0.1:8785/index.html'
  }).window;
  w.console = { log() {}, info() {}, debug() {}, warn() {}, error: console.error };
  w.TextEncoder = TextEncoder;
  w.TextDecoder = TextDecoder;
  w.AbortController = AbortController;
  for (const [k, v] of Object.entries(storageInit)) {
    w.localStorage.setItem(k, v);
  }
  w.eval(fs.readFileSync(path.join(MODULES_DIR, 'agent-session-store.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(MODULES_DIR, 'llm-service20260504.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(MODULES_DIR, 'arc-agent-20261202.js'), 'utf8'));
  return w;
}

describe('Elab2ArcAgentSessionStore: Session CRUD, bounds, and LRU eviction', () => {
  it('generates canonical session keys for elabftw, file, kadi4mat, and arc sources', () => {
    assert.equal(
      SessionStoreMod.makeSessionKey({ sourceType: 'elabftw', entryType: 'experiment', entryId: 70 }),
      'elabftw:experiment:70'
    );
    assert.equal(
      SessionStoreMod.makeSessionKey({ sourceType: 'elabftw', entryType: 'Resource', entryId: '12' }),
      'elabftw:resource:12'
    );
    assert.equal(
      SessionStoreMod.makeSessionKey({ sourceType: 'file', entryId: 'entry-1' }),
      'file:entry-1'
    );
    assert.equal(
      SessionStoreMod.makeSessionKey({ sourceType: 'kadi4mat', entryId: 42 }),
      'kadi4mat:42'
    );
  });

  it('enforces strict bounds on timeline (60), stream (12000), protocolText (24000), and userMessages (20)', () => {
    const store = SessionStoreMod.createSessionStore({ storage: createMockStorage() });
    const key = store.makeSessionKey({ sourceType: 'elabftw', entryType: 'experiment', entryId: 70 });

    const events = [];
    const unsub = store.subscribe((ev) => events.push(ev.type));

    store.upsertSession(key, {
      title: 'Growth Assay',
      assayId: 'Growth_Assay',
      status: 'running',
      protocolText: 'P'.repeat(30000)
    });
    assert.equal(store.getSession(key).protocolText.length, SessionStoreMod.MAX_PROTOCOL_CHARS);

    for (let i = 1; i <= 75; i++) {
      store.appendTimeline(key, { type: 'info', text: `step-${i}` });
    }
    const afterTl = store.getSession(key);
    assert.equal(afterTl.timeline.length, SessionStoreMod.MAX_TIMELINE_ITEMS);
    assert.equal(afterTl.timeline[0].text, 'step-16');
    assert.equal(afterTl.timeline[59].text, 'step-75');

    store.appendStream(key, 'A'.repeat(10000));
    store.appendStream(key, 'B'.repeat(5000));
    const afterStream = store.getSession(key);
    assert.equal(afterStream.streamText.length, SessionStoreMod.MAX_STREAM_CHARS);
    assert.ok(afterStream.streamText.endsWith('B'.repeat(5000)), 'stream keeps bounded tail');
    assert.ok(afterStream.streamText.startsWith('A'.repeat(7000)), 'stream trims leading overflow');

    for (let i = 1; i <= 25; i++) {
      store.recordUserMessage(key, { text: `User rule ${i}`, phase: 'steer' });
    }
    const afterMsgs = store.getSession(key);
    assert.equal(afterMsgs.userMessages.length, SessionStoreMod.MAX_USER_MESSAGES);
    assert.equal(afterMsgs.userMessages[0].text, 'User rule 6');
    assert.equal(afterMsgs.userMessages[19].text, 'User rule 25');

    store.setActiveKey(key);
    assert.equal(store.getActiveKey(), key);

    unsub();
    assert.ok(events.includes('upsert'));
    assert.ok(events.includes('timeline'));
    assert.ok(events.includes('stream'));
    assert.ok(events.includes('user_message'));
    assert.ok(events.includes('active'));

    store.clearSessions();
    assert.equal(store.listSessions().length, 0);
    assert.equal(store.getActiveKey(), null);
  });

  it('evicts oldest non-running sessions via LRU when exceeding MAX_SESSIONS (25) while keeping running sessions', () => {
    const store = SessionStoreMod.createSessionStore({ storage: createMockStorage() });

    // Create oldest session as 'running' -> must NEVER be evicted
    store.upsertSession('elabftw:experiment:running-0', { status: 'running', title: 'Active Run' });

    // Create 24 completed sessions (total = 25)
    for (let i = 1; i <= 24; i++) {
      store.upsertSession(`elabftw:experiment:${i}`, { status: 'done', title: `Done ${i}` });
    }
    assert.equal(store.listSessions().length, 25);

    // Touch session #1 via setActiveKey so #2 becomes the LRU non-running victim
    store.setActiveKey('elabftw:experiment:1');

    // Add session #25 -> triggers eviction of #2 (NOT running-0, NOT touched #1)
    store.upsertSession('elabftw:experiment:25', { status: 'done', title: 'Done 25' });
    assert.equal(store.listSessions().length, 25);
    assert.ok(store.getSession('elabftw:experiment:running-0'), 'running session must be preserved');
    assert.ok(store.getSession('elabftw:experiment:1'), 'recently accessed session must be preserved');
    assert.equal(store.getSession('elabftw:experiment:2'), null, 'oldest untouched non-running session must be evicted');
    assert.ok(store.getSession('elabftw:experiment:25'), 'new session must exist');
  });
});

describe('Elab2ArcAgentSessionStore: loadSessionsFromArcMemfs', () => {
  it('scans assays/ and studies/ up to 15 entries without overwriting active in-memory sessions', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-sessions-memfs-'));
    try {
      // Create 10 assays + 8 studies = 18 total on disk (cap should load <= 15)
      for (let i = 1; i <= 10; i++) {
        const assayDir = path.join(tmpDir, 'assays', `Assay_${String(i).padStart(2, '0')}`);
        fs.mkdirSync(path.join(assayDir, 'protocols'), { recursive: true });
        fs.mkdirSync(path.join(assayDir, 'elab2arc-metadata'), { recursive: true });
        fs.writeFileSync(
          path.join(assayDir, 'protocols', `eLabFTW_protocol_${i}_Assay.elab2arc.json`),
          JSON.stringify({ samples: [{ name: `S${i}` }], protocols: [{ name: `Step_${i}`, inputs: [`S${i}`], outputs: [`S${i}_out`], parameters: [] }] })
        );
        fs.writeFileSync(
          path.join(assayDir, 'protocols', `eLabFTW_protocol_${i}_Assay.elab2arc.md`),
          `# Protocol ${i}\nIncubate at 37 C.`
        );
        fs.writeFileSync(
          path.join(assayDir, 'elab2arc-metadata', 'latest.json'),
          JSON.stringify({
            source: { elabftw: { experimentId: String(i), title: `Assay Title ${i}`, type: 'experiment' } },
            llm: { enabled: true, modelUsed: 'MiniMax-M3.1-Flash', mode: 'hybrid_fast' }
          })
        );
      }
      for (let j = 1; j <= 8; j++) {
        const studyDir = path.join(tmpDir, 'studies', `Study_${String(j).padStart(2, '0')}`);
        fs.mkdirSync(path.join(studyDir, 'protocols'), { recursive: true });
        fs.writeFileSync(
          path.join(studyDir, 'protocols', `study_${j}.elab2arc.json`),
          JSON.stringify({ samples: [{ name: `ST${j}` }], protocols: [{ name: `StudyStep_${j}`, inputs: [`ST${j}`], outputs: [`ST${j}_out`], parameters: [] }] })
        );
        fs.writeFileSync(
          path.join(studyDir, 'protocols', `study_${j}.md`),
          `# Study ${j}`
        );
      }

      const store = SessionStoreMod.createSessionStore({ storage: createMockStorage() });
      // Pre-populate an active in-memory session for experiment 1
      store.upsertSession('elabftw:experiment:1', {
        sourceType: 'elabftw',
        entryType: 'experiment',
        entryId: '1',
        title: 'Live In-Memory Assay 1',
        assayId: 'Assay_01',
        status: 'done',
        streamText: 'LIVE_STREAM_CONTENT'
      });

      const loaded = store.loadSessionsFromArcMemfs({ fs, gitRoot: tmpDir, arcName: 'demo-arc' });
      assert.equal(loaded.length, 15, 'should cap loaded sessions at 15');

      // Existing in-memory session for experiment 1 must NOT be overwritten
      const existing = store.getSession('elabftw:experiment:1');
      assert.equal(existing.status, 'done');
      assert.equal(existing.title, 'Live In-Memory Assay 1');
      assert.equal(existing.streamText, 'LIVE_STREAM_CONTENT');

      // Assay 2 should be loaded with companion markdown + metadata
      const assay2 = store.getSession('elabftw:experiment:2');
      assert.ok(assay2);
      assert.equal(assay2.status, 'loaded');
      assert.equal(assay2.title, 'Assay Title 2');
      assert.equal(assay2.model, 'MiniMax-M3.1-Flash');
      assert.match(assay2.protocolText, /Incubate at 37 C/);
      assert.equal(assay2.draft.protocols[0].name, 'Step_2');
      assert.equal(assay2.arcContext.container, 'assays');

      // Study 1 should be loaded under studies/
      const study1 = store.getSession('arc:study:Study_01');
      assert.ok(study1);
      assert.equal(study1.status, 'loaded');
      assert.equal(study1.protocolText, '# Study 1');
      assert.equal(study1.arcContext.container, 'studies');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Elab2ArcAgentSessionStore: formatQuotedInstruction', () => {
  it('returns plain instruction when no quotes are provided', () => {
    assert.equal(SessionStoreMod.formatQuotedInstruction('Keep pH dimensionless', []), 'Keep pH dimensionless');
    assert.equal(SessionStoreMod.formatQuotedInstruction('  Fix units  ', null), 'Fix units');
  });

  it('formats cell, row, stream, and prompt quotes, enforces max 8 quotes and 280-char truncation', () => {
    const longVal = 'X'.repeat(400);
    const quotes = [
      { kind: 'cell', sheet: 'Cultivation', row: 2, col: 'Parameter [Temperature]', value: '37 °C' },
      { kind: 'row', sheet: 'Cultivation', row: 3, text: 'Input=S2; Temp=30 C; Time=120 min' },
      { kind: 'stream', text: 'Detected 3 replicates across plates A-C' },
      { kind: 'prompt', text: longVal },
      { kind: 'stream', text: 'extra-5' },
      { kind: 'stream', text: 'extra-6' },
      { kind: 'stream', text: 'extra-7' },
      { kind: 'stream', text: 'extra-8' },
      { kind: 'stream', text: 'MUST_BE_DROPPED_9' }
    ];
    const formatted = SessionStoreMod.formatQuotedInstruction('Split temperature into value and unit.', quotes);
    assert.match(formatted, /^\[Referenced context\]\n/);
    assert.match(formatted, /Table cell \(Cultivation, Row 2, Col "Parameter \[Temperature\]"\): 37 °C/);
    assert.match(formatted, /Table row \(Cultivation, Row 3\): Input=S2; Temp=30 C; Time=120 min/);
    assert.match(formatted, /Agent stream: "Detected 3 replicates across plates A-C"/);
    assert.match(formatted, /Protocol prompt: "/);
    assert.match(formatted, /\n\n\[User instruction\]\nSplit temperature into value and unit\.$/);
    assert.ok(!formatted.includes('MUST_BE_DROPPED_9'), 'must cap at 8 quotes');

    const quoteLines = formatted.split('[User instruction]')[0].trim().split('\n').slice(1);
    assert.equal(quoteLines.length, 8);
    for (const line of quoteLines) {
      assert.ok(line.length <= 284, `quote line exceeded cap: len=${line.length}`);
    }
  });
});

describe('Elab2ArcAgentSessionStore: UserFeedbackMemory persistence, scrubbing, dedup, and prompt cap', () => {
  it('persists across store instances, scrubs secrets, deduplicates case-insensitively, deletes, and clears', () => {
    const storage = createMockStorage({ elab2arc_elabtoken: 'MY_STORED_SECRET_VALUE' });
    const store1 = SessionStoreMod.createSessionStore({ storage });

    assert.equal(store1.buildLearnedPreferencesPromptBlock(), '');

    const r1 = store1.recordLearnedInstruction({
      instruction: 'Always split units using glpat-abc1234567890xyz and Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig and 9-0123456789abcdef0123456789abcdef01234567 and deadbeefdeadbeefdeadbeefdeadbeef and MY_STORED_SECRET_VALUE',
      entryTitle: 'Exp 70',
      sourceType: 'elabftw',
      phase: 'refine'
    });
    assert.ok(r1);
    assert.ok(!r1.instruction.includes('glpat-abc1234567890xyz'));
    assert.ok(!r1.instruction.includes('eyJhbGciOiJIUzI1NiJ9'));
    assert.ok(!r1.instruction.includes('0123456789abcdef0123456789abcdef'));
    assert.ok(!r1.instruction.includes('deadbeefdeadbeefdeadbeefdeadbeef'));
    assert.ok(!r1.instruction.includes('MY_STORED_SECRET_VALUE'));
    assert.match(r1.instruction, /\*\*\*/);

    // Deduplication by normalized lowercased text
    const r2 = store1.recordLearnedInstruction({ instruction: 'Keep OD600 unit empty' });
    const r3 = store1.recordLearnedInstruction({ instruction: '  keep   od600   unit  empty  ' });
    assert.equal(r3.id, r2.id);
    assert.equal(r3.count, 2);

    // Persistence across new store instance using same storage
    const store2 = SessionStoreMod.createSessionStore({ storage });
    const rules = store2.getLearnedInstructions();
    assert.equal(rules.length, 2);
    assert.equal(rules[0].id, r2.id, 'most recently refreshed rule should be first');

    // Prompt block formatting & char cap
    const block = store2.buildLearnedPreferencesPromptBlock({ maxItems: 12, maxChars: 1200 });
    assert.match(block, /^## Learned User Preferences \(from previous conversions\)/);
    assert.match(block, /- keep od600 unit empty/i);

    const tightBlock = store2.buildLearnedPreferencesPromptBlock({ maxItems: 12, maxChars: 160 });
    assert.ok(tightBlock.length <= 160, `expected <= 160 chars, got ${tightBlock.length}`);

    // Delete single rule
    assert.equal(store2.deleteLearnedInstruction(r2.id), true);
    assert.equal(store2.deleteLearnedInstruction('nonexistent'), false);
    assert.equal(store2.getLearnedInstructions().length, 1);

    // Clear all
    store2.clearLearnedInstructions();
    assert.equal(store2.getLearnedInstructions().length, 0);
    assert.equal(store2.buildLearnedPreferencesPromptBlock(), '');
  });

  it('caps stored learned instructions at MAX_LEARNED_RULES (40)', () => {
    const store = SessionStoreMod.createSessionStore({ storage: createMockStorage() });
    for (let i = 1; i <= 50; i++) {
      store.recordLearnedInstruction({ instruction: `Preference number ${i}` });
    }
    const rules = store.getLearnedInstructions();
    assert.equal(rules.length, SessionStoreMod.MAX_LEARNED_RULES);
    assert.equal(rules[0].instruction, 'Preference number 50');
    assert.equal(rules[39].instruction, 'Preference number 11');
  });
});

describe('Elab2ArcAgent: Iterative refinement in hybrid_fast and agentic modes + runRefinementPass', () => {
  const existingDraft = {
    samples: [{
      name: 'WT_1',
      organism: 'Escherichia coli',
      characteristics: [{ category: 'Organism', value: 'Escherichia coli', unit: '' }]
    }],
    protocols: [{
      name: 'Cultivation',
      inputs: ['WT_1'],
      outputs: ['WT_1_grown'],
      parameters: [{ name: 'Temperature', value: '37', unit: '°C' }],
      factors: []
    }]
  };

  it('injects existingDraft, refinementInstruction, and auto-populated learnedPreferences in hybrid_fast mode (MiniMax-M3.1-Flash) and accepts patch Turn 1', async () => {
    const w = loadAgentBrowserWindow();
    w.Elab2ArcAgentSessionStore.clearLearnedInstructions();
    w.Elab2ArcAgentSessionStore.recordLearnedInstruction({
      instruction: 'Use separate numeric value and unit for incubation duration.'
    });

    const sentPayloads = [];
    const observedEvents = [];
    const mockLlm = {
      getSelectedProvider: () => 'dataplan',
      getSelectedModel: () => 'MiniMax-M3.1-Flash',
      chatCompletion: async ({ messages }) => {
        sentPayloads.push(messages);
        // Turn 1 returns a surgical patch against existingDraft!
        return {
          content: JSON.stringify({
            patchProtocols: [{
              index: 0,
              addParameters: [{ name: 'Duration', value: '120', unit: 'min' }]
            }]
          }),
          finishReason: 'stop'
        };
      }
    };

    const res = await w.Elab2ArcAgent.runRefinementPass({
      protocolText: 'Grow E. coli WT_1 at 37 °C for 120 min.',
      metadata: { assayId: 'Assay_Refine_1' },
      existingDraft,
      instruction: 'Add the missing 120 min duration to Cultivation.',
      quotes: [{ kind: 'cell', sheet: 'Cultivation', row: 1, col: 'Parameter [Temperature]', value: '37 °C' }],
      llmImpl: mockLlm,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ([]) }),
      onEvent: (ev) => observedEvents.push(ev)
    });

    assert.equal(res.report.mode, 'hybrid_fast');
    assert.equal(res.report.improvedFromExistingDraft, true);
    assert.equal(res.report.refinedByUser, true);
    assert.equal(res.report.learnedPreferencesApplied, true);

    assert.ok(sentPayloads.length >= 1);
    const userPrompt = sentPayloads[0][1].content;
    assert.match(userPrompt, /## Learned User Preferences/);
    assert.match(userPrompt, /Use separate numeric value and unit for incubation duration\./);
    assert.match(userPrompt, /## Existing Conversion Draft \(Improve \/ Refine on top of this\)/);
    assert.match(userPrompt, /"WT_1_grown"/);
    assert.match(userPrompt, /## User Refinement Instruction/);
    assert.match(userPrompt, /Table cell \(Cultivation, Row 1, Col "Parameter \[Temperature\]"\): 37 °C/);
    assert.match(userPrompt, /Add the missing 120 min duration to Cultivation\./);

    // Patch from Turn 1 was applied cleanly onto existingDraft
    assert.equal(res.llmData.protocols[0].name, 'Cultivation');
    assert.ok(res.llmData.protocols[0].parameters.some((p) => p.name === 'Temperature' && p.value === '37'));
    assert.ok(res.llmData.protocols[0].parameters.some((p) => p.name === 'Duration' && p.value === '120' && p.unit === 'min'));

    // Emitted user_instruction event
    assert.ok(observedEvents.some((e) => e.type === 'user_instruction' && e.hasExistingDraft === true));
  });

  it('preloads existingDraft and injects refinementInstruction & learnedPreferences in agentic tool loop (supporting direct isa_patch_draft)', async () => {
    const w = loadAgentBrowserWindow();
    const sentPayloads = [];
    const observedEvents = [];
    let turn = 0;

    const mockLlm = {
      getSelectedProvider: () => 'custom',
      getSelectedModel: () => 'gpt-4o-tool-model',
      chatCompletion: async ({ messages }) => {
        turn += 1;
        sentPayloads.push(JSON.parse(JSON.stringify(messages)));
        if (turn === 1) {
          // Directly call isa_patch_draft on Turn 1 against preloaded existingDraft!
          return {
            content: '',
            toolCalls: [{
              id: 'call_patch_1',
              name: 'isa_patch_draft',
              arguments: {
                patchProtocols: [{
                  index: 0,
                  updateParameters: [{ name: 'Temperature', value: '30', unit: '°C' }]
                }]
              }
            }],
            finishReason: 'tool_calls'
          };
        }
        return {
          content: '',
          toolCalls: [{
            id: 'call_submit_1',
            name: 'submit_extraction',
            arguments: { useLastValidated: true }
          }],
          finishReason: 'tool_calls'
        };
      }
    };

    const res = await w.Elab2ArcAgent.runExtractionAgent({
      protocolText: 'Grow E. coli WT_1 at 30 °C.',
      metadata: { assayId: 'Assay_Agentic_Refine' },
      existingDraft,
      refinementInstruction: 'Correct Temperature to 30 °C.',
      learnedPreferences: 'Always preserve WT sample naming.',
      llmImpl: mockLlm,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ([]) }),
      onEvent: (ev) => observedEvents.push(ev)
    });

    assert.equal(res.report.mode, 'agentic');
    assert.equal(res.report.improvedFromExistingDraft, true);
    assert.equal(res.report.refinedByUser, true);
    assert.equal(res.report.learnedPreferencesApplied, true);

    const firstUserMsg = sentPayloads[0][1].content;
    assert.match(firstUserMsg, /Always preserve WT sample naming\./);
    assert.match(firstUserMsg, /## Existing Conversion Draft/);
    assert.match(firstUserMsg, /Correct Temperature to 30 °C\./);

    assert.equal(res.llmData.protocols[0].parameters[0].value, '30');
    assert.ok(observedEvents.some((e) => e.type === 'user_instruction'));
  });

  it('bounds very large existingDraft JSON cleanly to <= 16000 chars', () => {
    const w = loadAgentBrowserWindow();
    const hugeSamples = Array.from({ length: 300 }, (_, i) => ({
      name: `Sample_${i}_${'X'.repeat(40)}`,
      organism: 'Arabidopsis thaliana',
      characteristics: [{ category: 'Genotype', value: `Mutant_${i}_${'Y'.repeat(40)}`, unit: '' }]
    }));
    const hugeDraft = {
      samples: hugeSamples,
      protocols: [{
        name: 'HugeStep',
        description: 'D'.repeat(2000),
        inputs: hugeSamples.map((s) => s.name),
        outputs: hugeSamples.map((s) => `${s.name}_out`),
        parameters: [{ name: 'OD600', value: hugeSamples.map((_, i) => String(i)), unit: '' }]
      }]
    };
    const compact = w.Elab2ArcAgent.serializeCompactExistingDraft(hugeDraft, 16000);
    assert.ok(compact.length > 0 && compact.length <= 16000, `expected bounded <= 16000, got ${compact.length}`);
  });
});

describe('Elab2ArcEntryExtraction: cache bypass, forwarding, and oneshot refinement appendix', () => {
  const cachedPreview = {
    llmData: { samples: [{ name: 'OldS' }], protocols: [{ name: 'OldStep', inputs: ['OldS'], outputs: ['OldOut'], parameters: [] }] },
    provider: 'dataplan',
    model: 'MiniMax-M3.1-Flash',
    aiMode: 'auto'
  };

  const baseLlmConfig = {
    enabled: true,
    provider: 'dataplan',
    modelRequested: 'MiniMax-M3.1-Flash',
    aiMode: 'auto',
    aiFlags: { explicitAgentOn: true }
  };

  it('bypasses preview cache when existingDraft is supplied and forwards existingDraft/refinementInstruction/learnedPreferences to agent', async () => {
    let seenAgentOpts = null;
    const res = await EntryExtMod.runEntryExtraction({
      llmConfig: baseLlmConfig,
      markdown: 'Incubate at 37 C for 30 min.',
      assayId: 'Assay_Improve',
      elabid: 70,
      entryType: 'experiment',
      protocolMetadata: { protocolFilename: 'p.md', protocolPath: 'assays/Assay_Improve/protocols/p.md', assayId: 'Assay_Improve' },
      gitRoot: 'arc/',
      datasetPath: 'arc/assays/Assay_Improve/dataset',
      cachedPreview,
      existingDraft: { samples: [{ name: 'S1' }], protocols: [{ name: 'Step1', inputs: ['S1'], outputs: ['S1_out'], parameters: [] }] },
      refinementInstruction: 'Add 30 min duration.',
      learnedPreferences: 'Always split units.',
      agent: {
        runExtractionAgent: async (opts) => {
          seenAgentOpts = opts;
          return {
            llmData: { samples: [{ name: 'S1' }], protocols: [{ name: 'Step1', inputs: ['S1'], outputs: ['S1_out'], parameters: [{ name: 'Duration', value: '30', unit: 'min' }] }] },
            report: { mode: 'hybrid_fast', turns: 1 }
          };
        }
      }
    });

    assert.equal(res.status, 'extracted', 'must bypass preview cache and run fresh extraction');
    assert.equal(res.mode, 'agentic');
    assert.ok(seenAgentOpts);
    assert.equal(seenAgentOpts.existingDraft.samples[0].name, 'S1');
    assert.equal(seenAgentOpts.refinementInstruction, 'Add 30 min duration.');
    assert.equal(seenAgentOpts.learnedPreferences, 'Always split units.');
  });

  it('bypasses preview cache on bypassPreviewCache:true and appends refinement/preferences appendix in oneshot fallback path', async () => {
    let seenOneShotPrompt = '';
    const res = await EntryExtMod.runEntryExtraction({
      llmConfig: { ...baseLlmConfig, aiFlags: { explicitOneShotOff: true } },
      markdown: 'Centrifuge at 4000 rpm for 5 min.',
      assayId: 'Assay_OneShot',
      elabid: 71,
      entryType: 'experiment',
      protocolMetadata: { protocolFilename: 'p.md', protocolPath: 'assays/Assay_OneShot/protocols/p.md', assayId: 'Assay_OneShot' },
      gitRoot: 'arc/',
      datasetPath: 'arc/assays/Assay_OneShot/dataset',
      cachedPreview,
      bypassPreviewCache: true,
      existingDraft: { samples: [{ name: 'S1' }], protocols: [{ name: 'Spin', inputs: ['S1'], outputs: ['S1_pellet'], parameters: [] }] },
      refinementInstruction: 'Include 4000 rpm speed parameter.',
      learnedPreferences: 'Prefer rpm over rcf when stated.',
      llm: {
        callTogetherAI: async (text) => {
          seenOneShotPrompt = text;
          return { samples: [{ name: 'S1' }], protocols: [{ name: 'Spin', inputs: ['S1'], outputs: ['S1_pellet'], parameters: [{ name: 'Speed', value: '4000', unit: 'rpm' }] }] };
        }
      }
    });

    assert.equal(res.status, 'extracted');
    assert.equal(res.mode, 'oneshot');
    assert.match(seenOneShotPrompt, /Centrifuge at 4000 rpm for 5 min\./);
    assert.match(seenOneShotPrompt, /## Learned User Preferences/);
    assert.match(seenOneShotPrompt, /Prefer rpm over rcf when stated\./);
    assert.match(seenOneShotPrompt, /## Existing Conversion Draft/);
    assert.match(seenOneShotPrompt, /"S1_pellet"/);
    assert.match(seenOneShotPrompt, /## User Refinement Instruction/);
    assert.match(seenOneShotPrompt, /Include 4000 rpm speed parameter\./);
  });
});

describe('Elab2ArcAgentSessionStore: ARC stream/prompt hydration, column quotes, current-batch tracking & two-tier Project+Personal memory', () => {
  it('hydrates streamText, protocolText, and timeline from ARC memfs (streamExcerpt, agentTrace fallback, and metadata.llm.prompt.full)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-memfs-stream-'));
    try {
      const arcRoot = path.join(tmp, 'MyARC');
      // Assay 1: has explicit streamExcerpt + companion markdown
      const a1Proto = path.join(arcRoot, 'assays', 'Assay_Stream', 'protocols');
      const a1Meta = path.join(arcRoot, 'assays', 'Assay_Stream', 'elab2arc-metadata');
      fs.mkdirSync(a1Proto, { recursive: true });
      fs.mkdirSync(a1Meta, { recursive: true });
      fs.writeFileSync(path.join(a1Proto, 'p1.elab2arc.json'), JSON.stringify({ samples: [{ name: 'S1' }], protocols: [] }));
      fs.writeFileSync(path.join(a1Proto, 'p1.md'), '# Protocol 1\nIncubate at 25 C.');
      fs.writeFileSync(path.join(a1Meta, 'latest.json'), JSON.stringify({
        source: { elabftw: { experimentId: '501', title: 'Assay Stream Excerpt', type: 'experiment' } },
        llm: { enabled: true, modelUsed: 'MiniMax-M3.1-Flash', mode: 'hybrid_fast', streamExcerpt: 'Turn 1: extracted S1 with 25 C.' },
        files: { protocolPath: 'protocols/p1.md' }
      }));

      // Assay 2: older ARC without streamExcerpt and without .md -> falls back to agentTrace + metadata.llm.prompt.full
      const a2Proto = path.join(arcRoot, 'assays', 'Assay_Legacy', 'protocols');
      const a2Meta = path.join(arcRoot, 'assays', 'Assay_Legacy', 'elab2arc-metadata');
      fs.mkdirSync(a2Proto, { recursive: true });
      fs.mkdirSync(a2Meta, { recursive: true });
      fs.writeFileSync(path.join(a2Proto, 'p2.elab2arc.json'), JSON.stringify({ samples: [{ name: 'L1' }], protocols: [] }));
      fs.writeFileSync(path.join(a2Meta, 'conversion-20261201.json'), JSON.stringify({
        source: { elabftw: { experimentId: '502', title: 'Legacy ARC Entry', type: 'experiment' } },
        llm: { enabled: true, modelUsed: 'Qwen3', mode: 'agentic', prompt: { full: 'SYSTEM PROMPT FULL TEXT FOR LEGACY ASSAY' } },
        results: { status: 'success', samplesExtracted: 1, protocolsExtracted: 0 },
        agentTrace: { events: [{ turn: 1, tool: 'isa_validate_draft', summary: 'Validated 1 sample' }] }
      }));

      const store = SessionStoreMod.createSessionStore({ storage: createMockStorage() });
      const batchId = store.startNewBatch('batch-current');
      store.upsertSession('elabftw:experiment:999', { title: 'Current Run Entry', status: 'done', batchId });

      const loaded = store.loadSessionsFromArcMemfs({ fs, gitRoot: arcRoot, arcName: 'MyARC' });
      assert.equal(loaded.length, 2);

      const s1 = store.getSession('elabftw:experiment:501');
      assert.equal(s1.batchId, null, 'ARC-loaded sessions must have batchId = null');
      assert.match(s1.streamText, /Turn 1: extracted S1 with 25 C/);
      assert.match(s1.protocolText, /Incubate at 25 C/);

      const s2 = store.getSession('elabftw:experiment:502');
      assert.match(s2.streamText, /Archived ARC Conversion.*Qwen3/);
      assert.match(s2.streamText, /isa_validate_draft/);
      assert.match(s2.protocolText, /SYSTEM PROMPT FULL TEXT FOR LEGACY ASSAY/);
      assert.ok(s2.timeline.some((t) => /isa_validate_draft/.test(t.text || '')));

      const cur = store.getSession('elabftw:experiment:999');
      assert.equal(cur.batchId, 'batch-current');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('formats column quotes cleanly and persists two-tier Personal (browser) + Project (ARC) learned memory', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'elab2arc-proj-mem-'));
    try {
      const arcRoot = path.join(tmp, 'ProjectARC');
      fs.mkdirSync(arcRoot, { recursive: true });
      const storage = createMockStorage();
      const store = SessionStoreMod.createSessionStore({ storage });

      // Column quote formatting
      const formatted = store.formatQuotedInstruction('Rename this column to Concentration', [
        { kind: 'column', sheet: 'Assay_1', col: 'Parameter [Conc]', text: 'values: 10 mM, 20 mM' }
      ]);
      assert.match(formatted, /Table column \(Assay_1, Col "Parameter \[Conc\]"\): values: 10 mM, 20 mM/);

      // Personal rule stored in localStorage, promoted to Project ARC and persisted to elab2arc-metadata/project-memory.json
      const r1 = store.recordLearnedInstruction({ instruction: 'Always keep CCCP as a Factor column' });
      const r2 = store.recordLearnedInstruction({ instruction: 'Use Kelvin only when explicitly written', scope: 'personal' });
      assert.equal(r1.scope, 'personal');
      assert.equal(store.getLearnedInstructions().length, 2);

      const moved = store.setLearnedInstructionScope(r1.id, 'project');
      assert.equal(moved.scope, 'project');
      const rel = store.saveProjectMemoryToArcMemfs({ fs, gitRoot: arcRoot });
      assert.equal(rel, 'elab2arc-metadata/project-memory.json');
      assert.ok(fs.existsSync(path.join(arcRoot, rel)));

      // Fresh store in another browser (empty localStorage!) loads Project memory from ARC memfs
      const otherBrowserStore = SessionStoreMod.createSessionStore({ storage: createMockStorage() });
      const loadedProj = otherBrowserStore.loadProjectMemoryFromArcMemfs({ fs, gitRoot: arcRoot, arcName: 'ProjectARC' });
      assert.equal(loadedProj.length, 1);
      assert.equal(loadedProj[0].scope, 'project');
      assert.match(loadedProj[0].instruction, /CCCP as a Factor/);

      // Prompt block merges Project ([Project ARC]) + Personal rules
      otherBrowserStore.recordLearnedInstruction({ instruction: r2.instruction, scope: 'personal' });
      const promptBlock = otherBrowserStore.buildLearnedPreferencesPromptBlock();
      assert.match(promptBlock, /\[Project ARC\] Always keep CCCP as a Factor column/);
      assert.match(promptBlock, /Use Kelvin only when explicitly written/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('keeps memory strictly opt-in, records short prompt history with warning-reduction impact, supports editing & promotion', () => {
    const storage = createMockStorage();
    const store = SessionStoreMod.createSessionStore({ storage });

    // Submitting a normal user message records into Prompt History, NOT Learned Memory!
    const msg = store.recordUserMessage('elabftw:experiment:70', {
      text: 'Split incubation temperature and duration into separate Parameter columns',
      phase: 'post_convert',
      warningsBefore: 4
    });
    assert.ok(msg && msg.historyId);
    assert.equal(store.getLearnedInstructions().length, 0, 'recordUserMessage must NOT auto-save to memory');
    assert.equal(store.getPromptHistory().length, 1);

    // Record warning-reduction feedback on that prompt history item
    const impacted = store.updatePromptHistoryImpact(msg.historyId, {
      warningsBefore: 4,
      warningsAfter: 1,
      resolvedCodes: ['MISSING_UNIT', 'MERGED_PARAM']
    });
    assert.equal(impacted.warningDelta, -3);
    assert.deepEqual(impacted.resolvedCodes, ['MISSING_UNIT', 'MERGED_PARAM']);

    // Explicitly promote prompt from history to Personal memory (carries warningNote + warningDelta!)
    const promoted = store.promotePromptHistoryToMemory(msg.historyId, { scope: 'personal' });
    assert.ok(promoted);
    assert.equal(store.getLearnedInstructions().length, 1);
    assert.match(promoted.warningNote, /4→1|Reduced/);
    assert.equal(promoted.warningDelta, -3);

    // Edit memory rule inline (updateLearnedInstruction) and verify persistence across reload
    const edited = store.updateLearnedInstruction(promoted.id, {
      instruction: 'Always split temperature and duration into separate unitized Parameter columns'
    });
    assert.equal(edited.instruction, 'Always split temperature and duration into separate unitized Parameter columns');

    const reloaded = SessionStoreMod.createSessionStore({ storage });
    assert.equal(reloaded.getLearnedInstructions().length, 1);
    assert.equal(reloaded.getLearnedInstructions()[0].instruction, 'Always split temperature and duration into separate unitized Parameter columns');
    assert.equal(reloaded.getPromptHistory().length, 1);
    assert.equal(reloaded.getPromptHistory()[0].savedToMemoryId, promoted.id);
  });
});
