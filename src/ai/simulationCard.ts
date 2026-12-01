import type { ReplyLanguage } from "./language";
import { CardAway, CardCharges, MONTHS, MONTHS_BN_OF, parts, day, dayOfBn, range, awayLine, usageAssumption, savedCopyLine } from "./rechargeCardText";
export interface SimulationPhase {
    from: string;
    to: string;
    kwh: number;
    costBDT: number;
    balanceAfter: number;
}

export interface SimulationInput {
    language: ReplyLanguage;
    today: string;
    amountBDT: number;
    rechargeOn: string;
    away: CardAway | null;
    balanceBDT: number;
    balanceTimeFacts?: string;
    /** Phases before the recharge, then those after it. */
    before: SimulationPhase[];
    after: SimulationPhase[];
    balanceBeforeRecharge: number;
    charges: CardCharges;
    vatBDT: number;
    powerBDT: number;
    runsOutOn: string | null;
    runsOutWithout: string | null;
    runsOutBeforeRecharge: string | null;
    /** The user named only the month of the recharge. */
    dayUnspecified: boolean;
    /** Show the slab-by-slab calculation; only when the user asked for it. */
    showBreakdown: boolean;
    /** The month's slabs, from the readings, for the rates line. */
    slabs: { thresholds: number[]; rates: number[] } | null;
    kwhPerDay: number;
    usageWindowDays: number | null;
    sampleDays?: number | null;
    usageIncreasePercent?: number;
    savedCopyAsOf: string | null;
}

/** Phases shown before the rest are summed into one line, so a large amount stays readable. */
const MAX_PHASES_SHOWN = 6;

/** "75 ইউনিট পর্যন্ত 5.26 (মাসে 50-এর কম হলে 4.63), তারপর 8.50". */
function ratesLine(slabs: SimulationInput["slabs"], language: ReplyLanguage): string | null {
    if (!slabs || slabs.rates.length === 0) return null;
    const bn = language === "bn";
    let { thresholds, rates } = slabs;
    let lifeline = "";

    // Under 50 units the whole month is cheaper, and past 50 it is all billed
    // at the next rate, so the lifeline is a note on that rate, not a step.
    if (thresholds[0] === 50 && rates.length > 1) {
        lifeline = bn ? ` (মাসে 50-এর কম হলে ${rates[0].toFixed(2)})` : ` (${rates[0].toFixed(2)} if the month stays under 50)`;
        thresholds = thresholds.slice(1);
        rates = rates.slice(1);
    }

    const steps = rates.map((r, i) => {
        const rate = r.toFixed(2) + (i === 0 ? lifeline : "");
        if (i === rates.length - 1) return i === 0 ? rate : bn ? `তারপর ${rate}` : `then ${rate}`;
        return bn ? `${thresholds[i]} ইউনিট পর্যন্ত ${rate}` : `${rate} up to ${thresholds[i]} units`;
    });

    return bn
        ? `রেট (প্রতি kWh): ${steps.join(", ")}। প্রতি মাসের 1 তারিখে আবার শুরু।`
        : `Rates per kWh: ${steps.join(", ")}. They start again on the 1st.`;
}

function phaseLines(phases: SimulationPhase[], language: ReplyLanguage): string[] {
    const bn = language === "bn";
    const line = (from: string, to: string, kwh: number, cost: number, left: number) => {
        const rate = kwh > 0 ? ` (${(cost / kwh).toFixed(2)}/kWh)` : "";
        const rest = left > 0 ? (bn ? `বাকি ~${Math.round(left)}` : `~${Math.round(left)} left`) : (bn ? "শেষ" : "used up");
        return bn
            ? `• ${range(from, to, "bn")}: ~${Math.round(cost)} টাকা${rate} → ${rest}`
            : `• ${range(from, to, "en")}: ~${Math.round(cost)} BDT${rate} → ${rest}`;
    };

    const lines = phases.slice(0, MAX_PHASES_SHOWN).map((p) => line(p.from, p.to, p.kwh, p.costBDT, p.balanceAfter));
    const rest = phases.slice(MAX_PHASES_SHOWN);
    if (rest.length > 0) {
        const last = rest[rest.length - 1];
        lines.push(line(
            rest[0].from, last.to,
            rest.reduce((s, p) => s + p.kwh, 0), rest.reduce((s, p) => s + p.costBDT, 0), last.balanceAfter
        ));
    }
    return lines;
}

/**
 * What a recharge of a given amount on a given day does: when the power runs
 * out, and what the recharge buys after its fixed charge and VAT. The
 * slab-by-slab calculation is added only when asked for.
 */
export function renderSimulationCard(input: SimulationInput): string {
    const bn = input.language === "bn";
    const d = (date: string) => day(date, input.language);
    const recharging = input.amountBDT > 0;
    const when = input.rechargeOn === input.today ? (bn ? "আজ" : "today") : d(input.rechargeOn);

    const lines: string[] = [
        !recharging
            ? (bn ? "<b>💡 রিচার্জ না করলে</b>" : "<b>💡 Without a recharge</b>")
            : bn
                ? `<b>💡 ${when} ${input.amountBDT} টাকা দিলে</b>`
                : `<b>💡 Recharging ${input.amountBDT} BDT ${input.rechargeOn === input.today ? "today" : `on ${when}`}</b>`,
    ];
    if (input.away) lines.push(awayLine(input.away, input.language));

    const without = recharging && input.runsOutWithout
        ? (bn ? ` (না দিলে ~${d(input.runsOutWithout)})` : ` (without it, ~${d(input.runsOutWithout)})`)
        : "";
    lines.push(input.runsOutOn
        ? (bn ? `চলবে <b>~${d(input.runsOutOn)}</b> পর্যন্ত${without}` : `Lasts until <b>~${d(input.runsOutOn)}</b>${without}`)
        : (bn ? "চলবে 1 বছরের বেশি" : "Lasts more than a year"));
    if (input.runsOutOn) {
        const days = Math.max(0, Math.round((Date.parse(input.runsOutOn) - Date.parse(input.today)) / 86_400_000));
        lines.push(bn ? `আজ থেকে আনুমানিক ${days} দিন।` : `About ${days} days from today.`);
    }

    if (recharging) {
        const charge = input.charges.months.length > 0
            ? (bn ? `ফিক্সড চার্জ ${input.charges.totalBDT} ও ` : `the ${input.charges.totalBDT} fixed charge and `)
            : "";
        lines.push(bn
            ? `${input.amountBDT} থেকে ${charge}VAT ${input.vatBDT} কেটে বিদ্যুৎ ~${input.powerBDT} টাকার।`
            : `${input.amountBDT} less ${charge}${input.vatBDT} VAT buys ~${input.powerBDT} of power.`);
    }

    // Things to act on, one line each.
    const notes: string[] = [];
    if (input.runsOutBeforeRecharge) {
        notes.push(bn
            ? `⚠️ ${d(input.runsOutBeforeRecharge)} ব্যালেন্স শেষ হবে, তাই তার আগেই দিন।`
            : `⚠️ Your balance runs out on ${d(input.runsOutBeforeRecharge)}, so recharge before then.`);
    }
    if (input.dayUnspecified && recharging) {
        const month = input.rechargeOn.slice(0, 7);
        const deadline = input.runsOutWithout && input.runsOutWithout.slice(0, 7) === month ? input.runsOutWithout : null;
        const index = Number(month.slice(5, 7)) - 1;
        notes.push(bn
            ? `• ${MONTHS_BN_OF[index]} যেকোনো দিন দিলেই হবে${deadline ? `, ${parts(deadline).day} তারিখের আগে` : ""}।`
            : `• Any day in ${MONTHS.en[index]} works${deadline ? `, before ${d(deadline)}` : ""}.`);
    }
    const away = input.away;
    if (away && input.runsOutOn && input.runsOutOn >= away.from && input.runsOutOn <= away.until) {
        const what = away.kwhPerDay > 0 ? (bn ? "ফ্রিজ" : "the fridge") : (bn ? "বিদ্যুৎ" : "the power");
        notes.push(away.openEnded
            ? bn
                ? `• ${dayOfBn(input.runsOutOn)} পরেও বাইরে থাকলে তখন ${what} বন্ধ হবে।`
                : `• If you are still away after ${d(input.runsOutOn)}, ${what} goes off then.`
            : bn
                ? `⚠️ বাইরে থাকতেই শেষ হবে; ${what} চালু রাখতে ${dayOfBn(input.runsOutOn)} আগে আরেকবার রিচার্জ লাগবে।`
                : `⚠️ It runs out while you are away; to keep ${what} on, recharge again before ${d(input.runsOutOn)}.`);
    } else if (away && input.runsOutOn && input.runsOutOn < away.from) {
        notes.push(bn ? `⚠️ যাওয়ার (${d(away.from)}) আগেই শেষ হবে।` : `⚠️ It runs out before you leave on ${d(away.from)}.`);
    }
    if (notes.length > 0) lines.push("", ...notes);

    if (input.showBreakdown) {
        const after = Math.round(Math.max(0, input.balanceBeforeRecharge) + input.powerBDT);
        lines.push(
            "",
            "<blockquote expandable>",
            bn ? `<b>হিসাব</b> (এখন ব্যালেন্স ${Math.floor(input.balanceBDT)}):` : `<b>Breakdown</b> (balance now ${Math.floor(input.balanceBDT)}):`,
            ...phaseLines(input.before, input.language)
        );
        if (recharging) {
            lines.push(bn ? `• ${when} রিচার্জ: +${input.powerBDT} → ~${after}` : `• Recharge ${when}: +${input.powerBDT} → ~${after}`);
        }
        lines.push(...phaseLines(input.after, input.language));
        const rates = ratesLine(input.slabs, input.language);
        if (rates) lines.push(`<i>${rates}</i>`);
        lines.push("</blockquote>");
    }

    lines.push("", bn
        ? `<blockquote expandable>অনুমান: ${usageAssumption(input.kwhPerDay, input.usageWindowDays, input.away, "bn", input.sampleDays, input.usageIncreasePercent)}।</blockquote>`
        : `<blockquote expandable>Estimate: ${usageAssumption(input.kwhPerDay, input.usageWindowDays, input.away, "en", input.sampleDays, input.usageIncreasePercent)}.</blockquote>`);

    if (input.balanceTimeFacts) lines.push(input.balanceTimeFacts);
    const saved = savedCopyLine(input.savedCopyAsOf, input.language);
    if (saved) lines.push(saved);

    return lines.join("\n");
}
