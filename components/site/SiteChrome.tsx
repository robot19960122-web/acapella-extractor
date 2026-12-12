'use client';

import { usePathname } from 'next/navigation';
import { Footer, Header } from '../Layout';
import type { SiteConfig } from '../../lib/site-config';
import { uiStringsFor } from '../../lib/ui-strings';

export function SiteHeader({ config, currentPath, path: legacyPath }: { config: SiteConfig; currentPath?: string; path?: string }) {
  const pathname = usePathname();
  const normalize = (value: string) => value.replace(/\/+$/, '') || '/';
  const path = normalize(pathname || currentPath || legacyPath || '/');
  const t = uiStringsFor(config.language);
  const brand = <a className="site-wordmark" href="/" aria-current={path === '/' ? 'page' : undefined}>
    {config.brandLogo ? <img src={typeof config.brandLogo === 'string' ? config.brandLogo : (config.brandLogo as { src: string }).src} width="32" height="32" alt="" /> : null}
    <span>Acapella Extractor</span>
  </a>;
  return <>
    <a className="site-skip" href="#main-content">{t.skip}</a>
    <Header brand={brand} links={config.nav.map(({ href, label }) => <a key={href} href={href} aria-current={normalize(href) === path ? 'page' : undefined}>{label}</a>)} menuLabel={t.menu} className="site-header" />
  </>;
}

export function SiteFooter({ config }: { config: SiteConfig }) {
  return <Footer className="site-footer" smallprint={config.footerNote}>
    {config.footerGroups?.map(({ title, links }) => <section className="site-footer-group" key={title}>
      <h2>{title}</h2>
      <ul>{links.map(({ href, label }) => <li key={href}><a href={href}>{label}</a></li>)}</ul>
    </section>)}
  </Footer>;
}
