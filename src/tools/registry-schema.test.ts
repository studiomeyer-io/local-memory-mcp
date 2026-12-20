import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { toMcpToolList } from './registry.js';

describe('published MCP input schemas', () => {
  it('exposes every input field after Zod conversion', () => {
    const tools = toMcpToolList();
    expect(tools).toHaveLength(25);
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe('object');
      if (tool.name !== 'memory_health') {
        expect(Object.keys(tool.inputSchema.properties ?? {}).length).toBeGreaterThan(0);
      }
    }
    const learn = tools.find((tool) => tool.name === 'memory_learn')!.inputSchema;
    expect(learn.required).toEqual(expect.arrayContaining(['category', 'content']));
    expect(learn.required).not.toContain('project');
    expect(learn.properties).toMatchObject({
      content: { type: 'string', minLength: 1, maxLength: 10000 },
      tags: { type: 'array', items: { type: 'string' } },
    });
  });
});

describe('local transfer instructions', () => {
  it('points MCP clients and the desktop bundle to the same local restore tool', () => {
    const bundle: { tools: { name: string; description: string }[] } = JSON.parse(
      readFileSync(new URL('../../mcpb-build/manifest.json', import.meta.url), 'utf8'),
    );
    for (const tools of [toMcpToolList(), bundle.tools]) {
      const transfer = tools.find(t => t.name === 'memory_export');
      expect(transfer?.description).toContain('memory_import');
      expect(transfer?.description).toContain('local-memory-mcp');
      expect(tools.find(t => t.name === 'memory_import')?.description).toContain('memory_export');
    }
  });
});
