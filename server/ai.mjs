// Asks the Codex or Claude subscription already signed in on the server. No API key.
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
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

// The prompt holds text and photos from strangers, so the model gets no tools. Without the code mode host
// every Codex tool fails closed; the rest keeps connected apps, plugins and web search away.
const LOCKED = ['--ignore-user-config', '--ignore-rules', '--web-search', 'disabled', '--no-subagents',
  ...['code_mode_host', 'shell_tool', 'unified_exec', 'view_image', 'apps', 'plugins', 'remote_plugin', 'browser_use', 'computer_use',
    'in_app_browser', 'image_generation', 'hooks', 'tool_suggest', 'sleep_tool', 'goals', 'multi_agent'].flatMap(f => ['--disable', f])];

// A throwaway CODEX_HOME holding only the sign-in: no personal instructions or memories reach the model.
async function emptyHome(dir) {
  const home = join(dir, 'home');
  await mkdir(home);
  await symlink(join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'auth.json'), join(home, 'auth.json'));
  return home;
}

export async function askCodex({ prompt, images = [], schema }, { bin = process.env.CODEX_BIN || 'codex', model } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'wardrobe-ai-'));
  try {
    await writeFile(join(dir, 'schema.json'), JSON.stringify(schema));
    await run(bin, ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--effort', 'low', '--config', 'approval_policy="never"', ...LOCKED,
      ...(model ? ['--model', model] : []), '--output-schema', join(dir, 'schema.json'),
      '--output-last-message', join(dir, 'out.json'), ...images.map(path => `--image=${path}`), '-'],
    { input: prompt, cwd: dir, env: { ...cleanEnv(), CODEX_HOME: await emptyHome(dir) } });
    return parseJson(await readFile(join(dir, 'out.json'), 'utf8'));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export async function askClaude({ prompt, images = [], schema }, { bin = 'claude', configDir, model = 'claude-sonnet-5-6' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'wardrobe-ai-'));
  try {
    const content = [];
    for (const path of images) content.push({ type: 'image', source: { type: 'base64', media_type: path.endsWith('.png') ? 'image/png' : 'image/jpeg', data: (await readFile(path)).toString('base64') } });
    // Claude Code attaches the file behind an "@/path" mention even without tools.
    const safe = prompt.replaceAll('@', ' at ');
    content.push({ type: 'text', text: `${safe}\n\nAnswer with only one JSON object matching this JSON Schema:\n${JSON.stringify(schema)}` });
    const env = { ...cleanEnv(), DISABLE_AUTOUPDATER: '1', ...(configDir ? { CLAUDE_CONFIG_DIR: configDir } : {}) };
    // No tools at all: the model only looks and answers.
    const out = await run(bin, ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--model', model, '--tools', '', '--strict-mcp-config', '--no-session-persistence',
      '--setting-sources', '', '--disable-slash-commands', '--system-prompt', 'You catalogue clothes and suggest outfits.'],
    { input: JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n', cwd: dir, env });
    const result = out.split('\n').filter(Boolean).map(line => JSON.parse(line)).find(m => m.type === 'result');
    if (!result || result.is_error) throw new Error('Claude turn failed');
    return parseJson(result.result);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// Claude Code tells the model the account's e-mail address, so only trusted requests (the owner's) may
// use it; `provider` then picks the subscription with allowance left and the other one is the fallback.
export function createAsk({ provider = async () => 'codex', codex, claude } = {}) {
  return async ({ trusted, ...request }) => {
    if (!trusted) return askCodex(request, codex);
    const first = await provider();
    const ways = { codex: () => askCodex(request, codex), claude: () => askClaude(request, claude) };
    try { return await ways[first](); }
    catch (error) {
      console.error(`wardrobe: ${first} failed: ${error.message.slice(0, 300)}`);
      return ways[first === 'codex' ? 'claude' : 'codex']().catch(() => { throw error; });
    }
  };
}
