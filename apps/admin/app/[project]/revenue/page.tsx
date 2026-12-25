import { AdminShell } from "../../components/shell";
import { privydockSource } from "../../sources/privydock";
import { SourceError, safe } from "../../components/source-error";
import {
  Badge,
  EmptyState,
  Metric,
  PageHeader,
  formatDate,
  formatNumber,
} from "../../components/ui";
import {
  TRANSACTION_LIMIT,
  type Transaction,
  cachedTransactions,
  explainTransaction,
  formatMoney,
  isPaid,
  summarizeSales,
} from "../../sources/privydock/paddle";
import { listWebhookEvents } from "../../sources/privydock/supabase";

export const dynamic = "force-dynamic";

/** Sales grouped by a property of the transaction, biggest first. */
function salesBy(rows: Transaction[], key: (row: Transaction) => string) {
  const groups = new Map<string, Transaction[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return [...groups.entries()]
    .map(([label, group]) => ({
      label,
      orders: group.length,
      charged: group.reduce((sum, row) => sum + row.total, 0),
      sales: summarizeSales(group),
    }))
    .sort((a, b) => b.sales.total - a.sales.total);
}

export default async function RevenuePage() {
  const [transactions, webhooks] = await Promise.all([
    safe(() => cachedTransactions()),
    safe(() => listWebhookEvents(20)),
  ]);

  const rows = (transactions.ok ? transactions.data : []).map((row) => ({
    ...row,
    outcome: explainTransaction(row),
  }));
  const paid = rows.filter((row) => isPaid(row) && row.total > 0);
  const free = rows.filter((row) => isPaid(row) && row.total === 0);
  const unpaid = rows.filter((row) => !isPaid(row));
  const sales = summarizeSales(rows);
  const money = (amount: number) => formatMoney(amount, sales.currency);
  const byCurrency = salesBy(paid, (row) => row.currency_code);
  const byCountry = salesBy(paid, (row) => row.country ?? "Unknown");
  const stoppedAt = Object.entries(
    unpaid.reduce<Record<string, number>>((acc, row) => {
      acc[row.outcome.stage] = (acc[row.outcome.stage] ?? 0) + 1;
      return acc;
    }, {}),
  ).sort((a, b) => b[1] - a[1]);

  const lastWebhook = webhooks.ok ? webhooks.data.rows[0] : undefined;

  return (
    <AdminShell project={privydockSource}>
      <PageHeader
        eyebrow="PrivyDock"
        title="Revenue"
        description="Paddle's own figures for every sale, whatever currency it was paid in, and how far each checkout got, plus webhook health — a stale last-received timestamp is the earliest warning that licence delivery has broken."
      />

      {transactions.ok ? (
        <>
          <section className="grid metrics">
            <Metric
              label="Sales"
              value={money(sales.total)}
              sub={
                sales.unconverted
                  ? `${formatNumber(sales.unconverted)} more not yet converted by Paddle`
                  : `In ${sales.currency} at Paddle's rate, tax included, after refunds`
              }
            />
            <Metric
              label="You keep"
              value={money(sales.earnings)}
              sub="After tax and Paddle's fee"
            />
            <Metric
              label="Paddle's fee"
              value={money(sales.fee)}
              sub={`${money(sales.tax)} tax collected and paid by Paddle`}
            />
            <Metric
              label="Refunded"
              value={money(sales.refunded)}
              sub="Refunds and chargebacks, already taken off"
            />
            <Metric
              label="Paid orders"
              value={formatNumber(paid.length)}
              sub={`${formatNumber(free.length)} more were free after a discount`}
            />
            <Metric
              label="Not paid"
              value={formatNumber(unpaid.length)}
              sub={stoppedAt.map(([stage, count]) => `${stage} ${count}`).join(" · ")}
            />
          </section>

          {paid.length ? (
            <section className="grid two-col mt-6">
              {[
                { title: "By currency", groups: byCurrency, showCharged: true },
                { title: "By country", groups: byCountry, showCharged: false },
              ].map(({ title, groups, showCharged }) => (
                <div className="panel" key={title}>
                  <div className="metric-label">{title}</div>
                  <div className="table-wrap mt-3">
                    <table className="table table-fit">
                      <thead>
                        <tr>
                          <th>{showCharged ? "Currency" : "Country"}</th>
                          <th>Orders</th>
                          {showCharged ? <th>Charged</th> : null}
                          <th>Sales ({sales.currency})</th>
                          <th>You keep</th>
                        </tr>
                      </thead>
                      <tbody>
                        {groups.map((group) => (
                          <tr key={group.label}>
                            <td>{group.label}</td>
                            <td>{formatNumber(group.orders)}</td>
                            {showCharged ? (
                              <td>{formatMoney(group.charged, group.label)}</td>
                            ) : null}
                            <td>{formatMoney(group.sales.total, group.sales.currency)}</td>
                            <td>{formatMoney(group.sales.earnings, group.sales.currency)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </section>
          ) : null}
        </>
      ) : (
        <SourceError source="Paddle" message={transactions.error} />
      )}

      <section className="panel mt-6">
        <div className="metric-label">Transactions</div>
        <p className="muted mt-2 text-sm">
          What happened is read from Paddle&apos;s record of each payment attempt. Paddle knows the
          step a checkout stopped at and what the bank or wallet answered, not why someone closed
          the window.
          {rows.length >= TRANSACTION_LIMIT
            ? ` Only the latest ${formatNumber(TRANSACTION_LIMIT)} are read, so the totals above leave out older sales.`
            : null}
        </p>
        {!transactions.ok ? (
          <p className="muted mt-3 text-sm">
            Not shown: Paddle could not be read, so this is not a count of zero.
          </p>
        ) : rows.length ? (
          <div className="table-wrap mt-3">
            <table className="table">
              <thead>
                <tr>
                  <th>Created</th>
                  <th>Customer</th>
                  <th>What happened</th>
                  <th>Charged</th>
                  <th>Sale ({sales.currency})</th>
                  <th>Tax</th>
                  <th>Fee</th>
                  <th>You keep</th>
                  <th>Country</th>
                  <th>Id</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td>{formatDate(row.created_at)}</td>
                    <td>{row.email ?? "—"}</td>
                    <td>
                      <Badge tone={row.outcome.tone}>{row.outcome.stage}</Badge>
                      <div className="muted mt-1 text-sm">{row.outcome.detail}</div>
                    </td>
                    <td>
                      {formatMoney(row.total, row.currency_code)}
                      {row.discount_percent ? (
                        <div className="muted text-sm">{row.discount_percent}% off</div>
                      ) : null}
                    </td>
                    {(["total", "tax", "fee", "earnings"] as const).map((part) => (
                      <td key={part}>
                        {row.payout ? formatMoney(row.payout[part], row.payout.currency_code) : "—"}
                      </td>
                    ))}
                    <td>{row.country ?? "—"}</td>
                    <td>{row.id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState title="No transactions yet" body="Nobody has opened a checkout yet." />
        )}
      </section>

      <section className="panel mt-6">
        <div className="metric-label">Webhook health</div>
        {webhooks.ok ? (
          lastWebhook ? (
            <>
              <p className="muted mt-2 text-sm">
                Last event {lastWebhook.event_type} at {formatDate(lastWebhook.occurred_at)}
              </p>
              <div className="table-wrap mt-3">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Type</th>
                      <th>Occurred</th>
                      <th>Processed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {webhooks.data.rows.map((event) => (
                      <tr key={event.event_id}>
                        <td>{event.event_type}</td>
                        <td>{formatDate(event.occurred_at)}</td>
                        <td>{formatDate(event.processed_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <p className="muted mt-2 text-sm">No Paddle webhooks received yet.</p>
          )
        ) : (
          <p className="muted mt-2 text-sm">Unavailable — {webhooks.error}</p>
        )}
      </section>
    </AdminShell>
  );
}
