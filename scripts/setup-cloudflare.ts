/**
 * One command that puts the ChiquinhaTV Worker on Cloudflare and connects it to the site (docs/SETUP.md, steps 4–6).
 *
 *   npm run setup:cloudflare               full setup; asks before every optional part and before replacing anything
 *   npm run setup:cloudflare -- --check    read-only: shows what is configured and what is missing, changes nothing
 *
 * In order:
 *   1. Cloudflare login (`wrangler login`, in the browser) when needed, and the account to use.
 *   2. Publishes the Worker (`wrangler deploy`). The first time, Wrangler offers to create the workers.dev subdomain.
 *   3. The Worker's secrets: YOUTUBE_API_KEY (required) and GITHUB_TOKEN (optional, opens a pre-filled token page).
 *   4. Checks the published Worker: health, clock and one real YouTube call (1 unit of quota).
 *   5. GitHub, through the gh CLI: the VITE_WORKER_URL variable, the optional CLOUDFLARE_API_TOKEN and
 *      CLOUDFLARE_ACCOUNT_ID secrets of the Worker workflow, and a new run of the Deploy workflow.
 *
 * Secrets are typed by the owner into Wrangler's and gh's own hidden prompts (stdin is handed over to them): this
 * script never reads, prints or stores a secret. It can be run again at any time.
 */
import { spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONFIG = 'worker/wrangler.toml';

// ── Pure helpers (tested in setup-cloudflare.test.ts) ──────────────────────────────────────────────────────────────

/** A top-level or [vars] string value of wrangler.toml (`KEY = "value"`); null when absent. Comments are skipped. */
export function tomlString(toml: string, key: string): string | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^[ \\t]*${escaped}[ \\t]*=[ \\t]*"([^"\\n]*)"`, 'm').exec(toml);
  return match?.[1] ?? null;
}

/** The first JSON value in a command's output, skipping anything a CLI prints before it (warnings, banners). */
export function firstJson(text: string, open: '{' | '['): unknown {
  const close = open === '{' ? '}' : ']';
  const start = text.indexOf(open);
  const end = text.lastIndexOf(close);
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as unknown;
  } catch {
    return null;
  }
}

export interface Account {
  id: string;
  name: string;
}

/** `wrangler whoami --json`. Anything unexpected reads as logged out. */
export function parseWhoami(stdout: string): { loggedIn: boolean; accounts: Account[] } {
  const data = firstJson(stdout, '{') as { loggedIn?: unknown; accounts?: unknown } | null;
  if (!data || data.loggedIn !== true) return { loggedIn: false, accounts: [] };
  const accounts = Array.isArray(data.accounts)
    ? data.accounts.flatMap((a: { id?: unknown; name?: unknown }) =>
        typeof a?.id === 'string' ? [{ id: a.id, name: typeof a.name === 'string' ? a.name : a.id }] : [],
      )
    : [];
  return { loggedIn: true, accounts };
}

/** Names from `wrangler secret list --format json` (an array of `{name, type}`); null when it is not that. */
export function parseSecretNames(stdout: string): string[] | null {
  const data = firstJson(stdout, '[');
  if (!Array.isArray(data)) return null;
  return data.flatMap((s: { name?: unknown }) => (typeof s?.name === 'string' ? [s.name] : []));
}

/** The Worker's https URL from Wrangler's output file (one JSON entry per line; the deploy entry lists targets). */
export function deployedUrl(outputFile: string): string | null {
  const targets: string[] = [];
  for (const line of outputFile.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as { type?: unknown; targets?: unknown };
      if (entry.type === 'deploy' && Array.isArray(entry.targets)) {
        targets.push(...entry.targets.filter((t): t is string => typeof t === 'string'));
      }
    } catch {
      // not an entry: ignore
    }
  }
  const urls = targets
    .map((t) => normalizeWorkerUrl(t.includes('://') ? t : `https://${t}`))
    .filter((u) => u !== null);
  return urls.find((u) => u.endsWith('.workers.dev')) ?? urls[0] ?? null;
}

/** An https origin-and-path URL without the trailing slash, or null when it is not one. */
export function normalizeWorkerUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!/^https:\/\/[^\s/]+/i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' || url.search || url.hash) return null;
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** The origins allowed by the Worker's ALLOWED_ORIGINS that are exact (wildcards are not checked here). */
export function originAllowed(origin: string, allowedOrigins: string): boolean {
  return allowedOrigins
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .some(
      (o) => o === origin || (o.startsWith('https://*.') && origin.endsWith(o.slice('https://*'.length))),
    );
}

/**
 * GitHub's fine-grained token page, pre-filled (docs: "Pre-filling fine-grained personal access token details using
 * URL parameters"): Issues and Actions write for the repository owner, valid for a year. The repository itself
 * cannot be pre-selected: the owner picks "Only select repositories" there.
 */
export function githubTokenUrl(repo: string): string {
  const [owner = '', name = repo] = repo.split('/');
  const params = new URLSearchParams({
    name: `${name} worker`.slice(0, 40),
    description: `Cloudflare Worker of ${repo}: problem reports, the weekly unavailable-videos issue and the weekly site refresh.`,
    target_name: owner,
    expires_in: '366',
    issues: 'write',
    actions: 'write',
  });
  return `https://github.com/settings/personal-access-tokens/new?${params.toString()}`;
}

/** The first `video` source of the curated channels, for a one-unit test of the YouTube key. */
export function firstVideoId(channels: readonly unknown[]): string | null {
  for (const channel of channels) {
    const programs = (channel as { programs?: Record<string, { sources?: unknown }> }).programs ?? {};
    for (const program of Object.values(programs)) {
      if (!Array.isArray(program.sources)) continue;
      for (const source of program.sources as { type?: unknown; id?: unknown }[]) {
        if (source.type === 'video' && typeof source.id === 'string' && /^[\w-]{11}$/.test(source.id))
          return source.id;
      }
    }
  }
  return null;
}

/** `owner/name` from a GitHub remote URL (https or ssh). */
export function repoFromRemote(remote: string): string | null {
  const match = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim());
  return match ? `${match[1]}/${match[2]}` : null;
}

// ── Console ────────────────────────────────────────────────────────────────────────────────────────────────────────

const tty = process.stdout.isTTY === true;
const paint = (code: string, text: string) => (tty ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = (text: string) => paint('1', text);
const say = (text = '') => console.log(text);
const ok = (text: string) => say(`${paint('32', '✔')} ${text}`);
const warn = (text: string) => say(`${paint('33', '▲')} ${text}`);
const bad = (text: string) => say(`${paint('31', '✖')} ${text}`);
const step = (n: number, title: string) => say(`\n${bold(`${n}. ${title}`)}`);

class Stop extends Error {}
const stop = (message: string): never => {
  throw new Stop(message);
};

/** Asks a yes/no question; Enter takes the default. A fresh interface each time, so child prompts get stdin back. */
async function ask(question: string, yesByDefault: boolean): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`${question} ${yesByDefault ? '[S/n]' : '[s/N]'} `))
      .trim()
      .toLowerCase();
    if (!answer) return yesByDefault;
    return ['s', 'sim', 'y', 'yes'].includes(answer);
  } finally {
    rl.close();
  }
}

async function askText(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** Opens a page in the default browser (best effort: the URL is always printed too). No shell, so `&` stays safe. */
function openUrl(url: string): void {
  const [command, args] =
    process.platform === 'win32'
      ? ['explorer.exe', [url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch {
    // printing the URL is enough
  }
}

// ── Commands ───────────────────────────────────────────────────────────────────────────────────────────────────────

const WRANGLER = (() => {
  try {
    const pkg = createRequire(import.meta.url).resolve('wrangler/package.json');
    const bin = join(dirname(pkg), 'bin', 'wrangler.js');
    return existsSync(bin) ? bin : null;
  } catch {
    return null;
  }
})();

const extraEnv: Record<string, string> = {};

/** Runs Wrangler from node_modules. `interactive` hands the terminal over (login, prompts, hidden secret input). */
function wrangler(
  args: string[],
  interactive: boolean,
  env: Record<string, string> = {},
): SpawnSyncReturns<string> {
  if (!WRANGLER)
    return stop('O Wrangler não está instalado. Rode "npm ci" na pasta do projeto e tente de novo.');
  return spawnSync(process.execPath, [WRANGLER, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: interactive ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...extraEnv, ...env },
  });
}

/** Runs the GitHub CLI. Without `interactive` its output is captured (never used for secrets). */
function gh(args: string[], interactive = false): SpawnSyncReturns<string> {
  return spawnSync('gh', args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: interactive ? 'inherit' : ['ignore', 'pipe', 'pipe'],
  });
}

const succeeded = (result: SpawnSyncReturns<string>) => !result.error && result.status === 0;

function whoami() {
  const result = wrangler(['whoami', '--json'], false);
  return parseWhoami(result.stdout ?? '');
}

function secretNames(): string[] | null {
  const result = wrangler(['secret', 'list', '--config', CONFIG, '--format', 'json'], false);
  return succeeded(result) ? parseSecretNames(result.stdout ?? '') : null;
}

/** Hands the terminal to `wrangler secret put NAME`, which asks for the value without showing it. Retries on failure. */
async function putSecret(name: string): Promise<boolean> {
  for (;;) {
    say(
      paint(
        '2',
        `   (o Wrangler pergunta "Enter a secret value": cole e aperte Enter; o valor não aparece na tela)`,
      ),
    );
    if (succeeded(wrangler(['secret', 'put', name, '--config', CONFIG], true))) {
      ok(`${name} guardado no Worker.`);
      return true;
    }
    bad(`O Wrangler não conseguiu guardar ${name}.`);
    if (!(await ask('Tentar de novo?', true))) return false;
  }
}

interface Health {
  ok?: boolean;
  version?: string;
  features?: { resolve?: boolean; report?: boolean };
}

async function getJson(url: string, timeoutMs = 10_000): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: 'application/json' },
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // not JSON
  }
  return { status: response.status, body };
}

/** Polls the health endpoint until it answers (a new workers.dev subdomain can take a minute or two in DNS). */
async function waitForHealth(
  url: string,
  want: (h: Health) => boolean,
  seconds: number,
): Promise<Health | null> {
  const deadline = Date.now() + seconds * 1000;
  let last: Health | null = null;
  let dots = false;
  for (;;) {
    try {
      const { status, body } = await getJson(`${url}/`);
      if (status === 200 && body && typeof body === 'object') {
        last = body as Health;
        if (want(last)) break;
      }
    } catch {
      // DNS or TLS not ready yet
    }
    if (Date.now() > deadline) break;
    if (tty) {
      process.stdout.write('.');
      dots = true;
    }
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  if (dots) process.stdout.write('\n');
  return last;
}

// ── Steps ──────────────────────────────────────────────────────────────────────────────────────────────────────────

interface State {
  check: boolean;
  repo: string | null;
  allowedOrigins: string;
  accountId: string | null;
  workerUrl: string | null;
  secrets: string[] | null;
  workerVerified: boolean;
  done: string[];
  todo: string[];
}

async function stepLogin(state: State): Promise<void> {
  step(1, 'Login na Cloudflare');
  let who = whoami();
  if (!who.loggedIn) {
    if (state.check) {
      warn('O Wrangler não está logado neste computador.');
      state.todo.push('Login na Cloudflare (npm run setup:cloudflare faz isso)');
      return;
    }
    say(
      'Vai abrir o navegador: entre na sua conta da Cloudflare (ou crie uma, é grátis) e clique em "Allow".',
    );
    if (!succeeded(wrangler(['login'], true)))
      stop('O login na Cloudflare não terminou. Rode o comando de novo.');
    who = whoami();
    if (!who.loggedIn) stop('O login na Cloudflare não terminou. Rode o comando de novo.');
  }
  const fromEnv = process.env.CLOUDFLARE_ACCOUNT_ID;
  let account =
    who.accounts.find((a) => a.id === fromEnv) ?? (who.accounts.length === 1 ? who.accounts[0] : undefined);
  if (!account && who.accounts.length > 1 && !state.check) {
    say('Você tem acesso a mais de uma conta da Cloudflare:');
    who.accounts.forEach((a, i) => say(`   ${i + 1}. ${a.name}`));
    for (;;) {
      const pick = Number(await askText(`Qual delas vai receber o Worker? (1-${who.accounts.length}) `));
      if (Number.isInteger(pick) && pick >= 1 && pick <= who.accounts.length) {
        account = who.accounts[pick - 1];
        break;
      }
    }
  }
  if (account) {
    state.accountId = account.id;
    extraEnv.CLOUDFLARE_ACCOUNT_ID = account.id;
    ok(`Logado na Cloudflare (conta "${account.name}").`);
  } else {
    ok('Logado na Cloudflare.');
  }
}

async function stepDeploy(state: State): Promise<void> {
  step(2, 'Publicar o Worker');
  state.secrets = secretNames();
  if (state.check) {
    if (state.secrets === null) {
      warn('O Worker ainda não está publicado nesta conta.');
      state.todo.push('Publicar o Worker');
    } else ok('O Worker já está publicado.');
    return;
  }
  say('O Wrangler empacota worker/ e publica. Na primeira vez ele pergunta se pode criar o seu subdomínio');
  say(
    'workers.dev ("Would you like to register a workers.dev subdomain now?"): responda "y" e escolha um nome.',
  );
  const dir = mkdtempSync(join(tmpdir(), 'chiquinhatv-deploy-'));
  const outputFile = join(dir, 'wrangler-output.json');
  try {
    const result = wrangler(['deploy', '--config', CONFIG], true, { WRANGLER_OUTPUT_FILE_PATH: outputFile });
    if (!succeeded(result)) {
      stop(
        'A publicação falhou (a mensagem do Wrangler está logo acima). Se ele pediu o subdomínio workers.dev e a ' +
          'resposta foi "não", rode o comando de novo e responda "y".',
      );
    }
    state.workerUrl = existsSync(outputFile) ? deployedUrl(readFileSync(outputFile, 'utf8')) : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  while (!state.workerUrl) {
    state.workerUrl = normalizeWorkerUrl(
      await askText(
        'Não achei a URL do Worker. Cole a URL que apareceu acima (https://chiquinhatv.….workers.dev): ',
      ),
    );
  }
  ok(`Worker publicado em ${bold(state.workerUrl)}`);
  state.done.push(`Worker publicado: ${state.workerUrl}`);
  state.secrets = secretNames() ?? [];
}

async function stepSecrets(state: State): Promise<void> {
  step(3, 'Chaves do Worker');
  const has = (name: string) => state.secrets?.includes(name) ?? false;
  if (state.check) {
    if (state.secrets === null) return say('   (dá para conferir depois que o Worker for publicado)');
    if (has('YOUTUBE_API_KEY')) ok('YOUTUBE_API_KEY está no Worker.');
    else {
      warn('Falta a YOUTUBE_API_KEY no Worker.');
      state.todo.push('Guardar a YOUTUBE_API_KEY no Worker');
    }
    if (has('GITHUB_TOKEN')) ok('GITHUB_TOKEN está no Worker (relatos e issues automáticas ligados).');
    else warn('Sem GITHUB_TOKEN: "Reportar problema" e as issues automáticas ficam desligados (opcional).');
    return;
  }

  // YouTube key: required.
  let putYoutube = !has('YOUTUBE_API_KEY');
  if (!putYoutube) {
    ok('A YOUTUBE_API_KEY já está no Worker.');
    putYoutube = await ask('Quer trocar por outra?', false);
  }
  if (putYoutube) {
    say(
      'Agora a chave da API do YouTube: cole a MESMA chave que você colocou no GitHub (secret YOUTUBE_API_KEY).',
    );
    if (await putSecret('YOUTUBE_API_KEY')) state.done.push('YOUTUBE_API_KEY guardada no Worker');
    else state.todo.push('Guardar a YOUTUBE_API_KEY no Worker (rode o comando de novo)');
  }

  // GitHub token: optional.
  let putGithub: boolean;
  if (has('GITHUB_TOKEN')) {
    ok('O GITHUB_TOKEN já está no Worker.');
    putGithub = await ask('Quer trocar por outro?', false);
  } else {
    say('');
    say(
      'Opcional: com um token do GitHub, o Worker transforma "Reportar problema" em issue, abre uma issue toda',
    );
    say('segunda-feira quando um vídeo sai do ar e religa o Deploy semanal se o GitHub desligar.');
    putGithub = await ask('Ligar isso agora?', true);
  }
  if (putGithub) {
    const repo = state.repo ?? 'carlosmirandd/chiquinhatv';
    const url = githubTokenUrl(repo);
    say(
      'Vou abrir a página do GitHub já preenchida (Issues e Actions com "Read and write", validade de 1 ano).',
    );
    say(
      `Nela, em ${bold('Repository access')}, escolha ${bold('Only select repositories')} → ${bold(repo.split('/')[1] ?? repo)},`,
    );
    say(`clique em ${bold('Generate token')} e copie o token.`);
    say(paint('2', `   ${url}`));
    openUrl(url);
    await askText('Aperte Enter quando tiver copiado o token... ');
    if (await putSecret('GITHUB_TOKEN')) state.done.push('GITHUB_TOKEN guardado no Worker');
    else state.todo.push('Guardar o GITHUB_TOKEN no Worker');
  } else if (!has('GITHUB_TOKEN')) {
    state.todo.push('(Opcional) GITHUB_TOKEN no Worker: rode o comando de novo quando quiser');
  }
  state.secrets = secretNames() ?? state.secrets;
}

async function stepVerify(state: State): Promise<void> {
  step(4, 'Conferir o Worker');
  if (!state.workerUrl) return say('   (sem a URL do Worker ainda)');
  const wantKey = state.secrets?.includes('YOUTUBE_API_KEY') ?? false;
  const health = await waitForHealth(
    state.workerUrl,
    (h) => h.ok === true && (!wantKey || h.features?.resolve === true),
    150,
  );
  if (!health?.ok) {
    warn(`${state.workerUrl} ainda não respondeu. Um subdomínio workers.dev novo pode levar alguns minutos:`);
    warn('rode "npm run setup:cloudflare -- --check" daqui a pouco para conferir.');
    state.todo.push('Conferir o Worker daqui a alguns minutos (npm run setup:cloudflare -- --check)');
    return;
  }
  ok(`O Worker responde (versão ${health.version ?? '?'}).`);
  try {
    const time = await getJson(`${state.workerUrl}/time`);
    const now = (time.body as { now?: unknown } | null)?.now;
    if (time.status === 200 && typeof now === 'number') {
      ok(`Relógio: diferença de ${Math.abs(Date.now() - now)} ms para este computador.`);
    } else warn(`/time respondeu ${time.status}.`);
  } catch {
    warn('/time não respondeu.');
  }
  if (health.features?.report) ok('Relatos e issues automáticas ligados (GITHUB_TOKEN).');

  if (health.features?.resolve !== true) {
    warn('O Worker ainda não enxerga a YOUTUBE_API_KEY.');
    return;
  }
  const channelsDir = join(ROOT, 'data', 'channels');
  const channels = existsSync(channelsDir)
    ? readdirSync(channelsDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => JSON.parse(readFileSync(join(channelsDir, f), 'utf8')) as unknown)
    : [];
  const id = firstVideoId(channels);
  if (!id) return ok('A YOUTUBE_API_KEY está no Worker.');
  try {
    const { status, body } = await getJson(`${state.workerUrl}/videos?ids=${id}`, 20_000);
    const error = (body as { error?: unknown } | null)?.error;
    if (status === 200) {
      ok('A chave do YouTube funciona: o Worker consultou um vídeo de teste (1 unidade de cota).');
      state.workerVerified = true;
    } else if (status === 502) {
      bad(
        'O YouTube recusou a chave. Confira se é a mesma do GitHub, se a "YouTube Data API v3" está ativada no',
      );
      bad(
        'projeto dela e se ela não tem restrição de site ou IP (só a restrição de API). Depois rode de novo e troque.',
      );
      state.todo.push('Trocar a YOUTUBE_API_KEY do Worker (o YouTube recusou a atual)');
    } else if (status === 503 || status === 429) {
      warn(
        `O Worker respondeu ${status} (${String(error ?? 'limite')}): a cota ou o limite do momento acabou. Tente mais tarde.`,
      );
    } else {
      warn(`O teste da chave respondeu ${status}${error ? ` (${String(error)})` : ''}.`);
    }
  } catch {
    warn('O teste da chave não respondeu a tempo.');
  }
}

async function stepGithub(state: State, workerUrlFromGithub: (url: string | null) => void): Promise<void> {
  step(5, 'Conectar o site (GitHub)');
  const repo = state.repo;
  const ghOk = succeeded(gh(['--version'])) && succeeded(gh(['auth', 'status']));
  if (!repo || !ghOk) {
    warn(
      ghOk
        ? 'Não achei o repositório (GITHUB_REPO no worker/wrangler.toml).'
        : 'O GitHub CLI (gh) não está instalado ou logado ("gh auth login").',
    );
    if (state.workerUrl) {
      say(
        `Faça à mão: GitHub → Settings → Secrets and variables → Actions → Variables → New repository variable`,
      );
      say(`   Nome: VITE_WORKER_URL · Valor: ${state.workerUrl}`);
      say('Depois rode o workflow Deploy de novo (Actions → Deploy → Run workflow).');
      state.todo.push(`Variável VITE_WORKER_URL = ${state.workerUrl} no GitHub e rodar o Deploy`);
    }
    return;
  }

  // VITE_WORKER_URL
  const listed = gh(['variable', 'list', '--repo', repo, '--json', 'name,value']);
  const vars = succeeded(listed)
    ? ((firstJson(listed.stdout, '[') as { name: string; value: string }[] | null) ?? [])
    : [];
  const current = vars.find((v) => v.name === 'VITE_WORKER_URL')?.value ?? null;
  workerUrlFromGithub(current);
  let changed = false;
  if (state.check) {
    if (current) ok(`VITE_WORKER_URL = ${current}`);
    else {
      warn('Falta a variável VITE_WORKER_URL no GitHub.');
      state.todo.push('Variável VITE_WORKER_URL no GitHub');
    }
  } else if (state.workerUrl && current !== state.workerUrl) {
    if (succeeded(gh(['variable', 'set', 'VITE_WORKER_URL', '--body', state.workerUrl, '--repo', repo]))) {
      ok(`Variável VITE_WORKER_URL = ${state.workerUrl}`);
      state.done.push('VITE_WORKER_URL configurada no GitHub');
      changed = true;
    } else {
      bad(
        'Não consegui gravar a variável VITE_WORKER_URL (o gh precisa de permissão de admin no repositório).',
      );
      state.todo.push(`Variável VITE_WORKER_URL = ${state.workerUrl} no GitHub`);
    }
  } else if (current) ok(`VITE_WORKER_URL já é ${current}`);

  // The site's origin must be allowed by the Worker.
  const pages = gh(['api', `repos/${repo}/pages`, '--jq', '.html_url']);
  const siteUrl = succeeded(pages) ? normalizeWorkerUrl(pages.stdout) : null;
  if (siteUrl) {
    const origin = new URL(siteUrl).origin;
    if (originAllowed(origin, state.allowedOrigins)) ok(`O site (${siteUrl}) está liberado no Worker.`);
    else {
      warn(`O site está em ${origin}, que não está em ALLOWED_ORIGINS (worker/wrangler.toml).`);
      warn('Acrescente essa origem lá e rode o comando de novo, senão o navegador não fala com o Worker.');
      state.todo.push(`Acrescentar ${origin} em ALLOWED_ORIGINS e publicar o Worker de novo`);
    }
  }

  // Automatic Worker deploys from GitHub Actions (optional).
  const secretList = gh(['secret', 'list', '--repo', repo, '--json', 'name']);
  const ghSecrets = succeeded(secretList)
    ? ((firstJson(secretList.stdout, '[') as { name: string }[] | null) ?? []).map((s) => s.name)
    : [];
  const hasCfToken = ghSecrets.includes('CLOUDFLARE_API_TOKEN');
  const hasCfAccount = ghSecrets.includes('CLOUDFLARE_ACCOUNT_ID');
  if (state.check) {
    if (hasCfToken && hasCfAccount) ok('Deploy automático do Worker pelo GitHub ligado.');
    else warn('Deploy automático do Worker pelo GitHub desligado (opcional).');
  } else if (!hasCfToken || !hasCfAccount) {
    say('');
    say('Opcional: publicar o Worker sozinho pelo GitHub sempre que algo em worker/ mudar.');
    if (await ask('Ligar isso agora? (precisa criar um token na Cloudflare)', true)) {
      if (!hasCfToken) {
        const url = 'https://dash.cloudflare.com/profile/api-tokens';
        say(
          `Vou abrir ${url}. Lá: ${bold('Create Token')} → modelo ${bold('Edit Cloudflare Workers')} → ${bold('Use template')}`,
        );
        say(
          `→ em Account Resources escolha a sua conta e em Zone Resources "All zones" → ${bold('Continue to summary')}`,
        );
        say(`→ ${bold('Create Token')} → copie o token.`);
        openUrl(url);
        await askText('Aperte Enter quando tiver copiado o token... ');
        say(
          paint(
            '2',
            '   (o gh pergunta "Paste your secret": cole e aperte Enter; o valor não aparece na tela)',
          ),
        );
        if (succeeded(gh(['secret', 'set', 'CLOUDFLARE_API_TOKEN', '--repo', repo], true))) {
          ok('CLOUDFLARE_API_TOKEN guardado no GitHub.');
          state.done.push('CLOUDFLARE_API_TOKEN no GitHub');
        } else {
          bad('Não consegui guardar o CLOUDFLARE_API_TOKEN.');
          state.todo.push('Secret CLOUDFLARE_API_TOKEN no GitHub');
        }
      }
      if (!hasCfAccount) {
        if (state.accountId) {
          // The account id is an identifier, not a credential: it is shown on the dashboard's home page.
          if (
            succeeded(
              gh(['secret', 'set', 'CLOUDFLARE_ACCOUNT_ID', '--body', state.accountId, '--repo', repo]),
            )
          ) {
            ok('CLOUDFLARE_ACCOUNT_ID guardado no GitHub.');
            state.done.push('CLOUDFLARE_ACCOUNT_ID no GitHub');
          } else {
            bad('Não consegui guardar o CLOUDFLARE_ACCOUNT_ID.');
            state.todo.push('Secret CLOUDFLARE_ACCOUNT_ID no GitHub');
          }
        } else state.todo.push('Secret CLOUDFLARE_ACCOUNT_ID no GitHub (Workers & Pages → Account ID)');
      }
    }
  }

  // A new site build, so the published app starts calling the Worker.
  if (!state.check && (changed || (await ask('Rodar o Deploy do site de novo agora?', false)))) {
    if (changed) say('O site precisa de um build novo para usar o Worker: vou rodar o workflow Deploy.');
    if (succeeded(gh(['workflow', 'run', 'deploy.yml', '--repo', repo, '--ref', 'main']))) {
      ok(
        `Deploy do site iniciado: https://github.com/${repo}/actions/workflows/deploy.yml (leva uns 2 minutos).`,
      );
      state.done.push('Deploy do site iniciado');
    } else {
      bad('Não consegui iniciar o Deploy. Rode à mão: Actions → Deploy → Run workflow.');
      state.todo.push('Rodar o workflow Deploy');
    }
  }
}

async function main(): Promise<void> {
  const check = process.argv.includes('--check');
  const toml = existsSync(join(ROOT, CONFIG))
    ? readFileSync(join(ROOT, CONFIG), 'utf8')
    : stop(`Não achei ${CONFIG}.`);
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: ROOT, encoding: 'utf8' });
  const state: State = {
    check,
    repo: tomlString(toml, 'GITHUB_REPO') ?? (succeeded(remote) ? repoFromRemote(remote.stdout) : null),
    allowedOrigins: tomlString(toml, 'ALLOWED_ORIGINS') ?? '',
    accountId: null,
    workerUrl: null,
    secrets: null,
    workerVerified: false,
    done: [],
    todo: [],
  };

  say(
    bold(
      check
        ? 'ChiquinhaTV · conferindo a Cloudflare (nada é alterado)'
        : 'ChiquinhaTV · configurando a Cloudflare',
    ),
  );
  if (!check)
    say('Cada passo confere o que já existe e pergunta antes de trocar qualquer coisa. Ctrl+C para sair.');

  await stepLogin(state);
  await stepDeploy(state);
  await stepSecrets(state);
  if (check) {
    // The Worker's URL is not known without deploying: use the one the site was built with.
    await stepGithub(state, (url) => {
      state.workerUrl = url ? normalizeWorkerUrl(url) : null;
    });
    await stepVerify(state);
  } else {
    await stepVerify(state);
    await stepGithub(state, () => {});
  }

  say(`\n${bold('Resumo')}`);
  for (const item of state.done) ok(item);
  for (const item of state.todo) warn(item);
  if (!state.todo.length) {
    say(
      check
        ? 'Tudo configurado.'
        : 'Pronto! Em uns minutos o site já usa o Worker: "Criar canal" importa playlists e',
    );
    if (!check) say('o relógio é sincronizado por ele. Detalhes e problemas comuns: docs/SETUP.md.');
  }
}

if (!process.env.VITEST) {
  main().catch((error: unknown) => {
    if (error instanceof Stop) bad(error.message);
    else console.error(error);
    process.exitCode = 1;
  });
}
