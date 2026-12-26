import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';

const REPO = join(import.meta.dir, '..', '..');

const FAKE_PI = `#!/bin/bash
echo "pi $*" >> "$FAKE_PI_LOG"
settings="$PI_CODING_AGENT_DIR/settings.json"
case "$1" in
  install)
    [[ -z "$FAKE_PI_FAIL_INSTALL" ]] || exit 1
    bun -e '
      const fs = require("fs"), path = require("path");
      const file = process.argv[1], target = process.argv[2];
      const doc = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) : {};
      doc.packages = doc.packages ?? [];
      const rel = path.relative(path.dirname(file), target);
      if (!doc.packages.some((p) => (typeof p === "string" ? p : p.source) === rel)) doc.packages.push(rel);
      fs.writeFileSync(file, JSON.stringify(doc, null, 2));
    ' "$settings" "$2"
    ;;
  remove)
    bun -e '
      const fs = require("fs"), path = require("path");
      const file = process.argv[1], target = process.argv[2];
      const doc = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      const rel = path.relative(path.dirname(file), target);
      doc.packages = doc.packages.filter((p) => { const src = typeof p === "string" ? p : p.source; return src !== target && src !== rel; });
      fs.writeFileSync(file, JSON.stringify(doc, null, 2));
    ' "$settings" "$2"
    ;;
  list)
    bun -e '
      const fs = require("fs"), path = require("path");
      const file = process.argv[1];
      const doc = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      for (const entry of doc.packages ?? []) { const p = typeof entry === "string" ? entry : entry.source; console.log(!p.includes(":") ? path.resolve(path.dirname(file), p) : p); }
    ' "$settings"
    ;;
esac
`;

describe('recall_install_pi_package keeps one Recall package registered', () => {
  let root: string;
  let piDir: string;
  let bin: string;
  let log: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recall-pi-registry-'));
    piDir = join(root, 'home', '.pi', 'agent');
    bin = join(root, 'bin');
    log = join(root, 'pi.log');
    mkdirSync(piDir, { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'pi'), FAKE_PI);
    chmodSync(join(bin, 'pi'), 0o755);
    writeFileSync(log, '');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function recallPackage(dir: string, name = 'recall-memory') {
    mkdirSync(join(dir, 'lib'), { recursive: true });
    writeFileSync(join(dir, 'lib', 'install-lib.sh'), '#!/bin/bash\n');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', pi: { skills: ['./skills'] } }));
    return dir;
  }

  function lookalikePackage(dir: string) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'recall-memory', version: '9.9.9' }));
    return dir;
  }

  function install(current: string) {
    return spawnSync('bash', ['-c', `source "${REPO}/lib/install-lib.sh" >/dev/null 2>&1 && recall_install_pi_package`], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        HOME: join(root, 'home'),
        PI_CONFIG_DIR: piDir,
        PI_CODING_AGENT_DIR: piDir,
        RECALL_REPO_DIR: current,
        FAKE_PI_LOG: log,
      },
      encoding: 'utf-8',
    });
  }

  test('removes every other Recall package, including dangling store paths, and leaves other packages alone', () => {
    const store = join(root, 'home', '.gap', 'store', 'recall');
    const oldStore = recallPackage(join(store, 'aaaa111'));
    const devCheckout = recallPackage(join(root, 'dev', 'Recall'));
    const current = recallPackage(join(store, 'bbbb222'));
    const danglingStore = join(store, 'cccc333');
    const other = recallPackage(join(root, 'dev', 'other-ext'), 'other-extension');
    writeFileSync(join(piDir, 'settings.json'), JSON.stringify({
      packages: [
        'npm:pi-mcp-adapter',
        '../../.gap/store/recall/aaaa111',
        '../../.gap/store/recall/cccc333',
        '../../../dev/Recall',
        '../../../dev/other-ext',
        { source: '../../.gap/store/recall/aaaa111' },
        '../../.gap/store/recall/bbbb222',
      ],
      theme: 'x',
    }, null, 2));

    const result = install(current);

    expect(result.status).toBe(0);
    const settings = JSON.parse(readFileSync(join(piDir, 'settings.json'), 'utf-8'));
    expect(settings.packages).toEqual([
      'npm:pi-mcp-adapter',
      '../../../dev/other-ext',
      '../../.gap/store/recall/bbbb222',
    ]);
    expect(settings.theme).toBe('x');
    const calls = readFileSync(log, 'utf-8');
    expect(calls).not.toContain(`pi remove ${current}`);
    expect(calls).not.toContain(other);
    expect(calls).toContain(`pi install ${current}`);
    for (const removed of [oldStore, devCheckout, danglingStore]) expect(calls).toContain(`pi remove ${removed} --no-approve`);
    expect(calls).not.toMatch(/pi remove \.\./);
  });

  test('carries a resource filter from the superseded entry to the new one', () => {
    const store = join(root, 'home', '.gap', 'store', 'recall');
    recallPackage(join(store, 'aaaa111'));
    const current = recallPackage(join(store, 'bbbb222'));
    writeFileSync(join(piDir, 'settings.json'), JSON.stringify({
      packages: [{ source: '../../.gap/store/recall/aaaa111', extensions: [], skills: ['skills/do-recall-recall'] }],
    }, null, 2));

    expect(install(current).status).toBe(0);

    const settings = JSON.parse(readFileSync(join(piDir, 'settings.json'), 'utf-8'));
    expect(settings.packages).toEqual([
      { source: '../../.gap/store/recall/bbbb222', extensions: [], skills: ['skills/do-recall-recall'] },
    ]);
  });

  test('merges filters from every superseded entry and lets the current entry keep its own', () => {
    const store = join(root, 'home', '.gap', 'store', 'recall');
    recallPackage(join(store, 'aaaa111'));
    recallPackage(join(store, 'cccc333'));
    const current = recallPackage(join(store, 'bbbb222'));
    writeFileSync(join(piDir, 'settings.json'), JSON.stringify({
      packages: [
        { source: '../../.gap/store/recall/aaaa111', skills: [] },
        { source: '../../.gap/store/recall/cccc333', extensions: [], skills: ['x'] },
        { source: '../../.gap/store/recall/bbbb222', extensions: ['hosts/pi/RecallExtract.ts'] },
      ],
    }, null, 2));

    expect(install(current).status).toBe(0);

    const settings = JSON.parse(readFileSync(join(piDir, 'settings.json'), 'utf-8'));
    expect(settings.packages).toEqual([
      { skills: [], extensions: ['hosts/pi/RecallExtract.ts'], source: '../../.gap/store/recall/bbbb222' },
    ]);
  });

  test('recognises file:// sources and a UTF-8 BOM in settings.json', () => {
    const store = join(root, 'home', '.gap', 'store', 'recall');
    const dev = recallPackage(join(root, 'dev', 'Recall'));
    const current = recallPackage(join(store, 'bbbb222'));
    writeFileSync(join(piDir, 'settings.json'), '\uFEFF' + JSON.stringify({ packages: ['file://' + dev] }));

    expect(install(current).status).toBe(0);

    expect(readFileSync(log, 'utf-8')).toContain(`pi remove ${dev} --no-approve`);
  });

  test('keeps an unrelated package that only shares the name', () => {
    const lookalike = lookalikePackage(join(root, 'dev', 'lookalike'));
    const current = recallPackage(join(root, 'home', '.gap', 'store', 'recall', 'bbbb222'));
    writeFileSync(join(piDir, 'settings.json'), JSON.stringify({ packages: ['../../../dev/lookalike'] }));

    expect(install(current).status).toBe(0);

    expect(readFileSync(log, 'utf-8')).not.toContain(`pi remove ${lookalike}`);
    expect(JSON.parse(readFileSync(join(piDir, 'settings.json'), 'utf-8')).packages).toContain('../../../dev/lookalike');
  });

  test('removes nothing when the new package fails to install', () => {
    const store = join(root, 'home', '.gap', 'store', 'recall');
    recallPackage(join(store, 'aaaa111'));
    const current = recallPackage(join(store, 'bbbb222'));
    writeFileSync(join(piDir, 'settings.json'), JSON.stringify({ packages: ['../../.gap/store/recall/aaaa111'] }));

    const result = spawnSync('bash', ['-c', `source "${REPO}/lib/install-lib.sh" >/dev/null 2>&1 && recall_install_pi_package`], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        HOME: join(root, 'home'),
        PI_CONFIG_DIR: piDir,
        PI_CODING_AGENT_DIR: piDir,
        RECALL_REPO_DIR: current,
        FAKE_PI_LOG: log,
        FAKE_PI_FAIL_INSTALL: '1',
      },
      encoding: 'utf-8',
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(log, 'utf-8')).not.toContain('pi remove');
    expect(JSON.parse(readFileSync(join(piDir, 'settings.json'), 'utf-8')).packages).toEqual(['../../.gap/store/recall/aaaa111']);
  });

  test('is a plain install when no other Recall package is registered', () => {
    const current = recallPackage(join(root, 'home', '.gap', 'store', 'recall', 'bbbb222'));
    writeFileSync(join(piDir, 'settings.json'), JSON.stringify({ packages: ['npm:pi-mcp-adapter'] }));

    expect(install(current).status).toBe(0);

    const calls = readFileSync(log, 'utf-8');
    expect(calls).not.toContain('pi remove');
    const settings = JSON.parse(readFileSync(join(piDir, 'settings.json'), 'utf-8'));
    expect(settings.packages).toHaveLength(2);
  });
});
