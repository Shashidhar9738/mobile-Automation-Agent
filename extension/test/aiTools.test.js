'use strict';
// C63: MCP tools for AI-first generation with Copilot Chat
const test = require('node:test');
const assert = require('node:assert');
const { aiTools, RULES } = require('../src/mcp/aiTools');

test('AI tools are listed with the rules Copilot must follow', () => {
  const tools = aiTools({ store: { dir: () => '' }, client: () => { throw new Error('No client'); } });
  assert.deepStrictEqual(tools.map((t) => t.name), ['generation_context', 'review_changes', 'review_project', 'case_script']);
  assert.ok(RULES.some((r) => /Never invent/i.test(r)), 'no invented values');
  assert.ok(RULES.some((r) => /PIN/i.test(r) && /never as literals/i.test(r)), 'secrets only via test data');
  assert.ok(RULES.some((r) => /<case id> - <case title>/.test(r)), 'Javadoc links the case to its script');
  assert.throws(() => tools[0].run({ client: 'x', ids: ['TC_01'] }), /No client/);
});
