import { Faq, PlanCard, Plans, Section } from "../Layout";
import { SiteFooter, SiteHeader } from "../site/SiteChrome";
import type { NativeRouteProps } from "./registry";
import { ResultActivity } from "./ResultActivity";

export function PricingPage({ content, config, route }: NativeRouteProps) {
  const plans = content.sections.find(({ id }) => id === "plans");
  const comparison = content.sections.find(({ id }) => id === "comparison");
  const billing = content.sections.find(({ id }) => id === "faq");
  const items = plans?.items ?? [];
  const action = content.ctas.find(({ href }) => href === "/");
  const table = comparison?.table;

  return <>
    <SiteHeader config={config} currentPath={route.path} />
    <main id="main-content">
      <Section title={content.h1} level={1} id="pricing" />
      {plans && <Section id={plans.id} title={plans.title} lead={plans.body}>
        <Plans>
          <PlanCard name={items[0]?.title} price="$0" features={["Process songs on your own device with no sign-in and no count.", "Your audio is never uploaded."]} action={action && <a className="ss-primary" href="/">{action.label}</a>} />
          <PlanCard name={items[1]?.title} price="$9" period="/ month" featured terms="Recommended · Coming soon" features={["40 cloud songs a month.", items[2]?.body]} />
          <PlanCard name={items[3]?.title} price="$18" period="/ month" terms="Coming soon" features={["100 cloud songs a month.", items[4]?.body]} />
          <PlanCard name={items[5]?.title} price="$5" period="once" terms="Coming soon" features={["Lasts 7 days.", "10 cloud songs over 7 days."]} />
        </Plans>
        <p>When paid plans launch, you can cancel a subscription anytime to stop renewal and keep access until the end of the paid period. The 7-Day Pass does not renew. If you haven’t used the allowance from a charge, you can request a full refund within 14 days. If a fault on our side prevents a paid feature from working, you can request a proportional refund. See the <a href="/refund/">refund policy</a> for details.</p>
        <ResultActivity />
      </Section>}
      {comparison && <Section id={comparison.id} title={comparison.title} lead={comparison.body}>
        {table && <div className="ss-scroll" tabIndex={0} role="region" aria-label="Plan comparison"><table>
          {table.caption && <caption>{table.caption}</caption>}
          <thead><tr>{table.columns.map((column) => <th scope="col" key={column}>{column === "7-Day Pass" ? "7-Day Pass" : column}</th>)}</tr></thead>
          <tbody>{table.rows.map(({ cells: [label, ...cells] }) => <tr key={label}>
            <th scope="row">{label}</th>
            {cells.map((cell, index) => <td key={index}>{cell}</td>)}
          </tr>)}</tbody>
        </table></div>}
      </Section>}
      {billing && <Section id={billing.id} title={billing.title} lead={billing.body}>
        <Faq items={content.faq ?? []} />
      </Section>}
    </main>
    <SiteFooter config={config} />
  </>;
}
