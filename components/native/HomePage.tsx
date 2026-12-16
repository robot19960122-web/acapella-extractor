import { HeroTool, Section } from '../Layout';
import { SiteFooter, SiteHeader } from '../site/SiteChrome';
import { uiStringsFor } from '../../lib/ui-strings';
import type { NativeRouteProps } from './registry';
import { VocalTool } from './VocalTool';

function InlineCopy({ text }: { text: string }) {
  return <>{text.split(/(\[[^\]]+\]\([^)]+\))/g).map((piece, index) => {
    const match = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(piece);
    return match ? <a key={index} href={match[2]}>{match[1]}</a> : piece;
  })}</>;
}

export function HomePage({ content, config }: NativeRouteProps) {
  const t = uiStringsFor(config.language);
  const modified = content.schema?.dateModified;
  const closing = content.sections?.at(-1);
  return <>
    <SiteHeader config={config} path="/" />
    <main id="main-content">
      <HeroTool title={content.h1} intro={content.heroText} id="isolate-vocals" className="vocal-hero">
        <VocalTool
          t={t}
          maxBytes={80_000_000}
          maxSeconds={300}
          firstUseNotice="On first use, you need an internet connection to download the separation model, not to upload your song."
        />
      </HeroTool>
      {content.sections?.map((section) => <Section key={section.id} id={section.id} title={section.title} className="site-reading">
        {section === closing && content.faq?.length ? <div className="site-faq">
          <h2>{t.faq}</h2>
          {content.faq.map(({ question, answer }) => <details key={question}><summary>{question}</summary><p><InlineCopy text={answer} /></p></details>)}
        </div> : null}
        {section.body?.split(/\n\s*\n/).map((text, i) => <p key={i}><InlineCopy text={text} /></p>)}
        {section.items?.length ? <ul>{section.items.map((item, i) => <li key={i}><InlineCopy text={typeof item === 'string' ? item : Object.values(item).join(' ')} /></li>)}</ul> : null}
        {section.steps?.length ? <ol>{section.steps.map((step, i) => <li key={i}><InlineCopy text={typeof step === 'string' ? step : Object.values(step).join(' ')} /></li>)}</ol> : null}
        {section === closing && typeof modified === "string" && /^\d{4}-\d{2}-\d{2}$/.test(modified) && <p>Last updated: <time dateTime={modified}>{new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(new Date(modified))}</time></p>}
        {section === closing ? <a className="ss-primary" href="#isolate-vocals">{t.isolate}</a> : null}
      </Section>)}
    </main>
    <SiteFooter config={config} />
  </>;
}
