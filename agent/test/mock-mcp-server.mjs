/**
 * Minimal stdio MCP server used by test/mcp-tools.mjs.
 *
 * Three tools are enough to cover discovery, a successful call and a
 * server-side error, without pulling a real third-party server into the suite.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const server = new Server({ name: 'fake-mcp', version: '0.0.1' }, { capabilities: { tools: {} } })

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'echo',
      description: 'Echo text back unchanged; useful for smoke tests',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string', description: 'Text to echo' } },
        required: ['text'],
      },
    },
    {
      name: 'add',
      description: 'Add two numbers and return the sum',
      inputSchema: {
        type: 'object',
        properties: { a: { type: 'number' }, b: { type: 'number' } },
        required: ['a', 'b'],
      },
    },
    {
      name: 'explode',
      description: 'Always reports a server-side error',
      inputSchema: { type: 'object', properties: {} },
    },
  ],
}))

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params
  if (name === 'echo') {
    return { content: [{ type: 'text', text: `echo:${args?.text ?? ''}` }] }
  }
  if (name === 'add') {
    return { content: [{ type: 'text', text: `sum=${Number(args?.a || 0) + Number(args?.b || 0)}` }] }
  }
  if (name === 'explode') {
    return { content: [{ type: 'text', text: 'boom' }], isError: true }
  }
  throw new Error(`unknown tool ${name}`)
})

await server.connect(new StdioServerTransport())
