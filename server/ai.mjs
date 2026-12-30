// Asks the Codex or Claude subscription already signed in on the server. No API key.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function run(command, args, { input, cwd, env, timeout = 240000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr = (stderr + d).slice(-2000); });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => {
      clearTimeout(timer);
      code === 0 ? resolve(stdout) : reject(new Error(`${command} exited ${code}: ${stderr || stdout.slice(-500)}`));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

const cleanEnv = () => Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => !key.startsWith('TELEGRAM_') && !['GH_TOKEN', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY'].includes(key)));

export function parseJson(text) {
  const from = text.indexOf('{'), to = text.lastIndexOf('}');
  if (from < 0 || to < from) throw new Error('The model returned no JSON');
  return JSON.parse(text.slice(from, to + 1));
}

export async function askCodex({ prompt, images = [], schema }, { bin = process.env.CODEX_BIN || 'codex', model } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'wardrobe-ai-'));
  try {
    await writeFile(join(dir, 'schema.json'), JSON.stringify(schema));
    await run(bin, ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--effort', 'low', '--config', 'approval_policy="never"',
      ...(model ? ['--model', model] : []), '--output-schema', join(dir, 'schema.json'),
      '--output-last-message', join(dir, 'out.json'), ...images.map(path => `--image=${path}`), '-'],
    { input: prompt, cwd: dir, env: cleanEnv() });
    return parseJson(await readFile(join(dir, 'out.json'), 'utf8'));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export async function askClaude({ prompt, images = [], schema }, { bin = 'claude', configDir, model = 'claude-sonnet-5-6' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'wardrobe-ai-'));
  try {
    const content = [];
    for (const path of images) content.push({ type: 'image', source: { type: 'base64', media_type: path.endsWith('.png') ? 'image/png' : 'image/jpeg', data: (await readFile(path)).toString('base64') } });
    content.push({ type: 'text', text: `${prompt}\n\nAnswer with only one JSON object matching this JSON Schema:\n${JSON.stringify(schema)}` });
    const env = { ...cleanEnv(), DISABLE_AUTOUPDATER: '1', ...(configDir ? { CLAUDE_CONFIG_DIR: configDir } : {}) };
    // No tools at all: the model only looks and answers.
    const out = await run(bin, ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--model', model, '--tools', '', '--strict-mcp-config', '--no-session-persistence'],
    { input: JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n', cwd: dir, env });
    const result = out.split('\n').filter(Boolean).map(line => JSON.parse(line)).find(m => m.type === 'result');
    if (!result || result.is_error) throw new Error('Claude turn failed');
    return parseJson(result.result);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// `provider` picks the subscription with allowance left; the other one is the fallback.
export function createAsk({ provider = async () => 'codex', codex, claude } = {}) {
  return async request => {
    const first = await provider();
    const ways = { codex: () => askCodex(request, codex), claude: () => askClaude(request, claude) };
    try { return await ways[first](); }
    catch (error) {
      console.error(`wardrobe: ${first} failed: ${error.message.slice(0, 300)}`);
      return ways[first === 'codex' ? 'claude' : 'codex']().catch(() => { throw error; });
    }
  };
}
