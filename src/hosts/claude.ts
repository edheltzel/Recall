import { existsSync } from 'fs';
import { execFileSync } from 'child_process';
import { dirname, join } from 'path';
import type { McpConfigTarget, NativeHostAdapter } from './types.js';
import {
  classifyClaudePluginState,
  readJsoncObjectState,
  type ClaudePluginState as SharedClaudePluginState,
} from '../../lib/jsonc-mcp.js';

export interface ClaudePaths {
  root: string;
  memory: string;
  projects: string;
  sessions: string;
  hooks: string;
  skills: string;
  guide: string;
  settings: string;
  legacySettings: string;
}

export function claudePaths(home: string): ClaudePaths {
  const root = join(home, '.claude');
  return {
    root,
    memory: join(root, 'MEMORY'),
    projects: join(root, 'projects'),
    sessions: join(root, 'sessions'),
    hooks: join(root, 'hooks'),
    skills: join(root, 'skills'),
    guide: join(root, 'Recall_GUIDE.md'),
    settings: join(root, 'settings.json'),
    legacySettings: join(home, '.claude.json'),
  };
}

/**
 * Marketplace-qualified id Claude Code keys the native plugin under. Claude namespaces
 * plugin components, so the bundle's MCP server registers as `plugin:recall:recall-memory`
 * and never collides with a lifecycle-installed user-scope `recall-memory`. The two simply
 * coexist, which is why install/update reconcile them instead of relying on an override.
 *
 * `lib/install-lib.sh` carries the same id for the bash lifecycle; keep them in step.
 */
export const CLAUDE_PLUGIN_ID = 'recall@recall-marketplace';

export type ClaudePluginState = SharedClaudePluginState;

/** Read Claude's own plugin state files; never shells out to the CLI. */
export function claudePluginState(home: string, root = claudePaths(home).root): ClaudePluginState {
  const installedPlugins = readJsoncObjectState(join(root, 'plugins', 'installed_plugins.json'));
  const settings = installedPlugins === undefined ? undefined : readJsoncObjectState(join(root, 'settings.json'));
  return classifyClaudePluginState(installedPlugins, settings, CLAUDE_PLUGIN_ID);
}

export function claudeMcpConfigTargets(home: string): McpConfigTarget[] {
  const paths = claudePaths(home);
  const envPath = ['mcpServers', 'recall-memory', 'env'];
  return [
    { host: 'claude', path: paths.legacySettings, envPath },
    { host: 'claude', path: paths.settings, envPath },
  ];
}

/** Locate Claude Code without embedding that native-host rule in generic diagnostics. */
export function findClaudeCli(home: string, pathEnv: string | undefined = process.env.PATH): string | null {
  const candidates = [
    '/usr/local/bin/claude',
    '/usr/bin/claude',
    join(home, '.npm-global', 'bin', 'claude'),
    join(home, '.local', 'bin', 'claude'),
    join(home, '.bun', 'bin', 'claude'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  try {
    const resolved = execFileSync('which', ['claude'], {
      encoding: 'utf-8',
      timeout: 3000,
      env: { ...process.env, PATH: pathEnv },
    }).trim();
    return resolved || null;
  } catch {
    return null;
  }
}

export interface ClaudeCliReadiness {
  path: string | null;
  warnings: string[];
}

export function inspectClaudeCli(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): ClaudeCliReadiness {
  const warnings: string[] = [];
  if (env.CLAUDECODE) warnings.push('CLAUDECODE env var set (will block extraction)');
  const path = findClaudeCli(home, env.PATH);
  if (!path) warnings.push('Claude CLI not found in PATH (Claude lifecycle extraction will not work)');
  return { path, warnings };
}

type DbSetting = { file: string; readable: boolean; path: unknown; enablesPlugin: boolean };

/** The database and plugin choices one Claude settings file makes. */
function readDbSetting(file: string): DbSetting {
  const state = readJsoncObjectState(file);
  const field = (name: string, key: string) => {
    const group = state?.[name];
    return group && typeof group === 'object' ? (group as Record<string, unknown>)[key] : undefined;
  };
  return {
    file,
    readable: state !== null,
    path: field('env', 'RECALL_DB_PATH'),
    enablesPlugin: field('enabledPlugins', CLAUDE_PLUGIN_ID) === true,
  };
}

/** Settings of the current project and its parents, the only projects discoverable from here. */
function projectDbSettings(): DbSetting[] {
  const found: DbSetting[] = [];
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    for (const name of ['settings.local.json', 'settings.json']) found.push(readDbSetting(join(dir, '.claude', name)));
    if (dir === dirname(dir)) return found;
  }
}

export const claudeHost: NativeHostAdapter = {
  id: 'claude',
  displayName: 'Claude Code',
  mcpConfigTargets: claudeMcpConfigTargets,
  migrationBlocker(home, destination) {
    const custom = process.env.CLAUDE_CONFIG_DIR;
    for (const root of new Set([claudePaths(home).root, ...(custom ? [custom] : [])])) {
      const { status } = claudePluginState(home, root);
      if (status === 'absent') continue;
      if (status === 'unknown') return `Cannot determine the Claude plugin state. Check the plugin registry and settings in ${root}.`;
      const projects = projectDbSettings();
      const unreadable = projects.find(({ readable }) => !readable);
      if (unreadable) return `Cannot read ${unreadable.file}. Fix it before migrating.`;
      // A project can turn on a plugin the user settings turn off.
      if (status === 'disabled' && !projects.some(({ enablesPlugin }) => enablesPlugin)) continue;

      const user = readDbSetting(join(root, 'settings.json'));
      if (user.path !== destination) {
        return `The active Claude plugin does not use user MCP entries. Set env.RECALL_DB_PATH in ${user.file} to ${destination} before migrating.`;
      }
      const override = projects.find(({ path }) => path !== undefined && path !== destination);
      if (override) {
        return `${override.file} sets env.RECALL_DB_PATH to another database and overrides your user settings. Change it to ${destination} or remove it before migrating.`;
      }
    }
  },
};
