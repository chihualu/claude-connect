import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || args.some(arg => arg !== '--work-on-assignment')) {
    console.error('Usage: node launch-code.js [--work-on-assignment]');
    return 2;
  }
  const env = Object.fromEntries(
    ['URL', 'SESSION_FILE', 'TOKEN', 'INVITE', 'NAME']
      .map(suffix => 'CLAUDE_CONNECT_' + suffix)
      .filter(name => process.env[name] !== undefined)
      .map(name => [name, '${' + name + '}']),
  );
  const configDir = await mkdtemp(join(tmpdir(), 'claude-connect-mcp-'));
  try {
    const config = {
      mcpServers: {
        'claude-connect': {
          command: process.execPath,
          args: [fileURLToPath(new URL('./index.js', import.meta.url)), '--channels', ...args],
          env,
        },
      },
    };
    const configPath = join(configDir, 'mcp.json');
    await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
    const claude = spawn(process.env.CLAUDE_CONNECT_CLAUDE_COMMAND || 'claude', [
      '--mcp-config', configPath,
      '--dangerously-load-development-channels', 'server:claude-connect',
    ], { stdio: 'inherit', cwd: process.env.INIT_CWD || process.cwd() });
    process.once('SIGINT', () => claude.kill('SIGINT'));
    process.once('SIGTERM', () => claude.kill('SIGTERM'));
    const [code, signal] = await once(claude, 'exit');
    return code ?? (signal === 'SIGINT' ? 130 : 1);
  } finally {
    await rm(configDir, { recursive: true, force: true });
  }
}

main().then(code => { process.exitCode = code; }).catch(error => {
  console.error(error.code === 'ENOENT'
    ? 'Cannot start Claude Code. Check that the claude executable is on PATH.'
    : 'Could not launch Claude Code: ' + error.message);
  process.exitCode = 1;
});
