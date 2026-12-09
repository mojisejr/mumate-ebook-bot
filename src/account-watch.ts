// Looks at the Slip2Go account before it runs out (owner 2026-12-10: the package expired on 2026-11-16 and the team
// found out three weeks later from a customer). Checked every 6 h from the server's minute tick; a problem posts one
// red card, repeated at most once a day while it lasts. A network failure is logged, never posted.

import type { Notifier } from "./notify.ts";
import { accountCard } from "./notify.ts";
import type { AccountInfo, Slip2GoAccount } from "./slip2go.ts";
import { accountProblemText } from "./slip2go.ts";

export const CHECK_EVERY_MS = 6 * 3600_000;
export const REPEAT_MS = 24 * 3600_000;
export const WARN_DAYS = 3;
export const WARN_SLIPS = 20;

const bkkDate = (d: Date) => d.toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium" });

/** the problem to tell the team about, or null when the account is fine (or could not be read for a passing reason) */
export function accountProblem(info: AccountInfo, now: Date): string | null {
  if (!info.ok) return /^401\d{3}$/.test(info.code) ? accountProblemText(info.code) : null;
  if (info.expiresAt) {
    if (info.expiresAt.getTime() <= now.getTime()) return "แพ็กเกจ Slip2Go หมดอายุ";
    if (info.autoRenew !== true && info.expiresAt.getTime() - now.getTime() <= WARN_DAYS * 86400_000)
      return `แพ็กเกจ Slip2Go จะหมดอายุ ${bkkDate(info.expiresAt)}`;
  }
  if (info.slipsLeft !== null && info.slipsLeft < WARN_SLIPS) return `แพ็กเกจ Slip2Go เหลือตรวจได้อีกประมาณ ${Math.max(0, Math.floor(info.slipsLeft))} สลิป`;
  return null;
}

export function createAccountWatch(d: { account: Slip2GoAccount; notifier: Notifier; now?: () => Date; log?: (e: Record<string, unknown>) => void }) {
  const now = d.now ?? (() => new Date());
  const log = d.log ?? ((e) => console.log(JSON.stringify(e)));
  let lastCheck = -Infinity;
  const posted = new Map<string, number>();
  return {
    /** call often; it reads the account at most every CHECK_EVERY_MS */
    async tick(): Promise<void> {
      const t = now().getTime();
      if (t - lastCheck < CHECK_EVERY_MS) return;
      lastCheck = t;
      const info = await d.account.info();
      if (!info.ok && !/^401\d{3}$/.test(info.code)) log({ msg: "slip2go_account_unread", code: info.code });
      const problem = accountProblem(info, now());
      if (!problem) return;
      log({ msg: "alert", what: "Slip2Go account", problem });
      if (t - (posted.get(problem) ?? -Infinity) < REPEAT_MS) return;
      posted.set(problem, t);
      await d.notifier.post(accountCard(problem));
    },
  };
}
