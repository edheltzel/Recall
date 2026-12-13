import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { parseJsonc } from '../../lib/jsonc-mcp.js';
import {
  empryoConfig,
  enrollment,
  inheritedStop,
  inspectEmpryo,
  sharedSkill,
  skillNames,
} from '../../lib/empryo-mcp.js';

function readRegistration(home: string) {
  let raw: string;
  try {
    raw = readFileSync(empryoConfig(home), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    raw = '{}';
  }
  const config = parseJsonc(raw);
  return {config, scan: inspectEmpryo(config)};
}

export function empryoMigrationBlock(home: string): string | undefined {
  try {
    if (readRegistration(home).scan.status !== 'absent') {
      return 'Database migration is not supported while Empryo has a global recall-memory registration. Keep the current database in place.';
    }
  } catch {
    return 'Cannot verify Empryo registration. Check ~/.empryo/config.json before migrating.';
  }
}

export function probeEmpryo(home: string, root: string, db: string) {
  const enrolled = existsSync(enrollment(root));
  const checks: { label: string; status: 'WARN' | 'INFO' | 'PASS'; message: string }[] = [];
  try {
    const {config, scan} = readRegistration(home);
    if (!enrolled && scan.status === 'absent') return checks;
    const mismatch = !scan.remote && (scan.db ?? join(root, 'recall.db')) !== db;
    const missing =
      scan.status === 'managed' &&
      scan.paths &&
      (!existsSync(scan.paths.bun) || !existsSync(scan.paths.server));
    const issue = missing ? 'missing executable' : mismatch ? 'database mismatch' : '';
    checks.push({
      label: 'Empryo MCP',
      status: issue || ['disabled', 'absent'].includes(scan.status) ? 'WARN' : 'INFO',
      message: [scan.status, issue, 'global config only; check /mcp'].filter(Boolean).join('; '),
    });
    const stop =
      !(config as Record<string, unknown>).disableAllHooks && inheritedStop(home) && Bun.which('recall');
    checks.push({
      label: 'Empryo capture',
      status: stop ? 'INFO' : 'WARN',
      message: stop
        ? 'Claude Stop configured; confirm /hooks'
        : 'Check disabled hooks, Claude Stop and recall on PATH',
    });
    if (db !== join(root, 'recall.db') || (scan.db && scan.db !== join(root, 'recall.db'))) {
      checks.push({
        label: 'Empryo hook database',
        status: 'INFO',
        message: 'Verify EMPRYO_HOOK_ENV forwards the same database path to hooks',
      });
    }
    const names = skillNames(root);
    const visible = names.filter(
      (id) => sharedSkill(home, id) || existsSync(join(home, '.empryo/skills', id, 'SKILL.md')),
    );
    checks.push({
      label: 'Empryo skills',
      status: names.length && visible.length === names.length ? 'PASS' : 'WARN',
      message: visible.length + '/' + names.length + ' global skills visible on disk',
    });
  } catch {
    checks.push({
      label: 'Empryo',
      status: 'WARN',
      message: 'Check host config, duplicate registrations and file permissions',
    });
  }
  return checks;
}
