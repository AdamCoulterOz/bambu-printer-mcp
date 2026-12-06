import {trackedMkdtemp} from './support/temp.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { amsDryingCommand, embeddedToolResult } from '../dist/index.js';

const entry = pathToFileURL(fileURLToPath(new URL('../dist/index.js', import.meta.url))).href;
const preload = fileURLToPath(new URL('./fixtures/inspection-no-network.mjs', import.meta.url));

// A host that embeds the server with one extension: a read-only status tool with its own hints and
// remote scope, a tool with an output schema that fails, and a tool that leaves its hints out.
const host = `
import { BambuPrinterMCPServer } from ${JSON.stringify(entry)};
const tools = [
  { name: 'host_status', description: 'Status.', inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { 'counterpart/remote': { scope: 'read' } } },
  { name: 'host_schema_fails', description: 'Fails.', inputSchema: { type: 'object', properties: {} },
    outputSchema: { type: 'object', properties: { done: { type: 'boolean' } }, required: ['done'] } },
  { name: 'host_plain_fails', description: 'Fails.', inputSchema: { type: 'object', properties: {} } },
];
const server = new BambuPrinterMCPServer({ extensions: [{
  tools: () => tools,
  async handle(name) {
    if (name === 'host_status') return { ok: true };
    throw new Error('The host could not do that.');
  },
}] });
await server.run();
`;

// A host that keeps one engine tool and one prompt off its endpoint but still uses the tool itself.
const hidingHost = `
import { BambuPrinterMCPServer } from ${JSON.stringify(entry)};
const server = new BambuPrinterMCPServer({
  hiddenTools: ['workspace_create'], hiddenPrompts: ['fdm_design'], hiddenResources: ['bambu://workflow/files', 'guidance://fdm/fit-by-function'], instructions: 'Only the host tools.',
  extensions: [{
    tools: () => [{ name: 'host_uses_hidden', description: 'Uses a hidden tool.', inputSchema: { type: 'object', properties: {} } }],
    async handle() { const made = await server.callTool('workspace_create', {}); return { reached: !/Unknown tool/.test(made.text) }; },
  }],
});
await server.run();
`;

async function connect(t, script_ = host) {
  const dir = await trackedMkdtemp(join(tmpdir(), 'extensions-'));
  const script = join(dir, 'host.mjs');
  await writeFile(script, script_);
  const transport = new StdioClientTransport({ command: process.execPath, args: ['--import', preload, script], cwd: dir, stderr: 'pipe',
    env: { HOME: dir, MCP_TRANSPORT: 'stdio', BAMBU_MODEL: '', BAMBU_PRINTER_MODEL: '', BAMBU_PRINTER_HOST: '127.0.0.1', PRINTER_HOST: '127.0.0.1',
      BAMBU_SERIAL: '', BAMBU_PRINTER_SERIAL: '', BAMBU_TOKEN: '', BAMBU_PRINTER_ACCESS_TOKEN: '', INSPECTION_NETWORK_LOG: join(dir, 'network.log') } });
  transport.stderr.on('data', () => {});
  const client = new Client({ name: 'extensions-test', version: '1' }, { capabilities: {} });
  t.after(async () => { await client.close(); await transport.close(); await rm(dir, { recursive: true, force: true }); });
  await client.connect(transport);
  return client;
}

test('an extension keeps its own hints and remote scope, and its errors fit its output schema', async t => {
  const client = await connect(t);
  const tools = new Map((await client.listTools()).tools.map(tool => [tool.name, tool]));
  assert.ok(tools.has('get_printer_status'), 'the server keeps its own tools');
  const status = tools.get('host_status');
  assert.deepEqual(status.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  assert.equal(status._meta['counterpart/remote'].scope, 'read');
  // A tool that declares nothing gets the package's cautious defaults.
  const plain = tools.get('host_plain_fails');
  assert.equal(plain.annotations.readOnlyHint, false);
  assert.equal(plain._meta['counterpart/remote'].scope, 'raw');
  const ok = await client.callTool({ name: 'host_status', arguments: {} });
  assert.deepEqual(ok.structuredContent, { ok: true });
  // The client validates output against the schema; a failure must still arrive as the handler's message.
  const failed = await client.callTool({ name: 'host_schema_fails', arguments: {} });
  assert.equal(failed.isError, true);
  assert.equal(failed.structuredContent, undefined);
  assert.match(failed.content[0].text, /could not do that/);
  const plainFailed = await client.callTool({ name: 'host_plain_fails', arguments: {} });
  assert.equal(plainFailed.isError, true);
  assert.equal(plainFailed.structuredContent.status, 'error');
});

test('a host can keep engine tools and prompts off its endpoint and still use them itself', async t => {
  const client = await connect(t, hidingHost);
  assert.equal(client.getInstructions(), 'Only the host tools.');
  const tools = new Set((await client.listTools()).tools.map(tool => tool.name));
  assert.ok(!tools.has('workspace_create'));
  assert.ok(tools.has('get_printer_status') && tools.has('host_uses_hidden'));
  const prompts = new Set((await client.listPrompts()).prompts.map(prompt => prompt.name));
  assert.ok(!prompts.has('fdm_design'));
  await assert.rejects(client.getPrompt({ name: 'fdm_design', arguments: {} }));
  const resources = new Set((await client.listResources()).resources.map(resource => resource.uri));
  assert.ok(!resources.has('bambu://workflow/files') && !resources.has('guidance://fdm/fit-by-function'));
  assert.ok(resources.has('bambu://workflow/printing'));
  await assert.rejects(client.readResource({ uri: 'bambu://workflow/files' }));
  const index = await client.callTool({ name: 'get_agent_guide', arguments: {} });
  assert.ok(!index.structuredContent.available_topics.includes('files'));
  assert.doesNotMatch(index.structuredContent.text, /workflow\/files|fit-by-function/);
  assert.match(index.structuredContent.text, /capability-guidance/);
  const hiddenGuide = await client.callTool({ name: 'get_agent_guide', arguments: { topic: 'files' } });
  assert.equal(hiddenGuide.isError, true);
  const refused = await client.callTool({ name: 'workspace_create', arguments: {} }).catch(error => ({ isError: true, content: [{ text: String(error) }] }));
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /Unknown tool/);
  const used = await client.callTool({ name: 'host_uses_hidden', arguments: {} });
  assert.notEqual(used.isError, true, used.content?.[0]?.text);
  assert.deepEqual(used.structuredContent, { reached: true });
});

test('sendAmsDrying builds only drying commands, within the AMS limits', () => {
  assert.deepEqual(amsDryingCommand({ ams_id: 0, action: 'start', temp_c: 55, hours: 8 }),
    { command: 'ams_filament_drying', ams_id: 0, temp: 55, cooling_temp: 45, duration: 8, humidity: 0, mode: 1, rotate_tray: false, filament: '', close_power_conflict: false });
  assert.equal(amsDryingCommand({ ams_id: 128, action: 'start', temp_c: 85, hours: 24 }).temp, 85);
  assert.equal(amsDryingCommand({ ams_id: 1, action: 'stop' }).mode, 0);
  for (const bad of [
    { ams_id: 0, action: 'start', temp_c: 70, hours: 8 },
    { ams_id: 128, action: 'start', temp_c: 90, hours: 8 },
    { ams_id: 0, action: 'start', temp_c: 44, hours: 8 },
    { ams_id: 0, action: 'start', temp_c: 55, hours: 25 },
    { ams_id: 0, action: 'start', temp_c: 55.5, hours: 8 },
    { ams_id: 4, action: 'stop' },
    { ams_id: 136, action: 'stop' },
    { ams_id: 0, action: 'resume' },
  ]) assert.throws(() => amsDryingCommand(bad), undefined, JSON.stringify(bad));
});

test('an embedding host gets the pictures a tool returns', () => {
  const frame = embeddedToolResult({ content: [{ type: 'image', data: 'AAEC', mimeType: 'image/jpeg' }] });
  assert.deepEqual(frame, { isError: false, text: '', structured: undefined, images: [{ data: 'AAEC', mimeType: 'image/jpeg' }] });
  const mixed = embeddedToolResult({ isError: true, structuredContent: { a: 1 },
    content: [{ type: 'text', text: 'note' }, { type: 'image', data: 7, mimeType: 'image/png' }, { type: 'image', data: 'Zg==', mimeType: 'image/png' }] });
  assert.deepEqual(mixed, { isError: true, text: 'note', structured: { a: 1 }, images: [{ data: 'Zg==', mimeType: 'image/png' }] });
});
