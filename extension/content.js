/* LinkedIn Feed Filter — content script
 *
 * Hides posts in the LinkedIn feed that match any of these conditions:
 *   1. The post header is "Recommended for you" / "Suggested" / "Promoted"
 *      (posts auto-injected by LinkedIn, not from your network).
 *   2. The author name matches the manual block list (userBlockList).
 *   3. The author name matches the suggested name list (e.g. names common in
 *      India) — nameList.
 *   4. The post content contains a keyword from keywordList.
 *   5. The post content matches an engagement-bait / listicle spam pattern.
 *
 * Approach: scan the DOM (MutationObserver) instead of parsing the API, because
 * LinkedIn uses SDUI/RSC — the payload structure changes constantly while the
 * rendered DOM is more stable.
 */

(() => {
  "use strict";

  const LOG_PREFIX = "[LI-Filter]";

  // ---- Default settings -------------------------------------------------
  // Taken from defaults.js (loaded before content.js in the manifest). A
  // minimal fallback is used in case defaults.js fails to load.
  const DEFAULT_SETTINGS =
    typeof LI_FILTER_DEFAULTS !== "undefined"
      ? LI_FILTER_DEFAULTS
      : {
          enabled: true,
          hideRecommended: true,
          hideByName: true,
          hideByKeyword: true,
          hideByBlockList: true,
          hideSpam: true,
          recommendedHeaders: ["recommended for you", "suggested", "promoted"],
          spamPatterns: [],
          nameList: [],
          keywordList: [],
          userBlockList: [],
        };

  let settings = { ...DEFAULT_SETTINGS };
  let hiddenCount = 0;

  // ---- Utilities --------------------------------------------------------

  // Strip diacritics + lowercase for stable matching (handles Vietnamese too).
  function normalize(str) {
    return (str || "")
      .toString()
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "") // remove combining marks
      .replace(/đ/g, "d") // đ -> d (NFD does not decompose đ)
      .replace(/\s+/g, " ")
      .trim();
  }

  // Match a word from the list against the text on word boundaries
  // (avoids false positives).
  function matchesAnyWord(text, words) {
    const norm = normalize(text);
    if (!norm) return null;
    for (const w of words) {
      const nw = normalize(w);
      if (!nw) continue;
      // non-alphanumeric boundary on both sides
      const re = new RegExp(
        "(^|[^\\p{L}\\p{N}])" +
          nw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
          "([^\\p{L}\\p{N}]|$)",
        "u"
      );
      if (re.test(norm)) return w;
    }
    return null;
  }

  // Simple substring check (used for keywords).
  function includesAny(text, list) {
    const norm = normalize(text);
    if (!norm) return null;
    for (const item of list) {
      const ni = normalize(item);
      if (ni && norm.includes(ni)) return item;
    }
    return null;
  }

  // Cache of compiled spam regexes.
  let compiledSpam = null;
  function getCompiledSpam() {
    if (!compiledSpam) {
      compiledSpam = [];
      for (const p of settings.spamPatterns || []) {
        try {
          compiledSpam.push({ src: p, re: new RegExp(p, "i") });
        } catch (e) {
          console.warn(LOG_PREFIX, "invalid spam pattern:", p, e);
        }
      }
    }
    return compiledSpam;
  }

  // Returns the matching pattern if the text looks like spam/engagement-bait.
  function matchesSpam(text) {
    if (!text) return null;
    // use a light normalization (keep digits & the → char) for the regexes.
    const t = text.toLowerCase();
    for (const { src, re } of getCompiledSpam()) {
      if (re.test(t)) return src;
    }
    return null;
  }

  // Find the feed container (the list that holds the posts). Cached.
  let cachedFeedRoot = null;
  function getFeedRoot() {
    if (cachedFeedRoot && document.contains(cachedFeedRoot)) {
      return cachedFeedRoot;
    }
    cachedFeedRoot =
      document.querySelector(
        "main [role='list'], " +
          "main .scaffold-finite-scroll__content, " +
          ".scaffold-finite-scroll__content, " +
          "main ul[role='list']"
      ) || null;
    return cachedFeedRoot;
  }

  // ---- Locate a post container ------------------------------------------
  // Returns the outermost element wrapping a single post (so we hide it all).
  function getPostContainer(el) {
    if (!el) return null;

    // 1) Classic layout: explicit markers.
    const classic = el.closest(
      ".feed-shared-update-v2, .fie-impression-container, [data-id^='urn:li:activity'], [data-urn^='urn:li:activity'], li.occludable-update"
    );
    if (classic) return classic;

    // 2) New SDUI layout: each post is a direct child of the feed root
    //    (usually an <li> or <div> under [role=list]). Walk up to the direct
    //    child of feedRoot.
    const feedRoot = getFeedRoot();
    if (feedRoot && feedRoot.contains(el)) {
      let node = el;
      while (node && node.parentElement && node.parentElement !== feedRoot) {
        node = node.parentElement;
      }
      if (node && node.parentElement === feedRoot) return node;
    }

    // 3) Fallback: walk up looking for a block that looks like a post (has a
    //    feed/update class, is an <li>, or carries a data-urn/data-id).
    let node = el;
    for (let i = 0; i < 15 && node && node.parentElement; i++) {
      node = node.parentElement;
      if (node === document.body) break;
      const cls = typeof node.className === "string" ? node.className : "";
      if (
        node.tagName === "LI" ||
        cls.includes("feed-shared-update") ||
        cls.includes("fie-impression") ||
        cls.includes("occludable") ||
        node.hasAttribute("data-urn") ||
        node.hasAttribute("data-id")
      ) {
        return node;
      }
    }
    return null;
  }

  // ---- Extract post info ------------------------------------------------

  // Get the post's leading header text (e.g. "Recommended for you", "Promoted").
  // The header ("Recommended for you", "Promoted", "<name> reposted this"...)
  // always sits at the very top of the post container. We collect the first few
  // short text snippets found there, since the exact CSS classes change often.
  function getPostHeaderText(container) {
    const parts = [];

    // 1) Known tracking anchors, if present.
    const headerNodes = container.querySelectorAll(
      "[data-view-name='feed-header-text'], " +
        ".update-components-header, " +
        ".update-components-header__text-view, " +
        ".feed-shared-actor__sub-description, " +
        "[class*='header']"
    );
    headerNodes.forEach((n) => {
      const t = n.textContent && n.textContent.trim();
      if (t && t.length < 120) parts.push(t);
    });

    // 2) Robust fallback: walk the first short text nodes at the top of the
    //    container (stop once we reach the author link — the header is above it).
    const walker = document.createTreeWalker(
      container,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          const t = node.nodeValue && node.nodeValue.trim();
          if (!t || t.length < 3 || t.length > 60) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      }
    );
    let count = 0;
    let node;
    while ((node = walker.nextNode()) && count < 8) {
      count++;
      parts.push(node.nodeValue.trim());
    }

    return parts.join(" | ");
  }

  // Clean up a name string (drop trailing noise like "• 3rd+", "1h", newlines).
  function cleanName(raw) {
    if (!raw) return "";
    let t = raw.split("\n")[0].trim();
    // cut at common metadata separators
    t = t.split("•")[0].split(" · ")[0].trim();
    // drop suffixes like "1st", "2nd", "3rd+"
    t = t.replace(/\b\d(st|nd|rd|th)\+?\b.*$/i, "").trim();
    return t;
  }

  // Get the post author's name — supports both the classic and new SDUI layout.
  function getAuthorName(container) {
    // 1) Classic layout selectors (if still present).
    const oldSelectors = [
      ".update-components-actor__title span[aria-hidden='true']",
      ".update-components-actor__title",
      ".update-components-actor__name",
      ".feed-shared-actor__name",
      "[data-view-name='feed-actor-name']",
    ];
    for (const sel of oldSelectors) {
      const node = container.querySelector(sel);
      const t = node && cleanName(node.textContent);
      if (t) return t;
    }

    // 2) New SDUI: the author name is a link to the profile (/in/ or /company/).
    //    The first link in the post is usually the actor. Read its display text.
    const actorLink = container.querySelector(
      "a[href*='/in/'], a[href*='/company/'], a[data-view-name*='actor'], a[href*='linkedin.com/in/']"
    );
    if (actorLink) {
      // prefer the aria-hidden span (display name), then aria-label, then text.
      const span = actorLink.querySelector("span[aria-hidden='true']");
      let t = span && cleanName(span.textContent);
      if (t) return t;
      t = cleanName(actorLink.getAttribute("aria-label"));
      if (t) return t;
      t = cleanName(actorLink.textContent);
      if (t) return t;
    }

    // 3) Fallback: any aria-hidden span among the first ~5 in the container
    //    (the author name is almost always near the top).
    const spans = container.querySelectorAll("span[aria-hidden='true']");
    for (let i = 0; i < spans.length && i < 6; i++) {
      const t = cleanName(spans[i].textContent);
      if (t && t.length >= 2 && t.length <= 60 && /[a-zA-Z]/.test(t)) return t;
    }

    return "";
  }

  // Get the post's text content (for keyword/spam matching).
  function getPostText(container) {
    const node = container.querySelector(
      ".update-components-text, .feed-shared-text, .update-components-update-v2__commentary, [data-view-name='feed-commentary']"
    );
    if (node) return node.textContent || "";
    // fallback: all text (capped to keep it light).
    return (container.textContent || "").slice(0, 2000);
  }

  // ---- Decide whether to hide -------------------------------------------
  // Returns a reason (string) if the post should be hidden, otherwise null.
  function reasonToHide(container) {
    if (!settings.enabled) return null;

    // 1) Header "Recommended for you" / "Promoted" / "Suggested".
    //    Match per-snippet (exact or startsWith) so a stray "recommended" in the
    //    post body does not trigger a false positive.
    if (settings.hideRecommended) {
      const snippets = getPostHeaderText(container)
        .split(" | ")
        .map((s) => normalize(s))
        .filter(Boolean);
      for (const snip of snippets) {
        for (const h of settings.recommendedHeaders) {
          const nh = normalize(h);
          if (snip === nh || snip.startsWith(nh)) {
            return `header: ${h}`;
          }
        }
      }
    }

    const author = getAuthorName(container);

    // 2) Manual block list (most precise → checked first)
    if (settings.hideByBlockList && author && settings.userBlockList.length) {
      const hit = includesAny(author, settings.userBlockList);
      if (hit) return `blocklist: ${hit}`;
    }

    // 3) Suggested name list (word-boundary match to avoid mismatches)
    if (settings.hideByName && author && settings.nameList.length) {
      const hit = matchesAnyWord(author, settings.nameList);
      if (hit) return `name: ${hit}`;
    }

    // Read the content once, reused by both keyword and spam checks.
    let postText = null;
    const needText =
      (settings.hideByKeyword && settings.keywordList.length) ||
      settings.hideSpam;
    if (needText) postText = getPostText(container);

    // 4) Content keywords
    if (settings.hideByKeyword && settings.keywordList.length) {
      const hit = includesAny(postText, settings.keywordList);
      if (hit) return `keyword: ${hit}`;
    }

    // 5) Spam / engagement-bait / listicle (e.g. "10 websites that pay in USD")
    if (settings.hideSpam) {
      const hit = matchesSpam(postText);
      if (hit) return `spam: ${hit}`;
    }

    return null;
  }

  // ---- Apply hiding -----------------------------------------------------
  function hideContainer(container, reason) {
    if (container.dataset.liFilterHidden === "1") return;
    container.dataset.liFilterHidden = "1";
    container.dataset.liFilterReason = reason;
    container.classList.add("li-filter-hidden");
    hiddenCount++;
    if (hiddenCount % 5 === 0) {
      // report the hidden count to the popup (best effort)
      try {
        chrome.storage.local.set({ hiddenCount });
      } catch (e) {}
    }
  }

  // Cache of normalized headers (computed once).
  let normalizedHeaders = null;
  function getNormalizedHeaders() {
    if (!normalizedHeaders) {
      normalizedHeaders = settings.recommendedHeaders
        .map((h) => normalize(h))
        .filter(Boolean);
    }
    return normalizedHeaders;
  }

  // Anchors for finding posts. Strategy: every post in the feed has an author
  // link (/in/ for people, /company/ for pages). Walk up from that link to the
  // post container. This catches EVERY post (including normal ones), not just
  // "Recommended" ones.
  function collectCandidateContainers(root) {
    const containers = new Set();
    const scope =
      root.nodeType === Node.ELEMENT_NODE || root === document ? root : document;
    if (!scope.querySelectorAll) return containers;

    const feedRoot = getFeedRoot();

    // Anchor 1: direct containers (classic layout / has data-urn).
    const q =
      ".feed-shared-update-v2, .fie-impression-container, [data-id^='urn:li:activity'], [data-urn^='urn:li:activity'], li.occludable-update";
    scope.querySelectorAll(q).forEach((el) => containers.add(el));
    if (scope.matches && scope.matches(q)) containers.add(scope);

    // Anchor 2 (primary, for new SDUI): every author link → post container.
    const actorLinks = scope.querySelectorAll(
      "a[href*='/in/'], a[href*='/company/'], a[href*='/school/']"
    );
    actorLinks.forEach((link) => {
      // only consider links inside the feed (skip sidebar, header...).
      if (feedRoot && !feedRoot.contains(link)) return;
      const c = getPostContainer(link);
      if (c) containers.add(c);
    });

    // Anchor 3: by the post's header text ("Recommended for you"...).
    const headers = getNormalizedHeaders();
    const walkerRoot =
      scope.nodeType === Node.ELEMENT_NODE ? scope : document.body;
    if (walkerRoot) {
      const walker = document.createTreeWalker(walkerRoot, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const t = node.nodeValue;
          if (!t) return NodeFilter.FILTER_REJECT;
          const len = t.length;
          if (len < 4 || len > 40) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      let textNode;
      while ((textNode = walker.nextNode())) {
        const nt = normalize(textNode.nodeValue);
        if (!nt) continue;
        for (const h of headers) {
          if (nt === h || nt.includes(h)) {
            const c = getPostContainer(textNode.parentElement);
            if (c) containers.add(c);
            break;
          }
        }
      }
    }

    return containers;
  }

  function scan(root = document) {
    if (!settings.enabled) return;
    const containers = collectCandidateContainers(root);
    containers.forEach((c) => {
      if (c.dataset.liFilterHidden === "1") return;
      const reason = reasonToHide(c);
      if (reason) {
        hideContainer(c, reason);
        console.debug(LOG_PREFIX, "hidden →", reason);
      }
    });
  }

  // Re-scan all existing posts (e.g. when toggled on/off or settings change).
  function rescanAll() {
    // clear previous hidden state so posts are re-evaluated
    document
      .querySelectorAll("[data-li-filter-hidden='1']")
      .forEach((el) => {
        el.classList.remove("li-filter-hidden");
        delete el.dataset.liFilterHidden;
        delete el.dataset.liFilterReason;
      });
    hiddenCount = 0;
    scan(document);
  }

  // ---- Observer ---------------------------------------------------------
  let scanScheduled = false;
  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    requestAnimationFrame(() => {
      scanScheduled = false;
      scan(document);
    });
  }

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.addedNodes && m.addedNodes.length) {
        scheduleScan();
        return;
      }
    }
  });

  function startObserver() {
    observer.observe(document.body, { childList: true, subtree: true });
  }

  // ---- Load settings & bootstrap ----------------------------------------
  function loadSettings(cb) {
    try {
      chrome.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
        settings = { ...DEFAULT_SETTINGS, ...stored };
        normalizedHeaders = null; // invalidate cache
        compiledSpam = null; // invalidate cache
        cb && cb();
      });
    } catch (e) {
      settings = { ...DEFAULT_SETTINGS };
      cb && cb();
    }
  }

  // Listen for settings changes from the popup → re-scan immediately.
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "sync") return;
      loadSettings(() => rescanAll());
    });
  } catch (e) {}

  function init() {
    loadSettings(() => {
      scan(document);
      startObserver();
      // re-scan a few times after load (the feed loads asynchronously)
      setTimeout(() => scan(document), 1500);
      setTimeout(() => scan(document), 4000);
    });
  }

  if (document.body) init();
  else document.addEventListener("DOMContentLoaded", init);
})();
