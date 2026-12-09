// Slip2Go Verify Slip API, image-link endpoint (dashboard of shop "mumate", read 2026-11-09; CIEL plan revision 0.3).
//
//   POST {apiUrl}/api/verify-slip/qr-image-link/info   Authorization: Bearer <secret key>
//   { payload: { imageUrl, checkCondition: { checkDuplicate, checkReceiver: [...], checkAmount: { type, amount } } } }
//
// Slip2Go answers a JSON body with a six-digit `code` on HTTP 200 and on errors alike, so the code decides, not the status.

import type { Fetch } from "./manychat.ts";

export type Verdict =
  | { kind: "pass"; code: string; slip: SlipFacts }
  | { kind: "reject"; code: string; reason: RejectReason; slip?: SlipFacts }
  | { kind: "retry"; code: string; detail: string }
  | { kind: "admin"; code: string; detail: string; alert: boolean };

export type RejectReason = "receiver" | "amount" | "not_found" | "fraud" | "duplicate" | "not_a_slip";

export interface SlipFacts {
  transRef: string | null;
  amount: number | null;
  dateTime: string | null;
  senderName: string | null;
}

// Plan revision 0.3: only 200200 ("Slip is valid": every condition we sent held) is a pass. 200000 means the slip
// was found without our conditions being checked, so it must never pay.
const REJECT: Record<string, RejectReason> = {
  "200401": "receiver",
  "200402": "amount",
  "200404": "not_found",
  "200500": "fraud",
  "200501": "duplicate",
};
const RETRY = new Set(["200502", "429000", "500500", "500503"]);

export function classify(code: string, data: unknown): Verdict {
  const slip = facts(data);
  if (code === "200200") return { kind: "pass", code, slip };
  const reason = REJECT[code];
  if (reason) return { kind: "reject", code, reason, slip };
  if (/^400\d{3}$/.test(code)) return { kind: "reject", code, reason: "not_a_slip" };
  if (RETRY.has(code)) return { kind: "retry", code, detail: `Slip2Go ${code}` };
  // 401xxx is our side (token, credit, package, key, IP): a customer cannot fix it, the team must, now.
  if (/^401\d{3}$/.test(code)) return { kind: "admin", code, detail: `Slip2Go ${code}`, alert: true };
  return { kind: "admin", code, detail: `Slip2Go unknown code ${code}`, alert: false };
}

function facts(data: unknown): SlipFacts {
  const d = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  const amount = typeof d.amount === "number" ? d.amount : typeof d.amount === "string" ? Number(d.amount) : NaN;
  return {
    transRef: typeof d.transRef === "string" && d.transRef ? d.transRef : null,
    amount: Number.isFinite(amount) ? amount : null,
    dateTime: typeof d.dateTime === "string" ? d.dateTime : null,
    senderName: senderName(d.sender),
  };
}

// The sender object's exact shape is not documented on the pages read; take the first name-like string found.
function senderName(sender: unknown): string | null {
  if (typeof sender !== "object" || sender === null) return null;
  const s = sender as Record<string, unknown>;
  const account = (typeof s.account === "object" && s.account !== null ? s.account : {}) as Record<string, unknown>;
  const name = account.name ?? s.name ?? s.displayName;
  if (typeof name === "string") return name.slice(0, 200);
  if (typeof name === "object" && name !== null) {
    const n = name as Record<string, unknown>;
    const v = n.th ?? n.en;
    if (typeof v === "string") return v.slice(0, 200);
  }
  return null;
}

export interface Slip2GoConfig {
  apiUrl: string;
  secretKey: string;
  receiverAccountType: string;
  receiverAccountNumber: string;
  price: number;
}

export interface Slip2Go {
  verifyImageLink(imageUrl: string): Promise<Verdict>;
}

export function createSlip2Go(cfg: Slip2GoConfig, opts: { fetch?: Fetch; timeoutMs?: number } = {}): Slip2Go {
  const doFetch = opts.fetch ?? fetch;
  return {
    async verifyImageLink(imageUrl) {
      const body = {
        payload: {
          imageUrl,
          checkCondition: {
            checkDuplicate: true,
            // Bank and account number only: real slips print the short name "บจก. มูเทค เดสตินี่" (plan revision 0.4).
            checkReceiver: [{ accountType: cfg.receiverAccountType, accountNumber: cfg.receiverAccountNumber }],
            checkAmount: { type: "eq", amount: String(cfg.price) },
          },
        },
      };
      let res: Response;
      try {
        res = await doFetch(`${cfg.apiUrl}/api/verify-slip/qr-image-link/info`, {
          method: "POST",
          headers: { Authorization: `Bearer ${cfg.secretKey}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 20000),
        });
      } catch (error) {
        return { kind: "retry", code: "network", detail: error instanceof Error ? error.message : String(error) };
      }
      const text = await res.text().catch(() => "");
      let parsed: { code?: unknown; data?: unknown } = {};
      try {
        parsed = JSON.parse(text);
      } catch {
        // not JSON: a proxy page or an outage
        return res.status >= 500
          ? { kind: "retry", code: `http_${res.status}`, detail: text.slice(0, 200) }
          : { kind: "admin", code: `http_${res.status}`, detail: text.slice(0, 200), alert: true };
      }
      const code = typeof parsed.code === "string" ? parsed.code : String(parsed.code ?? "");
      if (!/^\d{6}$/.test(code)) {
        return res.status >= 500
          ? { kind: "retry", code: `http_${res.status}`, detail: "no code" }
          : { kind: "admin", code: `http_${res.status}`, detail: "no code in answer", alert: false };
      }
      return classify(code, parsed.data);
    },
  };
}

// What each 401xxx means (slip2go.com/guide/response, read 2026-12-10). All of them are our account, not the slip:
// every following slip fails the same way until someone fixes the account (2026-11-21 to 12-09: package expired,
// 4 buyers sent to the admin and nobody knew why).
const ACCOUNT_PROBLEMS: Record<string, string> = {
  "401001": "secret key ของ Slip2Go ไม่ตรง",
  "401002": "Slip2Go หาร้านไม่เจอ",
  "401003": "Slip2Go หาบัญชีไม่เจอ",
  "401004": "แพ็กเกจ Slip2Go หมดอายุ",
  "401005": "โทเคน Slip2Go ไม่พอ",
  "401006": "เครดิต Slip2Go ไม่พอ",
  "401007": "IP ของเซิร์ฟเวอร์ไม่อยู่ใน whitelist ของ Slip2Go",
};

export function accountProblemText(code: string): string {
  return ACCOUNT_PROBLEMS[code] ?? `Slip2Go ปฏิเสธบัญชีเรา (${code})`;
}

// Account endpoint (slip2go.com/guide/rest-api/account-info, read 2026-12-10):
//   GET {apiUrl}/api/account/info   Authorization: Bearer <secret key>   → code "200001" and data.packageExpiredDate,
//   data.estimatedQuotaSlip, data.autoRenewalPackage among others.
export type AccountInfo =
  | { ok: true; expiresAt: Date | null; slipsLeft: number | null; autoRenew: boolean | null }
  | { ok: false; code: string };

export interface Slip2GoAccount {
  info(): Promise<AccountInfo>;
}

export function createSlip2GoAccount(cfg: Pick<Slip2GoConfig, "apiUrl" | "secretKey">, opts: { fetch?: Fetch; timeoutMs?: number } = {}): Slip2GoAccount {
  const doFetch = opts.fetch ?? fetch;
  return {
    async info() {
      let res: Response;
      try {
        res = await doFetch(`${cfg.apiUrl}/api/account/info`, {
          headers: { Authorization: `Bearer ${cfg.secretKey}`, Accept: "application/json" },
          signal: AbortSignal.timeout(opts.timeoutMs ?? 15000),
        });
      } catch {
        return { ok: false, code: "network" };
      }
      const j = (await res.json().catch(() => null)) as { code?: unknown; data?: Record<string, unknown> } | null;
      const code = typeof j?.code === "string" ? j.code : String(j?.code ?? `http_${res.status}`);
      if (code !== "200001") return { ok: false, code };
      const d = j?.data ?? {};
      const at = typeof d.packageExpiredDate === "string" ? new Date(d.packageExpiredDate) : null;
      const left = typeof d.estimatedQuotaSlip === "number" ? d.estimatedQuotaSlip : null;
      return {
        ok: true,
        expiresAt: at && !Number.isNaN(at.getTime()) ? at : null,
        slipsLeft: left,
        autoRenew: typeof d.autoRenewalPackage === "boolean" ? d.autoRenewalPackage : null,
      };
    },
  };
}
