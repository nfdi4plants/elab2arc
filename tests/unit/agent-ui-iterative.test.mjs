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

test('12. AI Prompt Editor edits, previews, badges, version-restores, and resets HYBRID_FAST and Agentic system prompts', () => {
  const AGENT_SRC = fs.readFileSync(path.join(MODULES_DIR, 'arc-agent-20261202.js'), 'utf8');
  const PROMPT_EDITOR_SRC = fs.readFileSync(path.join(MODULES_DIR, 'prompt-editor-service.js'), 'utf8');
  const w = createWorkspaceDom();
  w.eval(AGENT_SRC);
  w.eval(PROMPT_EDITOR_SRC);
  if (!w.Elab2ArcPromptEditor) {
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  }
  const doc = w.document;
  const store = w.Elab2ArcAgentSessionStore;
  const modal = doc.getElementById('promptEditorModal');
  const hybridInput = doc.getElementById('hybridFastPromptInput');
  const agentInput = doc.getElementById('agenticPromptInput');
  const hybridBadge = doc.getElementById('hybridFastCustomBadge');
  const agentBadge = doc.getElementById('agenticCustomBadge');
  const previewMode = doc.getElementById('fullPromptPreviewMode');
  const previewEl = doc.getElementById('fullPromptPreview');

  // 1. Opening modal populates both built-in v8 prompts with custom badges hidden
  modal.dispatchEvent(new w.Event('show.bs.modal'));
  assert.equal(hybridInput.value, w.Elab2ArcAgent.DEFAULT_HYBRID_FAST_SYSTEM_PROMPT);
  assert.equal(agentInput.value, w.Elab2ArcAgent.getDefaultAgentSystemPrompt(true));
  assert.equal(hybridBadge.classList.contains('d-none'), true);
  assert.equal(agentBadge.classList.contains('d-none'), true);

  // Add an opt-in memory rule so Full Prompt Preview includes it across all modes
  store.recordLearnedInstruction({ instruction: 'Always preserve strain accession codes', scope: 'personal', phase: 'prompt_editor' });

  // 2. Edit both Automatic & Thorough prompts and click Save
  const editedHybrid = 'CUSTOM AUTOMATIC V8 PROMPT TEXT';
  const editedAgentic = 'CUSTOM THOROUGH AGENTIC PROMPT TEXT';
  hybridInput.value = editedHybrid;
  hybridInput.dispatchEvent(new w.Event('input', { bubbles: true }));
  agentInput.value = editedAgentic;
  agentInput.dispatchEvent(new w.Event('input', { bubbles: true }));
  doc.getElementById('savePromptBtn').click();

  assert.equal(hybridBadge.classList.contains('d-none'), false, 'Automatic custom badge must show');
  assert.equal(agentBadge.classList.contains('d-none'), false, 'Thorough custom badge must show');
  const storedRaw = JSON.parse(w.localStorage.getItem('customAgentSystemPrompts'));
  assert.equal(storedRaw.hybridFastSystemPrompt, editedHybrid);
  assert.equal(storedRaw.agentSystemPrompt, editedAgentic);
  assert.equal(w.Elab2ArcAgent.getEffectiveHybridFastSystemPrompt().prompt, editedHybrid);
  assert.equal(w.Elab2ArcAgent.getEffectiveAgentSystemPrompt(true).prompt, editedAgentic);

  // 3. Full Prompt Preview switches cleanly between Fast, Automatic, and Thorough + Memory
  previewMode.value = 'fast';
  previewMode.dispatchEvent(new w.Event('change'));
  assert.match(previewEl.value, /scientific data extraction assistant/);
  assert.match(previewEl.value, /Always preserve strain accession codes/);

  previewMode.value = 'hybrid_fast';
  previewMode.dispatchEvent(new w.Event('change'));
  assert.match(previewEl.value, /CUSTOM AUTOMATIC V8 PROMPT TEXT/);
  assert.match(previewEl.value, /Always preserve strain accession codes/);

  previewMode.value = 'agentic';
  previewMode.dispatchEvent(new w.Event('change'));
  assert.match(previewEl.value, /CUSTOM THOROUGH AGENTIC PROMPT TEXT/);
  assert.match(previewEl.value, /Always preserve strain accession codes/);

  // 4. Saved version history captures agentPrompts snapshot
  const savedHistory = w.PromptVersionHistory.load();
  const savedVersionId = savedHistory[0].promptId;
  assert.equal(savedHistory[0].agentPrompts.hybridFastSystemPrompt, editedHybrid);
  assert.equal(savedHistory[0].agentPrompts.agentSystemPrompt, editedAgentic);

  // 5. Reset ONLY Automatic prompt -> Automatic reverts, Thorough custom prompt remains
  doc.getElementById('resetHybridFastPromptBtn').click();
  assert.equal(hybridInput.value, w.Elab2ArcAgent.DEFAULT_HYBRID_FAST_SYSTEM_PROMPT);
  assert.equal(hybridBadge.classList.contains('d-none'), true);
  assert.equal(agentBadge.classList.contains('d-none'), false);
  assert.equal(w.Elab2ArcAgent.getEffectiveHybridFastSystemPrompt().isCustom, false);
  assert.equal(w.Elab2ArcAgent.getEffectiveAgentSystemPrompt(true).prompt, editedAgentic);

  // 6. Restore saved version -> both custom agent prompts come back
  assert.equal(w.PromptVersionHistory.restore(savedVersionId), true);
  assert.equal(hybridInput.value, editedHybrid);
  assert.equal(agentInput.value, editedAgentic);
  assert.equal(hybridBadge.classList.contains('d-none'), false);

  // 7. Reset All Prompts clears customAgentSystemPrompts and restores defaults across all modes
  w.confirm = () => true;
  doc.getElementById('resetPromptBtn').click();
  assert.equal(hybridInput.value, w.Elab2ArcAgent.DEFAULT_HYBRID_FAST_SYSTEM_PROMPT);
  assert.equal(agentInput.value, w.Elab2ArcAgent.getDefaultAgentSystemPrompt(true));
  assert.equal(hybridBadge.classList.contains('d-none'), true);
  assert.equal(agentBadge.classList.contains('d-none'), true);
  assert.equal(w.localStorage.getItem('customAgentSystemPrompts'), null);

  // 8. H1: saving at defaults records null overrides in promptHistory (never freezes raw built-in text)
  const resetSnap = w.PromptVersionHistory.load()[0];
  assert.equal(resetSnap.agentPrompts.hybridFastSystemPrompt, null);
  assert.equal(resetSnap.agentPrompts.agentSystemPrompt, null);
  w.Elab2ArcAgent.saveCustomAgentPrompts({ hybridFastSystemPrompt: editedHybrid, agentSystemPrompt: editedAgentic });
  assert.equal(w.PromptVersionHistory.restore(resetSnap.promptId), true);
  assert.equal(w.localStorage.getItem('customAgentSystemPrompts'), null);
  assert.equal(hybridInput.value, w.Elab2ArcAgent.DEFAULT_HYBRID_FAST_SYSTEM_PROMPT);
  assert.equal(agentInput.value, w.Elab2ArcAgent.getDefaultAgentSystemPrompt(true));

  // Restoring a legacy snapshot (no agentPrompts key) keeps current custom agent prompts intact
  w.Elab2ArcAgent.saveCustomAgentPrompts({ hybridFastSystemPrompt: editedHybrid, agentSystemPrompt: null });
  const histWithLegacy = w.PromptVersionHistory.load();
  const legacyId = 'legacy-no-agent-prompts';
  histWithLegacy.push({
    promptId: legacyId,
    timestamp: '2026-01-01T00:00:00.000Z',
    sections: resetSnap.sections,
    fullPrompt: resetSnap.fullPrompt,
    description: 'Legacy pre-agent snapshot'
  });
  w.localStorage.setItem('promptHistory', JSON.stringify(histWithLegacy));
  assert.equal(w.PromptVersionHistory.restore(legacyId), true);
  assert.equal(w.Elab2ArcAgent.loadCustomAgentPrompts().hybridFastSystemPrompt, editedHybrid);

  // 9. M2: resetting Automatic while Thorough has unsaved edits does NOT save or clear the Thorough draft
  w.Elab2ArcAgent.saveCustomAgentPrompts({ hybridFastSystemPrompt: editedHybrid, agentSystemPrompt: null });
  hybridInput.value = editedHybrid;
  const unsavedAgentDraft = 'UNSAVED THOROUGH DRAFT';
  agentInput.value = unsavedAgentDraft;
  doc.getElementById('resetHybridFastPromptBtn').click();
  assert.equal(w.localStorage.getItem('customAgentSystemPrompts'), null, 'unsaved Thorough draft must not be persisted');
  assert.equal(agentInput.value, unsavedAgentDraft, 'unsaved Thorough textarea must remain untouched');

  // 10. L1: saving whitespace-only Automatic prompt refreshes textarea back to default and hides badge
  hybridInput.value = '   \n  ';
  doc.getElementById('savePromptBtn').click();
  assert.equal(hybridInput.value, w.Elab2ArcAgent.DEFAULT_HYBRID_FAST_SYSTEM_PROMPT);
  assert.equal(hybridBadge.classList.contains('d-none'), true);

  // 11. M3: conversion-metadata never fills Fast promptSections into agentic_custom / hybrid_fast_custom records
  const META_SRC = fs.readFileSync(path.join(MODULES_DIR, 'conversion-metadata.js'), 'utf8');
  w.eval(META_SRC);
  const metaRecord = w.Elab2ArcMetadata.createConversionMetadata({
    llmEnabled: true,
    llmModel: 'MiniMax-M3.1-Flash',
    promptSections: { systemRole: 'FAST ROLE', jsonSchema: 'FAST SCHEMA', extractionRules: 'FAST RULES', examples: 'FAST EX' },
    prompt: { source: 'agentic_custom', systemPrompt: 'CUSTOM AGENTIC', systemRole: 'CUSTOM AGENTIC', jsonSchema: '', extractionRules: '', examples: '', full: 'CUSTOM AGENTIC' }
  });
  assert.equal(metaRecord.llm.prompt.source, 'agentic_custom');
  assert.equal(metaRecord.llm.prompt.systemRole, 'CUSTOM AGENTIC');
  assert.equal(metaRecord.llm.prompt.jsonSchema, '');
  assert.equal(metaRecord.llm.prompt.extractionRules, '');
  assert.equal(metaRecord.llm.prompt.examples, '');

  // 12. L6: compact history storage, quota pruning recovery, hard-full honesty, and atomic rollback
  const histAfterSave = w.PromptVersionHistory.load();
  assert.equal('fullPrompt' in histAfterSave[0], false, 'newly saved history entries omit redundant fullPrompt');

  const origSetItem = w.Storage.prototype.setItem;
  const origWarnToast = w.showWarningToast;
  const origErrorToast = w.showErrorToast;
  const warnMessages = [];
  const errorMessages = [];
  const makeQuotaError = () => Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' });
  w.showWarningToast = (msg) => { warnMessages.push(String(msg)); };
  w.showErrorToast = (msg) => { errorMessages.push(String(msg)); };

  try {
    // 12a. Recoverable quota: legacy fullPrompt stripped + oldest entries pruned until newest fits
    const seededHist = w.PromptVersionHistory.load();
    const baseSections = seededHist[0].sections;
    const manyEntries = [];
    for (let i = 0; i < 8; i++) {
      manyEntries.push({
        promptId: `quota-old-${i}`,
        timestamp: `2026-01-0${i + 1}T00:00:00.000Z`,
        sections: { ...baseSections, systemRole: `ROLE_${i}_${'x'.repeat(200)}` },
        fullPrompt: `LEGACY_DUP_${i}_${'y'.repeat(200)}`,
        description: `Old ${i}`
      });
    }
    origSetItem.call(w.localStorage, 'promptHistory', JSON.stringify(manyEntries));
    const singleCompactLen = JSON.stringify([
      {
        promptId: 'probe-id-00000000',
        timestamp: '2026-01-10T00:00:00.000Z',
        sections: { ...baseSections, systemRole: `ROLE_NEW_${'z'.repeat(200)}` },
        description: 'quota-evict-test'
      }
    ]).length;
    const capChars = singleCompactLen * 2 + 120;
    let evictIntercepts = 0;
    w.Storage.prototype.setItem = function (key, value) {
      if (key === 'promptHistory' && String(value).length > capChars) {
        evictIntercepts++;
        throw makeQuotaError();
      }
      return origSetItem.call(this, key, value);
    };
    warnMessages.length = 0;
    const savedEvictId = w.PromptVersionHistory.save(
      { ...baseSections, systemRole: `ROLE_NEW_${'z'.repeat(200)}` },
      'quota-evict-test'
    );
    assert.ok(evictIntercepts > 0, 'Storage.prototype.setItem must intercept quota overflow');
    assert.ok(savedEvictId, 'save should succeed after evicting oldest entries');
    const prunedHist = w.PromptVersionHistory.load();
    assert.equal(prunedHist[0].promptId, savedEvictId);
    assert.ok(prunedHist.length < manyEntries.length + 1, 'oldest entries must be pruned');
    assert.equal('fullPrompt' in prunedHist[0], false);
    assert.ok(warnMessages.some((m) => /removed \d+ older/i.test(m)), 'warning toast must report pruned count');
    assert.equal(w.PromptVersionHistory.restore(savedEvictId), true);

    // 12b. Hard-full promptHistory: save returns null, restore returns false with atomic rollback, UI button does not claim full save
    const targetSnapId = w.PromptVersionHistory.save(
      { ...baseSections, systemRole: 'RESTORE_TARGET_ROLE' },
      'restore-target',
      { hybridFastSystemPrompt: 'RESTORE_TARGET_HYBRID', agentSystemPrompt: null }
    );
    assert.ok(targetSnapId);
    w.localStorage.setItem('customLLMPrompt', JSON.stringify({ ...baseSections, systemRole: 'CURRENT_KEEP_ROLE' }));
    w.localStorage.setItem('customAgentSystemPrompts', JSON.stringify({ hybridFastSystemPrompt: 'CURRENT_KEEP_HYBRID', agentSystemPrompt: null }));
    const prevPromptRaw = w.localStorage.getItem('customLLMPrompt');
    const prevAgentRaw = w.localStorage.getItem('customAgentSystemPrompts');

    let hardFullIntercepts = 0;
    w.Storage.prototype.setItem = function (key, value) {
      if (key === 'promptHistory') {
        hardFullIntercepts++;
        throw makeQuotaError();
      }
      return origSetItem.call(this, key, value);
    };
    warnMessages.length = 0;
    errorMessages.length = 0;
    assert.equal(w.PromptVersionHistory.save(baseSections, 'cannot-fit'), null);
    assert.ok(hardFullIntercepts > 0, 'hard-full intercept must fire');
    assert.ok(warnMessages.some((m) => /storage is full/i.test(m)));

    warnMessages.length = 0;
    assert.equal(w.PromptVersionHistory.restore(targetSnapId), false, 'restore must return false when history write fails');
    assert.equal(w.localStorage.getItem('customLLMPrompt'), prevPromptRaw, 'customLLMPrompt must roll back atomically');
    assert.equal(w.localStorage.getItem('customAgentSystemPrompts'), prevAgentRaw, 'customAgentSystemPrompts must roll back atomically');
    assert.ok(warnMessages.some((m) => /storage is full/i.test(m)));

    warnMessages.length = 0;
    const saveBtn = doc.getElementById('savePromptBtn');
    saveBtn.click();
    assert.equal(saveBtn.textContent, 'Saved (no history)');
    assert.ok(warnMessages.some((m) => /version history could not be updated/i.test(m)));

    // 12c. Atomic rollback when customLLMPrompt throws while customAgentSystemPrompts succeeds
    let promptFailIntercepts = 0;
    w.Storage.prototype.setItem = function (key, value) {
      if (key === 'customLLMPrompt') {
        promptFailIntercepts++;
        throw makeQuotaError();
      }
      return origSetItem.call(this, key, value);
    };
    warnMessages.length = 0;
    const agentBefore = w.localStorage.getItem('customAgentSystemPrompts');
    assert.equal(w.PromptVersionHistory.restore(targetSnapId), false);
    assert.ok(promptFailIntercepts > 0, 'customLLMPrompt failure intercept must fire');
    assert.equal(w.localStorage.getItem('customAgentSystemPrompts'), agentBefore, 'customAgentSystemPrompts must roll back if customLLMPrompt fails');
    assert.ok(warnMessages.some((m) => /storage is full/i.test(m)));

    // 12d. 50-entry history + customLLMPrompt quota reclaim: minimal 1-by-1 pruning and exact prunedCount toast
    w.Storage.prototype.setItem = origSetItem;
    const fiftyEntries = [];
    for (let i = 0; i < 50; i++) {
      fiftyEntries.push({
        promptId: `fifty-old-${i}`,
        timestamp: new Date(Date.UTC(2026, 0, 1, 0, i, 0)).toISOString(),
        sections: { ...baseSections, systemRole: `FIFTY_ROLE_${i}_${'a'.repeat(100)}` },
        description: `Fifty ${i}`
      });
    }
    w.localStorage.setItem('promptHistory', JSON.stringify(fiftyEntries));
    w.localStorage.setItem('customLLMPrompt', JSON.stringify(baseSections));
    doc.getElementById('systemRoleInput').value = baseSections.systemRole;
    doc.getElementById('jsonSchemaInput').value = baseSections.jsonSchema;
    doc.getElementById('extractionRulesInput').value = baseSections.extractionRules;
    doc.getElementById('examplesInput').value = baseSections.examples;
    const currentTotalWith = (key, value) => {
      let sum = 0;
      let seen = false;
      for (let i = 0; i < w.localStorage.length; i++) {
        const k = w.localStorage.key(i);
        if (k === key) {
          sum += key.length + String(value).length;
          seen = true;
        } else {
          sum += (k ? k.length : 0) + (w.localStorage.getItem(k) || '').length;
        }
      }
      if (!seen) sum += key.length + String(value).length;
      return sum;
    };
    const baselinePromptRaw = w.localStorage.getItem('customLLMPrompt');
    const totalCap = currentTotalWith('customLLMPrompt', baselinePromptRaw) + 1500;
    let reclaimIntercepts = 0;
    w.Storage.prototype.setItem = function (key, value) {
      if (currentTotalWith(key, value) > totalCap) {
        reclaimIntercepts++;
        throw makeQuotaError();
      }
      return origSetItem.call(this, key, value);
    };
    doc.getElementById('systemRoleInput').value = `${baseSections.systemRole}\n${'X'.repeat(2000)}`;
    warnMessages.length = 0;
    errorMessages.length = 0;
    saveBtn.click();
    const afterReclaimHist = w.PromptVersionHistory.load();
    assert.ok(reclaimIntercepts > 0, 'total-budget cap must trigger reclaim on customLLMPrompt');
    assert.equal(saveBtn.textContent, 'Saved!');
    assert.ok(afterReclaimHist.length >= 45 && afterReclaimHist.length < 51, `expected minimal 1-by-1 pruning (>=45 kept), got ${afterReclaimHist.length}`);
    assert.ok(
      currentTotalWith('promptHistory', JSON.stringify(afterReclaimHist)) <= totalCap,
      'persisted history must fit within totalCap'
    );
    const nextEvicted = fiftyEntries[afterReclaimHist.length - 1];
    assert.ok(
      currentTotalWith('promptHistory', JSON.stringify([...afterReclaimHist, nextEvicted])) > totalCap,
      'keeping even one additional evicted entry must exceed totalCap (exact minimal prune)'
    );
    const expectedPruned = 51 - afterReclaimHist.length;
    assert.ok(
      warnMessages.some((m) => m.includes(`removed ${expectedPruned} older`)),
      `warning toast must report exact pruned count (${expectedPruned}), got: ${warnMessages.join(' | ')}`
    );

    // 12e. Atomic Save: when customLLMPrompt fails, customAgentSystemPrompts rolls back completely
    w.Storage.prototype.setItem = origSetItem;
    w.localStorage.setItem('customAgentSystemPrompts', JSON.stringify({ hybridFastSystemPrompt: 'KEEP_AGENT_BEFORE_SAVE', agentSystemPrompt: null }));
    const keepAgentBeforeSave = w.localStorage.getItem('customAgentSystemPrompts');
    hybridInput.value = 'UNSAVED_NEW_HYBRID';
    w.Storage.prototype.setItem = function (key, value) {
      if (key === 'customLLMPrompt') {
        throw makeQuotaError();
      }
      return origSetItem.call(this, key, value);
    };
    warnMessages.length = 0;
    errorMessages.length = 0;
    saveBtn.textContent = 'Save Changes';
    saveBtn.click();
    assert.ok(errorMessages.some((m) => /storage is full/i.test(m)));
    assert.notEqual(saveBtn.textContent, 'Saved!');
    assert.equal(w.localStorage.getItem('customAgentSystemPrompts'), keepAgentBeforeSave);

    // 12f. Atomic Reset All: when customLLMPrompt fails, storage and textarea stay untouched
    w.Storage.prototype.setItem = origSetItem;
    w.localStorage.setItem('customAgentSystemPrompts', JSON.stringify({ hybridFastSystemPrompt: 'KEEP_AGENT_BEFORE_RESET', agentSystemPrompt: null }));
    const keepAgentBeforeReset = w.localStorage.getItem('customAgentSystemPrompts');
    hybridInput.value = 'KEEP_AGENT_BEFORE_RESET';
    w.confirm = () => true;
    w.Storage.prototype.setItem = function (key, value) {
      if (key === 'customLLMPrompt') {
        throw makeQuotaError();
      }
      return origSetItem.call(this, key, value);
    };
    errorMessages.length = 0;
    doc.getElementById('resetPromptBtn').click();
    assert.ok(errorMessages.some((m) => /storage is full/i.test(m)));
    assert.equal(w.localStorage.getItem('customAgentSystemPrompts'), keepAgentBeforeReset);
    assert.equal(hybridInput.value, 'KEEP_AGENT_BEFORE_RESET');

    // 12g. Failed restorePromptVersionUI emits only one error toast + deletePromptVersion compacts legacy fullPrompt
    w.Storage.prototype.setItem = origSetItem;
    const gSnapId = w.PromptVersionHistory.save(baseSections, 'single-toast-target');
    assert.ok(gSnapId);
    w.Storage.prototype.setItem = function (key, value) {
      if (key === 'promptHistory') {
        throw makeQuotaError();
      }
      return origSetItem.call(this, key, value);
    };
    warnMessages.length = 0;
    errorMessages.length = 0;
    w.confirm = () => true;
    w.restorePromptVersionUI(gSnapId);
    assert.equal(warnMessages.length, 0, 'restorePromptVersionUI should not emit duplicate warning toast');
    assert.equal(errorMessages.length, 1, 'restorePromptVersionUI should emit exactly one error toast');

    w.Storage.prototype.setItem = origSetItem;
    w.localStorage.setItem('promptHistory', JSON.stringify([
      { promptId: 'legacy-keep', timestamp: '2026-01-02T00:00:00.000Z', sections: baseSections, fullPrompt: 'LEGACY_FULL', description: 'Keep' },
      { promptId: 'legacy-del', timestamp: '2026-01-01T00:00:00.000Z', sections: baseSections, fullPrompt: 'LEGACY_FULL_2', description: 'Delete' }
    ]));
    assert.equal(w.PromptVersionHistory.delete('legacy-del'), true);
    const afterDel = w.PromptVersionHistory.load();
    assert.equal(afterDel.length, 1);
    assert.equal('fullPrompt' in afterDel[0], false, 'deletePromptVersion must compact legacy fullPrompt entries');

    // 12h. Reclaim prunes 1 entry to save customLLMPrompt, then follow-up history write fails -> toast reports both
    w.Storage.prototype.setItem = origSetItem;
    const hEntries = [];
    for (let i = 0; i < 4; i++) {
      hEntries.push({
        promptId: `reclaim-no-hist-${i}`,
        timestamp: new Date(Date.UTC(2026, 0, 2, 0, i, 0)).toISOString(),
        sections: baseSections,
        description: `H${i}`
      });
    }
    w.localStorage.setItem('promptHistory', JSON.stringify(hEntries));
    w.localStorage.setItem('customLLMPrompt', JSON.stringify(baseSections));
    let promptWriteSucceeded = false;
    let historyReclaimWrites = 0;
    w.Storage.prototype.setItem = function (key, value) {
      if (key === 'promptHistory') {
        if (promptWriteSucceeded) {
          throw makeQuotaError();
        }
        historyReclaimWrites++;
        return origSetItem.call(this, key, value);
      }
      if (key === 'customLLMPrompt') {
        if (historyReclaimWrites < 1) {
          throw makeQuotaError();
        }
        promptWriteSucceeded = true;
        return origSetItem.call(this, key, value);
      }
      return origSetItem.call(this, key, value);
    };
    warnMessages.length = 0;
    errorMessages.length = 0;
    saveBtn.textContent = 'Save Changes';
    saveBtn.click();
    assert.equal(saveBtn.textContent, 'Saved (no history)');
    assert.ok(
      warnMessages.some((m) => m.includes('removed 1 older') && /version history could not be updated/i.test(m)),
      `expected toast with both pruned count and history failure, got: ${warnMessages.join(' | ')}`
    );

    // 12i. preserveIds is honored by persistPromptHistory (evicts middle instead of protected oldest)
    w.Storage.prototype.setItem = origSetItem;
    const pEntries = [
      { promptId: 'newest-entry', timestamp: '2026-01-03T00:00:00.000Z', sections: baseSections, description: 'Newest' },
      { promptId: 'middle-entry', timestamp: '2026-01-02T00:00:00.000Z', sections: baseSections, description: 'Middle' },
      { promptId: 'protected-oldest', timestamp: '2026-01-01T00:00:00.000Z', sections: baseSections, description: 'Protected' }
    ];
    w.localStorage.setItem('promptHistory', JSON.stringify(pEntries));
    const threeEntriesCap = JSON.stringify(pEntries).length + 400;
    w.Storage.prototype.setItem = function (key, value) {
      if (key === 'promptHistory' && String(value).length > threeEntriesCap) {
        throw makeQuotaError();
      }
      return origSetItem.call(this, key, value);
    };
    warnMessages.length = 0;
    assert.equal(w.PromptVersionHistory.restore('protected-oldest'), true);
    const preservedHist = w.PromptVersionHistory.load();
    assert.equal(preservedHist.length, 3);
    assert.ok(preservedHist.some((e) => e.promptId === 'protected-oldest'), 'protected-oldest must be preserved');
    assert.ok(!preservedHist.some((e) => e.promptId === 'middle-entry'), 'middle-entry should be evicted before protected-oldest');
  } finally {
    w.Storage.prototype.setItem = origSetItem;
    w.showWarningToast = origWarnToast;
    w.showErrorToast = origErrorToast;
  }
});




