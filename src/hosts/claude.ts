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
export function claudePluginState(home: string): ClaudePluginState {
  const paths = claudePaths(home);
  const installedPlugins = readJsoncObjectState(join(paths.root, 'plugins', 'installed_plugins.json'));
  const settings = installedPlugins === undefined ? undefined : readJsoncObjectState(paths.settings);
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

/** `env.RECALL_DB_PATH` from a Claude settings file: undefined when unset, null when the file is unreadable. */
function settingsDbPath(file: string): unknown {
  const state = readJsoncObjectState(file);
  if (!state) return state;
  const { env } = state;
  return env && typeof env === 'object' && 'RECALL_DB_PATH' in env ? env.RECALL_DB_PATH : undefined;
}

export const claudeHost: NativeHostAdapter = {
  id: 'claude',
  displayName: 'Claude Code',
  mcpConfigTargets: claudeMcpConfigTargets,
  migrationBlocker(home, destination) {
    const { status } = claudePluginState(home);
    if (status === 'unknown') return 'Cannot determine the Claude plugin state. Check the plugin registry and settings.';
    if (status !== 'active') return;
    const { settings } = claudePaths(home);
    if (settingsDbPath(settings) !== destination) {
      return `The active Claude plugin does not use user MCP entries. Set env.RECALL_DB_PATH in ${settings} to ${destination} before migrating.`;
    }
    // Project settings override the user file. Only the current project and its parents are discoverable.
    for (let dir = process.cwd(); ; dir = dirname(dir)) {
      for (const name of ['settings.local.json', 'settings.json']) {
        const file = join(dir, '.claude', name);
        const path = settingsDbPath(file);
        if (path === null) return `Cannot read ${file}. Fix it before migrating.`;
        if (path !== undefined && path !== destination) {
          return `${file} sets env.RECALL_DB_PATH to another database and overrides your user settings. Change it to ${destination} or remove it before migrating.`;
        }
      }
      if (dir === dirname(dir)) return;
    }
  },
};
