import type { ReactNode } from "react";

export type NavItem = { href: string; label: string };

export function themeScript(storageKey: string): string {
  return `try{var t=localStorage.getItem(${JSON.stringify(storageKey)});if(!t)t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.dataset.theme=t}catch(e){}`;
}

export function SiteHeader({ brand, nav, actions }: { brand: ReactNode; nav: NavItem[]; actions?: ReactNode }) {
  return (
    <header className="site-header">
      <div className="column site-header__bar">
        {brand}
        <nav aria-label="Sections" className="site-header__nav">
          {nav.map((item) => <a key={item.href} href={item.href} className="tab">{item.label}</a>)}
        </nav>
        <div className="site-header__actions">{actions}</div>
      </div>
    </header>
  );
}

export function Hero({ eyebrow, title, lede, cta, art }: { eyebrow: string; title: ReactNode; lede: ReactNode; cta: ReactNode; art?: ReactNode }) {
  return (
    <section className="hero">
      <div className="hero__field dots dots-fade" aria-hidden="true" />
      <div className="column hero__copy">
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="display-1">{title}</h1>
        <div className="hero__row">
          <p className="lede">{lede}</p>
          <div className="hero__cta">{cta}</div>
        </div>
      </div>
      {art ? <div className="column hero__art"><div>{art}</div></div> : null}
    </section>
  );
}

export function Section({ n, id, title, lede, children }: { n: string; id: string; title: string; lede: string; children: ReactNode }) {
  return (
    <section className="column section" aria-labelledby={id}>
      <header className="section-head">
        <span className="eyebrow eyebrow--ink">{n}</span>
        <div>
          <h2 id={id} className="display-2">{title}</h2>
          <p className="lede lede--sm">{lede}</p>
        </div>
      </header>
      {children}
    </section>
  );
}

export function Cells({ items, columns = 4, mark = "number" }: { items: { title: string; body: string; glyph?: ReactNode }[]; columns?: 2 | 4; mark?: "number" | "section" }) {
  return (
    <ol className={`cells cells--${columns}`}>
      {items.map((item, i) => (
        <li key={item.title} className="cell">
          <div className="cell__top"><span>{mark === "section" ? `§${i + 1}` : String(i + 1).padStart(2, "0")}</span>{item.glyph}</div>
          <h3>{item.title}</h3>
          <p>{item.body}</p>
        </li>
      ))}
    </ol>
  );
}

export function Closing({ line, cta }: { line: string; cta: ReactNode }) {
  return (
    <div className="closing">
      <p className="display-3">{line}</p>
      {cta}
    </div>
  );
}

export function SiteFooter({ brand, note }: { brand: ReactNode; note: ReactNode }) {
  return (
    <footer className="site-footer">
      <div className="column site-footer__bar">{brand}<p>{note}</p></div>
    </footer>
  );
}
