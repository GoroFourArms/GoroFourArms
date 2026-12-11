// ==UserScript==
// @name         P Merger & Reader DOM Cleaner
// @namespace    Violentmonkey Scripts
// @version      3.15.0
// @description  Converts headings to divs, unwraps nested wrappers, removes Woopread play buttons, and merges adjacent paragraphs up to 5 sentences without merging back-to-back quotes or altering text nodes.
// @match        https://woopread.com/series/*
// @match        https://dreamy-translations.com/novel/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// ==/UserScript==

(function () {
    "use strict";

    const DOMAIN = location.hostname.replace(/^www\./, "");
    const MAX_SENTENCES = 5;
    const SITE_PREFIX = "pMergerSite_";
    const UI_OVERLAY_ID = "pm-overlay";
    const UI_TOAST_ID = "pm-toast";
    const EXCLUDED_ANCESTOR_SELECTOR = "header,button";
    const PROTECTED_BUTTON_SELECTOR = "button";
    const BLOCK_TAGS = new Set(["P", "DIV", "ARTICLE", "SECTION", "LI", "BLOCKQUOTE"]);

    const CLEANER_CONFIG = {
        maxWrapperChildElements: 4,
        contentChildSelector: ":scope > p, :scope > span, :scope > div, :scope > blockquote",
        excludedWrapperTags: new Set([
            "BODY",
            "HTML",
            "MAIN",
            "ARTICLE",
            "SECTION",
            "HEADER",
            "FOOTER",
            "NAV",
            "ASIDE"
        ]),
        blockedDescendantSelector: "input, textarea, select, form, table, video, audio, canvas, svg, pre, code"
    };

    const DEFAULT_CONFIG = {
        reader: "",
        text: ""
    };

    let config = null;
    let activeReaderRoot = null;
    let winningTagCache = new WeakMap();
    let deferredExternalMutations = [];
    let lastUrl = location.href;
    let observer = null;
    let runTimer = null;
    let running = false;
    let ownMutationDepth = 0;

    // --------------------------------------------------
    // Configuration & storage
    // --------------------------------------------------

    function clone(value) {
        return JSON.parse(JSON.stringify(value));
    }

    function isValidSelector(selector) {
        if (!selector || !String(selector).trim()) return true;
        try {
            document.createDocumentFragment().querySelectorAll(String(selector).trim());
            return true;
        } catch {
            return false;
        }
    }

    function normalizeConfig(raw) {
        const merged = { ...clone(DEFAULT_CONFIG), ...(raw || {}) };
        delete merged.childMerge;
        delete merged.maxSentences;
        delete merged.junk;
        delete merged.protect;
        delete merged.junkKeywords;

        for (const key of ["reader", "text"]) {
            merged[key] = String(merged[key] ?? "").trim();
        }
        return merged;
    }

    function siteKey() {
        return SITE_PREFIX + DOMAIN;
    }

    function loadSiteConfig() {
        return GM_getValue(siteKey(), null);
    }

    function saveSiteConfig(value) {
        GM_setValue(siteKey(), normalizeConfig(value));
    }

    function detectSiteConfig() {
        const root = detectReader();
        return normalizeConfig({
            reader: root === document.body ? "" : uniqueSelector(root),
            text: detectTextSelector(root),
            manualFields: [],
            detectedAt: Date.now()
        });
    }

    function getActiveConfig() {
        let saved = loadSiteConfig();
        if (!saved) {
            saved = detectSiteConfig();
            saveSiteConfig(saved);
        }
        return normalizeConfig(saved);
    }

    function getReaderSelector() {
        return config?.reader || "";
    }

    function getTextSelector() {
        return config?.text || "";
    }

    // --------------------------------------------------
    // DOM & protection helpers
    // --------------------------------------------------

    function normalizeText(value) {
        return String(value || "")
            .replace(/\u00a0/g, " ")
            .replace(/\s+/g, " ")
            .trim();
    }

    function meaningful(element) {
        return normalizeText(element?.textContent).length >= 3;
    }

    function safeQuery(root, selector) {
        if (!root?.querySelectorAll || !selector) return [];
        try {
            return Array.from(root.querySelectorAll(selector));
        } catch (error) {
            console.warn("[Reader Cleaner] Invalid selector:", selector, error);
            return [];
        }
    }

    function isInOwnUI(element) {
        return Boolean(element?.closest?.(`#${UI_OVERLAY_ID}, #${UI_TOAST_ID}`));
    }

    function isWoopreadDomain() {
        return DOMAIN === "woopread.com" || DOMAIN.endsWith(".woopread.com");
    }

    function isWoopreadPlayButton(element) {
        if (!isWoopreadDomain()) return false;
        if (!(element instanceof Element) || element.tagName !== "BUTTON") return false;
        return /^Play from paragraph(?:\s|$)/i.test(element.getAttribute("aria-label") || "");
    }

    function removeWoopreadPlayButtons(container) {
        if (!(container instanceof Element) || !container.isConnected) return;
        for (const button of Array.from(container.querySelectorAll("button"))) {
            if (isWoopreadPlayButton(button)) button.remove();
        }
    }

    function removeWoopreadPlayButtonsInRoot(root) {
        if (!(root instanceof Element) || !root.isConnected) return;
        if (isWoopreadPlayButton(root)) {
            root.remove();
            return;
        }
        removeWoopreadPlayButtons(root);
    }

    function isProtected(element) {
        if (!(element instanceof Element)) return false;
        if (isWoopreadPlayButton(element)) return false;
        return isInOwnUI(element);
    }

    function containsProtected(element) {
        if (!(element instanceof Element)) return false;
        if (isProtected(element)) return true;
        return safeQuery(element, PROTECTED_BUTTON_SELECTOR).some((button) => !isWoopreadPlayButton(button));
    }

    function isLeafCandidateBlock(element) {
        return !Array.from(element.children).some((child) => BLOCK_TAGS.has(child.tagName));
    }

    function isStandaloneSeparatorText(value) {
        const normalized = normalizeText(value);
        if (!normalized || normalized.length > 60) return false;
        if (/[A-Za-z0-9]/.test(normalized)) return false;
        return /^(?:(?:\*\s*){2,}|(?:-\s*){2,}|(?:_\s*){2,}|(?:=\s*){2,}|(?:~\s*){2,}|(?:•\s*){2,}|(?:·\s*){2,})$/.test(
            normalized
        );
    }

    function isStandaloneSeparator(element) {
        if (!(element instanceof Element)) return false;
        if (!isLeafCandidateBlock(element)) return false;
        return isStandaloneSeparatorText(element.textContent);
    }

    function isExcludedContentElement(element) {
        return isStandaloneSeparator(element);
    }

    function isExcludedElement(element, scopeRoot = null) {
        if (!(element instanceof Element) || !element.isConnected) return true;
        if (scopeRoot && !scopeRoot.contains(element)) return true;
        if (isProtected(element)) return true;
        return Boolean(element.closest(EXCLUDED_ANCESTOR_SELECTOR));
    }

    // --------------------------------------------------
    // Sequential cleanup & sentence merger
    // --------------------------------------------------

    function headersToDivs(root = document.body) {
        if (!root) return 0;

        let converted = 0;
        const headers = [...root.querySelectorAll("h1, h2, h3, h4, h5, h6")];

        for (const heading of headers) {
            if (!heading.parentNode || isProtected(heading)) continue;

            const div = document.createElement("div");
            for (const attr of heading.attributes) {
                div.setAttribute(attr.name, attr.value);
            }
            while (heading.firstChild) {
                div.appendChild(heading.firstChild);
            }
            heading.parentNode.replaceChild(div, heading);
            converted++;
        }

        return converted;
    }

    function isSafeWrapper(el) {
        if (!el || !el.parentElement || isProtected(el)) return false;
        if (!["DIV", "SPAN"].includes(el.tagName)) return false;
        if (CLEANER_CONFIG.excludedWrapperTags.has(el.tagName)) return false;
        if (el.id) return false;

        const childElements = [...el.children];
        if (childElements.length === 0 || childElements.length > CLEANER_CONFIG.maxWrapperChildElements) {
            return false;
        }

        const hasText = el.textContent && el.textContent.trim().length > 0;
        if (!hasText) return false;

        if (el.querySelector(CLEANER_CONFIG.blockedDescendantSelector)) {
            return false;
        }

        return true;
    }

    function unwrapGenericWrappers(root = document.body) {
        if (!root) return 0;

        let unwrapped = 0;
        const candidates = [...root.querySelectorAll("div, span")].reverse();

        for (const el of candidates) {
            if (!isSafeWrapper(el)) continue;

            const parent = el.parentNode;
            if (!parent) continue;

            if (el.classList.length > 0) {
                el.querySelectorAll(CLEANER_CONFIG.contentChildSelector).forEach((child) => {
                    if (!child.matches('button, [role="button"]') && !isProtected(child)) {
                        child.classList.add(...el.classList);
                    }
                });
            }

            while (el.firstChild) {
                parent.insertBefore(el.firstChild, el);
            }
            el.remove();
            unwrapped++;
        }

        return unwrapped;
    }

    function isQuotedDialogueText(value) {
        const text = normalizeText(value);
        if (!text) return false;

        if (/^(?:[-–—])\s*["“«「『‘']/.test(text)) {
            return true;
        }

        if (/^["“«「『]/.test(text)) {
            return true;
        }

        if (/^(?:‘|'(?![a-z]{1,2}\b))/.test(text)) {
            return true;
        }

        return false;
    }

    function countSentences(value) {
        const text = normalizeText(value);
        if (!text) return 0;

        const protectedText = text.replace(/\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e)\./gi, (match) =>
            match.replace(/\./g, "\u0000")
        );

        const matches = protectedText.match(/[.!?…]+(?:["'”’»」』)\]]+)?(?=\s|$)/g);
        return Math.max(1, matches?.length || 1);
    }

    function appendElementContent(targetEl, sourceEl) {
        const targetEndsSpace = /\s$/.test(targetEl.textContent || "");
        const sourceStartsSpace = /^\s/.test(sourceEl.textContent || "");
        if (targetEl.textContent && !targetEndsSpace && sourceEl.textContent && !sourceStartsSpace) {
            targetEl.appendChild(document.createTextNode(" "));
        }
        while (sourceEl.firstChild) {
            targetEl.appendChild(sourceEl.firstChild);
        }
        for (const cls of sourceEl.classList) {
            targetEl.classList.add(cls);
        }
    }

    function mergeParagraphsToMaxSentences(scopeRoot, maxSentences = MAX_SENTENCES) {
        if (!(scopeRoot instanceof Element) || !scopeRoot.isConnected) return 0;

        const candidates = getEligibleCandidatesInScope(scopeRoot).filter(
            (el) => el.isConnected && !isProtected(el) && !isExcludedContentElement(el)
        );
        if (candidates.length < 2) return 0;

        let merges = 0;
        let group = [];
        let groupSentences = 0;

        const flushGroup = () => {
            if (group.length > 1) {
                const target = group[0];
                const parent = target.parentElement;
                if (parent) {
                    for (let i = 1; i < group.length; i++) {
                        const source = group[i];
                        if (!source.isConnected || source.parentElement !== parent) continue;
                        if (isProtected(source) || isExcludedContentElement(source)) continue;
                        appendElementContent(target, source);
                        source.remove();
                    }
                    merges++;
                }
            }
            group = [];
            groupSentences = 0;
        };

        for (const el of candidates) {
            if (!el.isConnected || isProtected(el) || isExcludedContentElement(el)) {
                flushGroup();
                continue;
            }

            const sentences = countSentences(el.textContent);
            if (sentences > maxSentences) {
                flushGroup();
                continue;
            }

            if (!group.length) {
                group = [el];
                groupSentences = sentences;
                continue;
            }

            const prev = group[group.length - 1];
            const adjacent = prev.parentElement === el.parentElement && prev.nextElementSibling === el;
            const bothQuotedDialogue = isQuotedDialogueText(prev.textContent) && isQuotedDialogueText(el.textContent);

            if (adjacent && !bothQuotedDialogue && groupSentences + sentences <= maxSentences) {
                group.push(el);
                groupSentences += sentences;
            } else {
                flushGroup();
                group = [el];
                groupSentences = sentences;
            }
        }

        flushGroup();
        return merges;
    }

    function runSequentialCleanup(scopeRoot) {
        const targetScope = scopeRoot && scopeRoot.isConnected ? scopeRoot : document.body;
        if (!targetScope) {
            return { headers: 0, unwrapped: 0, merged: 0 };
        }

        // Step 1: Convert headings to divs
        const headers = headersToDivs(targetScope);
        // Step 2: Unwrap nested wrappers and copy classes to content children
        const unwrapped = unwrapGenericWrappers(targetScope);
        // Step 3: Remove Woopread play buttons inside reader
        removeWoopreadPlayButtonsInRoot(targetScope);
        // Step 4: Merge adjacent eligible paragraphs up to MAX_SENTENCES (5) without merging back-to-back quotes or altering text nodes
        const merged = mergeParagraphsToMaxSentences(targetScope, MAX_SENTENCES);

        return { headers, unwrapped, merged };
    }

    // --------------------------------------------------
    // Observer & navigation lifecycle
    // --------------------------------------------------

    function handleMutationBatch(mutations, { allowSchedule = true } = {}) {
        if (ownMutationDepth > 0) return;
        let relevant = false;
        for (const mutation of mutations) {
            if (isRelevantMutation(mutation)) relevant = true;
        }
        if (relevant && allowSchedule && !running) {
            schedulePass(300);
        }
    }

    function flushPendingMutations({ allowSchedule = !running } = {}) {
        if (!observer) return;
        const pending = observer.takeRecords();
        if (!pending.length || ownMutationDepth !== 0) return;

        if (running) {
            deferredExternalMutations.push(...pending);
        } else {
            handleMutationBatch(pending, { allowSchedule });
        }
    }

    function flushDeferredExternalMutations() {
        if (running || ownMutationDepth > 0 || !deferredExternalMutations.length) return;
        const batch = deferredExternalMutations.splice(0, deferredExternalMutations.length);
        handleMutationBatch(batch, { allowSchedule: true });
    }

    function withoutObserver(fn) {
        flushPendingMutations({ allowSchedule: !running });
        ownMutationDepth++;
        try {
            return fn();
        } finally {
            ownMutationDepth = Math.max(0, ownMutationDepth - 1);
            if (ownMutationDepth === 0 && observer) {
                observer.takeRecords();
            }
        }
    }

    function resetForNavigation() {
        if (location.href === lastUrl) return;
        lastUrl = location.href;
        activeReaderRoot = null;
        winningTagCache = new WeakMap();
        deferredExternalMutations = [];
    }

    function hookNavigation() {
        for (const methodName of ["pushState", "replaceState"]) {
            const original = history[methodName];
            if (typeof original !== "function") continue;

            history[methodName] = function (...args) {
                const result = original.apply(this, args);
                resetForNavigation();
                schedulePass(300);
                return result;
            };
        }
        window.addEventListener("popstate", () => {
            resetForNavigation();
            schedulePass(300);
        });
    }

    // --------------------------------------------------
    // Reader & candidate selection
    // --------------------------------------------------

    function uniqueSelector(element) {
        if (!(element instanceof Element)) return "";
        if (element.id && !/\d{5,}/.test(element.id)) return `#${CSS.escape(element.id)}`;

        const parts = [];
        let current = element;

        while (current && current !== document.documentElement) {
            let part = current.tagName.toLowerCase();
            const classes = Array.from(current.classList)
                .filter((cls) => /^[a-zA-Z0-9_-]+$/.test(cls) && !cls.includes("/") && !cls.includes(":"))
                .slice(0, 2);
            if (classes.length) part += "." + classes.map(CSS.escape).join(".");

            const parent = current.parentElement;
            if (parent) {
                const sameTag = Array.from(parent.children).filter((child) => child.tagName === current.tagName);
                if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(current) + 1})`;
            }

            parts.unshift(part);
            const selector = parts.join(" > ");
            try {
                if (document.querySelectorAll(selector).length === 1) return selector;
            } catch {}
            current = parent;
        }

        return parts.join(" > ");
    }

    function scoreReader(element) {
        if (!element || isProtected(element)) return -1;
        const textLength = normalizeText(element.textContent).length;
        if (textLength < 150) return -1;

        const paragraphs = element.querySelectorAll("p").length;
        const blocks = element.querySelectorAll("p,div,li,blockquote").length;
        const links = element.querySelectorAll("a").length;
        const buttons = element.querySelectorAll("button").length;
        const linkDensity = textLength > 0 ? (links * 25) / textLength : 1;

        let score = Math.min(paragraphs * 4, 80) + Math.min(textLength / 250, 40);
        score -= links * 1.2 + buttons * 3 + linkDensity * 20;
        if (blocks > 80) score -= (blocks - 80) * 0.6;
        if (["ARTICLE", "MAIN"].includes(element.tagName)) score += 20;
        return score;
    }

    function pickBestReader(candidates) {
        let best = null;
        let bestScore = -1;
        for (const element of candidates) {
            const score = scoreReader(element);
            if (score > bestScore) {
                best = element;
                bestScore = score;
            }
        }
        return best;
    }

    function detectReader() {
        const preferred = [
            ".read-aloud",
            ".chapter-content",
            ".chapter-container",
            ".chapter-view",
            ".reading-content",
            "#reader-area",
            ".reader-area",
            ".space-y-4",
            "article",
            "main",
            "[role='main']"
        ];

        for (const selector of preferred) {
            const best = pickBestReader(safeQuery(document, selector));
            if (best) return best;
        }

        return pickBestReader(safeQuery(document, "div,section,article")) || document.body;
    }

    function findReader() {
        const selector = getReaderSelector();
        if (selector) {
            if (!isValidSelector(selector)) return null;
            const matches = safeQuery(document, selector).filter(
                (element) => !isProtected(element) && !element.closest(EXCLUDED_ANCESTOR_SELECTOR)
            );
            return matches[0] || null;
        }
        return detectReader();
    }

    function getReaderRoot() {
        if (activeReaderRoot && activeReaderRoot.isConnected && !isProtected(activeReaderRoot)) {
            return activeReaderRoot;
        }
        const detected = findReader();
        if (detected && detected !== document.body && detected.isConnected) {
            activeReaderRoot = detected;
        }
        return detected;
    }

    function getTextCandidates(root) {
        const selectors = ["p", "div", "li", "blockquote"];
        let best = [];

        for (const selector of selectors) {
            const candidates = safeQuery(root, selector).filter(
                (element) =>
                    meaningful(element) &&
                    !containsProtected(element) &&
                    !isExcludedContentElement(element) &&
                    isLeafCandidateBlock(element)
            );
            if (candidates.length > best.length) best = candidates;
        }

        return best;
    }

    function getCandidatesForTag(scopeRoot, tag) {
        if (!(scopeRoot instanceof Element) || !scopeRoot.isConnected || isProtected(scopeRoot) || !tag) {
            return [];
        }
        const normalizedTag = String(tag).toLowerCase();
        if (!["p", "div", "li", "blockquote"].includes(normalizedTag)) return [];

        return safeQuery(scopeRoot, normalizedTag).filter(
            (element) =>
                !isExcludedElement(element, scopeRoot) &&
                !isExcludedContentElement(element) &&
                meaningful(element) &&
                !containsProtected(element) &&
                isLeafCandidateBlock(element)
        );
    }

    function detectTextSelector(root) {
        const candidates = getTextCandidates(root);
        if (candidates.length < 2) return "";

        const counts = new Map();
        for (const element of candidates) {
            const tag = element.tagName.toLowerCase();
            counts.set(tag, (counts.get(tag) || 0) + 1);
        }

        return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
    }

    function refreshWinningAutoTag(root) {
        if (!root || !root.isConnected || root === document.body) return "";
        const tag = detectTextSelector(root);
        winningTagCache.set(root, tag);
        return tag;
    }

    function getWinningAutoTag() {
        const readerRoot = getReaderRoot();
        if (!readerRoot || readerRoot === document.body) return "";
        if (winningTagCache.has(readerRoot)) return winningTagCache.get(readerRoot);
        return refreshWinningAutoTag(readerRoot);
    }

    function isEligibleTextElement(element, scopeRoot = null) {
        if (isExcludedElement(element, scopeRoot) || isExcludedContentElement(element)) return false;
        if (!meaningful(element) || containsProtected(element)) return false;

        const selector = getTextSelector();
        if (selector) {
            if (!isValidSelector(selector)) return false;
            try {
                if (!element.matches(selector)) return false;
                return !Array.from(element.children).some(
                    (child) => child.matches(selector) || safeQuery(child, selector).length > 0
                );
            } catch {
                return false;
            }
        }

        const autoTag = getWinningAutoTag();
        if (autoTag) {
            return element.tagName.toLowerCase() === autoTag && isLeafCandidateBlock(element);
        }

        return ["P", "DIV", "LI", "BLOCKQUOTE"].includes(element.tagName) && isLeafCandidateBlock(element);
    }

    function filterNonNestedTextElements(elements, selector = "") {
        const set = new Set(elements);
        return elements.filter(
            (element) =>
                !Array.from(element.children).some((child) => {
                    if (set.has(child)) return true;
                    if (!selector) return false;
                    try {
                        return safeQuery(child, selector).some((match) => set.has(match));
                    } catch {
                        return false;
                    }
                })
        );
    }

    function getEligibleCandidatesInScope(scopeRoot) {
        if (!(scopeRoot instanceof Element) || isProtected(scopeRoot)) return [];
        const selector = getTextSelector();

        if (selector) {
            if (!isValidSelector(selector)) return [];
            const selected = safeQuery(scopeRoot, selector).filter((element) =>
                isEligibleTextElement(element, scopeRoot)
            );
            return filterNonNestedTextElements(selected, selector);
        }

        const autoTag = getWinningAutoTag();
        if (autoTag) return getCandidatesForTag(scopeRoot, autoTag);

        return getTextCandidates(scopeRoot).filter((element) => !isExcludedElement(element, scopeRoot));
    }

    // --------------------------------------------------
    // Toast & manual cleanup
    // --------------------------------------------------

    function showToast(message) {
        document.getElementById(UI_TOAST_ID)?.remove();
        const toast = document.createElement("div");
        toast.id = UI_TOAST_ID;
        toast.textContent = message;
        withoutObserver(() => document.body.appendChild(toast));
        setTimeout(() => withoutObserver(() => toast.remove()), 2800);
    }

    function applyManualCleanup() {
        config = getActiveConfig();
        const customReaderSel = getReaderSelector();
        if (customReaderSel && !isValidSelector(customReaderSel)) {
            showToast("Reader Cleaner: Configured reader selector is invalid.");
            return;
        }

        const root = findReader();
        if (!root || root === document.body) {
            showToast(
                customReaderSel
                    ? "Reader Cleaner: Configured reader selector matched no element."
                    : "Reader Cleaner: Could not identify the reader container."
            );
            return;
        }

        activeReaderRoot = root.isConnected ? root : null;

        const customTextSel = getTextSelector();
        if (customTextSel && !isValidSelector(customTextSel)) {
            showToast("Reader Cleaner: Text selector is invalid.");
            return;
        }
        if (customTextSel && !safeQuery(root, customTextSel).length) {
            showToast("Reader Cleaner: Configured text selector matched no elements in reader.");
            return;
        }

        let stats = null;
        withoutObserver(() => {
            stats = runSequentialCleanup(root);
        });

        showToast(
            `Reader Cleaner: ${stats.headers} headers->div, ${stats.unwrapped} unwrapped, ${stats.merged} merged.`
        );
    }

    // --------------------------------------------------
    // Unified UI panel
    // --------------------------------------------------

    GM_addStyle(`
        #${UI_OVERLAY_ID}{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.78);display:flex;align-items:center;justify-content:center;font-family:Arial,sans-serif}
        #pm-panel{background:#18191a;color:#e4e6eb;width:520px;max-width:94vw;max-height:90vh;overflow-y:auto;padding:22px;border:1px solid #444;border-radius:12px;box-sizing:border-box}
        #pm-panel h2{margin:0 0 8px}
        #pm-panel label{display:block;margin-top:13px;font-size:13px;color:#c7c9cc}
        #pm-panel input,#pm-panel textarea,#pm-panel select{display:block;width:100%;box-sizing:border-box;margin-top:6px;padding:9px;color:#eee;background:#242526;border:1px solid #444;border-radius:6px}
        #pm-panel textarea{resize:vertical;min-height:55px}
        .pm-detected{color:#9aa4b8;font-size:11px;margin-top:4px;word-break:break-all}
        .pm-buttons{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:20px}
        .pm-buttons button{padding:9px 13px;border:0;border-radius:6px;cursor:pointer;background:#34373d;color:white}
        .pm-buttons .primary{background:#287de0}
        .pm-buttons .accent{background:#2f855a}
        #pm-site{color:#70aaff;font-size:12px;margin-bottom:14px}
        #${UI_TOAST_ID}{position:fixed;z-index:2147483001;bottom:20px;right:20px;background:#287de0;color:white;padding:11px 16px;border-radius:8px;font:14px Arial,sans-serif}
    `);

    function openUnifiedPanel() {
        if (document.getElementById(UI_OVERLAY_ID)) return;

        const workingConfig = getActiveConfig();
        const autoDetected = detectSiteConfig();

        const overlay = document.createElement("div");
        overlay.id = UI_OVERLAY_ID;
        overlay.innerHTML = `
            <div id="pm-panel">
                <h2>Reader DOM Cleaner</h2>
                <div id="pm-site"></div>
                <label>Reader selector (shared)<input id="pm-reader" placeholder="Automatic detection"></label>
                <div class="pm-detected" id="pm-detected-reader"></div>
                <label>Text selector (shared)<input id="pm-text" placeholder="Automatic detection"></label>
                <div class="pm-detected" id="pm-detected-text"></div>
                <div class="pm-buttons">
                    <button id="pm-detect" type="button">Detect</button>
                    <button class="accent" id="pm-apply" type="button">Apply</button>
                    <button id="pm-cancel" type="button">Cancel</button>
                    <button class="primary" id="pm-save" type="button">Save</button>
                </div>
            </div>`;
        withoutObserver(() => document.body.appendChild(overlay));
        overlay.querySelector("#pm-site").textContent = `${DOMAIN} (Per site · Max ${MAX_SENTENCES} sentences)`;
        overlay.querySelector("#pm-detected-reader").textContent =
            `Auto-detected reader: ${autoDetected.reader || "none (body fallback)"}`;
        overlay.querySelector("#pm-detected-text").textContent =
            `Auto-detected text: ${autoDetected.text || "none (candidate scan)"}`;

        const fields = {
            reader: "pm-reader",
            text: "pm-text"
        };

        const originalValues = {};
        const manualFields = new Set(workingConfig.manualFields || []);

        function fillFields(value) {
            for (const [key, id] of Object.entries(fields)) {
                const input = overlay.querySelector("#" + id);
                input.value = value[key] ?? "";
                originalValues[key] = input.value;
            }
        }

        function readFields() {
            const result = {};
            for (const [key, id] of Object.entries(fields)) {
                const input = overlay.querySelector("#" + id);
                result[key] = input.value.trim();
            }
            return result;
        }

        function validateFormSelectors(values) {
            for (const key of ["reader", "text"]) {
                if (!isValidSelector(values[key])) {
                    showToast(`Reader Cleaner: Invalid CSS selector in ${key}.`);
                    return false;
                }
            }
            return true;
        }

        function commitFormConfig(values) {
            for (const key of Object.keys(fields)) {
                if (String(values[key]) !== originalValues[key]) manualFields.add(key);
            }
            values.manualFields = Array.from(manualFields);
            saveSiteConfig(values);
            config = normalizeConfig(values);
        }

        function closePanel() {
            withoutObserver(() => overlay.remove());
        }

        fillFields(workingConfig);

        overlay.querySelector("#pm-detect").addEventListener("click", () => {
            const detected = detectSiteConfig();
            for (const key of ["reader", "text"]) {
                if (!manualFields.has(key)) workingConfig[key] = detected[key];
            }
            overlay.querySelector("#pm-detected-reader").textContent =
                `Auto-detected reader: ${detected.reader || "none (body fallback)"}`;
            overlay.querySelector("#pm-detected-text").textContent =
                `Auto-detected text: ${detected.text || "none (candidate scan)"}`;
            fillFields(workingConfig);
            showToast("Reader Cleaner: Detected reader and text selectors.");
        });

        overlay.querySelector("#pm-apply").addEventListener("click", () => {
            const values = readFields();
            if (!validateFormSelectors(values)) return;
            commitFormConfig(values);
            closePanel();
            applyManualCleanup();
        });

        overlay.querySelector("#pm-cancel").addEventListener("click", closePanel);
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) closePanel();
        });

        overlay.querySelector("#pm-save").addEventListener("click", () => {
            const values = readFields();
            if (!validateFormSelectors(values)) return;
            const previousConfig = normalizeConfig(config || getActiveConfig());
            const nextConfig = normalizeConfig(values);
            commitFormConfig(values);
            closePanel();

            const selectorsChanged =
                previousConfig.reader !== nextConfig.reader || previousConfig.text !== nextConfig.text;

            if (selectorsChanged) {
                activeReaderRoot = null;
                winningTagCache = new WeakMap();
                schedulePass(100);
            }
            showToast("Reader Cleaner: Settings saved.");
        });
    }

    // --------------------------------------------------
    // Dynamic updates & runner
    // --------------------------------------------------

    function isRelevantMutation(mutation) {
        if (mutation.type === "characterData") {
            const parent = mutation.target?.parentElement;
            return Boolean(parent && !isProtected(parent) && isEligibleTextElement(parent));
        }

        if (mutation.type === "childList") {
            for (const node of mutation.addedNodes) {
                if (node instanceof Element && !isProtected(node)) {
                    if (
                        isEligibleTextElement(node) ||
                        getEligibleCandidatesInScope(node).length > 0 ||
                        node.querySelector("h1, h2, h3, h4, h5, h6, div, span")
                    ) {
                        return true;
                    }
                } else if (
                    node?.nodeType === Node.TEXT_NODE &&
                    node.parentElement &&
                    !isProtected(node.parentElement)
                ) {
                    if (isEligibleTextElement(node.parentElement)) return true;
                }
            }
            if (mutation.removedNodes.length && mutation.target instanceof Element && !isProtected(mutation.target)) {
                return true;
            }
        }

        return false;
    }

    function runAutomaticPass() {
        if (running || !document.body) return;
        running = true;

        try {
            resetForNavigation();
            config = getActiveConfig();
            flushPendingMutations({ allowSchedule: false });

            const root = findReader();
            activeReaderRoot = root && root !== document.body ? root : null;
            const targetScope = root && root !== document.body && meaningful(root) ? root : document.body;

            withoutObserver(() => {
                runSequentialCleanup(targetScope);
            });
        } catch (error) {
            console.error("[Reader Cleaner] Automatic pass failed:", error);
        } finally {
            running = false;
            flushDeferredExternalMutations();
        }
    }

    function schedulePass(delay = 250) {
        clearTimeout(runTimer);
        runTimer = setTimeout(() => {
            runTimer = null;
            runAutomaticPass();
        }, delay);
    }

    function startObserver() {
        if (observer) return;
        const target = document.body || document.documentElement;
        if (!target) return;

        observer = new MutationObserver((mutations) => handleMutationBatch(mutations, { allowSchedule: true }));
        observer.observe(target, { childList: true, characterData: true, subtree: true });
    }

    GM_registerMenuCommand("⚙ Reader DOM Cleaner", openUnifiedPanel);
    hookNavigation();
    startObserver();

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => schedulePass(200), { once: true });
    } else {
        schedulePass(200);
    }
    window.addEventListener("load", () => schedulePass(400), { once: true });
})();
