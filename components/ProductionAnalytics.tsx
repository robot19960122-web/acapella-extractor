"use client";

import { useEffect } from "react";
import siteConfig from "../lib/site-config.json";

type AnalyticsTags = {
  ga4?: string;
  clarity?: string;
  gtm?: string;
  cloudflare?: string;
  plausible?: { src?: string; domain?: string };
};

type Clarity = ((...args: unknown[]) => void) & { q?: IArguments[] };
type AnalyticsWindow = Window & {
  dataLayer?: (IArguments | Record<string, unknown>)[];
  gtag?: (...args: unknown[]) => void;
  clarity?: Clarity;
};

let installed = false;

export function ProductionAnalytics() {
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_BUILD_ENV !== "production" || installed) return;
    const tags = (siteConfig as { analyticsTags?: AnalyticsTags }).analyticsTags;
    if (!tags) return;
    installed = true;

    const w = window as AnalyticsWindow;
    const append = (src: string, attributes: Record<string, string> = {}) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      for (const [name, value] of Object.entries(attributes)) script.setAttribute(name, value);
      document.head.appendChild(script);
    };

    if (tags.ga4) {
      const dataLayer = w.dataLayer = w.dataLayer || [];
      w.gtag = function () { dataLayer.push(arguments); };
      w.gtag("js", new Date());
      w.gtag("config", tags.ga4);
      append(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(tags.ga4)}`);
    }
    if (tags.clarity) {
      const clarity: Clarity = w.clarity || function () { (clarity.q ||= []).push(arguments); };
      w.clarity = clarity;
      append(`https://www.clarity.ms/tag/${encodeURIComponent(tags.clarity)}`);
    }
    if (tags.gtm) {
      w.dataLayer = w.dataLayer || [];
      w.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
      append(`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(tags.gtm)}`);
    }
    if (tags.cloudflare) {
      append("https://static.cloudflareinsights.com/beacon.min.js", {
        "data-cf-beacon": JSON.stringify({ token: tags.cloudflare }),
      });
    }
    if (tags.plausible?.src && tags.plausible.domain) {
      append(tags.plausible.src, { "data-domain": tags.plausible.domain });
    }
  }, []);
  return null;
}
