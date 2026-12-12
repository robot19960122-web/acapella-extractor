import type { ReactNode } from "react";
import { inline, Section } from "../Layout";
import { SiteFooter, SiteHeader } from "../site/SiteChrome";
import { ContactForm } from "./ContactForm";
import type { NativeRouteProps } from "./registry";

function InformationPage({ content, config, route, children }: NativeRouteProps & { children?: ReactNode }) {
  return <>
    <SiteHeader config={config} currentPath={route.path} />
    <main id="main-content">
      <Section id="intro" title={content.h1} level={1} lead={content.heroText}>
        {children}
      </Section>
      {content.sections.map(({ id, title, body, items }) => <Section key={id} id={id} title={title}>
        {body}
        {items?.flatMap((item) => [
          <h3 key={`${item.title}-title`}>{inline(item.title)}</h3>,
          <p key={`${item.title}-body`}>{inline(item.body)}</p>,
        ])}
      </Section>)}
    </main>
    <SiteFooter config={config} />
  </>;
}

export { InformationPage as AboutPage, InformationPage as PolicyPage };

export function ContactPage(props: NativeRouteProps) {
  return <InformationPage {...props}><ContactForm /></InformationPage>;
}
