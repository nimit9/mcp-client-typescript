import ollama from 'ollama';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import readline from 'readline/promises';
import dotenv from 'dotenv';
dotenv.config();
class MCPClient {
    mcp;
    transport = null;
    tools = [];
    constructor() {
        this.mcp = new Client({ name: 'mcp-client-cli', version: '1.0.0' });
    }
    formatToolsForOllama() {
        return this.tools.map((tool) => ({
            type: 'function',
            function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.inputSchema,
            },
        }));
    }
    // Parse command line arguments to separate env vars from script path
    parseArguments(argv) {
        const envVars = {};
        let serverScriptPath = null;
        for (let i = 2; i < argv.length; i++) {
            const arg = argv[i];
            // Check if argument contains = (environment variable)
            if (arg.includes('=')) {
                const [key, value] = arg.split('=', 2);
                envVars[key] = value;
                console.log(`Setting environment variable: ${key}=${value}`);
            }
            else {
                // This should be the server script path
                serverScriptPath = arg;
            }
        }
        return { envVars, serverScriptPath };
    }
    async connectToServer(serverScriptPath, envVars) {
        try {
            const isJs = serverScriptPath?.endsWith('.js');
            const isPy = serverScriptPath?.endsWith('.py');
            if ((!isJs && !isPy) || !serverScriptPath) {
                throw new Error('Server script must be a .js or .py file');
            }
            const command = isPy
                ? process.platform === 'win32'
                    ? 'python'
                    : 'python3'
                : process.execPath;
            const serverEnv = {
                ...envVars,
            };
            this.transport = new StdioClientTransport({
                command,
                args: [serverScriptPath],
                env: serverEnv,
            });
            await this.mcp.connect(this.transport);
            const toolsResult = await this.mcp.listTools();
            this.tools = toolsResult.tools;
            console.log('Connected to server with tools:', this.tools.map(({ name }) => name));
        }
        catch (e) {
            console.log('Failed to connect to MCP server: ', e);
            throw e;
        }
    }
    async processQuery(query) {
        const tools = this.formatToolsForOllama();
        const messages = [{ role: 'user', content: query }];
        try {
            console.log('Sending query to Ollama:', query);
            const response = await ollama.chat({
                model: 'qwen3',
                messages,
                tools,
            });
            // Check if Ollama wants to call tools
            if (response.message.tool_calls &&
                response.message.tool_calls.length > 0) {
                console.log('Ollama requested tool calls');
                const toolResults = [];
                // Execute each tool call
                for (const toolCall of response.message.tool_calls) {
                    const toolName = toolCall.function.name;
                    const toolArgs = toolCall.function.arguments;
                    try {
                        const result = await this.mcp.callTool({
                            name: toolName,
                            arguments: toolArgs,
                        });
                        console.log(`Tool ${toolName} executed with result:`, result);
                        toolResults.push({
                            tool_call_id: `call_${Date.now()}`,
                            role: 'tool',
                            name: toolName,
                            content: JSON.stringify(result.content),
                        });
                    }
                    catch (error) {
                        toolResults.push({
                            tool_call_id: `call_${Date.now()}`,
                            role: 'tool',
                            name: toolName,
                            content: `Error: ${error instanceof Error ? error.message : 'Unknown error'}`,
                        });
                    }
                }
                // Send tool results back to Ollama for final response
                const followUpMessages = [
                    ...messages,
                    {
                        role: 'assistant',
                        content: response.message.content || '',
                        tool_calls: response.message.tool_calls,
                    },
                    ...toolResults,
                ];
                const finalResponse = await ollama.chat({
                    model: 'qwen3',
                    messages: followUpMessages,
                    tools,
                });
                return finalResponse.message.content;
            }
            return response.message.content;
        }
        catch (e) {
            console.error('Error processing query:', e);
            return 'An error occurred while processing your query.';
        }
    }
    async chatLoop() {
        const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout,
        });
        try {
            console.log('\nMCP Client Started!');
            console.log("Type your queries or 'quit' to exit.");
            while (true) {
                const message = await rl.question('\nQuery: ');
                if (message.toLowerCase() === 'quit') {
                    break;
                }
                const response = await this.processQuery(message);
                console.log('\n' + response);
            }
        }
        finally {
            rl.close();
        }
    }
    async cleanup() {
        await this.mcp.close();
    }
}
async function main() {
    if (process.argv.length < 3) {
        console.log('Usage: node index.ts <path_to_server_script>');
        return;
    }
    const mcpClient = new MCPClient();
    try {
        const { envVars, serverScriptPath } = mcpClient.parseArguments(process.argv);
        await mcpClient.connectToServer(serverScriptPath, envVars);
        await mcpClient.chatLoop();
    }
    finally {
        await mcpClient.cleanup();
        process.exit(0);
    }
}
main();
