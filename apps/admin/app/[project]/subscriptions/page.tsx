import Link from "next/link";
import { AdminShell } from "../../components/shell";
import { logmyplateSource } from "../../sources/logmyplate";
import {
  Badge,
  EmptyState,
  Metric,
  PageHeader,
  SectionTabs,
  formatDate,
  formatNumber,
  personLabel,
} from "../../components/ui";
import { adminGet, type AdminSubscriptions } from "../../lib/api";

export const dynamic = "force-dynamic";

const ROW_LIMIT = 200;

const storeLabels: Record<string, string> = {
  app_store: "App Store",
  play_store: "Google Play",
  stripe: "Web",
  promotional: "Granted free",
};

const typeLabels: Record<string, string> = {
  INITIAL_PURCHASE: "New",
  RENEWAL: "Renewal",
  NON_RENEWING_PURCHASE: "One-time",
  REFUND_REVERSED: "Refund reversed",
};

export default async function SubscriptionsPage({
  params: projectParams,
  searchParams,
}: {
  params: Promise<{ project: string }>;
  searchParams?: Promise<{ environment?: string }>;
}) {
  const { project } = await projectParams;
  const sandbox = (await searchParams)?.environment === "sandbox";
  const { totals, payments, subscribers } = await adminGet<AdminSubscriptions>(
    `/admin/subscriptions?environment=${sandbox ? "sandbox" : "production"}&limit=${ROW_LIMIT}`,
  );

  return (
    <AdminShell project={logmyplateSource}>
      <PageHeader
        eyebrow="RevenueCat"
        title="Revenue"
        description="Every subscription payment and refund RevenueCat has sent us, with the user and date. Totals are in US dollars at RevenueCat's rate."
      />

      <SectionTabs
        items={[
          {
            href: `/${project}/subscriptions`,
            label: "Real payments",
            detail: "App Store and Google Play",
            active: !sandbox,
          },
          {
            href: `/${project}/subscriptions?environment=sandbox`,
            label: "Test payments",
            detail: "Sandbox, no real money",
            active: sandbox,
          },
        ]}
      />

      <section className="grid metrics">
        <Metric
          label="Sales"
          value={usd(totals.grossUsd)}
          sub={
            totals.unknownPrice
              ? `${formatNumber(totals.unknownPrice)} more without a price from RevenueCat`
              : "Before tax, store fee and refunds"
          }
        />
        <Metric
          label="You keep (estimate)"
          value={usd(totals.netUsd)}
          sub={
            totals.unknownNet
              ? `Leaves out ${formatNumber(totals.unknownNet)} without tax or fee details`
              : "After tax, store fee and refunds"
          }
        />
        <Metric label="Refunded" value={usd(totals.refundedUsd)} />
        <Metric
          label="Payments"
          value={formatNumber(totals.payments)}
          sub={`${formatNumber(totals.payingUsers)} paying ${totals.payingUsers === 1 ? "user" : "users"}`}
        />
      </section>

      <section className="panel mt-6">
        <div className="section-head">
          <h2 className="text-xl font-bold">Payments</h2>
          <span className="muted text-sm">
            {payments.length === ROW_LIMIT
              ? `Latest ${ROW_LIMIT}; totals include all`
              : `${payments.length} shown`}
          </span>
        </div>
        {payments.length === 0 ? (
          <EmptyState title="No payments yet." />
        ) : (
          <div className="table-wrap">
            <table className="table table-compact">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>User</th>
                  <th>Type</th>
                  <th>Plan</th>
                  <th>Charged</th>
                  <th>USD</th>
                  <th>Tax (est.)</th>
                  <th>Store fee (est.)</th>
                  <th>You keep (est.)</th>
                  <th>Paid until</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((payment) => (
                  <tr key={payment.eventId}>
                    <td>{formatDate(payment.paidAt)}</td>
                    <td>
                      <Person project={project} person={payment} />
                    </td>
                    <td>
                      {(payment.priceUsd ?? 0) < 0 ? (
                        <Badge tone="red">Refund</Badge>
                      ) : (
                        <Badge tone="green">{typeLabels[payment.type] ?? payment.type}</Badge>
                      )}
                    </td>
                    <td>
                      <div>{planLabel(payment.productId)}</div>
                      <div className="muted text-xs">
                        {[storeLabel(payment.store), payment.country].filter(Boolean).join(" · ")}
                      </div>
                    </td>
                    <td>{money(payment.charged, payment.currency)}</td>
                    <td>{usd(payment.priceUsd)}</td>
                    <td>{usd(payment.taxUsd)}</td>
                    <td>{usd(payment.storeFeeUsd)}</td>
                    <td className="font-semibold">{usd(payment.netUsd)}</td>
                    <td>{payment.expiresAt ? formatDate(payment.expiresAt) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel mt-6">
        <div className="section-head">
          <h2 className="text-xl font-bold">Subscribers</h2>
          <span className="muted text-sm">
            {subscribers.length === ROW_LIMIT
              ? `First ${ROW_LIMIT}`
              : `${subscribers.length} shown`}
          </span>
        </div>
        <p className="muted text-sm">
          Everyone who has or had Premium, including free grants, which bring in no money.
        </p>
        {subscribers.length === 0 ? (
          <EmptyState title="No subscribers yet." />
        ) : (
          <div className="table-wrap">
            <table className="table table-compact">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Status</th>
                  <th>Plan</th>
                  <th>Total paid (USD)</th>
                  <th>Current period started</th>
                  <th>Ends or renews</th>
                </tr>
              </thead>
              <tbody>
                {subscribers.map((subscriber) => (
                  <tr key={subscriber.profileId}>
                    <td>
                      <Person project={project} person={subscriber} />
                    </td>
                    <td>
                      <Badge tone={subscriber.active ? "green" : "gray"}>
                        {subscriber.active ? "Active" : "Ended"}
                      </Badge>
                      {subscriber.active && subscriber.status === "cancelled" ? (
                        <div className="muted text-xs">Cancelled, runs to the end date</div>
                      ) : null}
                      {subscriber.active && subscriber.status === "billing_issue" ? (
                        <div className="muted text-xs">Payment problem</div>
                      ) : null}
                    </td>
                    <td>
                      <div>{planLabel(subscriber.productId)}</div>
                      <div className="muted text-xs">{storeLabel(subscriber.store)}</div>
                    </td>
                    <td className="font-semibold">{usd(subscriber.paidUsd)}</td>
                    <td>{subscriber.startedAt ? formatDate(subscriber.startedAt) : "—"}</td>
                    <td>{subscriber.endsAt ? formatDate(subscriber.endsAt) : "No end date"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </AdminShell>
  );
}

function Person({
  project,
  person,
}: {
  project: string;
  person: { profileId: string | null; email: string | null; displayName: string | null };
}) {
  if (!person.profileId) return <span className="muted">Deleted or unknown account</span>;
  const label = personLabel({
    displayName: person.displayName ?? undefined,
    email: person.email ?? undefined,
    fallback: "No name or email",
  });
  return (
    <>
      <Link
        className="font-semibold break-cell"
        href={`/${project}/users?profileId=${person.profileId}`}
      >
        {label}
      </Link>
      {person.email && person.email !== label ? (
        <div className="muted text-xs break-cell">{person.email}</div>
      ) : null}
    </>
  );
}

function storeLabel(store: string | null) {
  return store ? (storeLabels[store] ?? store) : "";
}

function planLabel(productId: string | null) {
  if (!productId) return "Premium";
  if (/annual|year/i.test(productId)) return "Annual";
  if (/quarter|three_month/i.test(productId)) return "Quarterly";
  if (/month/i.test(productId)) return "Monthly";
  if (/friends_family/i.test(productId)) return "Friends and family";
  return productId;
}

function money(amount: number | null, currency: string | null) {
  if (amount === null) return "Unknown";
  if (!currency) return formatNumber(amount);
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount);
}

function usd(amount: number | null) {
  return money(amount, "USD");
}
