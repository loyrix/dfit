import "server-only";

import { unstable_cache } from "next/cache";

/**
 * Paddle transactions for PrivyDock revenue. Read-only; the console never
 * mutates billing state.
 */

/** One try at paying, as Paddle recorded it. */
export type PaymentAttempt = {
  status: string;
  error_code: string | null;
  /** "card", "paypal", "apple_pay", … */
  method: string | null;
  created_at: string;
};

/**
 * A sale in the currency Paddle pays us in, at the rate Paddle itself used,
 * after refunds and chargebacks. Minor units, like every amount here.
 */
export type Payout = {
  currency_code: string;
  /** What the customer paid, tax included. */
  total: number;
  tax: number;
  fee: number;
  /** What is left for us: total less tax and Paddle's fee. */
  earnings: number;
  /** Already taken off `total`. */
  refunded: number;
};

export type Transaction = {
  id: string;
  status: string;
  currency_code: string;
  created_at: string;
  billed_at: string | null;
  customer_id: string | null;
  /** Null when Paddle has no customer yet, or the key may not read customers. */
  email: string | null;
  /** Minor units of `currency_code`, e.g. cents. Never add these across currencies. */
  total: number;
  /** Null until Paddle has settled the payment. */
  payout: Payout | null;
  country: string | null;
  /** Percentage taken off, when a percentage discount was applied. */
  discount_percent: number | null;
  /** Oldest first. */
  attempts: PaymentAttempt[];
};

function config() {
  const key = process.env.PRIVYDOCK_PADDLE_API_KEY;
  if (!key) throw new Error("PRIVYDOCK_PADDLE_API_KEY is required for PrivyDock revenue.");
  const environment = (process.env.PRIVYDOCK_PADDLE_ENV ?? "production").toLowerCase();
  const base =
    environment === "sandbox" ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
  return { key, base };
}

type PaddleTransaction = {
  id: string;
  status: string;
  currency_code: string;
  created_at: string;
  billed_at: string | null;
  customer_id: string | null;
  customer?: { email?: string } | null;
  discount?: { type?: string; amount?: string } | null;
  details?: {
    totals?: { total?: string; grand_total?: string };
    payout_totals?: { grand_total?: string } | null;
    adjusted_payout_totals?: {
      currency_code: string;
      total: string;
      tax: string;
      fee: string;
      earnings: string;
    } | null;
  };
  billing_details?: { address?: { country_code?: string } };
  address?: { country_code?: string } | null;
  payments?: {
    status: string;
    error_code: string | null;
    created_at: string;
    method_details?: { type?: string } | null;
  }[];
};

/**
 * The customer, address and discount are separate entities in Paddle, each
 * behind its own permission. A key that can read transactions but not those
 * gets a 403 for asking, so the request is repeated without them: the page
 * loses the email column rather than the whole panel.
 */
const RELATED = "&include=customer,address,discount";

/** Paddle never returns more than this per request, whatever is asked for. */
const PAGE_SIZE = 30;

/** Plenty for now; the revenue page says so if it is ever reached. */
export const TRANSACTION_LIMIT = 1000;

const minor = (value: string | undefined) => Number.parseInt(value ?? "0", 10) || 0;

function payoutOf(details: PaddleTransaction["details"]): Payout | null {
  const settled = details?.adjusted_payout_totals;
  if (!settled) return null;
  const total = minor(settled.total);
  return {
    currency_code: settled.currency_code,
    total,
    tax: minor(settled.tax),
    fee: minor(settled.fee),
    earnings: minor(settled.earnings),
    refunded: Math.max(minor(details?.payout_totals?.grand_total) - total, 0),
  };
}

export async function listTransactions(limit = TRANSACTION_LIMIT): Promise<Transaction[]> {
  const { key, base } = config();
  let related = RELATED;
  const read = (after: string | undefined) =>
    fetch(
      `${base}/transactions?per_page=${PAGE_SIZE}&order_by=created_at[DESC]${related}${after ? `&after=${after}` : ""}`,
      { headers: { authorization: `Bearer ${key}` }, cache: "no-store" },
    );

  const rows: PaddleTransaction[] = [];
  let more = true;
  while (more && rows.length < limit) {
    const after = rows.at(-1)?.id;
    let response = await read(after);
    if (response.status === 403 && related) {
      related = "";
      response = await read(after);
    }

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Paddle ${response.status}: ${text.slice(0, 300)}`);
    }

    const payload = (await response.json()) as {
      data?: PaddleTransaction[];
      meta?: { pagination?: { has_more?: boolean } };
    };
    const page = payload.data ?? [];
    rows.push(...page);
    more = page.length > 0 && payload.meta?.pagination?.has_more === true;
  }

  return rows.slice(0, limit).map((row) => ({
    id: row.id,
    status: row.status,
    currency_code: row.currency_code,
    created_at: row.created_at,
    billed_at: row.billed_at,
    customer_id: row.customer_id,
    email: row.customer?.email ?? null,
    // What the customer is asked to pay, tax included; `total` is the fallback
    // for rows old enough not to carry it.
    total: minor(row.details?.totals?.grand_total ?? row.details?.totals?.total),
    payout: payoutOf(row.details),
    country: row.billing_details?.address?.country_code ?? row.address?.country_code ?? null,
    discount_percent:
      row.discount?.type === "percentage" ? Number(row.discount.amount) || null : null,
    attempts: (row.payments ?? [])
      .map((payment) => ({
        status: payment.status,
        error_code: payment.error_code,
        method: payment.method_details?.type ?? null,
        created_at: payment.created_at,
      }))
      .sort((left, right) => left.created_at.localeCompare(right.created_at)),
  }));
}

export type Outcome = {
  /** Short enough to group and count by. */
  stage: string;
  /** One sentence on what Paddle saw. */
  detail: string;
  tone: "green" | "red" | "gray";
};

/** What Paddle's error codes mean for the person looking at the row. */
const FAILURES: Record<string, string> = {
  authentication_failed: "The bank's verification step failed.",
  blocked_card: "The card is blocked by its issuer.",
  canceled: "The customer cancelled the payment.",
  declined: "The bank declined the payment.",
  declined_not_retryable: "The bank declined the payment and will not accept a retry.",
  expired_card: "The card has expired.",
  fraud: "Blocked as suspected fraud.",
  invalid_amount: "The bank rejected the amount.",
  invalid_payment_details: "The payment details were entered wrongly.",
  issuer_unavailable: "The bank could not be reached.",
  not_enough_balance: "Not enough balance on the card or account.",
  preferred_network_not_supported: "The card network is not supported.",
  psp_error: "The payment processor failed. Not the customer's doing.",
  system_error: "Paddle failed. Not the customer's doing.",
  transaction_not_permitted: "The bank does not allow this kind of payment on the card.",
};

const METHODS: Record<string, string> = {
  card: "card",
  paypal: "PayPal",
  apple_pay: "Apple Pay",
  google_pay: "Google Pay",
};

/**
 * Why a transaction is where it is, as far as Paddle can know.
 *
 * Paddle records how far a checkout got and what the bank or wallet answered.
 * It does not know why someone closed a window, so an abandoned step is named
 * for the step, never for a motive.
 */
export function explainTransaction(transaction: Transaction): Outcome {
  const { status, attempts } = transaction;
  const last = attempts.at(-1);
  const method = last?.method ? (METHODS[last.method] ?? last.method) : "an unknown method";
  const tries = attempts.length > 1 ? ` ${attempts.length} attempts.` : "";

  if (isPaid(transaction)) {
    if (transaction.total === 0) {
      return { stage: "Free", detail: "Nothing to pay after the discount.", tone: "green" };
    }
    const refunded = transaction.payout?.refunded ?? 0;
    if (transaction.payout && refunded > 0) {
      const amount = formatMoney(refunded, transaction.payout.currency_code);
      return {
        stage: transaction.payout.total > 0 ? "Partly refunded" : "Refunded",
        detail: `Paid by ${method}, then ${amount} was refunded or charged back.`,
        tone: "red",
      };
    }
    return { stage: "Paid", detail: `Paid by ${method}.${tries}`, tone: "green" };
  }
  if (status === "canceled") {
    return { stage: "Cancelled", detail: "Cancelled in Paddle.", tone: "gray" };
  }
  if (status === "past_due") {
    return { stage: "Past due", detail: "Payment is overdue.", tone: "red" };
  }

  if (!last) {
    return transaction.customer_id
      ? {
          stage: "Left before paying",
          detail: "Gave an email and address, then never submitted a payment.",
          tone: "gray",
        }
      : {
          stage: "Only opened checkout",
          detail: "Opened the checkout and left without entering an email.",
          tone: "gray",
        };
  }

  if (last.status === "error") {
    const code = last.error_code ?? "unknown";
    return {
      stage: code === "psp_error" || code === "system_error" ? "Processor failed" : "Declined",
      detail: `${FAILURES[code] ?? `Failed with "${code}".`} Tried to pay by ${method}.${tries}`,
      tone: "red",
    };
  }

  if (last.status === "action_required") {
    // The payment is waiting on the customer, somewhere Paddle cannot see into.
    if (last.method === "paypal") {
      return {
        stage: "PayPal not approved",
        detail: `Chose PayPal and was sent there to approve; the approval never came back.${tries}`,
        tone: "gray",
      };
    }
    if (last.method === "card") {
      return {
        stage: "Bank check not finished",
        detail: `The bank asked the cardholder to verify the payment (3-D Secure) and that was never completed.${tries}`,
        tone: "gray",
      };
    }
    return {
      stage: "Waiting on customer",
      detail: `Paying by ${method} needed a further step from the customer that was never completed.${tries}`,
      tone: "gray",
    };
  }

  if (last.status === "pending") {
    return {
      stage: "In progress",
      detail: `Payment by ${method} is being processed.`,
      tone: "gray",
    };
  }
  if (last.status === "canceled") {
    return {
      stage: "Customer cancelled",
      detail: `Started paying by ${method} and cancelled.${tries}`,
      tone: "gray",
    };
  }

  return {
    stage: "Finishing",
    detail: `Payment by ${method} is ${last.status}; Paddle has not completed the order yet.`,
    tone: "gray",
  };
}

export function isPaid({ status }: Transaction) {
  return status === "completed" || status === "billed" || status === "paid";
}

/** Formats minor units, allowing for currencies such as JPY that have none. */
export function formatMoney(amount: number, currency: string) {
  const format = new Intl.NumberFormat("en-US", { style: "currency", currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(amount / 10 ** digits);
}

const NOTHING = { orders: 0, total: 0, tax: 0, fee: 0, earnings: 0, refunded: 0 };

/**
 * Sales added up in the payout currency. Anything Paddle has not converted into
 * that currency is counted in `unconverted` rather than added at face value,
 * which is how 435 baht once passed for 435 dollars.
 */
export function summarizeSales(transactions: Transaction[]) {
  const paid = transactions.filter((row) => isPaid(row) && row.total > 0);
  const currency = paid.find((row) => row.payout)?.payout?.currency_code ?? "USD";
  const summary = { ...NOTHING, currency, unconverted: 0 };
  for (const { payout } of paid) {
    if (payout?.currency_code !== currency) {
      summary.unconverted += 1;
      continue;
    }
    summary.orders += 1;
    summary.total += payout.total;
    summary.tax += payout.tax;
    summary.fee += payout.fee;
    summary.earnings += payout.earnings;
    summary.refunded += payout.refunded;
  }
  return summary;
}

/** Cached for the panels; revenue changes on the order of days, not seconds. */
export const cachedTransactions = unstable_cache(
  () => listTransactions(),
  // Bump when Transaction changes shape: cached rows outlive a deployment.
  ["privydock", "transactions", "v2"],
  { revalidate: 60 },
);
