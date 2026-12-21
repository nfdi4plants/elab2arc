#!/usr/bin/env node
/**
 * Lightweight 0-build Vanilla JS AST & Quality Gate (oxlint + ast-grep + Acorn complexity).
 * Runs in < 300ms with zero runtime/bundler dependencies.
 *
 * Usage:
 *   npm run lint:ast           # enforce oxlint + ast-grep + complexity ceilings
 *   npm run lint:ast -- --report  # also print top files & complex functions
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const BIN_DIR = path.join(__dirname, 'node_modules', '.bin');
const SHOW_REPORT = process.argv.includes('--report');

const TARGET_FILES = [
  'js/elab2arc-core20260504.js',
  'js/MEMfsGUI1006.js',
  'js/elab2arc-esm.mjs',
  ...fs.readdirSync(path.join(ROOT, 'js', 'modules'))
    .filter(f => f.endsWith('.js') || f.endsWith('.mjs'))
    .sort()
    .map(f => `js/modules/${f}`)
];

// Structural ceilings locked in after refactoring (prevent regressions)
const COMPLEXITY_BUDGETS = {
  // Refactored agent extraction pipeline (all <= 80):
  'js/modules/arc-agent-20261202.js#runExtractionAgent': 80,
  'js/modules/arc-agent-20261202.js#runAgentToolLoop': 80,
  'js/modules/arc-agent-20261202.js#runHybridFastExtraction': 80,
  'js/modules/arc-agent-20261202.js#doesTermMatchText': 80,
  'js/modules/arc-agent-20261202.js#validateLlmDataDraft': 80,
  'js/modules/arc-agent-20261202.js#materializeDesignRows': 80,
  'js/modules/arc-agent-20261202.js#verifyAndGroundDraftOntologies': 80,
  'js/modules/arc-agent-20261202.js#materializeSequentialIO': 80,
  'js/modules/arc-agent-20261202.js#applyDraftPatch': 80,
  'js/modules/arc-agent-20261202.js#mergeExtractionCandidates': 80,
  // Refactored conversion pipeline & core orchestrators (all <= 80):
  'js/modules/conversion-pipeline.js#processExperiment': 80,
  'js/modules/conversion-pipeline.js#prepareExperimentProtocolAndFiles': 80,
  'js/modules/conversion-pipeline.js#persistExperimentLlmArtifacts': 80,
  'js/modules/conversion-pipeline.js#generateAndReconcileExperimentIsa': 80,
  'js/modules/conversion-pipeline.js#saveExperimentMetadataAndSyncRecord': 80,
  'js/modules/conversion-pipeline.js#processElabEntries': 80,
  'js/modules/conversion-pipeline.js#processUploadsAndReplaceUrls': 80,
  'js/modules/conversion-pipeline.js#multiConvertUnlocked': 80,
  'js/elab2arc-core20260504.js#checkArcForChanges': 80,
  // Refactored LLM transport layer & remaining hotspots (all <= 80):
  'js/modules/llm-service20260504.js#callTogetherAI': 80,
  'js/modules/llm-service20260504.js#chatCompletion': 80,
  'js/modules/llm-service20260504.js#consumeOpenAISseStream': 80,
  'js/modules/dataplan-dmp-bridge.js#parseIsaTableSheets': 80,
  'js/modules/entry-extraction-runner.js#runEntryExtraction': 80,
  'js/modules/alt-input-parsers-20260730.js#parseEln': 80,
  'js/modules/arc-sync-runner.js#runSyncCheck': 80,
  'js/modules/conversion-settings-store.js#computeSelectedSyncSummary': 80,
  'js/modules/alt-input-convert-20260730.js#saveAltInputConversionMetadata': 80,
  // Global fallback ceiling for any single function across the repo (was 629 -> 240 -> 125):
  __defaultMaxCog: 125
};

let failures = 0;

function runOxlint() {
  const oxlintBin = path.join(BIN_DIR, process.platform === 'win32' ? 'oxlint.cmd' : 'oxlint');
  const args = [
    '--deny', 'correctness',
    '-A', 'no-unused-vars',
    '-A', 'no-control-regex',
    '-D', 'no-shadow',
    '-D', 'no-extra-boolean-cast',
    '-D', 'no-unneeded-ternary',
    '-D', 'no-unmodified-loop-condition',
    'js/elab2arc-core20260504.js',
    'js/modules',
    'js/MEMfsGUI1006.js',
    'js/elab2arc-esm.mjs'
  ];
  try {
    const out = execFileSync(oxlintBin, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const summary = out.trim().split('\n').pop() || 'ok';
    console.log(`[oxlint] PASS: ${summary}`);
  } catch (err) {
    failures++;
    console.error('[oxlint] FAIL:');
    if (err.stdout) console.error(err.stdout);
    if (err.stderr) console.error(err.stderr);
  }
}

function runAstGrepChecks() {
  const sgBin = path.join(BIN_DIR, process.platform === 'win32' ? 'ast-grep.cmd' : 'ast-grep');
  const checks = [
    {
      name: 'No git force:true in elab2arc-core',
      pattern: '{ force: true, $$$ }',
      target: 'js/elab2arc-core20260504.js',
      maxHits: 0
    },
    {
      name: 'No unguarded reader.cancel() outside safeCancelReader in llm-service',
      pattern: '$R.cancel()',
      target: 'js/modules/llm-service20260504.js',
      maxHits: 1 // Only inside safeCancelReader() helper itself
    },
    {
      name: 'No constant if (true) blocks in core',
      pattern: 'if (true) { $$$ }',
      target: 'js/elab2arc-core20260504.js',
      maxHits: 0
    }
  ];

  for (const check of checks) {
    let stdout = '';
    try {
      stdout = execFileSync(
        sgBin,
        ['run', '--lang', 'js', '--pattern', check.pattern, '--json=compact', check.target],
        { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      );
    } catch (err) {
      stdout = err.stdout || '';
    }
    let matches = [];
    try {
      matches = stdout.trim() ? JSON.parse(stdout) : [];
    } catch (_) {
      matches = [];
    }
    if (matches.length > check.maxHits) {
      failures++;
      console.error(`[ast-grep] FAIL (${check.name}): found ${matches.length} match(es), max allowed ${check.maxHits}`);
      for (const m of matches.slice(0, 5)) {
        const line = (m?.range?.start?.line ?? 0) + 1;
        console.error(`  -> ${m.file}:${line}: ${String(m.text || '').slice(0, 80)}`);
      }
    } else {
      console.log(`[ast-grep] PASS: ${check.name} (${matches.length}/${check.maxHits})`);
    }
  }

  // Ensure banned legacy .elab2arc/sync folder path never re-enters authored JS
  const bannedSyncHits = [];
  for (const rel of TARGET_FILES) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    if (src.includes('.elab2arc/sync') || src.includes('LEGACY_SYNC_DIR')) {
      bannedSyncHits.push(rel);
    }
  }
  if (bannedSyncHits.length > 0) {
    failures++;
    console.error(`[ast-grep] FAIL (No legacy .elab2arc/sync in js/): found in ${bannedSyncHits.join(', ')}`);
  } else {
    console.log('[ast-grep] PASS: No legacy .elab2arc/sync in authored js/ (0/0)');
  }
}

function calcCognitiveComplexity(fnNode) {
  let cognitive = 0;
  function visit(node, depth) {
    if (!node || typeof node !== 'object') return;
    if (node !== fnNode && (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression')) {
      return;
    }
    let incDepth = false;
    switch (node.type) {
      case 'IfStatement':
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
      case 'WhileStatement':
      case 'DoWhileStatement':
      case 'CatchClause':
      case 'ConditionalExpression':
      case 'SwitchStatement':
        cognitive += 1 + depth;
        incDepth = true;
        break;
      case 'LogicalExpression':
        cognitive += 1;
        break;
    }
    const nextDepth = incDepth ? depth + 1 : depth;
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'type') continue;
      const val = node[key];
      if (Array.isArray(val)) {
        for (const item of val) visit(item, nextDepth);
      } else if (val && typeof val === 'object' && val.type) {
        const d = (node.type === 'IfStatement' && key === 'alternate' && val.type === 'IfStatement') ? depth : nextDepth;
        visit(val, d);
      }
    }
  }
  visit(fnNode.body, 0);
  return cognitive;
}

function runComplexityAudit() {
  let totalLoc = 0;
  const allFns = [];
  const fileStats = [];

  for (const rel of TARGET_FILES) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const loc = code.split(/\r?\n/).length;
    totalLoc += loc;
    const ast = acorn.parse(code, {
      ecmaVersion: 'latest',
      sourceType: rel.endsWith('.mjs') ? 'module' : 'script',
      locations: true,
      allowReturnOutsideFunction: true
    });

    let fileMaxCog = 0;
    function walk(node, parentName) {
      if (!node || typeof node !== 'object') return;
      let fnName = null;
      let fnNode = null;
      if (node.type === 'FunctionDeclaration' && node.id) {
        fnName = node.id.name;
        fnNode = node;
      } else if (node.type === 'AssignmentExpression' &&
                 node.left?.type === 'MemberExpression' &&
                 node.left.object?.type === 'Identifier' && node.left.object.name === 'window' &&
                 node.left.property?.type === 'Identifier' &&
                 (node.right?.type === 'FunctionExpression' || node.right?.type === 'ArrowFunctionExpression')) {
        fnName = node.left.property.name;
        fnNode = node.right;
      } else if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' &&
                 (node.init?.type === 'FunctionExpression' || node.init?.type === 'ArrowFunctionExpression')) {
        fnName = node.id.name;
        fnNode = node.init;
      }

      if (fnNode && fnName) {
        const startLine = fnNode.loc.start.line;
        const endLine = fnNode.loc.end.line;
        const fnLoc = endLine - startLine + 1;
        const cog = calcCognitiveComplexity(fnNode);
        if (cog > fileMaxCog) fileMaxCog = cog;
        allFns.push({ file: rel, name: fnName, startLine, endLine, loc: fnLoc, cog });
        walk(fnNode.body, fnName);
        return;
      }

      for (const key of Object.keys(node)) {
        if (key === 'loc' || key === 'start' || key === 'end' || key === 'type') continue;
        const val = node[key];
        if (Array.isArray(val)) {
          for (const item of val) walk(item, parentName);
        } else if (val && typeof val === 'object' && val.type) {
          walk(val, parentName);
        }
      }
    }
    walk(ast, '');
    fileStats.push({ file: rel, loc, maxCog: fileMaxCog });
  }

  let budgetViolations = 0;
  for (const fn of allFns) {
    const specificKey = `${fn.file}#${fn.name}`;
    const limit = specificKey in COMPLEXITY_BUDGETS
      ? COMPLEXITY_BUDGETS[specificKey]
      : COMPLEXITY_BUDGETS.__defaultMaxCog;
    if (fn.cog > limit) {
      budgetViolations++;
      failures++;
      console.error(`[ast-complexity] FAIL: ${specificKey} (L${fn.startLine}-${fn.endLine}, ${fn.loc} LOC) has Cog=${fn.cog} > budget ${limit}`);
    }
  }

  const coreStat = fileStats.find(f => f.file === 'js/elab2arc-core20260504.js');
  if (budgetViolations === 0) {
    console.log(`[ast-complexity] PASS: ${TARGET_FILES.length} files, ${totalLoc} total JS LOC (core=${coreStat?.loc} LOC), ${allFns.length} functions checked`);
  }

  if (SHOW_REPORT) {
    console.log('\nTop 10 files by LOC:');
    for (const f of [...fileStats].sort((a, b) => b.loc - a.loc).slice(0, 10)) {
      console.log(`  ${String(f.loc).padStart(5)} LOC | maxCog=${String(f.maxCog).padStart(3)} | ${f.file}`);
    }
    console.log('\nTop 15 functions by Cognitive Complexity:');
    for (const fn of [...allFns].sort((a, b) => b.cog - a.cog).slice(0, 15)) {
      console.log(`  Cog=${String(fn.cog).padStart(3)} | ${String(fn.loc).padStart(4)} LOC | ${fn.file}:L${fn.startLine} ${fn.name}`);
    }
  }
}

runOxlint();
runAstGrepChecks();
runComplexityAudit();

if (failures > 0) {
  console.error(`\n[lint:ast] FAILED with ${failures} issue(s).`);
  process.exit(1);
}
console.log('\n[lint:ast] ALL CHECKS PASSED.');
