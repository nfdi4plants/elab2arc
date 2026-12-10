// The default LLM request of the app (provider "dataplan"): model MiniMax-M3.1-Flash, reasoning_effort='low', reasoning_split=true, half-context max_tokens (500000 of 1,000,000 context).
// Regression guard: the default model changed several times (gpt-oss-20b, DeepSeek-V4-Flash-0731, DeepSeek-V4.1-Flash, GLM-5.3-Flash, MiniMax-M3.1-Flash); a change must be a deliberate edit of this test too.
// The module is loaded under jsdom with a fake fetch that records the request and answers with a minimal valid stream; nothing leaves the machine.
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const APP_JS = path.resolve(__dirname, '..', '..', 'js');
const w = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'http://127.0.0.1:8000/elab2arc/' }).window;
w.console = { log() {}, info() {}, debug() {}, warn() {}, error: console.error };
w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder;
w.localStorage.setItem('llmApiProvider', 'dataplan');
const answer = { samples: [{ name: 'S1', organism: 'E. coli', characteristics: [] }], protocols: [{ name: 'P', description: 'd', inputs: ['S1'], parameters: [], outputs: ['S1_out'], dataFiles: [''] }] };
const requests = [];
w.fetch = async (url, opts) => {
  requests.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
  const chunks = ['data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(answer) }, finish_reason: null }] }) + '\n',
                  'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n', 'data: [DONE]\n'];
  let i = 0;
  return { ok: true, status: 200, body: { getReader: () => ({ read: async () => i < chunks.length ? { done: false, value: new TextEncoder().encode(chunks[i++]) } : { done: true } }) }, text: async () => '' };
};
w.eval(fs.readFileSync(path.join(APP_JS, 'modules', 'llm-service20260504.js'), 'utf8'));
let failed = 0;
const check = (name, ok, info = '') => { console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  ' + info)); if (!ok) failed++; };
(async () => {
  const result = await w.Elab2ArcLLM.callTogetherAI('Cells were grown in LB at 37 C for 16 h.', false, { assayId: 'x' });
  check('the request reached the default host', requests.length >= 1 && /h\.dataplan\.top/.test(requests[0].url), requests[0] && requests[0].url);
  const b = (requests[0] || {}).body || {};
  check('model is MiniMax-M3.1-Flash', b.model === 'MiniMax-M3.1-Flash', b.model);
  check('MiniMax Flash thinking budget is bounded (reasoning_effort=low, reasoning_split=true)', b.reasoning_effort === 'low' && b.reasoning_split === true, JSON.stringify({ reasoning_effort: b.reasoning_effort, reasoning_split: b.reasoning_split }));
  check('answer budget uses half of 1M context window (500000 tokens) for MiniMax-M3.1-Flash', b.max_tokens === 500000, b.max_tokens);
  check('streaming request and the protocol text is in the prompt', b.stream === true && /LB at 37 C/.test(JSON.stringify(b.messages)));
  check('a valid streamed answer is parsed into protocols', result && Array.isArray(result.protocols) && result.protocols.length === 1);
  check('control: the previous default model would be detected', b.model !== 'glm-5.3-flash');
  if (failed) { console.log(failed + ' FAILED'); process.exit(1); }
  console.log('llm-default-model: all cases pass');
})().catch(e => { console.error(e); process.exit(1); });
