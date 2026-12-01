import type { NumberKind } from "../utils/onboardingText";
import type { ReplyLanguage } from "../ai/language";

export interface GuidedStep {
    step: string;
    replyRecipientIds?: number[];
    replyTargetId?: number;
    replyDraftId?: string;
    replyMessageId?: number;
    number?: string;
    numberStep?: string;
    kind?: NumberKind;
    verified?: boolean;
    times?: string[];
    subscribed?: boolean;
    threshold?: number;
    days?: number;
    enabled?: boolean;
    language?: ReplyLanguage;
    setup?: boolean;
    consented?: boolean;
    returnConsent?: "notice" | "consent";
    pendingText?: string;
    pendingCallback?: string;
}

/** Expiring drafts never write through to a saved account. */
class ExpiringSteps extends Map<number, GuidedStep> {
    private touched = new Map<number, number>();
    set(id: number, value: GuidedStep): this {
        this.touched.set(id, Date.now());
        return super.set(id, value);
    }
    get(id: number): GuidedStep | undefined {
        const at = this.touched.get(id);
        if (at !== undefined && Date.now() - at > 10 * 60 * 1000) this.delete(id);
        return super.get(id);
    }
    delete(id: number): boolean {
        this.touched.delete(id);
        return super.delete(id);
    }
    clear(): void { this.touched.clear(); super.clear(); }
}
export const userSessions = new ExpiringSteps();
