import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { STRIPE_PUBLISHABLE_KEY } from "./api-client.ts";

/**
 * Stripe 卡确认桥（Playwright + Stripe.js）
 *
 * 为什么需要它：
 *   /payv2/stripe/elements/create_order 只返回 PaymentIntent 的 client_secret，
 *   真正「扣款 / 推进订单到 paid」必须由前端调用 stripe.confirmCardPayment(client_secret, ...)。
 *   这一步只能在浏览器里跑（Stripe.js 不在 Node 端工作），纯 HTTP 无法完成。
 *
 * 实现要点：
 *   - 用 Playwright 起 Chromium，加载 https://js.stripe.com/v3/。
 *   - 为满足 Stripe.js 的同源/HTTPS 校验，用 page.route 伪造一个 https origin 承载页面
 *     （页面本体由 route.fulfill 返回，Stripe.js 仍走真实 js.stripe.com）。
 *   - 直接传 Stripe 官方「测试支付方式令牌」（pm_card_visa / pm_card_chargeDeclined 等），
 *     避免去操作 Elements 的 iframe，稳定且无需输入卡号。
 *
 * Stripe 官方测试 PaymentMethod（test mode 直接可用）：
 *   pm_card_visa             成功
 *   pm_card_mastercard       成功
 *   pm_card_chargeDeclined   通用拒付
 *   pm_card_visa_chargeDeclinedInsufficientFunds  余额不足
 *   pm_card_threeDSecure2Required  需要 3DS（confirmCardPayment 会自动处理弹窗）
 */

export const TEST_PAYMENT_METHODS = {
  visaSuccess: "pm_card_visa",
  mastercardSuccess: "pm_card_mastercard",
  declined: "pm_card_chargeDeclined",
  insufficientFunds: "pm_card_visa_chargeDeclinedInsufficientFunds",
  threeDSecure: "pm_card_threeDSecure2Required",
} as const;

export interface ConfirmResult {
  /** PaymentIntent 最终状态：succeeded / requires_payment_method / requires_action 等 */
  status?: string;
  /** 出错时的可读信息 */
  error?: string;
  /** Stripe 错误码，如 card_declined */
  code?: string;
  /** 拒付细分码，如 insufficient_funds */
  declineCode?: string;
  /** 是否在浏览器侧判定为成功（status === succeeded） */
  ok: boolean;
}

export function canRunChromium(): boolean {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

/** Stripe test secret 只允许由 Secret Store 或本地环境变量注入。 */
export const STRIPE_SECRET_KEY = process.env.NAVOS_STRIPE_SK ?? "";

/** 从 client_secret（pi_xxx_secret_yyy）提取 PaymentIntent id。 */
function paymentIntentIdFromSecret(clientSecret: string): string {
  return clientSecret.split("_secret_")[0];
}

/**
 * 服务端确认 PaymentIntent（Stripe REST API，无需浏览器）。
 * 用 Stripe 官方测试 PaymentMethod 令牌（pm_card_visa / pm_card_chargeDeclined 等）直接 confirm。
 * 与浏览器桥返回同一 ConfirmResult 结构，便于 spec 复用断言。
 */
export async function confirmCardPaymentServerSide(
  clientSecret: string,
  paymentMethodId: string = TEST_PAYMENT_METHODS.visaSuccess,
): Promise<ConfirmResult> {
  if (!STRIPE_SECRET_KEY) {
    throw new Error("NAVOS_STRIPE_SK 未配置；服务端 Stripe 确认已被阻止");
  }
  const piId = paymentIntentIdFromSecret(clientSecret);
  const form = new URLSearchParams();
  form.set("payment_method", paymentMethodId);
  form.set("return_url", "https://example.com/return");
  try {
    const resp = await fetch(`https://api.stripe.com/v1/payment_intents/${piId}/confirm`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${STRIPE_SECRET_KEY}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    });
    const j: any = await resp.json();
    if (j?.error) {
      return {
        status: j.error.payment_intent?.status,
        error: j.error.message,
        code: j.error.code,
        declineCode: j.error.decline_code,
        ok: false,
      };
    }
    return { status: j?.status, ok: j?.status === "succeeded" };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err), ok: false };
  }
}

// 用一个伪 https origin 承载确认页面，满足 Stripe.js 的安全上下文要求。
const BRIDGE_ORIGIN = "https://navos-stripe-bridge.local";
const BRIDGE_HTML = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><title>stripe-confirm-bridge</title>
<script src="https://js.stripe.com/v3/"></script>
</head>
<body><div id="ready">bridge</div></body>
</html>`;

let browser: Browser | undefined;
let page: Page | undefined;

async function ensurePage(): Promise<Page> {
  if (page && !page.isClosed()) return page;
  if (!browser) {
    browser = await chromium.launch({ headless: true });
  }
  const context = await browser.newContext();
  const p = await context.newPage();
  // 伪造 https 页面：拦截 BRIDGE_ORIGIN 的导航，本地返回 HTML（不触达真实服务器）。
  await p.route(`${BRIDGE_ORIGIN}/**`, (route) =>
    route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: BRIDGE_HTML }),
  );
  await p.goto(`${BRIDGE_ORIGIN}/confirm`, { waitUntil: "domcontentloaded" });
  await p.waitForFunction(() => typeof (window as unknown as { Stripe?: unknown }).Stripe === "function", null, {
    timeout: 20_000,
  });
  page = p;
  return p;
}

/**
 * 用指定测试支付方式确认一笔 PaymentIntent。
 * @param clientSecret create_order 返回的 stripe_elements_res.client_secret
 * @param paymentMethodId Stripe 测试 PM，如 pm_card_visa（默认成功卡）
 */
export async function confirmCardPayment(
  clientSecret: string,
  paymentMethodId: string = TEST_PAYMENT_METHODS.visaSuccess,
): Promise<ConfirmResult> {
  if (!STRIPE_PUBLISHABLE_KEY) {
    throw new Error("NAVOS_STRIPE_PK 未配置；浏览器 Stripe 确认已被阻止");
  }
  const p = await ensurePage();
  const raw = await p.evaluate(
    async ({ pk, secret, pm }) => {
      const Stripe = (window as unknown as { Stripe: (k: string) => any }).Stripe;
      const stripe = Stripe(pk);
      const r = await stripe.confirmCardPayment(secret, { payment_method: pm });
      return {
        status: r?.paymentIntent?.status as string | undefined,
        error: r?.error?.message as string | undefined,
        code: r?.error?.code as string | undefined,
        declineCode: r?.error?.decline_code as string | undefined,
      };
    },
    { pk: STRIPE_PUBLISHABLE_KEY, secret: clientSecret, pm: paymentMethodId },
  );
  return { ...raw, ok: raw.status === "succeeded" };
}

/**
 * 判断确认结果是否因「公钥与创建 PI 的 Stripe 账户不一致」而失败。
 * 这类失败说明 NAVOS_STRIPE_PK 不是目标环境（如 test01）对应账户的公钥，
 * 应让用例运行时跳过并提示，而不是判失败。
 */
export function isAccountMismatch(result: ConfirmResult): boolean {
  if (result.code === "resource_missing") return true;
  const msg = result.error ?? "";
  return /No such payment_intent|resource_missing/i.test(msg);
}

/** 关闭桥（在 afterAll 调用，释放浏览器进程）。 */
export async function closeBridge(): Promise<void> {
  if (page && !page.isClosed()) {
    try {
      await page.context().close();
    } catch {
      /* ignore */
    }
  }
  page = undefined;
  if (browser) {
    try {
      await browser.close();
    } catch {
      /* ignore */
    }
    browser = undefined;
  }
}
