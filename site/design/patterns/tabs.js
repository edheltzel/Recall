(() => {
  class PonchoTabs extends HTMLElement {
    connectedCallback() {
      if ("ready" in this.dataset) {
        this.listen();
        return;
      }
      const panels = [...this.children].filter((el) => el.classList.contains("doc-tab"));
      if (panels.length < 2) return;
      const list = document.createElement("div");
      list.className = "doc-tabs__list";
      list.setAttribute("role", "tablist");
      list.setAttribute("aria-label", this.dataset.label ?? "");
      this.tabs = panels.map((panel, i) => {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.className = "tab";
        tab.id = `${panel.id}-tab`;
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-controls", panel.id);
        tab.textContent = panel.querySelector(":scope > .doc-tab__label")?.textContent ?? `Tab ${i + 1}`;
        panel.setAttribute("role", "tabpanel");
        panel.setAttribute("aria-labelledby", tab.id);
        panel.tabIndex = 0;
        list.append(tab);
        return tab;
      });
      this.panels = panels;
      list.addEventListener("click", (e) => {
        const i = this.tabs.indexOf(e.target.closest('[role="tab"]'));
        if (i >= 0) this.select(i, false);
      });
      list.addEventListener("keydown", (e) => {
        const i = this.tabs.indexOf(document.activeElement);
        const n = this.tabs.length;
        const next = { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
        if (i < 0 || next === undefined) return;
        e.preventDefault();
        this.select(next, true);
      });
      panels[0].before(list);
      this.onHash = () => this.reveal(fragment(location.hash), true, true);
      this.onClick = (e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        const link = e.target instanceof Element ? e.target.closest("a[href*='#']") : null;
        if (!link || link.hasAttribute("download")) return;
        const target = (link.getAttribute("target") ?? "").trim().toLowerCase();
        if (target && target !== "_self") return;
        if (link.origin !== location.origin || link.pathname !== location.pathname || link.search !== location.search) return;
        if (link.hash !== location.hash) return;
        const id = fragment(link.hash);
        setTimeout(() => {
          if (!e.defaultPrevented) this.reveal(id, true, true);
        });
      };
      this.listen();
      this.select(0, false);
      this.dataset.ready = "";
      this.reveal(fragment(location.hash), true, false);
    }

    listen() {
      addEventListener("hashchange", this.onHash);
      document.addEventListener("click", this.onClick, true);
    }

    disconnectedCallback() {
      removeEventListener("hashchange", this.onHash);
      document.removeEventListener("click", this.onClick, true);
    }

    reveal(id, scroll, focus) {
      if (!id) return;
      const target = document.getElementById(id);
      const i = target ? this.panels.findIndex((p) => p.contains(target)) : -1;
      if (i < 0) return;
      this.select(i, false);
      if (focus) {
        if (!target.hasAttribute("tabindex") && !target.matches(FOCUSABLE)) target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
      if (scroll) target.scrollIntoView({ block: "start" });
    }

    select(i, focus) {
      this.tabs.forEach((tab, j) => {
        const on = i === j;
        tab.setAttribute("aria-selected", String(on));
        tab.tabIndex = on ? 0 : -1;
        this.panels[j].hidden = !on;
      });
      if (focus) this.tabs[i].focus();
    }
  }

  const FOCUSABLE = "a[href], area[href], button, input, select, textarea, summary, iframe, [contenteditable]";

  function fragment(hash) {
    const raw = hash.slice(1);
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }

  if (!customElements.get("poncho-tabs")) customElements.define("poncho-tabs", PonchoTabs);
})();
