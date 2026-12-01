import type { IncomingMessage, ServerResponse } from "http";
import { validateInitData } from "./initData";
import { loadFormState, saveForm } from "./form";
import { miniAppPage } from "./page";

function json(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return null;
    }
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size <= 16 * 1024) chunks.push(buffer);
    }
    if (size > 16 * 1024) return null;
    try {
        const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
    } catch (error) {
        console.error("Mini App invalid JSON:", error instanceof Error ? error.message : "Invalid JSON");
        return null;
    }
}

export async function handleMiniAppRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const path = req.url?.split("?")[0];
    if (path !== "/app" && path !== "/app/api/state" && path !== "/app/api/save") return false;
    if (path === "/app" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(miniAppPage);
        return true;
    }
    if (path === "/app" || req.method !== "POST") {
        json(res, 405, { ok: false, error: "invalid" });
        return true;
    }
    try {
        const body = await readBody(req);
        if (!body) {
            json(res, 400, { ok: false, error: "invalid" });
            return true;
        }
        const user = validateInitData(typeof body.initData === "string" ? body.initData : "", process.env.TELEGRAM_BOT_TOKEN ?? "");
        if (!user) {
            json(res, 401, { ok: false, error: "unauthorized" });
            return true;
        }
        if (path === "/app/api/state") {
            json(res, 200, await loadFormState(user.id, user.languageCode));
        } else {
            const result = await saveForm(user, body);
            const statuses = { invalid: 400, consent_required: 403, busy: 409, not_found: 422, unreachable: 503 };
            json(res, result.ok ? 200 : statuses[result.error], result);
        }
    } catch (error) {
        console.error("Mini App request failed:", error);
        json(res, 500, { ok: false, error: "internal" });
    }
    return true;
}
