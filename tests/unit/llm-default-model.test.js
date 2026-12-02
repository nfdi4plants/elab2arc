// The default LLM request of the app (provider "dataplan"): model deepseek-ai/DeepSeek-V4.1-Flash, thinking off, temperature 1.0 / top_p 0.95 / repetition_penalty 1.1, answer budget half of context window (65536 tokens).
// Regression guard: the default model changed several times (gpt-oss-20b, DeepSeek-V4-Flash-0731, DeepSeek-V4.1-Flash); a change must be a deliberate edit of this test too.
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
  check('model is deepseek-ai/DeepSeek-V4.1-Flash', b.model === 'deepseek-ai/DeepSeek-V4.1-Flash', b.model);
  check('thinking is switched off (enable_thinking=false)', b.enable_thinking === false && b.reasoning === undefined && b.chat_template_kwargs === undefined, JSON.stringify([b.enable_thinking, b.reasoning, b.chat_template_kwargs]));
  check('sampling of the model card: temperature 1.0, top_p 0.95, repetition_penalty 1.1', b.temperature === 1 && b.top_p === 0.95 && b.repetition_penalty === 1.1, JSON.stringify([b.temperature, b.top_p, b.repetition_penalty]));
  check('answer budget is half of 131072 context window (65536 tokens)', b.max_tokens === 65536, b.max_tokens);
    check('streaming request and the protocol text is in the prompt', b.stream === true && /LB at 37 C/.test(JSON.stringify(b.messages)));
  check('a valid streamed answer is parsed into protocols', result && Array.isArray(result.protocols) && result.protocols.length === 1);
  check('control: the previous default model would be detected', b.model !== 'deepseek-ai/DeepSeek-V4-Flash-0731');
  if (failed) { console.log(failed + ' FAILED'); process.exit(1); }
  console.log('llm-default-model: all cases pass');
})().catch(e => { console.error(e); process.exit(1); });
