import { randomBytes } from "crypto";
interface Button { text: string; callback_data: string }
interface Pages { owner: number; text: string[]; rows: Button[][]; expires: number }
const saved = new Map<string, Pages>();
export function saveCardPages(owner: number, text: string[], rows: Button[][]) {
    for (const [key, value] of saved) if (value.expires < Date.now()) saved.delete(key);
    while (saved.size >= 500) saved.delete(saved.keys().next().value!);
    const key = randomBytes(8).toString("hex");
    saved.set(key, { owner, text, rows, expires: Date.now() + 3600000 });
    return cardPage(owner, `card_page:${key}:0`)!;
}
export function cardPage(owner: number, callback: string) {
    const [prefix, key, value] = callback.split(":");
    const item = saved.get(key);
    if (prefix !== "card_page" || !item || owner !== item.owner || item.expires < Date.now() || !/^\d+$/.test(value)) return null;
    const page = Math.min(item.text.length - 1, Number(value));
    const nav: Button[] = [];
    if (page > 0) nav.push({ text: "‹ Previous", callback_data: `card_page:${key}:${page - 1}` });
    if (page + 1 < item.text.length) nav.push({ text: "Next ›", callback_data: `card_page:${key}:${page + 1}` });
    return { text: item.text[page], rows: [...(nav.length ? [nav] : []), ...item.rows] };
}
