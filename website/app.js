(() => {
  const THEME_KEY = "agentlimb-theme";
  const LOCALE_KEY = "agentlimb-locale";

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
  }

  try {
    const savedTheme = localStorage.getItem(THEME_KEY);
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    applyTheme(savedTheme === "dark" || savedTheme === "light" ? savedTheme : prefersDark ? "dark" : "light");
  } catch {
    applyTheme("light");
  }

  function detectInitialLocale() {
    const params = new URLSearchParams(window.location.search);
    const qLang = (params.get("lang") || "").toLowerCase();
    if (qLang.startsWith("zh")) return "zh";
    if (qLang.startsWith("en")) return "en";
    try {
      const saved = localStorage.getItem(LOCALE_KEY);
      if (saved === "zh" || saved === "en") return saved;
    } catch {}
    if (/bot|crawler|spider|google|bing|baidu|duckduck|applebot|slurp|gptbot|claudebot/i.test(navigator.userAgent)) {
      return "en";
    }
    const navLang = (navigator.language || "").toLowerCase();
    return navLang.startsWith("zh") ? "zh" : "en";
  }

  function applyLocale(locale) {
    const isZh = locale === "zh";
    document.documentElement.lang = isZh ? "zh-CN" : "en";
    document.documentElement.setAttribute("data-locale", locale);

    document.querySelectorAll("[data-en][data-zh]").forEach((el) => {
      const val = isZh ? el.getAttribute("data-zh") : el.getAttribute("data-en");
      if (val !== null) el.textContent = val;
    });

    document.querySelectorAll("[data-href-en][data-href-zh]").forEach((el) => {
      const href = isZh ? el.getAttribute("data-href-zh") : el.getAttribute("data-href-en");
      if (href) el.setAttribute("href", href);
    });

    document.querySelectorAll("[data-src-en][data-src-zh]").forEach((el) => {
      const src = isZh ? el.getAttribute("data-src-zh") : el.getAttribute("data-src-en");
      if (src) el.setAttribute("src", src);
    });

    document.querySelectorAll(".only-zh").forEach((el) => {
      el.hidden = !isZh;
      el.style.display = isZh ? "" : "none";
    });
    document.querySelectorAll(".only-en").forEach((el) => {
      el.hidden = isZh;
      el.style.display = isZh ? "none" : "";
    });

    const toggleBtn = document.getElementById("al-lang-toggle");
    if (toggleBtn) {
      toggleBtn.textContent = isZh ? "EN" : "中文";
      toggleBtn.setAttribute("aria-label", isZh ? "Switch to English" : "切换为中文");
    }

    const titleEl = document.querySelector("title[data-en][data-zh]");
    if (titleEl) {
      document.title = isZh ? titleEl.getAttribute("data-zh") : titleEl.getAttribute("data-en");
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    let currentLocale = detectInitialLocale();
    applyLocale(currentLocale);

    const langBtn = document.getElementById("al-lang-toggle");
    if (langBtn) {
      langBtn.addEventListener("click", () => {
        currentLocale = currentLocale === "zh" ? "en" : "zh";
        try {
          localStorage.setItem(LOCALE_KEY, currentLocale);
        } catch {}
        applyLocale(currentLocale);
      });
    }

    const themeBtn = document.getElementById("al-theme-toggle");
    if (themeBtn) {
      themeBtn.addEventListener("click", () => {
        const cur = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
        const next = cur === "dark" ? "light" : "dark";
        applyTheme(next);
        try {
          localStorage.setItem(THEME_KEY, next);
        } catch {}
      });
    }
  });
})();
