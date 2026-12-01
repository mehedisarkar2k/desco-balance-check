import axios from "axios";
import https from "https";
import { AsyncLocalStorage } from "async_hooks";

const BASE = "https://prepaid.desco.org.bd/api";
const agent = new https.Agent({ keepAlive: true, maxSockets: 2 });
const counter = new AsyncLocalStorage<{ count: number }>();
export async function countDescoCalls<T>(work: () => Promise<T>): Promise<{ result: T; calls: number }> {
    const scope = { count: 0 };
    const result = await counter.run(scope, work);
    return { result, calls: scope.count };
}

/** Deliberately excludes response bodies, credentials and axios request config. */
export class PortalError extends Error {
    constructor(public status: number, public errorCode?: string, public path?: string) {
        super(`DESCO portal request failed (${status})`);
    }
}

const cookies = new Map<string, string>();
let authenticated = false;
let generation = 0;
let login: Promise<void> | undefined;

async function send<T>(method: string, path: string, data?: unknown): Promise<T> {
    const scope = counter.getStore();
    if (scope) scope.count++;
    const headers: Record<string, string> = { Accept: "application/json" };
    headers.Cookie = [...cookies].map(([key, value]) => `${key}=${value}`).join("; ");
    if (method !== "GET" && cookies.has("XSRF-TOKEN")) headers["X-XSRF-TOKEN"] = cookies.get("XSRF-TOKEN")!;
    const response = await axios.request<T>({
        method, url: `${BASE}${path}`, data, headers, httpsAgent: agent,
        timeout: 30_000, signal: AbortSignal.timeout(30_000),
        maxRedirects: 0, validateStatus: () => true,
    });
    const setCookies = response.headers["set-cookie"] ?? [];
    for (const cookie of setCookies) {
        const pair = cookie.split(";", 1)[0];
        const split = pair.indexOf("=");
        if (split > 0) {
            const key = pair.slice(0, split), value = pair.slice(split + 1);
            if (!value || /max-age=0(?:;|$)/i.test(cookie)) cookies.delete(key);
            else cookies.set(key, value);
        }
    }
    if (response.status < 200 || response.status >= 300) {
        const body: unknown = response.data;
        const errorCode = body && typeof body === "object" && "errorCode" in body && typeof body.errorCode === "string"
            ? body.errorCode : undefined;
        throw new PortalError(response.status, errorCode, path);
    }
    return response.data;
}

async function ensureLogin(): Promise<void> {
    if (authenticated) return;
    if (!login) {
        login = (async () => {
            const username = process.env.DESCO_USERNAME, password = process.env.DESCO_PASSWORD;
            if (!username || !password) throw new PortalError(0, "MISSING_CREDENTIALS");
            await send("GET", "/auth/csrf");
            const result = await send<{ authenticated?: boolean }>("POST", "/auth/login", { username, password });
            if (!result.authenticated) throw new PortalError(401);
            authenticated = true;
            generation++;
        })().finally(() => { login = undefined; });
    }
    await login;
}

export async function portalRequest<T>(method: string, path: string, data?: unknown): Promise<T> {
    await ensureLogin();
    const usedGeneration = generation;
    try {
        return await send<T>(method, path, data);
    } catch (error) {
        if (!(error instanceof PortalError) || error.status !== 401) throw error;
        // Concurrent 401s from an old session must share the same replacement login.
        if (generation === usedGeneration) authenticated = false;
        await ensureLogin();
        return send<T>(method, path, data);
    }
}
