import { createHmac, timingSafeEqual } from "crypto";

export interface MiniAppUser {
    id: number;
    firstName?: string;
    languageCode?: string;
}

/**
 * Checks Telegram WebApp initData as Telegram documents it: the hash is an
 * HMAC of the sorted fields, keyed by HMAC("WebAppData", bot token). Returns
 * the signed user, or null when the data is forged, incomplete or stale.
 */
export function validateInitData(raw: string, botToken: string, maxAgeSeconds = 3600, now = Date.now()): MiniAppUser | null {
    if (!raw || !botToken) return null;
    const params = new URLSearchParams(raw);
    const hash = params.get("hash");
    if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null;
    params.delete("hash");

    const dataCheckString = [...params.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, value]) => `${key}=${value}`)
        .join("\n");
    const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
    const expected = createHmac("sha256", secret).update(dataCheckString).digest();
    if (!timingSafeEqual(expected, Buffer.from(hash, "hex"))) return null;

    const authDate = Number(params.get("auth_date"));
    const age = now / 1000 - authDate;
    if (!Number.isFinite(authDate) || age > maxAgeSeconds || age < -60) return null;

    let user: unknown;
    try { user = JSON.parse(params.get("user") ?? ""); }
    catch { return null; }
    if (!user || typeof user !== "object") return null;
    const { id, first_name, language_code } = user as Record<string, unknown>;
    if (!Number.isSafeInteger(id) || (id as number) <= 0) return null;
    return {
        id: id as number,
        firstName: typeof first_name === "string" ? first_name : undefined,
        languageCode: typeof language_code === "string" ? language_code : undefined,
    };
}
