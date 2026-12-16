// The Prompt Editor's DEFAULT_PROMPT (js/elab2arc-core20260504.js) must be the prompt the app really sends:
// the embedded default of js/modules/llm-service20260504.js. Both live in source text, so the test reads the
// two files, rebuilds the prompt the way llm-service assembles a user-edited prompt, and compares it with the
// default prompt character by character. Also checks that the previous editor default is still recognised
// as an unedited default (KNOWN_DEFAULT_PROMPTS) and that PROMPT_SEED_VERSION was bumped.
const fs = require('fs');
const path = require('path');
const JS = path.resolve(__dirname, '..', '..', 'js');
const core = fs.readFileSync(path.join(JS, 'modules', 'prompt-editor-service.js'), 'utf8');
const llm = fs.readFileSync(path.join(JS, 'modules', 'llm-service20260504.js'), 'utf8');

function balanced(text, open) {            // text of the {...} that starts at index `open`
  let d = 0, i = open;
  for (; i < text.length; i++) { if (text[i] === '{') d++; if (text[i] === '}') { d--; if (d === 0) return text.slice(open, i + 1); } }
  throw new Error('unbalanced');
}
function editorDefault(name) {
  const m = core.indexOf(`    const ${name} = {`);
  if (m < 0) throw new Error(name + ' not found');
  return eval('(' + balanced(core, core.indexOf('{', m)) + ')');
}
function embeddedDefault(chunk) {          // the default branch of callTogetherAI(), evaluated with stub variables
  const a = llm.indexOf('promptTemplate = `You are a scientific data extraction assistant.');
  const start = llm.indexOf('`', a); let j = start + 1;
  for (; j < llm.length; j++) {
    if (llm[j] === '\\') { j++; continue; }
    if (llm[j] === '`') break;
    if (llm[j] === '$' && llm[j + 1] === '{') { let d = 1; j += 2; for (; j < llm.length && d > 0; j++) { if (llm[j] === '{') d++; if (llm[j] === '}') d--; } j--; }
  }
  const chunks = [1], contextInfo = '', chunkInfo = '', metadata = { protocolPath: '' };
  return eval(llm.slice(start, j + 1));
}
const assemble = (s, chunk) => `${s.systemRole}\n\nProtocol Text:\n"""\n${chunk}\n"""\n\n${s.jsonSchema}\n\n${s.extractionRules}\n\n${s.examples}`;
let failed = 0;
const check = (name, ok) => { console.log((ok ? 'PASS  ' : 'FAIL  ') + name); if (!ok) failed++; };

const CHUNK = 'SAMPLE PROTOCOL TEXT';
const dflt = editorDefault('DEFAULT_PROMPT');
check('editor default == embedded prompt version 8 (character by character)', assemble(dflt, CHUNK) === embeddedDefault(CHUNK));
check('editor default contains the per-row parameter rule', dflt.jsonSchema.includes('DIFFERS BETWEEN ROWS'));
check('editor default v8 contains factors, assayMetadata, mixed-unit, dimensionless OD600/pH, and never-invent-organism rules',
  dflt.jsonSchema.includes('"factors"') &&
  dflt.jsonSchema.includes('"assayMetadata"') &&
  dflt.extractionRules.includes('15 mg/mL') &&
  /OD600.*pH|pH.*OD600/.test(dflt.extractionRules) &&
  dflt.extractionRules.includes('NEVER invent or assume an organism'));
check('editor default does not teach category accessions on date/lab values', !dflt.examples.includes('NCIT:C81286') && !dflt.examples.includes('NCIT:C25341'));
const v3 = editorDefault('DEFAULT_PROMPT_V3');
const v4 = editorDefault('DEFAULT_PROMPT_V4');
const v5 = editorDefault('DEFAULT_PROMPT_V5');
check('previous editor default kept as DEFAULT_PROMPT_V5 (v7) and different from v8', JSON.stringify(v5) !== JSON.stringify(dflt) && v5.examples.includes('NCBITaxon:562') && !v5.jsonSchema.includes('"assayMetadata"'));
check('prior editor default kept as DEFAULT_PROMPT_V4 and different from the new one', JSON.stringify(v4) !== JSON.stringify(dflt) && v4.examples.includes('NCIT:C81286'));
check('older DEFAULT_PROMPT_V3 kept and different from V4/new default', JSON.stringify(v3) !== JSON.stringify(dflt) && !v3.jsonSchema.includes('DIFFERS BETWEEN ROWS'));
check('KNOWN_DEFAULT_PROMPTS lists DEFAULT_PROMPT_V3, DEFAULT_PROMPT_V4, and DEFAULT_PROMPT_V5 (so unedited users are upgraded)', /KNOWN_DEFAULT_PROMPTS = \[[^\]]*DEFAULT_PROMPT_V3[^\]]*DEFAULT_PROMPT_V4[^\]]*DEFAULT_PROMPT_V5[^\]]*\]/.test(core));
check('PROMPT_SEED_VERSION is at least 6', parseInt(core.match(/const PROMPT_SEED_VERSION = (\d+)/)[1], 10) >= 6);
// control: the comparison must be able to fail
const broken = { ...dflt, extractionRules: dflt.extractionRules.replace('CRITICAL', 'CRITICA') };
check('control: a one-character change in a section is detected', assemble(broken, CHUNK) !== embeddedDefault(CHUNK));
check('control: the OLD editor defaults (V3, V4, V5) are detected as different', assemble(v3, CHUNK) !== embeddedDefault(CHUNK) && assemble(v4, CHUNK) !== embeddedDefault(CHUNK) && assemble(v5, CHUNK) !== embeddedDefault(CHUNK));
if (failed) { console.log(failed + ' FAILED'); process.exit(1); }
console.log('prompt-editor-default: all cases pass');
