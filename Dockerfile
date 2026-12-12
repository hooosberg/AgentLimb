# AgentLimb stdio MCP server container (zero runtime npm dependencies)
# Used for MCP protocol introspection (e.g., Glama registry checks) and containerized stdio runs.
FROM node:22-slim

WORKDIR /app

COPY --chown=node:node package.json ./
COPY --chown=node:node bin ./bin
COPY --chown=node:node host ./host
COPY --chown=node:node kernel ./kernel

USER node

ENTRYPOINT ["node", "host/mcp-server.mjs"]
