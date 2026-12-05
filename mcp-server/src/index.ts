import { randomUUID } from "node:crypto";
import express, { Request, Response } from "express";
import cors from "cors";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { config } from "./config.js";
import { sessionStore } from "./session-store.js";
import { initializeDefaultAuth } from "./api-client.js";

import { registerAuthTools } from "./tools/auth.js";
import { registerMovieTools } from "./tools/movies.js";
import { registerShowtimeTools } from "./tools/showtimes.js";
import { registerBookingTools } from "./tools/bookings.js";
import { registerAlertTools } from "./tools/alerts.js";

/** Factory to instantiate an MCP Server instance with all tools registered */
export function createMcpServer(getSessionId?: () => string | undefined): McpServer {
  const server = new McpServer({
    name: config.serverName,
    version: config.serverVersion,
  });

  registerAuthTools(server, getSessionId);
  registerMovieTools(server, getSessionId);
  registerShowtimeTools(server, getSessionId);
  registerBookingTools(server, getSessionId);
  registerAlertTools(server, getSessionId);

  return server;
}

function getHeaderSessionId(req: Request): string | undefined {
  const header = req.headers["mcp-session-id"];
  return Array.isArray(header) ? header[0] : header;
}

function sendJsonRpcError(res: Response, status: number, code: number, message: string): void {
  res.status(status).json({
    jsonrpc: "2.0",
    error: { code, message },
    id: null,
  });
}

// Check if running in local stdio mode (e.g. `node dist/index.js --stdio`)
const isStdio = process.argv.includes("--stdio");

if (isStdio) {
  // Local stdio mode for Claude Desktop running locally
  console.error(`[CINE-AI MCP] Starting in stdio mode (connecting to ${config.baseUrl})...`);
  const server = createMcpServer(() => "stdio");
  const transport = new StdioServerTransport();

  initializeDefaultAuth().catch((err) => {
    console.error(`[CINE-AI MCP] Auth initialization warning:`, err);
  });

  server.connect(transport).catch((err) => {
    console.error(`[CINE-AI MCP] Fatal error in stdio transport:`, err);
    process.exit(1);
  });
} else {
  // Streamable HTTP mode for cloud hosting on Railway
  const app = express();

  app.use(
    cors({
      origin: "*",
      methods: ["GET", "POST", "DELETE", "OPTIONS"],
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "Mcp-Session-Id",
        "Mcp-Protocol-Version",
        "Last-Event-ID",
      ],
      exposedHeaders: ["Mcp-Session-Id"],
    })
  );

  app.use(express.json({ limit: "5mb" }));

  interface ActiveSession {
    transport: StreamableHTTPServerTransport;
    lastActivityAt: number;
  }

  // Map to store active Streamable HTTP sessions by Mcp-Session-Id
  const sessions = new Map<string, ActiveSession>();

  const cleanupSession = (sid?: string) => {
    if (!sid) return;
    sessions.delete(sid);
    sessionStore.clear(sid);
  };

  // Sweep idle sessions that never sent DELETE /mcp
  const sweepIntervalMs = Math.min(Math.max(Math.floor(config.sessionTtlMs / 4), 250), 5 * 60 * 1000);
  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [sid, entry] of sessions.entries()) {
      if (now - entry.lastActivityAt >= config.sessionTtlMs) {
        console.log(`[MCP] Evicting idle session: ${sid}`);
        cleanupSession(sid);
        entry.transport.close().catch((err) => {
          console.error(`[MCP] Error closing idle transport ${sid}:`, err);
        });
      }
    }
  }, sweepIntervalMs);
  sweepTimer.unref();

  // 1. Healthcheck for Railway and monitoring
  app.get("/health", (_req: Request, res: Response) => {
    res.json({
      status: "UP",
      transport: "streamable-http",
      service: config.serverName,
      version: config.serverVersion,
      backendUrl: config.baseUrl,
      activeSessions: sessions.size,
      sessionTtlMs: config.sessionTtlMs,
      defaultAuthenticated: sessionStore.isAuthenticated(),
      timestamp: new Date().toISOString(),
    });
  });

  // 2. Friendly root landing page
  app.get("/", (req: Request, res: Response) => {
    res.send(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>CINE-AI MCP Server</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0b0f19; color: #f1f5f9; padding: 40px; max-width: 800px; margin: auto; line-height: 1.6; }
            h1 { color: #38bdf8; }
            code { background: #1e293b; padding: 3px 8px; border-radius: 4px; color: #a5f3fc; font-size: 0.95em; }
            .card { background: #111827; border: 1px solid #1f2937; border-radius: 8px; padding: 20px; margin-top: 20px; }
            .badge { display: inline-block; background: #065f46; color: #34d399; font-weight: bold; padding: 4px 10px; border-radius: 9999px; font-size: 0.85em; }
          </style>
        </head>
        <body>
          <span class="badge">● SERVICE ACTIVE</span>
          <h1>🎬 CINE-AI Model Context Protocol (MCP) Server</h1>
          <p>This service provides the <strong>Streamable HTTP</strong> Model Context Protocol endpoint for <strong>Claude Desktop</strong>, Claude Web, and MCP-compatible AI clients to discover, hold, and book cinema tickets on CINE-AI.</p>
          
          <div class="card">
            <h3>🔗 How to Connect from Claude</h3>
            <p>In Claude's Remote MCP configuration, enter the HTTPS endpoint:</p>
            <p><code>https://${req.headers.host || "your-domain.up.railway.app"}/mcp</code></p>
          </div>

          <div class="card">
            <h3>⚙️ Current Status</h3>
            <ul>
              <li><strong>Transport:</strong> Streamable HTTP (<code>POST</code> / <code>GET</code> / <code>DELETE /mcp</code>)</li>
              <li><strong>Backend Target:</strong> <code>${config.baseUrl}</code></li>
              <li><strong>Active MCP Sessions:</strong> ${sessions.size}</li>
              <li><strong>Registered Tools:</strong> 19 (Auth, Movies, Theaters, Showtimes, Seat Maps, Recommendations, Holds, Bookings, Alerts)</li>
            </ul>
          </div>
        </body>
      </html>
    `);
  });

  // 3. Streamable HTTP JSON-RPC handler: POST /mcp
  app.post("/mcp", async (req: Request, res: Response) => {
    const sessionId = getHeaderSessionId(req);

    try {
      if (sessionId) {
        const existingSession = sessions.get(sessionId);
        if (!existingSession) {
          console.warn(`[MCP] POST /mcp received for unknown or expired session: ${sessionId}`);
          sendJsonRpcError(
            res,
            404,
            -32001,
            `Session ${sessionId} not found or expired. Please send an initialize request to /mcp.`
          );
          return;
        }
        existingSession.lastActivityAt = Date.now();
        await existingSession.transport.handleRequest(req, res, req.body);
        return;
      }

      if (!isInitializeRequest(req.body)) {
        sendJsonRpcError(res, 400, -32000, "Bad Request: Missing Mcp-Session-Id header.");
        return;
      }

      console.log(
        `[MCP] Initializing new Streamable HTTP session from ${req.ip} (${req.headers["user-agent"] || "unknown"})...`
      );

      let transport: StreamableHTTPServerTransport;

      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: false,
        onsessioninitialized: (sid) => {
          sessions.set(sid, { transport, lastActivityAt: Date.now() });
          console.log(`[MCP] Session initialized: ${sid} (Active sessions: ${sessions.size})`);
        },
        onsessionclosed: (sid) => {
          console.log(`[MCP] Session closed via DELETE: ${sid}`);
          cleanupSession(sid);
        },
      });

      transport.onclose = () => {
        const sid = transport.sessionId;
        if (sid && sessions.has(sid)) {
          console.log(`[MCP] Transport closed for session: ${sid}`);
          cleanupSession(sid);
        }
      };

      const mcpServer = createMcpServer(() => transport.sessionId);
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err: any) {
      console.error(`[MCP] Error handling POST /mcp:`, err);
      if (!res.headersSent) {
        sendJsonRpcError(res, 500, -32603, "Internal server error.");
      }
    }
  });

  // 4. Streamable HTTP SSE notification stream (GET /mcp) & session termination (DELETE /mcp)
  const handleSessionRequest = async (req: Request, res: Response) => {
    const sessionId = getHeaderSessionId(req);

    if (!sessionId) {
      sendJsonRpcError(res, 400, -32000, "Bad Request: Missing Mcp-Session-Id header.");
      return;
    }

    const session = sessions.get(sessionId);
    if (!session) {
      sendJsonRpcError(res, 404, -32001, `Session ${sessionId} not found or expired.`);
      return;
    }

    session.lastActivityAt = Date.now();
    try {
      await session.transport.handleRequest(req, res);
    } catch (err: any) {
      console.error(`[MCP] Error handling ${req.method} /mcp for session ${sessionId}:`, err);
      if (!res.headersSent) {
        sendJsonRpcError(res, 500, -32603, "Internal server error.");
      }
    }
  };

  app.get("/mcp", handleSessionRequest);
  app.delete("/mcp", handleSessionRequest);

  // Start HTTP Server
  const httpServer = app.listen(config.port, config.host, () => {
    console.log(`=======================================================`);
    console.log(`🎬 CINE-AI MCP Server running at http://${config.host}:${config.port}`);
    console.log(`📡 Streamable HTTP endpoint: http://${config.host}:${config.port}/mcp`);
    console.log(`🎯 Connected to CINE-AI Backend: ${config.baseUrl}`);
    console.log(`=======================================================`);

    // Auto-login default credentials if configured
    initializeDefaultAuth().catch((err) => {
      console.warn(`[AUTH] Background auth failed:`, err);
    });
  });

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    clearInterval(sweepTimer);
    console.log(`[MCP] Received ${signal}, shutting down active sessions (${sessions.size})...`);
    for (const [sid, entry] of sessions.entries()) {
      try {
        await entry.transport.close();
      } catch (err) {
        console.error(`[MCP] Error closing transport ${sid}:`, err);
      }
      sessionStore.clear(sid);
    }
    sessions.clear();
    httpServer.close(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}
