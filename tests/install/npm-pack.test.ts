// #35 — npm publish packaging.
//
// Two guarantees:
//   1. The `files` whitelist bundles the bash lifecycle scripts (the #162
//      shims delegate to update.sh / uninstall.sh / install.sh) + everything
//      lib/install-lib.sh reads, and excludes dev/local bloat.
//   2. Under a packaged layout (mimicking node_modules/<pkg>/ after `npm pack`
//      + extract), `recall update` / `uninstall` / `install` resolve the
//      BUNDLED scripts via resolveRepoRoot — proving the merged shims work
//      under npx / global install without a git checkout.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join } from 'path';
import { assertMetadataUnchanged, assertSafeTestDb, metadata } from '../../scripts/lib/e2e-isolation.js';

const REPO = process.cwd();

// CI runs `bun test` BEFORE the `bun run build` step, so dist/ may not exist
// yet. The published tarball always contains dist/ (prepublishOnly builds it),
// so build once here — unconditionally, so a stale dist/ can't mask a current
// source change — to make the packaging assertions faithful and deterministic.
// Explicit 180s timeout: a cold `bun run build` on the macOS CI runner exceeds
// bun:test's default 5s hook timeout (timeout, not a build error).
beforeAll(() => {
  execFileSync('bun', ['run', 'build'], { cwd: REPO, stdio: 'ignore' });
}, 180_000);

function packFileList(): string[] {
  const out = execFileSync('npm', ['pack', '--dry-run', '--json'], {
    cwd: REPO,
    encoding: 'utf-8',
  });
  type PackEntry = { files: Array<{ path: string }> };
  const data = JSON.parse(out) as PackEntry[] | Record<string, PackEntry>;
  const entry = Array.isArray(data) ? data[0] : Object.values(data)[0];
  if (!entry) throw new Error('npm pack returned no package metadata');
  return entry.files.map(f => f.path);
}

describe('npm package: files whitelist', () => {
  let files: string[];
  beforeAll(() => {
    files = packFileList();
  }, 60_000);

  const has = (p: string) => files.some(f => f === p || f.startsWith(`${p}/`));
  const hasUnder = (prefix: string) => files.some(f => f.startsWith(prefix));

  test('bundles the 3 lifecycle scripts + shared install library (the #162 fix)', () => {
    expect(has('packaging/install.sh')).toBe(true);
    expect(has('packaging/update.sh')).toBe(true);
    expect(has('packaging/uninstall.sh')).toBe(true);
    expect(has('lib/install-lib.sh')).toBe(true);
  });

  test('bundles the runtime assets install.sh / install-lib.sh read', () => {
    expect(hasUnder('dist/')).toBe(true);
    expect(hasUnder('hooks/lib/')).toBe(true); // hooks need their lib/ subtree
    expect(has('hooks/grok/RecallLifecycle.json')).toBe(true);
    expect(hasUnder('agent-skills/')).toBe(true);
    expect(hasUnder('hosts/opencode/')).toBe(true);
    expect(hasUnder('hosts/pi/')).toBe(true);
    expect(has('hosts/omp/recall.ts')).toBe(true);
    expect(has('docs/hosts/FOR_CLAUDE.md')).toBe(true);
    expect(has('docs/hosts/FOR_OPENCODE.md')).toBe(true);
    expect(has('docs/hosts/FOR_PI.md')).toBe(true);
    expect(hasUnder('templates/cursor/')).toBe(true);
    expect(has('dist/api.js')).toBe(true);
    expect(has('dist/api.d.ts')).toBe(true);
  });

    test('bundles all 12 agent-skills/<name>/SKILL.md', () => {
    const skills = [
      'do-recall-add', 'do-recall-doctor', 'do-recall-dump', 'do-recall-loa', 'do-recall-obsidian', 'do-recall-promote',
      'do-recall-recent', 'do-recall-scout', 'do-recall-search', 'do-recall-stats', 'do-recall-telos', 'do-recall-update',
    ];
    for (const name of skills) {
      expect(has(`agent-skills/${name}/SKILL.md`)).toBe(true);
    }
  });

  test('excludes dev / local bloat', () => {
    for (const bad of [
      'tests/',
      'assets/',
      'docs/benchmarks/',
      'scripts/',
      '.agents/',
      '.claude/',
      'commands/', // #235: the migrated slash-command surface must not ship
    ]) {
      expect(hasUnder(bad)).toBe(false);
    }
  });
});

describe('npm package: shims resolve bundled scripts under a packaged layout', () => {
  let stage: string; // tmpdir holding the .tgz, extracted package/, and a bin/
  let pkgRoot: string; // <stage>/package — mimics node_modules/<pkg>/
  let binDir: string; // isolated PATH containing the packaged CLI + required runtimes
  let binLink: string; // <stage>/bin/recall — mimics a global-install bin symlink

  beforeAll(() => {
    // dist/ is guaranteed by the file-level beforeAll above. Pack + extract to
    // mimic a node_modules/<pkg>/ install.
    stage = mkdtempSync(join(tmpdir(), 'recall-pack-'));
    execFileSync('npm', ['pack', '--pack-destination', stage], {
      cwd: REPO,
      stdio: 'ignore',
    });
    const tgz = readdirSync(stage).find(f => f.endsWith('.tgz'));
    if (!tgz) throw new Error('npm pack produced no .tgz');
    execFileSync('tar', ['-xzf', join(stage, tgz), '-C', stage]);
    pkgRoot = join(stage, 'package'); // npm tarballs root every entry under package/
    // Mimic a package-manager install and keep Bun from auto-installing over
    // the network when the extracted CLI imports its runtime dependencies.
    symlinkSync(join(REPO, 'node_modules'), join(pkgRoot, 'node_modules'), 'dir');

    binDir = join(stage, 'bin');
    mkdirSync(binDir, { recursive: true });
    symlinkSync(process.execPath, join(binDir, 'bun'));
    symlinkSync(process.execPath, join(binDir, 'empryo'));
    symlinkSync(join(pkgRoot,'dist/mcp-server.js'), join(binDir,'recall-mcp'));
    symlinkSync('/usr/bin/true', join(binDir, 'crontab'));
    for (const command of ['node', 'npm']) {
      const executable = Bun.which(command);
      if (!executable) throw new Error(`${command} is required for the install harness`);
      symlinkSync(executable, join(binDir, command));
    }
    binLink = join(binDir, 'recall');
    symlinkSync(join(pkgRoot, 'dist', 'index.js'), binLink);
  }, 60_000);

  afterAll(() => {
    if (stage) rmSync(stage, { recursive: true, force: true });
  });

  // Child env with RECALL_REPO_DIR stripped, so we exercise the dist-relative
  // derivation (not the override) unless a test sets it explicitly.
  function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    const e: NodeJS.ProcessEnv = { ...process.env, ...extra };
    delete e.RECALL_REPO_DIR;
    return e;
  }

  function runBin(binPath: string, args: string[], e: NodeJS.ProcessEnv) {
    const r = spawnSync('bun', [binPath, ...args], { encoding: 'utf-8', env: e });
    return { stdout: r.stdout ?? '', stderr: r.stderr ?? '', status: r.status ?? 1 };
  }

  test('the local tarball cannot be published under the unrelated registry name', async () => {
    const pkg = await Bun.file(join(pkgRoot, 'package.json')).json();
    expect(pkg.private).toBe(true);
  });

  test('bundled package resolves update.sh (npx realpath case)', () => {
    const r = runBin(join(pkgRoot, 'dist', 'index.js'), ['update', '--help'], env());
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Recall Update Script');
  });

  test('bundled package resolves install.sh via `recall install`', () => {
    const r = runBin(join(pkgRoot, 'dist', 'index.js'), ['install', '--help'], env());
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Recall Install Script');
  });

  test('packaged install skips bootstrap and connects Empryo MCP to inherited capture', async () => {
    const home = join(stage, 'install-home');
    const recallHome = join(home, '.agents', 'Recall');
    const dbPath = join(recallHome, 'recall.db');
    const productionDb = join(homedir(), '.agents', 'Recall', 'recall.db');
    assertSafeTestDb(dbPath, productionDb);
    const productionBefore = metadata(productionDb);
    mkdirSync(home, { recursive: true });
    const r = runBin(
      join(pkgRoot, 'dist', 'index.js'),
      ['install', '--yes', '--no-gum'],
      env({
        HOME: home,
        CLAUDE_DIR: join(home, '.claude'),
        RECALL_DIR: recallHome,
        RECALL_HOME: recallHome,
        RECALL_DB_PATH: dbPath,
        RECALL_INSTALL_LOG: join(home, 'install.log'),
        PATH: `${binDir}:/usr/bin:/bin`,
        NO_COLOR: '1',
      }),
    );
    const output = `${r.stdout}\n${r.stderr}`;
    assertMetadataUnchanged(productionDb, productionBefore);
    if (r.status !== 0) throw new Error(`packaged install failed (${r.status})\n${output}`);
    expect(output).toContain('Packaged install');
    expect(output).toContain('Empryo MCP: managed');
    const config = JSON.parse(readFileSync(join(home,'.empryo/config.json'),'utf8'));
    const server = config.mcpServers[0];
    expect(server.env.RECALL_DB_PATH).toBe(dbPath);
    const project = join(home,'fixture');
    const folder = join(project,'.empryo/sessions/fixture');
    mkdirSync(folder,{recursive:true});
    const transcript_path = join(folder,'session.jsonl');
    const turn = {tabId:'main',turnId:'one'};
    const query = 'empryopackproof764';
    writeFileSync(transcript_path, [
      {k:'meta',v:1,id:'fixture',cwd:project},
      {...turn,k:'user',ui:{content:'Remember ' + query}},
      {...turn,k:'assistant',status:'complete',ui:{content:'Done.'}},
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    const isolated = {HOME:home, PATH:binDir + ':/usr/bin:/bin'};
    const settings = JSON.parse(readFileSync(join(home, '.claude/settings.json'), 'utf8'));
    const commands = [settings, config].flatMap(host => host.hooks?.Stop ?? [])
      .flatMap(rule => rule.hooks ?? [rule]).filter(hook => hook.command?.includes('RecallExtract.ts'));
    expect(commands).toHaveLength(1);
    for (let i = 0; i < 2; i++) {
      execFileSync('/bin/sh', ['-c', commands[0].command], {
        env:isolated,cwd:project,input:JSON.stringify({hook_event_name:'Stop',cwd:project,session_id:'fixture',transcript_path}),stdio:'pipe',
      });
    }
    const client = new Client({name:'recall-test',version:'1'});
    try {
      await client.connect(new StdioClientTransport({...server,env:{...isolated,...server.env},cwd:project}));
      const result = await client.callTool({name:'memory_search',arguments:{query,table:'messages'}});
      expect(JSON.stringify(result.content)).toContain('Found 1 result');
    } finally { await client.close(); }
  }, 60_000);

  test('bundled package resolves uninstall.sh (dry-run, no mutation)', () => {
    const home = mkdtempSync(join(tmpdir(), 'recall-home-'));
    try {
      const r = runBin(
        join(pkgRoot, 'dist', 'index.js'),
        ['uninstall', '--dry-run', '--no-confirm', '--skip-opencode', '--skip-pi'],
        env({ HOME: home, CLAUDE_DIR: join(home, '.claude'), RECALL_SKIP_BUN_UNLINK: 'true' }),
      );
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('DRY-RUN');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('global-bin symlink layout resolves bundled scripts (realpath derivation)', () => {
    const r = runBin(binLink, ['update', '--help'], env());
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Recall Update Script');
  });

  test('RECALL_REPO_DIR override is the guaranteed fallback for any layout', () => {
    // Run from the bin symlink but force the override — the documented escape
    // hatch when a runtime preserves symlinks instead of resolving realpath.
    const r = runBin(binLink, ['update', '--help'], env({ RECALL_REPO_DIR: pkgRoot }));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Recall Update Script');
  });
});
