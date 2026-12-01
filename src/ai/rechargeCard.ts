import { CardInput, day, awayLine, monthNames, monthNamesOfBn, when, usageAssumption, savedCopyLine } from "./rechargeCardText";
export type { CardInput, CardOption, CardCharges } from "./rechargeCardText";
export { renderSimulationCard } from "./simulationCard";
export type { SimulationInput, SimulationPhase } from "./simulationCard";
export function renderRechargeCard(input: CardInput): string {
    const bn = input.language === "bn";
    const d = (date: string) => day(date, input.language);
    const lines: string[] = [bn ? `<b>📅 ${d(input.until)} পর্যন্ত চালাতে</b>` : `<b>📅 To last until ${d(input.until)}</b>`];
    if (input.away) lines.push(awayLine(input.away, input.language));

    const runsOut = input.balanceRunsOutOn;
    lines.push(runsOut
        ? (bn ? `এখনকার ব্যালেন্সে চলবে ~${d(runsOut)} পর্যন্ত।` : `Your balance lasts until about ${d(runsOut)}.`)
        : (bn ? "এখনকার ব্যালেন্সেই চলবে, রিচার্জ লাগবে না।" : "Your balance is enough; no recharge needed."));

    if (input.runsOutWhileAway && runsOut) {
        lines.push(bn
            ? `⚠️ ${d(runsOut)} আপনি বাইরে থাকবেন, তাই যাওয়ার আগেই রিচার্জ করে যান।`
            : `⚠️ You will be away on ${d(runsOut)}, so recharge before you leave.`);
    }

    if (input.options.length > 0) {
        lines.push("", bn ? "<b>রিচার্জ:</b>" : "<b>Recharge:</b>");
        for (const option of input.options) {
            const charge = option.includes.months.length > 0
                ? (bn ? `, ${monthNamesOfBn(option.includes.months)} ফিক্সড চার্জ সহ` : `, with ${monthNames(option.includes.months, "en")}'s fixed charge`)
                : "";
            lines.push(bn
                ? `• ${when(option, input.today, "bn")}: <b>~${option.suggestedBDT} টাকা</b> (নিরাপদ ~${option.safeBDT})${charge}`
                : `• ${when(option, input.today, "en")}: <b>~${option.suggestedBDT} BDT</b> (safe ~${option.safeBDT})${charge}`);
            if (option.includes.months.length > 1) {
                lines.push(bn ? "   ⚠️ এর চেয়ে কম দিলে বিদ্যুৎ যোগ না-ও হতে পারে" : "   ⚠️ Pay less and it may add no power");
            }
        }

        // One line for every charge left for later, instead of one per option.
        const later = input.options.find((o) => o.later)?.later;
        if (later) {
            const perMonth = Math.round(later.totalBDT / later.months.length);
            const same = input.options.length > 1;
            lines.push(bn
                ? `বাকি মাসের ফিক্সড চার্জ (মাসে ~${perMonth}) পরের রিচার্জ থেকে কাটবে${same ? "; মোট খরচ একই" : ""}।`
                : `Later months' fixed charge (~${perMonth} a month) comes out of your next recharge${same ? "; the total is the same" : ""}.`);
        }
    } else {
        if (input.safeOnlyBDT) {
            lines.push(bn ? `ব্যবহার বাড়লে ~${input.safeOnlyBDT} টাকা লাগতে পারে।` : `If you use more, you may need ~${input.safeOnlyBDT} BDT.`);
        }
        if (input.pendingNext) {
            lines.push(bn
                ? `পরের রিচার্জ থেকে আগে ফিক্সড চার্জ ~${input.pendingNext.totalBDT} টাকা কাটবে।`
                : `Your next recharge first pays ~${input.pendingNext.totalBDT} BDT of fixed charges.`);
        }
    }

    const safe = input.options.length > 0
        ? (bn ? ` "নিরাপদ" মানে ব্যবহার ${input.safeMarginPercent}% বাড়লেও চলবে।` : ` "Safe" allows ${input.safeMarginPercent}% more use.`)
        : "";
    const earlier = input.earlierDeparturePossible ? (bn ? " আগে গেলে একটু কম লাগবে।" : " Leaving earlier costs a little less.") : "";
    lines.push("", bn
        ? `<blockquote expandable>অনুমান: ${usageAssumption(input.kwhPerDay, input.usageWindowDays, input.away, "bn", input.sampleDays, input.usageIncreasePercent)}।${safe}${earlier}</blockquote>`
        : `<blockquote expandable>Estimate: ${usageAssumption(input.kwhPerDay, input.usageWindowDays, input.away, "en", input.sampleDays, input.usageIncreasePercent)}.${safe}${earlier}</blockquote>`);

    if (input.balanceTimeFacts) lines.push(input.balanceTimeFacts);
    const saved = savedCopyLine(input.savedCopyAsOf, input.language);
    if (saved) lines.push(saved);

    return lines.join("\n");
}
