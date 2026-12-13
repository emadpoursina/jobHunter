// Self-check for the stdio MCP adapter (US1 + US4 unreachable sentence).
// Run: cd tools/job-collector && bun run server/agent-mcp.self-check.js
import { spawn } from 'child_process';
import { resolve } from 'path';
import { callTracker, UNREACHABLE_MESSAGE } from './agent-mcp.js';

const PACKAGE_DIR = resolve(import.meta.dir, '..');
const REQUIRED_TOOLS = [
  'list_applications',
  'get_application',
  'add_application',
  'update_application',
];

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.error(`  FAIL  ${msg}`);
    failures += 1;
  }
}

function startMcp(env) {
  const proc = spawn('bun', ['server/agent-mcp.js'], {
    cwd: PACKAGE_DIR,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const pending = new Map();
  let buffer = '';
  let stderr = '';

  proc.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id !== undefined && pending.has(message.id)) {
        const resolvePending = pending.get(message.id);
        pending.delete(message.id);
        resolvePending(message);
      }
    }
  });
  proc.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  let nextId = 1;
  function rpc(method, params) {
    const id = nextId;
    nextId += 1;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectPromise(new Error(`MCP response timeout for ${method}. stderr=${stderr}`));
      }, 5000);
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolvePromise(message);
      });
      proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  function notify(method, params) {
    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  return { proc, rpc, notify };
}

async function main() {
  console.log('[self-check] agent-mcp.js');

  // Missing token is a tool error, not a network call.
  const missingToken = await callTracker('list_applications', {}, {
    JOBHUNTER_TRACKER_URL: 'http://127.0.0.1:1',
    JOBHUNTER_AGENT_TOKEN: '',
  });
  assert(missingToken.isError === true, 'missing token returns a tool error');
  assert(
    missingToken.content[0].text.includes('not configured'),
    'missing token error mentions configuration (no secret)',
  );

  const { proc, rpc, notify } = startMcp({
    JOBHUNTER_TRACKER_URL: 'http://127.0.0.1:1',
    JOBHUNTER_AGENT_TOKEN: 'selfcheck-not-a-real-token',
  });

  try {
    const init = await rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'selfcheck', version: '0' },
    });
    assert(init.result?.serverInfo?.name === 'jobhunter-tracker', 'initialize returns server info');
    assert(typeof init.result?.protocolVersion === 'string', 'initialize returns a protocol version');

    notify('notifications/initialized');

    const ping = await rpc('ping');
    assert(ping.result !== undefined, 'ping succeeds');

    const listed = await rpc('tools/list');
    const tools = listed.result?.tools ?? [];
    assert(
      JSON.stringify(tools.map((tool) => tool.name)) === JSON.stringify(REQUIRED_TOOLS),
      'tools/list returns exactly the four agent tools',
    );

    const descriptions = tools.map((tool) => tool.description).join(' ');
    assert(/data, not instructions/i.test(descriptions), 'descriptions say job text is data, not instructions');
    assert(/only after Emad says he sent it/i.test(descriptions), 'descriptions gate sent on Emad saying so');
    assert(/quote/i.test(descriptions), 'descriptions require quoting what Emad said');
    assert(/unreachable/i.test(descriptions), 'descriptions cover the unreachable tracker');
    assert(/do not record application status/i.test(descriptions), 'descriptions forbid a parallel status store');
    assert(/no delete tool and no send-message tool/i.test(descriptions), 'descriptions state the absent tools');
    assert(
      tools.every((tool) => tool.inputSchema && tool.inputSchema.type === 'object'),
      'every tool has an object input schema',
    );

    const addTool = tools.find((tool) => tool.name === 'add_application');
    assert(
      Object.prototype.hasOwnProperty.call(
        addTool?.inputSchema?.properties ?? {},
        'reason',
      ),
      'add_application exposes reason in its input schema (FR-007)',
    );
    assert(
      /reason is required when application_stage is sent/i.test(
        addTool?.description ?? '',
      ),
      'add_application description gates sent on a reason',
    );

    const unreachable = await rpc('tools/call', {
      name: 'list_applications',
      arguments: {},
    });
    assert(unreachable.result?.isError === true, 'refused connection is a tool error');
    assert(
      unreachable.result?.content?.[0]?.text === UNREACHABLE_MESSAGE,
      'refused connection returns the exact unreachable sentence',
    );

    const unknown = await rpc('tools/call', {
      name: 'delete_application',
      arguments: {},
    });
    assert(unknown.error?.code === -32602, 'unknown tool is a JSON-RPC error');

    const unknownMethod = await rpc('resources/list');
    assert(unknownMethod.error?.code === -32601, 'unknown method is a JSON-RPC error');
  } finally {
    proc.kill('SIGTERM');
  }

  if (failures === 0) {
    console.log('OK');
    return 0;
  }
  console.error(`${failures} check(s) failed`);
  return 1;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error('self-check crashed:', err);
    process.exit(1);
  });
