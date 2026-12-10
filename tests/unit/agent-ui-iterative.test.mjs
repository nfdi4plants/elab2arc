// Unit tests for Agent Workspace iterative UI (js/modules/agent-ui.js):
//   1. Multi-entry switcher & background streaming isolation via Elab2ArcAgentSessionStore
//   2. Interactive select-and-quote on ISA table cells & row headers, chip removal, max 8 cap, XSS safety
//   3. Quoting from live stream & source prompt (selection + fallback excerpt) into live steer & refinement
//   4. Post-conversion iterative refinement mode (controls, Enter/click submit, restore on next live run)
//   5. Learned user instructions drawer (render, single delete, Clear All, store subscription sync)
//   6. Defensive fallback without Elab2ArcAgentSessionStore & legacy minimal DOM auto-creation
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const MODULES_DIR = path.join(ROOT, 'js', 'modules');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const SESSION_STORE_SRC = fs.readFileSync(path.join(MODULES_DIR, 'agent-session-store.js'), 'utf8');
const AGENT_UI_SRC = fs.readFileSync(path.join(MODULES_DIR, 'agent-ui.js'), 'utf8');

function createWorkspaceDom({ includeSessionStore = true, html = INDEX_HTML } = {}) {
  const dom = new JSDOM(html, {
    runScripts: 'outside-only',
    url: 'http://127.0.0.1:8785/index.html'
  });
  const w = dom.window;
  w.console = { log() {}, info() {}, debug() {}, warn() {}, error: console.error };
  if (includeSessionStore) {
    w.eval(SESSION_STORE_SRC);
  }
  w.eval(AGENT_UI_SRC);
  return w;
}

const SAMPLE_DRAFT_A = {
  samples: [
    {
      name: 'Sample_A1',
      characteristics: [
        { category: 'Organism', value: 'Escherichia coli', termAccession: 'NCBITaxon:562' },
        { category: 'Strain', value: '<img src=x onerror=alert(1)>' }
      ]
    },
    {
      name: 'Sample_A2',
      characteristics: [
        { category: 'Organism', value: 'Escherichia coli', termAccession: 'NCBITaxon:562' },
        { category: 'Strain', value: 'BL21(DE3)' }
      ]
    }
  ],
  protocols: [
    {
      name: 'Cultivation',
      inputs: ['Sample_A1', 'Sample_A2'],
      outputs: ['Cult_A1', 'Cult_A2'],
      parameters: [
        { name: 'Temperature', value: '37', unit: '°C' },
        { name: 'Duration', value: '16', unit: 'h' }
      ],
      factors: [{ name: 'Glucose', value: ['0', '20'], unit: 'mM' }]
    }
  ]
};

const SAMPLE_DRAFT_B = {
  samples: [
    {
      name: 'Plant_B1',
      characteristics: [{ category: 'Organism', value: 'Arabidopsis thaliana', termAccession: 'NCBITaxon:3702' }]
    }
  ],
  protocols: [
    {
      name: 'Drought Stress',
      inputs: ['Plant_B1'],
      outputs: ['Stressed_B1'],
      parameters: [{ name: 'Humidity', value: '30', unit: '%' }]
    }
  ]
};

test('1. Multi-entry switcher preserves Session A while Session B streams in background and switches cleanly', () => {
  const w = createWorkspaceDom();
  const doc = w.document;
  const panel = doc.getElementById('agentActivityPanel');
  const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);
  const store = w.Elab2ArcAgentSessionStore;

  const switchedSessions = [];
  ctrl.setCallbacks({
    onSwitchEntry: (session) => switchedSessions.push(session.key)
  });

  // Entry A starts and completes
  const keyA = store.makeSessionKey({ sourceType: 'elabftw', entryType: 'experiment', entryId: '70' });
  ctrl.attachRun({
    steering: null,
    sessionKey: keyA,
    title: 'Entry A — Glucose assay',
    sourceType: 'elabftw',
    entryType: 'experiment',
    entryId: '70',
    protocolText: 'Protocol A: Grow E. coli in M9 with 20 mM glucose at 37 C.'
  });
  ctrl.handleEvent({ type: 'run_start', title: 'Entry A — Glucose assay', model: 'MiniMax-M3.1-Flash', maxTurns: 2 });
  ctrl.handleEvent({ type: 'turn_start', turn: 1, maxTurns: 2 });
  ctrl.handleEvent({ type: 'stream_delta', delta: 'Reasoning for Entry A: extracting glucose factor.' });
  ctrl.handleEvent({ type: 'tool_start', id: 'tA1', turn: 1, name: 'ontology_search', argsPreview: 'Escherichia coli' });
  ctrl.handleEvent({ type: 'tool_end', id: 'tA1', turn: 1, name: 'ontology_search', ok: true, summary: 'Resolved NCBITaxon:562', draft: SAMPLE_DRAFT_A });
  ctrl.handleEvent({ type: 'run_end', ok: true, turns: 1, draft: SAMPLE_DRAFT_A });
  ctrl.recordEntryChanges({
    sessionKey: keyA,
    title: 'Entry A — Glucose assay',
    entryLabel: 'Experiment #70',
    fileUrl: 'https://git.nfdi4plants.org/elab/arc/-/blob/main/assays/A/isa.assay.xlsx',
    diffHtml: '<div class="diff-a">DIFF_ENTRY_A</div>'
  });

  // Entry B starts running (must NOT erase Entry A!)
  const keyB = store.makeSessionKey({ sourceType: 'elabftw', entryType: 'experiment', entryId: '71' });
  ctrl.attachRun({
    steering: null,
    sessionKey: keyB,
    title: 'Entry B — Drought stress',
    sourceType: 'elabftw',
    entryType: 'experiment',
    entryId: '71',
    protocolText: 'Protocol B: Subject Arabidopsis thaliana to 30% humidity drought stress.'
  });
  ctrl.handleEvent({ type: 'run_start', title: 'Entry B — Drought stress', model: 'MiniMax-M3.1-Flash', maxTurns: 2 });
  ctrl.handleEvent({ type: 'turn_start', turn: 1, maxTurns: 2 });
  ctrl.handleEvent({ type: 'stream_delta', delta: 'Initial stream for Entry B.' });

  const switcherWrap = doc.getElementById('agentEntrySwitcherWrap');
  assert.equal(switcherWrap.classList.contains('d-none'), false, 'entry switcher wrap must be visible');
  let pills = doc.querySelectorAll('#agentEntrySwitcher .agent-entry-pill');
  assert.equal(pills.length, 2, 'switcher must show both Session A and Session B');
  assert.equal(pills[0].dataset.sessionKey, keyA);
  assert.ok(pills[0].textContent.includes('✓'), 'completed Session A pill must show done indicator');
  assert.equal(pills[1].dataset.sessionKey, keyB);
  assert.ok(pills[1].classList.contains('active'), 'running Session B pill must be active');
  assert.ok(pills[1].textContent.includes('●'), 'running Session B pill must show running indicator');

  // User clicks Session A pill WHILE Session B is still streaming!
  pills[0].click();
  assert.equal(switchedSessions[switchedSessions.length - 1], keyA);
  assert.match(doc.getElementById('agentRunTitle').textContent, /Entry A — Glucose assay/);
  assert.match(doc.getElementById('agentLiveStreamPre').textContent, /Reasoning for Entry A/);
  assert.match(doc.getElementById('agentPromptPreviewPre').textContent, /Protocol A: Grow E\. coli/);
  assert.ok(doc.getElementById('agentDraftTablesContainer').textContent.includes('Sample_A1'));
  assert.ok(doc.getElementById('agentChangesContainer').textContent.includes('DIFF_ENTRY_A'));
  assert.ok(doc.getElementById('agentTimelineFeed').textContent.includes('Resolved NCBITaxon:562'));

  // Background events arrive for Session B while user is inspecting Session A
  ctrl.handleEvent({ type: 'stream_delta', delta: ' More tokens for Entry B!' });
  ctrl.handleEvent({ type: 'tool_start', id: 'tB1', turn: 1, name: 'isa_validate_draft', argsPreview: 'Drought Stress' });
  ctrl.handleEvent({ type: 'tool_end', id: 'tB1', turn: 1, name: 'isa_validate_draft', ok: true, summary: 'Draft B valid', draft: SAMPLE_DRAFT_B });
  ctrl.handleEvent({ type: 'run_end', ok: true, turns: 1, draft: SAMPLE_DRAFT_B });

  // Session A's visible DOM must stay completely untouched!
  assert.match(doc.getElementById('agentRunTitle').textContent, /Entry A — Glucose assay/);
  assert.ok(!doc.getElementById('agentLiveStreamPre').textContent.includes('Entry B'), 'background Session B stream must not corrupt Session A view');
  assert.ok(doc.getElementById('agentDraftTablesContainer').textContent.includes('Sample_A1'), 'Session A draft table must remain visible');
  assert.ok(!doc.getElementById('agentDraftTablesContainer').textContent.includes('Plant_B1'));

  // Now switch back to Session B -> all live background updates must be present immediately!
  pills = doc.querySelectorAll('#agentEntrySwitcher .agent-entry-pill');
  pills[1].click();
  assert.equal(switchedSessions[switchedSessions.length - 1], keyB);
  assert.match(doc.getElementById('agentRunTitle').textContent, /Entry B — Drought stress/);
  assert.match(doc.getElementById('agentRunStatusBadge').textContent, /Completed/);
  assert.match(doc.getElementById('agentLiveStreamPre').textContent, /More tokens for Entry B!/);
  assert.match(doc.getElementById('agentPromptPreviewPre').textContent, /Protocol B: Subject Arabidopsis/);
  assert.ok(doc.getElementById('agentTimelineFeed').textContent.includes('Draft B valid'));
  assert.ok(doc.getElementById('agentDraftTablesContainer').textContent.includes('Plant_B1'));

  // External statuses (loaded / refined / failed) render crisp status icons on switcher pills
  store.upsertSession('arc:assay:OldAssay', { title: 'Loaded ARC Assay', status: 'loaded', draft: SAMPLE_DRAFT_B });
  store.upsertSession(keyA, { status: 'refined' });
  store.upsertSession('elabftw:experiment:99', { title: 'Failed Entry', status: 'failed' });
  const pillByKey = new Map(
    Array.from(doc.querySelectorAll('#agentEntrySwitcher .agent-entry-pill')).map((b) => [b.dataset.sessionKey, b])
  );
  assert.ok(pillByKey.get('arc:assay:OldAssay').textContent.includes('📂'));
  assert.ok(pillByKey.get(keyA).textContent.includes('✨'));
  assert.ok(pillByKey.get('elabftw:experiment:99').textContent.includes('⚠'));
});

test('2. Table cell & row header select-and-quote creates XSS-safe chips, removes chips, and enforces max 8 cap', () => {
  const w = createWorkspaceDom();
  const doc = w.document;
  const panel = doc.getElementById('agentActivityPanel');
  const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);

  // Build a draft with enough cells (12+) to test the max 8 quote cap
  const bigDraft = {
    samples: Array.from({ length: 5 }, (_, i) => ({
      name: `S${i + 1}`,
      characteristics: [
        { category: 'Organism', value: i === 0 ? '<img src=x onerror=alert(1)>' : `Org_${i + 1}` },
        { category: 'Tissue', value: `Leaf_${i + 1}` }
      ]
    })),
    protocols: []
  };

  ctrl.attachRun({ sessionKey: 'elabftw:experiment:80', title: 'Quote Test' });
  ctrl.handleEvent({ type: 'run_end', ok: true, turns: 1, draft: bigDraft });

  const tablesEl = doc.getElementById('agentDraftTablesContainer');
  const chipsEl = doc.getElementById('agentQuoteChips');
  assert.equal(chipsEl.classList.contains('d-none'), true, 'quote chips bar hidden when empty');

  // Click cell with XSS payload
  const cells = tablesEl.querySelectorAll('td.agent-quotable-cell');
  assert.ok(cells.length >= 12, 'data cells must have .agent-quotable-cell class');
  cells[1].click(); // Characteristic [Organism] row 1 = <img src=x onerror=alert(1)>
  assert.equal(cells[1].classList.contains('agent-quoted-cell'), true, 'clicked cell gets .agent-quoted-cell highlight');
  assert.equal(chipsEl.classList.contains('d-none'), false, 'quote chips bar becomes visible');
  assert.equal(chipsEl.querySelectorAll('img').length, 0, 'quote chips must never interpret HTML/XSS');
  assert.ok(chipsEl.textContent.includes('<img src=x onerror=alert(1)>'));

  // Clicking same cell twice deduplicates cleanly
  cells[1].click();
  assert.equal(ctrl.getPendingQuotes().length, 1, 'duplicate cell click must not duplicate quote chip');

  // Click a row header to quote entire row
  const rowHeaders = tablesEl.querySelectorAll('td.row-header.agent-quotable-row');
  assert.equal(rowHeaders.length, 5);
  rowHeaders[1].click(); // Row 2
  const quotesAfterRow = ctrl.getPendingQuotes();
  assert.equal(quotesAfterRow.length, 2);
  assert.equal(quotesAfterRow[1].kind, 'row');
  assert.match(quotesAfterRow[1].text, /Sample Table · Row 2:.*Source Name=S2.*Org_2/);

  // Remove the first chip via its × button
  const removeBtn = chipsEl.querySelector('.agent-quote-chip-remove');
  removeBtn.click();
  assert.equal(ctrl.getPendingQuotes().length, 1);
  assert.equal(ctrl.getPendingQuotes()[0].kind, 'row');

  // Click 10 more distinct cells -> max 8 cap must be enforced!
  for (let i = 0; i < 10; i++) {
    cells[i].click();
  }
  assert.equal(ctrl.getPendingQuotes().length, 8, 'pending quotes must cap strictly at 8');
  assert.equal(chipsEl.querySelectorAll('.agent-quote-chip').length, 8, 'DOM must render at most 8 quote chips');
});

test('3. Stream & prompt quoting ONLY quotes mouse-selected text inside each box (no fallback) and records learned memory', () => {
  const w = createWorkspaceDom();
  const doc = w.document;
  const panel = doc.getElementById('agentActivityPanel');
  const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);
  const store = w.Elab2ArcAgentSessionStore;

  const queuedInstructions = [];
  const interruptedInstructions = [];
  const fakeSteering = {
    queueInstruction: (txt) => queuedInstructions.push(txt),
    interruptAndSteer: (txt) => interruptedInstructions.push(txt),
    stop: () => {}
  };

  ctrl.attachRun({
    steering: fakeSteering,
    sessionKey: 'file:eln-1',
    title: 'ELN Protocol 1',
    sourceType: 'file',
    entryId: 'eln-1',
    protocolText: 'Step 1: Incubate cells in LB broth at 37 C for 2 hours, then centrifuge at 4000 g.'
  });
  ctrl.handleEvent({ type: 'run_start', title: 'ELN Protocol 1', model: 'MiniMax-M3.1-Flash', maxTurns: 4 });
  ctrl.handleEvent({ type: 'stream_delta', delta: 'Thinking: centrifuge speed 4000 g might be a Parameter on Harvesting step.' });
  // Force flush so #agentLiveStreamPre has text
  ctrl.handleEvent({ type: 'tool_start', id: 't1', turn: 1, name: 'isa_validate_draft', argsPreview: 'check' });

  const streamPre = doc.getElementById('agentLiveStreamPre');
  const promptPre = doc.getElementById('agentPromptPreviewPre');
  const titleEl = doc.getElementById('agentRunTitle');

  // Empty selection -> NEITHER Quote stream NOR Quote prompt may add a quote chip
  w.getSelection = () => ({ toString: () => '', isCollapsed: true, anchorNode: null, focusNode: null, rangeCount: 0 });
  doc.getElementById('agentQuoteStreamBtn').click();
  doc.getElementById('agentQuotePromptBtn').click();
  assert.equal(ctrl.getPendingQuotes().length, 0, 'clicking quote buttons without mouse selection must NOT add any quote');

  // Selection OUTSIDE streamPre/promptPre -> must NOT quote
  w.getSelection = () => ({
    toString: () => 'ELN Protocol 1',
    isCollapsed: false,
    anchorNode: titleEl.firstChild,
    focusNode: titleEl.firstChild,
    rangeCount: 1
  });
  doc.getElementById('agentQuoteStreamBtn').click();
  doc.getElementById('agentQuotePromptBtn').click();
  assert.equal(ctrl.getPendingQuotes().length, 0, 'selection outside target pre box must NOT be quoted');

  // Mouse selection inside streamPre -> quotes ONLY selected text (and preserves across mousedown -> click!)
  w.getSelection = () => ({
    toString: () => 'centrifuge speed 4000 g',
    isCollapsed: false,
    anchorNode: streamPre.firstChild,
    focusNode: streamPre.firstChild,
    rangeCount: 1
  });
  doc.getElementById('agentQuoteStreamBtn').dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  // Simulate browser clearing selection between mousedown and click
  w.getSelection = () => ({ toString: () => '', isCollapsed: true, anchorNode: null, focusNode: null, rangeCount: 0 });
  doc.getElementById('agentQuoteStreamBtn').click();

  // Mouse selection inside promptPre -> quotes ONLY selected text
  w.getSelection = () => ({
    toString: () => 'LB broth at 37 C for 2 hours',
    isCollapsed: false,
    anchorNode: promptPre.firstChild,
    focusNode: promptPre.firstChild,
    rangeCount: 1
  });
  doc.getElementById('agentQuotePromptBtn').click();

  const quotes = ctrl.getPendingQuotes();
  assert.equal(quotes.length, 2);
  assert.equal(quotes[0].kind, 'stream');
  assert.equal(quotes[0].text, 'centrifuge speed 4000 g');
  assert.equal(quotes[1].kind, 'prompt');
  assert.equal(quotes[1].text, 'LB broth at 37 C for 2 hours');

  // Send live steer instruction -> quotes serialized & cleared, and learned memory updated
  const input = doc.getElementById('agentSteerInput');
  input.value = 'Always record centrifugation speed as RCF (g)';
  doc.getElementById('agentSteerQueueBtn').click();

  assert.equal(queuedInstructions.length, 1);
  assert.match(queuedInstructions[0], /\[Referenced context\]/);
  assert.match(queuedInstructions[0], /centrifuge speed 4000 g/);
  assert.match(queuedInstructions[0], /LB broth at 37 C for 2 hours/);
  assert.match(queuedInstructions[0], /\[User instruction\]\nAlways record centrifugation speed as RCF \(g\)/);
  assert.equal(ctrl.getPendingQuotes().length, 0, 'quote chips must clear after submit');
  assert.equal(doc.getElementById('agentQuoteChips').classList.contains('d-none'), true);

  // Opt-in memory: live steering records into Prompt History (0 auto-saved memory rules) until user explicitly clicks + Personal
  assert.equal(store.getLearnedInstructions().length, 0, 'submitting steer instruction must NOT auto-save to memory');
  assert.equal(doc.getElementById('agentLearnedCountBadge').textContent, '0');
  assert.equal(store.getPromptHistory().length, 1);
  assert.equal(store.getPromptHistory()[0].text, 'Always record centrifugation speed as RCF (g)');

  const savePersonalBtn = doc.querySelector('#agentTimelineFeed .agent-save-memory-btn[data-memory-scope="personal"]');
  assert.ok(savePersonalBtn, 'user message bubble must offer opt-in + Personal save button');
  savePersonalBtn.click();
  const learned = store.getLearnedInstructions();
  assert.equal(learned.length, 1);
  assert.equal(learned[0].instruction, 'Always record centrifugation speed as RCF (g)');
  assert.equal(doc.getElementById('agentLearnedCountBadge').textContent, '1');
});

test('4. Post-conversion iterative refinement mode stays enabled, invokes onPostConvertRefine, and restores live controls on next run', () => {
  const w = createWorkspaceDom();
  const doc = w.document;
  const panel = doc.getElementById('agentActivityPanel');
  const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);

  const refineCalls = [];
  ctrl.setCallbacks({
    onPostConvertRefine: (payload) => { refineCalls.push(payload); }
  });

  ctrl.attachRun({
    steering: null,
    sessionKey: 'kadi4mat:42',
    title: 'Kadi Record 42',
    sourceType: 'kadi4mat',
    entryId: '42',
    protocolText: 'Measure chlorophyll fluorescence under 120 umol/m2/s.'
  });
  ctrl.handleEvent({ type: 'run_start', title: 'Kadi Record 42', model: 'MiniMax-M3.1-Flash', maxTurns: 2 });
  ctrl.handleEvent({ type: 'run_end', ok: true, turns: 1, draft: SAMPLE_DRAFT_A });

  const input = doc.getElementById('agentSteerInput');
  const queueBtn = doc.getElementById('agentSteerQueueBtn');
  const intBtn = doc.getElementById('agentSteerInterruptBtn');
  const stopBtn = doc.getElementById('agentStopBtn');

  assert.equal(input.disabled, false, 'post-conversion mode must keep #agentSteerInput enabled');
  assert.match(input.placeholder, /Refine this conversion/i);
  assert.equal(queueBtn.disabled, false, 'post-conversion mode must keep #agentSteerQueueBtn enabled');
  assert.equal(queueBtn.textContent, '✨ Refine & Update ARC');
  assert.equal(queueBtn.className, 'btn btn-primary btn-sm');
  assert.equal(intBtn.disabled, true, 'Interrupt button must be disabled after run_end');
  assert.equal(stopBtn.disabled, true, 'Stop LLM button must be disabled after run_end');

  // Quote a table cell and submit refinement via Enter key
  const firstCell = doc.querySelector('#agentDraftTablesContainer td.agent-quotable-cell');
  firstCell.click();
  input.value = 'Rename Sample_A1 to WT_Control_1';
  input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

  assert.equal(refineCalls.length, 1);
  assert.equal(refineCalls[0].entryKey, 'kadi4mat:42');
  assert.equal(refineCalls[0].instruction, 'Rename Sample_A1 to WT_Control_1');
  assert.equal(refineCalls[0].quotes.length, 1);
  assert.equal(refineCalls[0].quotes[0].kind, 'cell');
  assert.equal(refineCalls[0].quotes[0].value, 'Sample_A1');
  assert.match(refineCalls[0].formattedInstruction, /\[Referenced context\]/);
  assert.match(refineCalls[0].formattedInstruction, /Rename Sample_A1 to WT_Control_1/);
  assert.equal(input.value, '', 'input must clear after refinement submit');
  assert.equal(ctrl.getPendingQuotes().length, 0, 'quote chips must clear after refinement submit');
  assert.ok(doc.getElementById('agentTimelineFeed').textContent.includes('Rename Sample_A1 to WT_Control_1'));

  // Starting a live run restores live steering controls (Send + btn-outline-primary)
  ctrl.attachRun({
    steering: { queueInstruction() {}, interruptAndSteer() {}, stop() {} },
    sessionKey: 'kadi4mat:42',
    title: 'Kadi Record 42'
  });
  assert.equal(queueBtn.textContent, 'Send');
  assert.equal(queueBtn.className, 'btn btn-outline-primary btn-sm');
  assert.equal(intBtn.disabled, false);
  assert.equal(stopBtn.disabled, false);
});

test('5. Learned user instructions drawer renders items, deletes individual item, clears all, and syncs with store', () => {
  const w = createWorkspaceDom();
  const doc = w.document;
  const panel = doc.getElementById('agentActivityPanel');
  const store = w.Elab2ArcAgentSessionStore;
  const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);

  const details = doc.getElementById('agentLearnedMemoryDetails');
  const badge = doc.getElementById('agentLearnedCountBadge');
  const listEl = doc.getElementById('agentLearnedList');
  const clearBtn = doc.getElementById('agentClearLearnedBtn');

  assert.equal(details.classList.contains('d-none'), true, 'learned drawer hidden when empty');
  assert.equal(badge.textContent, '0');

  // External store recording triggers auto-sync via subscribe()
  store.recordLearnedInstruction({ instruction: 'Always keep CCCP as a Factor', entryTitle: 'Exp 70' });
  store.recordLearnedInstruction({ instruction: 'Use <b>safe</b> text for strain names', entryTitle: 'Exp 71' });

  assert.equal(details.classList.contains('d-none'), false, 'learned drawer visible when items exist');
  assert.equal(badge.textContent, '2');
  assert.equal(listEl.querySelectorAll('.agent-learned-item').length, 2);
  assert.equal(listEl.querySelectorAll('b').length, 0, 'learned instructions must be XSS-safe text');
  assert.ok(listEl.textContent.includes('Use <b>safe</b> text for strain names'));

  // Delete single item via × button
  const firstDelBtn = listEl.querySelector('.agent-learned-delete-btn');
  firstDelBtn.click();
  assert.equal(store.getLearnedInstructions().length, 1);
  assert.equal(badge.textContent, '1');
  assert.equal(listEl.querySelectorAll('.agent-learned-item').length, 1);

  // Clear all via #agentClearLearnedBtn
  clearBtn.click();
  assert.equal(store.getLearnedInstructions().length, 0);
  assert.equal(badge.textContent, '0');
  assert.equal(listEl.querySelectorAll('.agent-learned-item').length, 0);
  assert.equal(details.classList.contains('d-none'), true, 'learned drawer re-hides after Clear All');
  // Re-calling renderLearnedPreferences stays idempotent
  ctrl.renderLearnedPreferences();
  assert.equal(badge.textContent, '0');
});

test('6. Graceful fallback without Elab2ArcAgentSessionStore & defensive auto-creation on legacy minimal DOM fixture', () => {
  const legacyHtml = `<!doctype html><html><body>
    <div id="agentActivityPanel">
      <span id="agentRunStatusBadge" class="badge bg-secondary">Idle</span>
      <small id="agentRunTitle">Waiting…</small>
      <div id="agentTimelineFeed"></div>
      <details id="agentLiveStreamDetails" open>
        <summary>Live stream</summary>
        <pre id="agentLiveStreamPre"></pre>
      </details>
      <div id="agentDraftTablesContainer"></div>
      <div class="agent-steer-bar">
        <input id="agentSteerInput" disabled>
        <button id="agentSteerQueueBtn" disabled>Send</button>
        <button id="agentSteerInterruptBtn" disabled>Interrupt</button>
        <button id="agentStopBtn" disabled>Stop</button>
      </div>
    </div>
  </body></html>`;

  const w = createWorkspaceDom({ includeSessionStore: false, html: legacyHtml });
  assert.equal(w.Elab2ArcAgentSessionStore, undefined, 'test runs without global session store');

  const doc = w.document;
  const panel = doc.getElementById('agentActivityPanel');
  const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);

  // Defensive auto-creation created all helper containers cleanly
  assert.ok(doc.getElementById('agentEntrySwitcherWrap'));
  assert.ok(doc.getElementById('agentEntrySwitcher'));
  assert.ok(doc.getElementById('agentQuoteStreamBtn'));
  assert.ok(doc.getElementById('agentPromptPreviewDetails'));
  assert.ok(doc.getElementById('agentPromptPreviewPre'));
  assert.ok(doc.getElementById('agentQuotePromptBtn'));
  assert.ok(doc.getElementById('agentQuoteChips'));
  assert.ok(doc.getElementById('agentLearnedMemoryDetails'));
  assert.ok(doc.getElementById('agentLearnedList'));
  assert.ok(doc.getElementById('agentClearLearnedBtn'));

  const refined = [];
  ctrl.setCallbacks({ onPostConvertRefine: (p) => refined.push(p) });

  ctrl.attachRun({ sessionKey: 'legacy:1', title: 'Legacy 1', protocolText: 'Legacy protocol 1 text' });
  ctrl.handleEvent({ type: 'run_end', ok: true, turns: 1, draft: SAMPLE_DRAFT_A });

  ctrl.attachRun({ sessionKey: 'legacy:2', title: 'Legacy 2', protocolText: 'Legacy protocol 2 text' });
  ctrl.handleEvent({ type: 'run_end', ok: true, turns: 1, draft: SAMPLE_DRAFT_B });

  // Switch back to legacy:1 using fallback store
  ctrl.loadSession('legacy:1');
  assert.ok(doc.getElementById('agentDraftTablesContainer').textContent.includes('Sample_A1'));

  // Quote cell + refine works identically with fallback store
  doc.querySelector('#agentDraftTablesContainer td.agent-quotable-cell').click();
  doc.getElementById('agentSteerInput').value = 'Keep units in Celsius';
  doc.getElementById('agentSteerQueueBtn').click();

  assert.equal(refined.length, 1);
  assert.equal(refined[0].entryKey, 'legacy:1');
  assert.match(refined[0].formattedInstruction, /Keep units in Celsius/);
  // Opt-in memory on fallback store too: 0 until user explicitly clicks + Personal
  assert.equal(doc.getElementById('agentLearnedCountBadge').textContent, '0');
  const optInBtn = doc.querySelector('#agentTimelineFeed .agent-save-memory-btn[data-memory-scope="personal"]');
  assert.ok(optInBtn);
  optInBtn.click();
  assert.equal(doc.getElementById('agentLearnedCountBadge').textContent, '1');
});

test('7. Loaded ARC session enters post-conversion mode cleanly and recovers controls if async refinement rejects', async () => {
  const w = createWorkspaceDom();
  const doc = w.document;
  const panel = doc.getElementById('agentActivityPanel');
  const store = w.Elab2ArcAgentSessionStore;
  const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);

  store.upsertSession('arc:assay:LoadedAssay', {
    title: 'LoadedAssay',
    status: 'loaded',
    protocolText: 'Loaded protocol markdown text.',
    draft: SAMPLE_DRAFT_A,
    timeline: [{ type: 'info', text: 'Loaded existing conversion from ARC (assays/LoadedAssay)', ts: Date.now() }]
  });

  let rejectCount = 0;
  ctrl.setCallbacks({
    onPostConvertRefine: async () => {
      rejectCount += 1;
      throw new Error('Simulated DataHUB timeout');
    }
  });

  ctrl.enterPostConversionMode('arc:assay:LoadedAssay');
  const input = doc.getElementById('agentSteerInput');
  const queueBtn = doc.getElementById('agentSteerQueueBtn');
  assert.equal(input.disabled, false, 'loaded ARC session must be refinable');
  assert.equal(queueBtn.textContent, '✨ Refine & Update ARC');
  assert.ok(doc.getElementById('agentTimelineFeed').textContent.includes('Loaded existing conversion from ARC'));
  assert.ok(doc.getElementById('agentDraftTablesContainer').textContent.includes('Sample_A1'));

  input.value = 'Fix organism ontology accession';
  queueBtn.click();
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(rejectCount, 1);
  assert.equal(input.disabled, false, 'controls must re-enable after async refinement rejection');
  assert.equal(queueBtn.disabled, false);
  assert.match(doc.getElementById('agentRunStatusBadge').textContent, /Refinement failed/);
  assert.ok(doc.getElementById('agentTimelineFeed').textContent.includes('Simulated DataHUB timeout'));
});

test('8. Wide multi-sheet ISA table renders colgroup widths, supports drag/double-click column resize + reset, and toggles fullscreen modal', () => {
  const w = createWorkspaceDom();
  const doc = w.document;
  const panel = doc.getElementById('agentActivityPanel');
  const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);

  // Status modal defaults to full-screen and toggles to compact + back cleanly
  const dialog = doc.getElementById('statusModalDialog');
  const fsBtn = doc.getElementById('statusModalFullscreenBtn');
  assert.equal(dialog.classList.contains('modal-fullscreen'), true, '#statusModal must open full-screen by default');
  fsBtn.click();
  assert.equal(dialog.classList.contains('modal-fullscreen'), false);
  assert.equal(dialog.classList.contains('modal-xl'), true);
  assert.equal(fsBtn.getAttribute('aria-pressed'), 'false');
  fsBtn.click();
  assert.equal(dialog.classList.contains('modal-fullscreen'), true);
  assert.equal(fsBtn.getAttribute('aria-pressed'), 'true');

  // Build a 6-sheet, 20-column, 29-row draft matching heavy real-world assays
  const wideDraft = {
    samples: Array.from({ length: 5 }, (_, i) => ({
      name: `Sample_${i + 1}`,
      characteristics: Array.from({ length: 18 }, (_, c) => ({
        category: `CharCol_${c + 1}`,
        value: `Value_${i + 1}_${c + 1}`
      }))
    })),
    protocols: Array.from({ length: 5 }, (_, p) => ({
      name: `Process_${p + 1}`,
      inputs: Array.from({ length: p === 0 ? 5 : 4 }, (_, r) => `In_${p}_${r}`),
      outputs: Array.from({ length: p === 0 ? 5 : 4 }, (_, r) => `Out_${p}_${r}`),
      parameters: Array.from({ length: 16 }, (_, k) => ({ name: `Param_${k + 1}`, value: `${k * 10}`, unit: 'mM' })),
      factors: [{ name: 'Treatment', value: 'CCCP', unit: '' }]
    }))
  };

  ctrl.attachRun({ sessionKey: 'elabftw:experiment:70', title: 'Wide 6-Sheet Assay' });
  ctrl.handleEvent({ type: 'run_end', ok: true, turns: 2, draft: wideDraft });

  const tablesEl = doc.getElementById('agentDraftTablesContainer');
  assert.match(tablesEl.textContent, /Live ISA Table Preview \(6 sheets, 26 rows\)/);

  const table = tablesEl.querySelector('table.agent-resizable-table');
  assert.ok(table, 'wide preview must render .agent-resizable-table');
  const cols = table.querySelectorAll('colgroup col');
  assert.equal(cols.length, 20, 'colgroup must have # + 19 data columns');
  const initialTableWidth = parseInt(table.style.width, 10);
  assert.ok(initialTableWidth > 2200, `wide table width (${initialTableWidth}px) must exceed viewport for horizontal scrolling`);

  // Drag first data column resizer by +100px
  const firstCol = cols[1];
  const initialColW = parseInt(firstCol.style.width, 10);
  const firstResizer = table.querySelectorAll('.agent-col-resizer')[0];
  assert.ok(firstResizer, 'each data column header must render a .agent-col-resizer handle');

  firstResizer.dispatchEvent(new w.MouseEvent('mousedown', { clientX: 200, bubbles: true, cancelable: true }));
  doc.dispatchEvent(new w.MouseEvent('mousemove', { clientX: 300, bubbles: true }));
  doc.dispatchEvent(new w.MouseEvent('mouseup', { clientX: 300, bubbles: true }));

  const resizedColW = parseInt(firstCol.style.width, 10);
  assert.equal(resizedColW, initialColW + 100, 'dragging resizer by +100px must widen column by 100px');
  assert.equal(parseInt(table.style.width, 10), initialTableWidth + 100, 'table total width must expand with resized column');

  // Reset widths button becomes visible and restores initial width
  const resetBtn = Array.from(tablesEl.querySelectorAll('button')).find((b) => /Reset widths/i.test(b.textContent));
  assert.ok(resetBtn && !resetBtn.classList.contains('d-none'), 'Reset widths button must show after manual column resize');
  resetBtn.click();
  assert.equal(parseInt(tablesEl.querySelectorAll('colgroup col')[1].style.width, 10), initialColW);
});

test('9. Column header click quotes column name without resize conflict, switcher highlights current batch vs earlier ARC, scope toggle works, and no robot emoji exists', () => {
  const w = createWorkspaceDom();
  const doc = w.document;
  const panel = doc.getElementById('agentActivityPanel');
  const store = w.Elab2ArcAgentSessionStore;
  const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);

  // Zero robot emojis in Agent Workspace header
  const accordionHeaderText = doc.getElementById('agentActivityHeading').textContent;
  assert.equal(accordionHeaderText.includes('🤖'), false, 'Agent Workspace heading must not contain robot emoji');

  // Seed 1 earlier ARC session (batchId: null) and 1 current-batch done session
  store.upsertSession('arc:assay:OldArcAssay', { title: 'Old ARC Assay', status: 'loaded', batchId: null, draft: SAMPLE_DRAFT_B });
  const batchId = store.startNewBatch('batch-42');
  ctrl.attachRun({ sessionKey: 'elabftw:experiment:42', title: 'Current Run Assay', protocolText: 'Grow at 37 C' });
  ctrl.handleEvent({ type: 'run_end', ok: true, turns: 1, draft: SAMPLE_DRAFT_A });
  store.upsertSession('elabftw:experiment:42', { status: 'done', batchId });
  ctrl.renderEntrySwitcher();

  const switcher = doc.getElementById('agentEntrySwitcher');
  assert.match(switcher.textContent, /This run:/);
  assert.match(switcher.textContent, /Earlier in ARC:/);
  const currentPill = switcher.querySelector('.agent-entry-pill[data-session-key="elabftw:experiment:42"]');
  const oldPill = switcher.querySelector('.agent-entry-pill[data-session-key="arc:assay:OldArcAssay"]');
  assert.equal(currentPill.classList.contains('current-batch'), true);
  assert.equal(currentPill.classList.contains('status-done'), true);
  assert.equal(oldPill.classList.contains('previous-arc'), true);

  // Clicking column header label quotes column name; dragging resizer does NOT add a quote
  const tablesEl = doc.getElementById('agentDraftTablesContainer');
  const firstColLabel = tablesEl.querySelector('th.agent-quotable-col .agent-th-label');
  assert.ok(firstColLabel, 'column headers must render clickable .agent-th-label inside .agent-quotable-col');
  firstColLabel.click();
  assert.equal(ctrl.getPendingQuotes().length, 1);
  assert.equal(ctrl.getPendingQuotes()[0].kind, 'column');
  assert.equal(ctrl.getPendingQuotes()[0].col, 'Source Name');
  assert.match(doc.getElementById('agentQuoteChips').textContent, /Col "Source Name"/);

  // Clicking resizer must NOT trigger another column quote
  tablesEl.querySelector('.agent-col-resizer').click();
  assert.equal(ctrl.getPendingQuotes().length, 1);

  // Two-tier memory scope toggle (Personal -> Project ARC) invokes onProjectMemoryChange
  const projectChanges = [];
  ctrl.setCallbacks({ onProjectMemoryChange: (ev) => projectChanges.push(ev) });
  store.recordLearnedInstruction({ instruction: 'Keep Organism as NCBITaxon term' });
  ctrl.renderLearnedPreferences();
  const scopeBtn = doc.querySelector('#agentLearnedList .agent-learned-scope-btn');
  assert.ok(scopeBtn, 'learned item must render Personal/Project scope toggle button');
  assert.match(scopeBtn.textContent, /Project ARC/);
  scopeBtn.click();
  assert.equal(projectChanges.length, 1);
  assert.equal(projectChanges[0].scope, 'project');
  assert.equal(doc.querySelector('#agentLearnedList .agent-learned-item').dataset.learnedScope, 'project');
});

test('10. Warning-reduction feedback card, Prompt History popover reuse/promotion, and Prompt Editor Memory tab edit/preview', () => {
  const PROMPT_EDITOR_SRC = fs.readFileSync(path.join(MODULES_DIR, 'prompt-editor-service.js'), 'utf8');
  const w = createWorkspaceDom();
  w.eval(PROMPT_EDITOR_SRC);
  if (!w.Elab2ArcPromptEditor) {
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  }
  const doc = w.document;
  const panel = doc.getElementById('agentActivityPanel');
  const store = w.Elab2ArcAgentSessionStore;
  const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);

  // Record a prompt in history via recordUserMessage and attach warning-reduction feedback
  const msg = store.recordUserMessage('elabftw:experiment:70', {
    text: 'Keep all incubation units split into value and unit',
    phase: 'post_convert',
    warningsBefore: 3
  });
  ctrl.recordWarningFeedback({
    sessionKey: 'elabftw:experiment:70',
    historyId: msg.historyId,
    instruction: 'Keep all incubation units split into value and unit',
    warningsBefore: 3,
    warningsAfter: 0,
    resolvedCodes: ['MISSING_UNIT', 'FREE_TEXT_TEMP']
  });

  const feedbackCard = doc.querySelector('#agentTimelineFeed .agent-warning-feedback');
  assert.ok(feedbackCard, 'warning feedback card must render in timeline');
  assert.match(feedbackCard.textContent, /Warnings reduced: 3 → 0 \(-3\)/);
  assert.match(feedbackCard.textContent, /MISSING_UNIT/);

  // Open Prompt History popover in input bar: verify impact badge, Use button, and + Personal promotion
  doc.getElementById('agentPromptHistoryBtn').click();
  const pop = doc.getElementById('agentPromptHistoryPopover');
  assert.equal(pop.classList.contains('d-none'), false, 'prompt history popover must open');
  assert.match(pop.textContent, /3→0 warnings \(-3\)/);

  // Click Use -> populates #agentSteerInput
  pop.querySelector('.agent-history-use-btn').click();
  assert.equal(doc.getElementById('agentSteerInput').value, 'Keep all incubation units split into value and unit');
  assert.equal(pop.classList.contains('d-none'), true);

  // Reopen popover and promote prompt to Personal memory
  doc.getElementById('agentPromptHistoryBtn').click();
  pop.querySelector('.agent-history-promote-btn').click();
  assert.equal(store.getLearnedInstructions().length, 1);
  assert.equal(store.getLearnedInstructions()[0].warningDelta, -3);

  // Prompt Editor Memory tab: render, add new rule, edit existing rule inline, and inspect Full Prompt Preview
  w.Elab2ArcPromptEditor.renderPromptMemoryTab();
  assert.equal(doc.getElementById('promptMemoryTabBadge').textContent, '1');

  const newInput = doc.getElementById('promptMemoryNewInput');
  newInput.value = 'Prefer OBI accessions for assay protocols';
  doc.getElementById('promptMemoryAddBtn').click();
  assert.equal(store.getLearnedInstructions().length, 2);
  assert.equal(doc.getElementById('promptMemoryTabBadge').textContent, '2');

  // Edit the newly added rule inline
  const firstEditInput = doc.querySelector('#promptMemoryList .prompt-memory-edit-input');
  firstEditInput.value = 'Prefer OBI and NCIT accessions for assay protocols';
  doc.querySelector('#promptMemoryList .prompt-memory-save-btn').click();
  assert.equal(store.getLearnedInstructions()[0].instruction, 'Prefer OBI and NCIT accessions for assay protocols');

  // Full Prompt Preview includes active memory block while assembleFullPrompt stays untouched
  const fullPreview = doc.getElementById('fullPromptPreview').value;
  assert.match(fullPreview, /Prefer OBI and NCIT accessions for assay protocols/);
  const baseAssembled = w.Elab2ArcPromptEditor.assembleFullPrompt(w.Elab2ArcPromptEditor.DEFAULT_PROMPT);
  assert.equal(baseAssembled.includes('Prefer OBI and NCIT'), false, 'assembleFullPrompt must stay pure');
});

test('11. Callable /mcp-tool-name slash autocomplete, real-time monitoring card, Quote result, and Preview draft', async () => {
  const MCP_SLASH_SRC = fs.readFileSync(path.join(MODULES_DIR, 'mcp-slash-runner.js'), 'utf8');
  const w = createWorkspaceDom();
  w.eval(MCP_SLASH_SRC);
  const doc = w.document;
  const panel = doc.getElementById('agentActivityPanel');
  const ctrl = w.Elab2ArcAgentUI.createAgentPanelController(panel);

  // Mock Elab2ArcDmpBridge.callDataplanMcpTool so /mcp-tool-name runs live without network
  const mcpCalls = [];
  w.Elab2ArcDmpBridge = {
    callDataplanMcpTool: async (toolName, args) => {
      mcpCalls.push({ toolName, args });
      return {
        suggestions: [
          { label: 'drought stress', accession: 'PECO:0007404', ontology: 'PECO' }
        ]
      };
    }
  };

  // Click /MCP button -> inserts "/" and opens autocomplete listbox
  const input = doc.getElementById('agentSteerInput');
  doc.getElementById('agentMcpPaletteBtn').click();
  assert.equal(input.value, '/');
  const menu = doc.getElementById('agentSlashSuggestMenu');
  assert.equal(menu.classList.contains('d-none'), false, 'slash autocomplete menu must open');
  assert.ok(menu.querySelectorAll('.agent-slash-item').length >= 5);

  // Filter by typing /get_ontology
  input.value = '/get_ontology';
  input.dispatchEvent(new w.Event('input', { bubbles: true }));
  const queueBtn = doc.getElementById('agentSteerQueueBtn');
  assert.equal(queueBtn.disabled, false, 'slash command enables Run MCP button even when idle');
  assert.match(queueBtn.textContent, /Run MCP/);
  assert.equal(menu.querySelectorAll('.agent-slash-item').length, 1);
  assert.equal(menu.querySelector('.agent-slash-item').dataset.toolName, 'get_ontology_term_suggestions');

  // Execute /mcp-get-ontology-term-suggestions drought stress
  await ctrl.runSlashMcpCommand('/mcp-get-ontology-term-suggestions drought stress');
  assert.equal(mcpCalls.length, 1);
  assert.equal(mcpCalls[0].toolName, 'get_ontology_term_suggestions');
  assert.equal(mcpCalls[0].args.query, 'drought stress');

  const mcpCard = doc.querySelector('#agentTimelineFeed .agent-mcp-card');
  assert.ok(mcpCard, 'real-time MCP monitor card must appear in timeline');
  assert.equal(mcpCard.dataset.mcpStatus, 'completed');
  assert.match(mcpCard.textContent, /drought stress.*PECO:0007404/);
  assert.match(doc.getElementById('agentLiveStreamPre').textContent, /\[MCP\] ✓ \/get_ontology_term_suggestions/);

  // Quote MCP result into prompt input chips!
  const quoteBtn = mcpCard.querySelector('.agent-mcp-quote-btn');
  assert.ok(quoteBtn);
  quoteBtn.click();
  assert.equal(ctrl.getPendingQuotes().length, 1);
  assert.match(ctrl.getPendingQuotes()[0].text, /PECO:0007404/);
});




