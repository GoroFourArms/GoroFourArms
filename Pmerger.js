// ==UserScript==
// @name         P Merger
// @namespace    Violentmonkey Scripts
// @version      3.13.1
// @description  Groups adjacent paragraphs for smoother Read Aloud playback with unified reader/text selectors and one control panel
// @match        *://*.woopread.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// @grant        GM_setClipboard
// ==/UserScript==

(function () {
    "use strict";

    const DOMAIN = location.hostname.replace(/^www\./, "");
    const MAX_SENTENCES = 5;
    const SITE_PREFIX = "pMergerSite_";
    const UI_OVERLAY_ID = "pm-overlay";
    const UI_TOAST_ID = "pm-toast";
    const EXCLUDED_ANCESTOR_SELECTOR = "h1,h2,h3,h4,h5,h6,header,[role='heading'],button";
    const PROTECTED_BUTTON_SELECTOR = "button";
    const BLOCK_TAGS = new Set(["P", "DIV", "ARTICLE", "SECTION", "LI", "BLOCKQUOTE"]);
    const WRAPPER_TAGS = new Set(["DIV", "ARTICLE", "SECTION"]);
    const ALLOWED_WRAPPER_EXTRAS = new Set(["BUTTON", "SPAN", "SVG"]);
    const SPEECH_VERB_RE =
        /\b(?:said|asked|replied|answered|whispered|shouted|yelled|muttered|murmured|exclaimed|cried|sobbed|sighed|groaned|snapped|retorted|remarked|added|continued|interrupted|called|demanded|agreed|argued|admitted|warned)\b/i;

    const DEFAULT_CONFIG = {
        reader: "",
        text: ""
    };

    let config = null;
    let originalRoot = null;
    let modifiedRoot = null;
    let activeReaderRoot = null;
    let processedElements = new WeakSet();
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
            console.warn("[P Merger] Invalid selector:", selector, error);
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

    function isItemProtected(item) {
        if (!item) return false;
        return containsProtected(item.sibling) || containsProtected(item.textElement);
    }

    function isLeafCandidateBlock(element) {
        return !Array.from(element.children).some((child) => BLOCK_TAGS.has(child.tagName));
    }

    function isHeadingElement(element) {
        if (!(element instanceof Element)) return false;
        if (/^H[1-6]$/.test(element.tagName) || element.getAttribute("role") === "heading") {
            return true;
        }
        return Boolean(element.closest("h1,h2,h3,h4,h5,h6,[role='heading']"));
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
        return isHeadingElement(element) || isStandaloneSeparator(element);
    }

    function isExcludedElement(element, scopeRoot = null) {
        if (!(element instanceof Element) || !element.isConnected) return true;
        if (scopeRoot && !scopeRoot.contains(element)) return true;
        if (isProtected(element)) return true;
        return Boolean(element.closest(EXCLUDED_ANCESTOR_SELECTOR));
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
        processedElements = new WeakSet();
        winningTagCache = new WeakMap();
        deferredExternalMutations = [];
        originalRoot = null;
        modifiedRoot = null;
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

    function getSingleParagraphWrapper(element, scopeRoot = null) {
        if (isExcludedElement(element, scopeRoot) || !WRAPPER_TAGS.has(element.tagName)) return null;

        const paragraphs = Array.from(element.children).filter((child) => child.tagName === "P");
        if (paragraphs.length !== 1) return null;

        const p = paragraphs[0];
        if (!meaningful(p) || containsProtected(p) || isExcludedContentElement(p)) return null;

        const hasDisallowedChild = Array.from(element.children).some(
            (child) => child !== p && !ALLOWED_WRAPPER_EXTRAS.has(child.tagName)
        );
        if (hasDisallowedChild) return null;

        return { wrapper: element, paragraph: p };
    }

    function getWrappedParagraphPair(element, scopeRoot = null) {
        if (!(element instanceof Element) || !element.isConnected) return null;

        if (element.tagName === "P") {
            const parent = element.parentElement;
            if (!parent || parent === scopeRoot || parent === document.body) return null;
            const wrapped = getSingleParagraphWrapper(parent, scopeRoot);
            return wrapped && wrapped.paragraph === element ? wrapped : null;
        }

        return getSingleParagraphWrapper(element, scopeRoot);
    }

    function toMergeItem(element, scopeRoot = null) {
        const wrapped = getWrappedParagraphPair(element, scopeRoot);
        if (wrapped && wrapped.wrapper.parentElement) {
            return {
                keyElement: wrapped.wrapper,
                textElement: wrapped.paragraph,
                parent: wrapped.wrapper.parentElement,
                sibling: wrapped.wrapper,
                isWrapped: true
            };
        }

        return {
            keyElement: element,
            textElement: element,
            parent: element.parentElement,
            sibling: element,
            isWrapped: false
        };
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

    function getMergeItemsInContainer(root, { minCount = 1 } = {}) {
        if (!(root instanceof Element) || !root.isConnected || isProtected(root)) return [];
        const selector = getTextSelector();

        if (selector) {
            if (!isValidSelector(selector)) return [];
            const matched = safeQuery(root, selector);
            if (!matched.length) return [];

            const selected = matched.filter((element) => isEligibleTextElement(element, root));
            const filtered = filterNonNestedTextElements(selected, selector);
            if (filtered.length < minCount) return [];
            return filtered.map((element) => toMergeItem(element, root));
        }

        const autoTag = getWinningAutoTag();
        const candidates = autoTag
            ? getCandidatesForTag(root, autoTag)
            : getTextCandidates(root).filter((element) => !isExcludedElement(element, root));

        if (candidates.length < minCount) return [];
        return candidates.map((element) => toMergeItem(element, root));
    }

    function getTextElements(root) {
        if (!getTextSelector()) {
            const targetRoot = root && root !== document.body && root.isConnected ? root : getReaderRoot();
            if (targetRoot && targetRoot !== document.body && targetRoot.isConnected) {
                activeReaderRoot = targetRoot;
                refreshWinningAutoTag(targetRoot);
            }
        }
        return getMergeItemsInContainer(root, { minCount: 2 });
    }

    // --------------------------------------------------
    // Classification & sentence counting
    // --------------------------------------------------

    function isSpeechAttributionClause(clause) {
        const cleaned = normalizeText(clause);
        if (!cleaned || !SPEECH_VERB_RE.test(cleaned)) return false;
        if (
            /\b(?:then|and|but|so|before|after|while|when|because|turned|walked|left|stood|sat|looked|opened|closed|was|were|is|are)\b/i.test(
                cleaned
            )
        ) {
            return false;
        }
        const words = cleaned
            .replace(/[.!?…]+$/g, "")
            .trim()
            .split(/\s+/)
            .filter(Boolean);
        return words.length >= 2 && words.length <= 5;
    }

    function countSentences(value) {
        const text = normalizeText(value);
        if (!text) return 0;

        const adjustedText = text.replace(
            /([.!?…]+)(["”»」』)\]]+)\s+([^.!?…]+[.!?…]["”»」』)\]]*)(?=\s|$)/g,
            (fullMatch, _punct, closingQuote, followingClause) =>
                isSpeechAttributionClause(followingClause) ? ` ${closingQuote} ${followingClause}` : fullMatch
        );

        const matches = normalizeText(adjustedText).match(/[.!?…]+(?:["'”’»」』)\]]+)?(?=\s|$)/g);
        return Math.max(1, matches?.length || 1);
    }

    function isSignOrLabelNarration(fullText, spanText, beforeContext, afterContext) {
        const cleanedSpan = normalizeText(spanText)
            .replace(/[.!?…]+$/g, "")
            .trim();
        const words = cleanedSpan.split(/\s+/).filter(Boolean);
        const isShortLabel = (words.length > 0 && words.length <= 3 && !/\s/.test(cleanedSpan)) || words.length <= 2;
        if (!isShortLabel) return false;

        const combinedContext = `${beforeContext} ${afterContext}`.toLowerCase();
        if (
            !/\b(?:sign|label|tag|title|heading|button|banner|inscription|word|words|letter|letters|read|reads|written|said|says)\b/.test(
                combinedContext
            )
        ) {
            return false;
        }

        const hasSpeechVerbNearby = SPEECH_VERB_RE.test(beforeContext) || SPEECH_VERB_RE.test(afterContext);
        const isLabelWithNonSpeechLead =
            /\b(?:sign|label|tag|title|inscription)\b/.test(combinedContext) &&
            !/\b(?:said\s+to|whispered|shouted|yelled|asked|replied|muttered|murmured)\b/i.test(fullText);

        return !hasSpeechVerbNearby || isLabelWithNonSpeechLead;
    }

    function isDialogueSpeechSpan(
        spanText,
        beforeContext = "",
        afterContext = "",
        fullText = "",
        isSingleQuote = false
    ) {
        const cleaned = normalizeText(spanText);
        if (!cleaned) return false;

        const beforeTrimmed = String(beforeContext || "").trimEnd();
        const afterTrimmed = String(afterContext || "").trimStart();

        const precedesVerb =
            /\b(?:said|asked|replied|answered|whispered|shouted|yelled|muttered|murmured|exclaimed|cried|sobbed|sighed|groaned|snapped|retorted|remarked|added|continued|interrupted|called|demanded|agreed|argued|admitted|warned)\b[\s,.:;!?]*$/i.test(
                beforeTrimmed
            );
        const followsVerb =
            /^[\s,.:;!?]*\b(?:said|asked|replied|answered|whispered|shouted|yelled|muttered|murmured|exclaimed|cried|sobbed|sighed|groaned|snapped|retorted|remarked|added|continued|interrupted|called|demanded|agreed|argued|admitted|warned)\b/i.test(
                afterTrimmed
            );

        if (precedesVerb || followsVerb) return true;
        if (
            isSignOrLabelNarration(
                fullText || `${beforeContext} ${cleaned} ${afterContext}`,
                cleaned,
                beforeContext,
                afterContext
            )
        ) {
            return false;
        }

        if (isSingleQuote) {
            return /[.!?…]['’]?$/.test(cleaned) || /[.!?…]/.test(cleaned);
        }
        return /[.!?…]["”»」』]?$/.test(cleaned) || /[.!?…]/.test(cleaned);
    }

    function findSingleQuotedSpans(text, openChar, closeChar) {
        const spans = [];
        const len = text.length;
        let i = 0;

        while (i < len) {
            if (text[i] !== openChar) {
                i++;
                continue;
            }

            const prevChar = i > 0 ? text[i - 1] : "";
            const nextChar = i + 1 < len ? text[i + 1] : "";
            const isOpening =
                (i === 0 || /[\s([—–“"«「『]/.test(prevChar)) && Boolean(nextChar) && !/\s/.test(nextChar);

            if (!isOpening) {
                i++;
                continue;
            }

            let closeIdx = -1;
            for (let j = i + 1; j < len; j++) {
                if (text[j] !== closeChar) continue;

                const beforeClose = j > 0 ? text[j - 1] : "";
                const afterClose = j + 1 < len ? text[j + 1] : "";

                if (/[A-Za-z0-9]/.test(beforeClose) && /[A-Za-z]/.test(afterClose)) {
                    continue;
                }

                if (j + 1 === len || /[\s.,;:!?…)\]]/.test(afterClose) || /^[—–-]$/.test(afterClose)) {
                    closeIdx = j;
                    break;
                }
            }

            if (closeIdx > i + 1) {
                spans.push({
                    start: i,
                    end: closeIdx + 1,
                    inner: text.slice(i + 1, closeIdx)
                });
                i = closeIdx + 1;
            } else {
                i++;
            }
        }

        return spans;
    }

    function getBlockType(text) {
        const normalized = normalizeText(text);
        if (!normalized) return "empty";

        if (!isStandaloneSeparatorText(normalized) && /^(?:[-–—])\s*\S/.test(normalized)) {
            const afterDash = normalized.replace(/^(?:[-–—])\s*/, "");
            const hasTrailingNarration = /[.!?…](?:["'”’»」』)\]]+)?\s+(?!(?:[-–—])\s*\S)[A-Za-z“"‘']/.test(afterDash);
            return hasTrailingNarration ? "mixed" : "dialogue";
        }

        if (/^["“«「『]/.test(normalized)) {
            const withoutLeadingQuote = normalized.slice(1).trim();
            const closingIndex = withoutLeadingQuote.search(/["”«»「」『』]/);
            if (closingIndex === -1 || closingIndex >= withoutLeadingQuote.length - 1) {
                return "dialogue";
            }
            return "mixed";
        }

        if (/^(?:‘|'(?=[A-Za-z0-9“"«「『!?…]))/.test(normalized)) {
            const openChar = normalized[0];
            const closeChar = openChar === "‘" ? "’" : "'";
            const spans = findSingleQuotedSpans(normalized, openChar, closeChar);
            if (!spans.length) return "dialogue";
            return normalized.slice(spans[0].end).trim() ? "mixed" : "dialogue";
        }

        const doubleOrCjkPairs = [/“([^”\n]+)”/g, /"([^"\n]+)"/g, /«([^»\n]+)»/g, /「([^」\n]+)」/g, /『([^』\n]+)』/g];

        for (const re of doubleOrCjkPairs) {
            re.lastIndex = 0;
            let match;
            while ((match = re.exec(normalized)) !== null) {
                const beforeContext = normalized.slice(0, match.index);
                const afterContext = normalized.slice(match.index + match[0].length);
                if (isDialogueSpeechSpan(match[1], beforeContext, afterContext, normalized, false)) {
                    return "mixed";
                }
            }
        }

        for (const [openChar, closeChar] of [
            ["‘", "’"],
            ["'", "'"]
        ]) {
            for (const span of findSingleQuotedSpans(normalized, openChar, closeChar)) {
                const beforeContext = normalized.slice(0, span.start);
                const afterContext = normalized.slice(span.end);
                if (isDialogueSpeechSpan(span.inner, beforeContext, afterContext, normalized, true)) {
                    return "mixed";
                }
            }
        }

        return "narration";
    }

    // --------------------------------------------------
    // Text cleanup & paragraph grouping
    // --------------------------------------------------

    function mergeClasses(target, source) {
        for (const name of source.classList) target.classList.add(name);
    }

    function cleanTextNode(node) {
        const original = node.nodeValue;
        const value = original.replace(/\s+([,.;?!])/g, "$1").replace(/ {2,}/g, " ");
        if (value !== original) node.nodeValue = value;
    }

    function cleanText(root) {
        let changed = 0;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const parent = node.parentElement;
                if (!parent || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
                if (isProtected(parent) || isExcludedContentElement(parent)) return NodeFilter.FILTER_REJECT;
                if (isStandaloneSeparatorText(parent.textContent)) return NodeFilter.FILTER_REJECT;
                if (["SCRIPT", "STYLE", "TEXTAREA", "INPUT", "CODE", "PRE"].includes(parent.tagName)) {
                    return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        while (walker.nextNode()) {
            const node = walker.currentNode;
            const before = node.nodeValue;
            cleanTextNode(node);
            if (node.nodeValue !== before) changed++;
        }
        return changed;
    }

    function isValidSiblingChain(group) {
        if (group.length < 2) return false;
        const parent = group[0].parent;
        if (!parent) return false;

        for (let i = 0; i < group.length; i++) {
            const current = group[i];
            if (!current.sibling?.isConnected || current.sibling.parentElement !== parent) return false;
            if (!current.textElement?.isConnected) return false;
            if (isItemProtected(current) || isExcludedContentElement(current.textElement)) return false;
            if (i > 0 && group[i - 1].sibling.nextElementSibling !== current.sibling) return false;
        }
        return true;
    }

    function appendContentIntoParagraph(targetP, sourceP) {
        const targetEndsSpace = /\s$/.test(targetP.textContent || "");
        const sourceStartsSpace = /^\s/.test(sourceP.textContent || "");
        if (targetP.textContent && !targetEndsSpace && sourceP.textContent && !sourceStartsSpace) {
            targetP.appendChild(document.createTextNode(" "));
        }
        while (sourceP.firstChild) targetP.appendChild(sourceP.firstChild);
        mergeClasses(targetP, sourceP);
    }

    function removeEmptyUnprotectedSourceParagraph(sourceItem) {
        const sourceP = sourceItem?.textElement;
        if (!(sourceP instanceof Element) || !sourceP.isConnected) return;
        if (isItemProtected(sourceItem) || containsProtected(sourceP) || containsProtected(sourceItem.sibling)) return;
        if (normalizeText(sourceP.textContent) !== "" || sourceP.children.length > 0) return;
        sourceP.remove();
    }

    function cleanupWoopreadWrapper(wrapper) {
        if (!(wrapper instanceof Element) || !wrapper.isConnected) return;
        for (const node of Array.from(wrapper.childNodes)) {
            if (node.nodeType === Node.TEXT_NODE && !normalizeText(node.nodeValue)) {
                node.remove();
            }
        }
    }

    function isWoopreadParagraphWrapperForMerge(wrapper, paragraph) {
        return (
            isWoopreadDomain() &&
            wrapper instanceof Element &&
            wrapper.tagName === "DIV" &&
            wrapper.classList.contains("group/paragraph") &&
            paragraph instanceof Element &&
            paragraph.tagName === "P" &&
            paragraph.parentElement === wrapper
        );
    }

    function unwrapWoopreadTarget(item) {
        if (!item?.isWrapped) return;

        const wrapper = item.sibling;
        const paragraph = item.textElement;
        if (
            !isWoopreadParagraphWrapperForMerge(wrapper, paragraph) ||
            !wrapper.isConnected ||
            !paragraph.isConnected ||
            !wrapper.parentNode
        )
            return;

        cleanupWoopreadWrapper(wrapper);

        if (wrapper.childNodes.length === 1 && wrapper.firstChild === paragraph && !containsProtected(wrapper)) {
            wrapper.parentNode.replaceChild(paragraph, wrapper);
        }
    }

    function consumeMergedSourceItem(targetP, sourceItem) {
        if (!sourceItem.isWrapped) {
            const source = sourceItem.sibling;
            appendContentIntoParagraph(targetP, source);
            source.remove();
            return;
        }

        const isWoopreadSource = isWoopreadParagraphWrapperForMerge(sourceItem.sibling, sourceItem.textElement);
        if (isWoopreadSource) removeWoopreadPlayButtons(sourceItem.sibling);

        appendContentIntoParagraph(targetP, sourceItem.textElement);
        removeEmptyUnprotectedSourceParagraph(sourceItem);

        if (isWoopreadSource) cleanupWoopreadWrapper(sourceItem.sibling);

        const pConsumed =
            !sourceItem.textElement.isConnected ||
            (normalizeText(sourceItem.textElement.textContent) === "" && sourceItem.textElement.children.length === 0);

        if (
            pConsumed &&
            sourceItem.sibling.childNodes.length === 0 &&
            !containsProtected(sourceItem.sibling) &&
            !isProtected(sourceItem.sibling)
        ) {
            sourceItem.sibling.remove();
        }
    }

    function mergeParagraphGroup(group) {
        if (!isValidSiblingChain(group)) return false;

        const targetItem = group[0];
        const targetP = targetItem.textElement;
        const parent = targetItem.parent;

        if (targetItem.isWrapped) removeWoopreadPlayButtons(targetItem.sibling);

        for (let i = 1; i < group.length; i++) {
            const sourceItem = group[i];
            if (!sourceItem.sibling?.isConnected || sourceItem.sibling.parentElement !== parent) continue;
            consumeMergedSourceItem(targetP, sourceItem);
        }

        unwrapWoopreadTarget(targetItem);
        return true;
    }

    function markElementsProcessed(items) {
        for (const item of items) {
            if (!item || isItemProtected(item)) continue;
            const key = item?.keyElement || item;
            if (key instanceof Element && !isProtected(key)) processedElements.add(key);
            if (item?.textElement instanceof Element && !isProtected(item.textElement)) {
                processedElements.add(item.textElement);
            }
        }
    }

    function mergeParagraphs(root, { onlyUnprocessed = false } = {}) {
        const items = getTextElements(root);
        if (items.length < 2) return 0;

        let group = [];
        let sentenceCount = 0;
        let merges = 0;

        const flush = () => {
            if (group.length > 1) {
                const hasUnprocessed =
                    !onlyUnprocessed ||
                    group.some(
                        (item) => !processedElements.has(item.keyElement) || !processedElements.has(item.textElement)
                    );
                if (hasUnprocessed && mergeParagraphGroup(group)) {
                    markElementsProcessed(group);
                    merges++;
                }
            } else if (group.length === 1 && !isItemProtected(group[0])) {
                markElementsProcessed([group[0]]);
            }
            group = [];
            sentenceCount = 0;
        };

        for (const item of items) {
            if (isItemProtected(item) || isExcludedContentElement(item.textElement)) {
                flush();
                continue;
            }

            const text = normalizeText(item.textElement.textContent);
            const blockType = getBlockType(text);
            const sentences = countSentences(text);

            if (blockType !== "narration" || sentences > MAX_SENTENCES) {
                flush();
                if (!isItemProtected(item)) markElementsProcessed([item]);
                continue;
            }

            const previous = group[group.length - 1];
            if (!group.length) {
                group = [item];
                sentenceCount = sentences;
                continue;
            }

            const adjacent = previous.parent === item.parent && previous.sibling.nextElementSibling === item.sibling;
            if (adjacent && sentenceCount + sentences <= MAX_SENTENCES) {
                group.push(item);
                sentenceCount += sentences;
            } else {
                flush();
                group = [item];
                sentenceCount = sentences;
            }
        }

        flush();
        return merges;
    }

    // --------------------------------------------------
    // Automatic grouping, manual apply, and undo
    // --------------------------------------------------

    function showToast(message) {
        document.getElementById(UI_TOAST_ID)?.remove();
        const toast = document.createElement("div");
        toast.id = UI_TOAST_ID;
        toast.textContent = message;
        withoutObserver(() => document.body.appendChild(toast));
        setTimeout(() => withoutObserver(() => toast.remove()), 2800);
    }

    function captureInitialSnapshot(root) {
        if (!root || root === document.body) return;
        if (!originalRoot || modifiedRoot !== root || !modifiedRoot.isConnected) {
            originalRoot = root.cloneNode(true);
            modifiedRoot = root;
        }
    }

    function runAutomaticGrouping(root, { onlyUnprocessed = true } = {}) {
        if (!root || root === document.body || !meaningful(root)) return 0;
        const customTextSel = getTextSelector();
        if (customTextSel && (!isValidSelector(customTextSel) || !safeQuery(root, customTextSel).length)) {
            return 0;
        }
        captureInitialSnapshot(root);
        return withoutObserver(() => {
            removeWoopreadPlayButtonsInRoot(root);
            return mergeParagraphs(root, { onlyUnprocessed });
        });
    }

    function applyManualCleanup() {
        config = getActiveConfig();
        const customReaderSel = getReaderSelector();
        if (customReaderSel && !isValidSelector(customReaderSel)) {
            showToast("P Merger: Configured reader selector is invalid.");
            return;
        }

        const root = findReader();
        if (!root || root === document.body) {
            showToast(
                customReaderSel
                    ? "P Merger: Configured reader selector matched no element."
                    : "P Merger: Could not identify the reader container."
            );
            return;
        }

        activeReaderRoot = root.isConnected ? root : null;

        const customTextSel = getTextSelector();
        if (customTextSel && !isValidSelector(customTextSel)) {
            showToast("P Merger: Text selector is invalid.");
            return;
        }
        if (customTextSel && !safeQuery(root, customTextSel).length) {
            showToast("P Merger: Configured text selector matched no elements in reader.");
            return;
        }

        captureInitialSnapshot(root);

        let cleaned = 0;
        let paragraphMerges = 0;

        withoutObserver(() => {
            removeWoopreadPlayButtonsInRoot(root);
            cleaned = cleanText(root);
            paragraphMerges = mergeParagraphs(root, { onlyUnprocessed: false });
        });

        showToast(`P Merger: ${cleaned} text edits, ${paragraphMerges} paragraph groups.`);
    }

    function undoChanges() {
        if (!originalRoot || !modifiedRoot?.isConnected || !modifiedRoot.parentNode) {
            showToast("P Merger: Nothing to undo.");
            return;
        }

        const restored = originalRoot.cloneNode(true);
        markElementsProcessed([restored, ...safeQuery(restored, "*")]);
        withoutObserver(() => {
            modifiedRoot.parentNode.replaceChild(restored, modifiedRoot);
        });
        modifiedRoot = restored;
        originalRoot = null;

        showToast("P Merger: Restored reader to initial state.");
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

        let workingConfig = getActiveConfig();
        const autoDetected = detectSiteConfig();

        const overlay = document.createElement("div");
        overlay.id = UI_OVERLAY_ID;
        overlay.innerHTML = `
            <div id="pm-panel">
                <h2>P Merger</h2>
                <div id="pm-site"></div>
                <label>Reader selector (shared)<input id="pm-reader" placeholder="Automatic detection"></label>
                <div class="pm-detected" id="pm-detected-reader"></div>
                <label>Text selector (shared)<input id="pm-text" placeholder="Automatic detection"></label>
                <div class="pm-detected" id="pm-detected-text"></div>
                <div class="pm-buttons">
                    <button id="pm-detect" type="button">Detect</button>
                    <button id="pm-undo" type="button">Undo</button>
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
                    showToast(`P Merger: Invalid CSS selector in ${key}.`);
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
            showToast("P Merger: Detected reader and text selectors.");
        });

        overlay.querySelector("#pm-undo").addEventListener("click", () => {
            closePanel();
            undoChanges();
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
                processedElements = new WeakSet();
                schedulePass(100);
            }
            showToast("P Merger: Settings saved.");
        });
    }

    // --------------------------------------------------
    // Dynamic updates & runner
    // --------------------------------------------------

    function findNearestEnclosingEligibleTextElement(startElement) {
        let current = startElement;
        while (current && current !== document.documentElement) {
            if (isProtected(current)) return null;
            if (isEligibleTextElement(current)) return current;
            current = current.parentElement;
        }
        return null;
    }

    function resolveCandidateFromElement(element) {
        if (!(element instanceof Element) || isProtected(element)) return null;
        if (isEligibleTextElement(element)) return element;

        const wrapped = getSingleParagraphWrapper(element);
        if (wrapped) return wrapped.paragraph;

        return findNearestEnclosingEligibleTextElement(element.parentElement);
    }

    function resolveAnchorMergeItem(anchorElement) {
        if (!(anchorElement instanceof Element) || isProtected(anchorElement)) return null;

        const candidate = resolveCandidateFromElement(anchorElement);
        if (candidate) {
            const mapped = toMergeItem(candidate);
            const sharedParent = mapped.parent || mapped.sibling?.parentElement;
            if (
                sharedParent instanceof Element &&
                sharedParent !== document.documentElement &&
                !isProtected(sharedParent)
            ) {
                return { item: mapped, sharedParent };
            }
        }

        const sharedParent = anchorElement.parentElement;
        if (
            !(sharedParent instanceof Element) ||
            sharedParent === document.documentElement ||
            isProtected(sharedParent)
        ) {
            return null;
        }

        const items = getMergeItemsInContainer(sharedParent, { minCount: 1 });
        const matches = items.filter(
            (item) =>
                item.keyElement === anchorElement ||
                item.textElement === anchorElement ||
                item.sibling === anchorElement
        );
        return matches.length === 1 ? { item: matches[0], sharedParent } : null;
    }

    function reconsiderNeighboringMergeItems(anchorElement) {
        const resolved = resolveAnchorMergeItem(anchorElement);
        if (!resolved) return;

        const { item: resolvedItem, sharedParent } = resolved;
        const items = getMergeItemsInContainer(sharedParent, { minCount: 1 });
        if (!items.length) return;

        const matches = [];
        for (let i = 0; i < items.length; i++) {
            const candidate = items[i];
            if (
                candidate.keyElement === resolvedItem.keyElement ||
                candidate.textElement === resolvedItem.textElement ||
                candidate.sibling === resolvedItem.sibling ||
                candidate.keyElement === anchorElement ||
                candidate.textElement === anchorElement ||
                candidate.sibling === anchorElement
            ) {
                matches.push(i);
            }
        }

        if (matches.length !== 1) return;
        const idx = matches[0];
        for (const neighborIdx of [idx - 1, idx + 1]) {
            const neighbor = items[neighborIdx];
            if (!neighbor || isItemProtected(neighbor)) continue;
            for (const el of [neighbor.keyElement, neighbor.textElement, neighbor.sibling]) {
                if (el instanceof Element) processedElements.delete(el);
            }
        }
    }

    function reconsiderAffectedElement(target) {
        const element = target instanceof Element ? target : target?.parentElement;
        if (!element || isProtected(element)) return;

        let clearedAny = false;
        let anchorForNeighbors = null;

        if (isEligibleTextElement(element)) {
            processedElements.delete(element);
            anchorForNeighbors = element;
            clearedAny = true;
        }

        const wrapped = getSingleParagraphWrapper(element);
        if (wrapped) {
            processedElements.delete(wrapped.wrapper);
            processedElements.delete(wrapped.paragraph);
            anchorForNeighbors = wrapped.wrapper;
            clearedAny = true;
        }

        const enclosing = findNearestEnclosingEligibleTextElement(element.parentElement);
        if (enclosing) {
            processedElements.delete(enclosing);
            if (!anchorForNeighbors) anchorForNeighbors = enclosing;
            clearedAny = true;
        }

        if (anchorForNeighbors) {
            reconsiderNeighboringMergeItems(anchorForNeighbors);
        }

        if (!clearedAny) {
            for (const desc of getEligibleCandidatesInScope(element)) {
                processedElements.delete(desc);
            }
        }
    }

    function isRelevantMutation(mutation) {
        if (mutation.type === "characterData") {
            const parent = mutation.target?.parentElement;
            if (!parent || isProtected(parent)) return false;
            reconsiderAffectedElement(parent);
            return true;
        }

        if (mutation.type === "childList") {
            let relevant = false;
            for (const node of mutation.addedNodes) {
                if (node instanceof Element && !isProtected(node)) {
                    reconsiderAffectedElement(node);
                    for (const desc of getEligibleCandidatesInScope(node)) {
                        processedElements.delete(desc);
                    }
                    relevant = true;
                } else if (
                    node?.nodeType === Node.TEXT_NODE &&
                    node.parentElement &&
                    !isProtected(node.parentElement)
                ) {
                    reconsiderAffectedElement(node.parentElement);
                    relevant = true;
                }
            }
            if (mutation.removedNodes.length && mutation.target instanceof Element && !isProtected(mutation.target)) {
                reconsiderAffectedElement(mutation.target);
                relevant = true;
            }
            return relevant;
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
            if (root && root !== document.body) {
                runAutomaticGrouping(root, { onlyUnprocessed: true });
            }
        } catch (error) {
            console.error("[P Merger] Automatic pass failed:", error);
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

    GM_registerMenuCommand("⚙ P Merger", openUnifiedPanel);
    hookNavigation();
    startObserver();

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => schedulePass(200), { once: true });
    } else {
        schedulePass(200);
    }
    window.addEventListener("load", () => schedulePass(400), { once: true });
})();
