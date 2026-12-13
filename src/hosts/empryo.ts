import { existsSync, statSync } from 'fs';
import { isAbsolute, join } from 'path';
import { expandDbPathTilde } from '../../hooks/lib/db-path.js';
import {
  readRegistration,
  enrollment,
  inheritedStop,
  sharedSkill,
  skillNames,
} from '../../lib/empryo-mcp.js';

function sameDatabase(a: string, b: string) {
  if (a === b) return true;
  const first = statSync(a, {bigint:true, throwIfNoEntry:false});
  const second = statSync(b, {bigint:true, throwIfNoEntry:false});
  return !!first && first.dev === second?.dev && first.ino === second.ino;
}

export function probeEmpryo(home: string, root: string, db: string) {
  const enrolled = existsSync(enrollment(root));
  const checks: { label: string; status: 'WARN' | 'INFO' | 'PASS'; message: string }[] = [];
  try {
    const {config, scan} = readRegistration(home);
    if (!enrolled && scan.status === 'absent') return checks;
    const configured = typeof scan.db === 'string' ? expandDbPathTilde(scan.db, home) : join(root, 'recall.db');
    const cliPath = isAbsolute(db) ? db : process.cwd() + '/' + db;
    const mismatch = !scan.remote && scan.status !== 'disabled' && !sameDatabase(configured, cliPath);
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
    if (db !== join(root, 'recall.db') || configured !== join(root, 'recall.db')) {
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
