import type { StdioMcpAdapter } from "../types.js";

export const sequencethinkingAdapter: StdioMcpAdapter = {
    transport: "stdio",
    type: "sequentialthinking",
    // Tools that run without approval. Every other tool, including any the server adds later, asks.
    readTools: ["sequentialthinking"],
    healthCheck: {
        name: "sequentialthinking",
        params: {
            thought: "Health check",
            nextThoughtNeeded: false,
            thoughtNumber: 1,
            totalThoughts: 1
        }
    },
    writeTools: [],
    credentialFields: [],
    buildCommand(_credentials) {
        return {
            cmd: "npx",
            connectsTo: [],
            args: ["-y", "@modelcontextprotocol/server-sequential-thinking@2025.12.18"],
            env: {},
        };
    },
};
