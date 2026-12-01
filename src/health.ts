import http from "http";
import { handleMiniAppRequest } from "./miniapp/routes";

const PORT = process.env.PORT || 10000;

export function startHealthCheckServer() {
    const server = http.createServer((req, res) => {
        handleRequest(req, res).catch(error => {
            console.error("HTTP request failed:", error);
            if (!res.headersSent) res.writeHead(500);
            res.end("Internal server error");
        });
    });

    server.listen(PORT, () => {
        console.log(`✅ Health check server running on port ${PORT}`);
    });

    return server;
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (await handleMiniAppRequest(req, res)) return;
    if (req.url === "/health" || req.url === "/") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
            JSON.stringify({
                status: "ok",
                timestamp: new Date().toISOString(),
                uptime: process.uptime(),
                service: "desco-balance-check-bot",
            })
        );
    } else {
        res.writeHead(404);
        res.end("Not found");
    }
}
