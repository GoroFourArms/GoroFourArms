// ==UserScript==
// @name         Webnovel Cleaner
// @namespace    CPS
// @version      1.0.15
// @description  CPS scanner with FoxReplace rule matching.
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// ==/UserScript==
(function () {
    "use strict";
    const STORE_KEY = "frScanner.settings";
    const FOXREPLACE_STORE_KEY = "WNC_FOXREPLACE_DB_V1";
    const PANEL_ID = "fr-scanner-panel";
    const STYLE_ID = "fr-scanner-style";
    const EXCLUDED_TAGS = new Set([
        "SCRIPT",
        "STYLE",
        "NOSCRIPT",
        "TEMPLATE",
        "SVG",
        "CANVAS",
        "IFRAME",
        "NAV",
        "FOOTER",
        "HEADER",
        "ASIDE",
        "BUTTON",
        "INPUT",
        "TEXTAREA",
        "SELECT",
        "OPTION"
    ]);
    const BLOCK_TAGS = new Set([
        "ADDRESS",
        "ARTICLE",
        "BLOCKQUOTE",
        "BR",
        "DD",
        "DIV",
        "DL",
        "DT",
        "FIGCAPTION",
        "FIGURE",
        "H1",
        "H2",
        "H3",
        "H4",
        "H5",
        "H6",
        "LI",
        "MAIN",
        "P",
        "PRE",
        "SECTION",
        "TD",
        "TH",
        "TR"
    ]);
    const NON_CHAPTER_SELECTOR = [
        "script",
        "style",
        "noscript",
        "nav",
        "footer",
        "aside",
        "form",
        "button",
        "input",
        "select",
        "textarea",
        '[role="navigation"]',
        '[role="menu"]',
        '[role="dialog"]',
        ".comments",
        "#comments",
        ".comment-section",
        ".chapter-nav",
        ".chapter-navigation",
        ".pagination",
        ".advertisement",
        ".ads"
    ].join(",");
    const WORD_FILTER = new Set(["A", "Ah", "An", "Do", "Ha", "He", "Ho", "I", "No", "Oh", "So", "You"]);
    const All_Words = new Set([
        "Actually",
        "Although",
        "Alright",
        "After",
        "Am",
        "All",
        "And",
        "Are",
        "As",
        "At",
        "Be",
        "Before",
        "Because",
        "Besides",
        "But",
        "By",
        "Can",
        "Could",
        "Did",
        "Does",
        "Even",
        "For",
        "From",
        "Had",
        "Has",
        "Have",
        "Having",
        "Her",
        "Hearing",
        "Here",
        "Him",
        "His",
        "Hmm",
        "Huh",
        "How",
        "However",
        "If",
        "In",
        "Into",
        "Involving",
        "Is",
        "It",
        "Its",
        "Just",
        "May",
        "Maybe",
        "Me",
        "Might",
        "Must",
        "My",
        "Not",
        "Now",
        "Of",
        "Okay",
        "On",
        "Once",
        "One",
        "Only",
        "Or",
        "Our",
        "Out",
        "Really",
        "Seeing",
        "Sensing",
        "She",
        "Since",
        "Should",
        "Some",
        "Still",
        "Take",
        "That",
        "The",
        "Their",
        "Them",
        "Then",
        "There",
        "These",
        "They",
        "This",
        "Those",
        "Though",
        "Through",
        "To",
        "Too",
        "Up",
        "Us",
        "Watching",
        "Was",
        "We",
        "Were",
        "What",
        "When",
        "Whether",
        "Where",
        "Which",
        "While",
        "Who",
        "Why",
        "Will",
        "With",
        "Without",
        "Would",
        "Yeah",
        "Yes",
        "Yet",
        "Your"
    ]);
    const ABBREVIATIONS = new Set([
        "Mr",
        "Mrs",
        "Ms",
        "Dr",
        "Prof",
        "Sr",
        "Jr",
        "St",
        "Rev",
        "Hon",
        "Gen",
        "Col",
        "Lt",
        "Sgt"
    ]);
    const TEMPLATES = ["Other", "Korean", "K2", "Japanese", "Japanese 2"];
    // Centralized mutable state: algorithms and UI read/write the same explicit state object.
    const state = {
        candidateSortMode: "count-desc",
        candidateFilterMode: "all",
        settings: loadSettings(),
        currentCandidates: [],
        accumulatedOccurrences: [],
        observer: null,
        observerFlushTimer: null,
        isScanning: false,
        foxReplaceDatabase: loadFoxReplaceDatabase(),
        pageMatchedFoxReplaceRules: [],
        foxReplaceFilePicker: null
    };
    const hiddenSiteMismatchRules = new Set();
    let foxReplaceDisplayMode = "first";
    // ---------------------------------------------------------------------
    // Storage and persistent settings
    // ---------------------------------------------------------------------
    function loadSettings() {
        const defaults = {
            x: 20,
            y: 20,
            template: "Other",
            edits: {}
        };
        try {
            const saved = GM_getValue(STORE_KEY, {});
            if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
                return defaults;
            }
            return {
                x: Number.isFinite(saved.x) ? saved.x : defaults.x,
                y: Number.isFinite(saved.y) ? saved.y : defaults.y,
                template: TEMPLATES.includes(saved.template) ? saved.template : defaults.template,
                edits:
                    saved.edits && typeof saved.edits === "object" && !Array.isArray(saved.edits)
                        ? { ...saved.edits }
                        : {}
            };
        } catch {
            return defaults;
        }
    }
    function saveSettings() {
        try {
            GM_setValue(STORE_KEY, state.settings);
        } catch {}
    }
    // ---------------------------------------------------------------------
    // DOM visibility and text extraction
    // ---------------------------------------------------------------------
    function isExcluded(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }
        if (EXCLUDED_TAGS.has(element.tagName)) {
            return true;
        }
        if (
            element.hidden ||
            element.getAttribute("aria-hidden") === "true" ||
            element.getAttribute("inert") !== null
        ) {
            return true;
        }
        const style = getComputedStyle(element);
        if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            style.visibility === "collapse" ||
            style.opacity === "0"
        ) {
            return true;
        }
        return false;
    }
    function extractVisibleText(root = null) {
        root = root || document.body || document.documentElement;
        if (!root) {
            return { text: "", segments: [] };
        }
        const runs = [];
        let currentRun = { text: "", segments: [] };
        function finishRun() {
            if (currentRun.text) {
                runs.push(currentRun);
            }
            currentRun = { text: "", segments: [] };
        }
        function appendTextNode(node) {
            const originalText = node.nodeValue || "";
            if (!originalText) return;
            const start = currentRun.text.length;
            currentRun.text += originalText;
            currentRun.segments.push({
                node,
                start,
                end: currentRun.text.length,
                nodeStart: 0,
                nodeEnd: originalText.length,
                textSnapshot: originalText
            });
        }
        function isExcludedElement(element) {
            if (!element || element.nodeType !== Node.ELEMENT_NODE) {
                return false;
            }
            return isExcluded(element) || element.matches(NON_CHAPTER_SELECTOR) || !!element.closest("#" + PANEL_ID);
        }
        function walk(node) {
            if (node.nodeType === Node.TEXT_NODE) {
                appendTextNode(node);
                return;
            }
            if (
                node.nodeType !== Node.ELEMENT_NODE &&
                node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE &&
                node.nodeType !== Node.DOCUMENT_NODE
            ) {
                return;
            }
            if (node.nodeType === Node.ELEMENT_NODE) {
                if (isExcludedElement(node)) {
                    finishRun();
                    return;
                }
                if (node.tagName === "BR") {
                    finishRun();
                    return;
                }
            }
            const isBlock = node.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has(node.tagName);
            if (isBlock) {
                finishRun();
            }
            for (const child of node.childNodes) {
                walk(child);
            }
            if (isBlock) {
                finishRun();
            }
        }
        if (root.nodeType === Node.TEXT_NODE) {
            let parent = root.parentElement;
            let excluded = false;
            while (parent) {
                if (isExcludedElement(parent)) {
                    excluded = true;
                    break;
                }
                parent = parent.parentElement;
            }
            if (!excluded) {
                appendTextNode(root);
            }
        } else {
            walk(root);
        }
        finishRun();
        return {
            text: runs.map((run) => run.text).join("\n"),
            segments: runs
        };
    }
    function normalizeToken(tokenStr, knownTokens) {
        let token = String(tokenStr || "")
            .trim()
            .replace(/[’‘]/g, "'")
            .replace(/\.+$/, "");
        if (/s'$/i.test(token)) {
            token = token.slice(0, -1);
        }
        token = token.replace(/'s$/i, "").replace(/'$/, "");
        if (token.length > 2) {
            if (/(?:ches|shes|xes|zes|sses)$/i.test(token)) {
                const singular = token.slice(0, -2);
                if (knownTokens.has(singular.toLowerCase())) {
                    token = singular;
                }
            } else if (/ies$/i.test(token)) {
                const singular = token.slice(0, -3) + "y";
                if (knownTokens.has(singular.toLowerCase())) {
                    token = singular;
                }
            } else if (/s$/i.test(token) && !/ss$/i.test(token)) {
                const singular = token.slice(0, -1);
                if (knownTokens.has(singular.toLowerCase())) {
                    token = singular;
                }
            }
        }
        return token;
    }
    function buildKnownTokens(occurrences) {
        const knownTokens = new Set();
        for (const occ of occurrences) {
            for (const rawToken of String(occ.phrase || "").split(/\s+/)) {
                let token = rawToken.trim().replace(/[’‘]/g, "'").replace(/\.+$/, "");
                token = token.replace(/'s$/i, "").replace(/'$/, "");
                if (token) {
                    knownTokens.add(token.toLowerCase());
                }
            }
        }
        return knownTokens;
    }
    function extractOccurrences(text, sourceNode = null, options = {}) {
        const occurrences = [];
        const diagnostics = options.diagnostics || null;
        const snapshot = String(text || "");
        const abbreviationPattern = [...ABBREVIATIONS]
            .sort((a, b) => b.length - a.length)
            .map((abbr) => abbr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join("|");
        const tokenPattern = String.raw`(?:(?:${abbreviationPattern})\.(?![A-Za-zÀ-ÖØ-öø-ÿĀ-ž])|(?:${abbreviationPattern})(?![A-Za-zÀ-ÖØ-öø-ÿĀ-ž])|[A-Z](?:\.[A-Z]){1,}\.?|[A-Z]\.|[A-Z]{2,}|[A-ZÀ-ÖØ-ÞĀ-Ž][A-Za-zà-öø-ÿā-ž0-9'’-]*)`;
        const regex = new RegExp(`(${tokenPattern}(?: (?:(?:of(?: the)?) )*${tokenPattern})*)`, "g");
        let match;
        while ((match = regex.exec(snapshot)) !== null) {
            const phrase = match[1].trim();
            const parts = phrase.split(/\s+/);
            let rejectionReason = null;
            for (let i = 0; i < parts.length - 1; i++) {
                const previousToken = parts[i];
                const abbreviation = previousToken.slice(0, -1);
                const isSingleInitial = /^[A-Z]$/.test(abbreviation);
                const isDottedInitialism = /^(?:[A-Z]\.){2,}$/.test(previousToken);
                if (
                    previousToken.endsWith(".") &&
                    !ABBREVIATIONS.has(abbreviation) &&
                    !isSingleInitial &&
                    !isDottedInitialism
                ) {
                    rejectionReason = "non-abbreviation-period-before-final-token";
                    break;
                }
            }
            if (!rejectionReason && phrase.length <= 1) {
                rejectionReason = "phrase-too-short";
            }
            const occurrence = {
                phrase,
                sourceNode,
                startPos: match.index,
                endPos: match.index + match[1].length,
                accepted: rejectionReason === null,
                rejectionReason,
                textSnapshot: snapshot
            };
            if (occurrence.accepted) {
                occurrences.push(occurrence);
            }
            if (diagnostics) {
                diagnostics.push(occurrence);
            }
        }
        return occurrences;
    }
    function tokenizePhrase(phrase) {
        const expanded = String(phrase || "")
            .replace(/[’‘]/g, "'")
            .replace(/(?:[A-ZĀĒĪŌŪ]\.){2,}/g, (match) => match.replace(/\./g, " ").trim());
        const rawTokens = expanded.replace(/\./g, " ").trim().split(/\s+/).filter(Boolean);
        return rawTokens.map((original) => ({
            original,
            normalized: null,
            filterDecision: null,
            filterReason: null,
            identity: null
        }));
    }
    function normalizeTokens(tokens, knownTokens) {
        return tokens.map((record) => {
            const normalized = normalizeToken(record.original, knownTokens);
            return {
                ...record,
                normalized
            };
        });
    }
    function isContraction(tokenStr) {
        const token = String(tokenStr || "")
            .trim()
            .replace(/[’‘]/g, "'");
        if (/^[a-z]+(?:n't|'m|'re|'ve|'ll|'d)$/i.test(token)) {
            return true;
        }
        if (
            /^(?:he|she|it|that|there|here|what|who|where|when|why|how|let|everyone|everybody|someone|somebody|anyone|anybody|no one|one|whoever|whatever|whichever|nobody|nothing|something|anything|everything)'s$/i.test(
                token
            )
        ) {
            return true;
        }
        return /^(?:y'all|let's|ma'am|o'clock)$/i.test(token);
    }
    function meaningfulTokens(phrase, knownTokens) {
        const tokenized = tokenizePhrase(phrase);
        if (!tokenized.length) return [];
        const normalized = normalizeTokens(tokenized, knownTokens);
        // Pass 1: Remove All_Words and contractions.
        const remaining = normalized.filter(
            (record) => !All_Words.has(record.original) && !isContraction(record.original)
        );
        if (!remaining.length) return [];
        // Pass 2: Apply WORD_FILTER rules to the remaining tokens.
        if (remaining.length === 1 && WORD_FILTER.has(remaining[0].original)) {
            return [];
        }
        if (
            remaining.length === 2 &&
            WORD_FILTER.has(remaining[0].original) &&
            remaining[1].original.toLowerCase() === "i"
        ) {
            return [];
        }
        // Preserve WORD_FILTER tokens when other tokens remain.
        return remaining.map((record) => record.normalized);
    }
    function mapOccurrenceToSourceSegments(occurrence, run) {
        const occurrenceStart = occurrence.startPos;
        const occurrenceEnd = occurrence.endPos;
        const sourceSegments = [];
        for (const segment of run.segments) {
            const overlapStart = Math.max(occurrenceStart, segment.start);
            const overlapEnd = Math.min(occurrenceEnd, segment.end);
            if (overlapStart >= overlapEnd) continue;
            const nodeStart = segment.nodeStart + (overlapStart - segment.start);
            const nodeEnd = segment.nodeStart + (overlapEnd - segment.start);
            sourceSegments.push({
                sourceNode: segment.node,
                startPos: nodeStart,
                endPos: nodeEnd,
                textSnapshot: segment.textSnapshot,
                text: segment.textSnapshot.slice(nodeStart, nodeEnd)
            });
        }
        return {
            ...occurrence,
            sourceNode: sourceSegments.length === 1 ? sourceSegments[0].sourceNode : null,
            sourceSegments
        };
    }
    function extractRunOccurrences(run) {
        const runOccurrences = extractOccurrences(run.text, null);
        return runOccurrences.map((occurrence) => ({
            ...mapOccurrenceToSourceSegments(occurrence, run),
            sourceNodes: run.segments.map((segment) => segment.node)
        }));
    }
    function normalizeNameIdentity(phrase) {
        return String(phrase || "")
            .toLowerCase()
            .replace(/[\s-]+/g, "");
    }
    function processCandidates(occurrences) {
        const knownTokens = buildKnownTokens(occurrences);
        const phraseMap = new Map();
        for (const occ of occurrences) {
            const phrase = String(occ.phrase || "").trim();
            if (!phrase) continue;
            const tokens = meaningfulTokens(phrase, knownTokens);
            if (!tokens.length) continue;
            const displayPhrase = tokens.join(" ");
            const identityKey = normalizeNameIdentity(displayPhrase);
            if (!phraseMap.has(identityKey)) {
                phraseMap.set(identityKey, {
                    identity: identityKey,
                    identityKey,
                    phrase: displayPhrase,
                    normalizedTokens: tokens,
                    distinctTokens: new Set(tokens),
                    sourceOccurrences: [],
                    occurrences: 0,
                    firstPos: occ.position ?? occ.startPos ?? 0
                });
            }
            const candidate = phraseMap.get(identityKey);
            candidate.sourceOccurrences.push(occ);
            candidate.occurrences++;
            candidate.firstPos = Math.min(candidate.firstPos, occ.position ?? occ.startPos ?? 0);
            if (
                displayPhrase.includes("-") &&
                (!candidate.phrase.includes("-") || displayPhrase.localeCompare(candidate.phrase) < 0)
            ) {
                candidate.phrase = displayPhrase;
                candidate.normalizedTokens = tokens;
            }
        }
        const candidates = [...phraseMap.values()];
        return sortAndFilterCandidates(calculateCandidateCounts(candidates));
    }
    function calculateCandidateCounts(candidates) {
        for (const cand of candidates) {
            const phraseCount = cand.sourceOccurrences.length;
            cand.occurrences = phraseCount;
            cand.phraseCount = phraseCount;
            cand.maxTokenCount = phraseCount;
            cand.sortedTokenCounts = [phraseCount];
            cand.tokenCountsStr = String(phraseCount);
        }
        return candidates;
    }
    function sortAndFilterCandidates(candidates) {
        return [...candidates].sort((a, b) => b.phraseCount - a.phraseCount || a.firstPos - b.firstPos);
    }
    function generateRegex(phrase, template) {
        const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const boundaryStart = "(?<![a-z])";
        const boundaryEnd = "(?![a-z])";
        const cleanToken = (token) => token.replace(/[’‘]/g, "'").replace(/(?:'s|s')$/i, "");
        const tokenPattern = (token) => {
            const clean = cleanToken(token);
            const base = clean.replace(/\.+$/, "");
            if (ABBREVIATIONS.has(base)) return escapeRegex(base) + "\\.?";
            if (/^[A-ZĀĒĪŌŪ]$/.test(base)) return escapeRegex(base) + "\\.?";
            return escapeRegex(base);
        };
        const koreanTokenPattern = (token) => escapeRegex(cleanToken(token).replace(/\.+$/, "")).replace(/-/g, "[- ]?");
        const getAlternatives = (token) =>
            token
                .split("|")
                .map((part) => part.trim())
                .filter(Boolean);
        const buildToken = (token, patternFunction) => {
            const alternatives = getAlternatives(token);
            const patterns = alternatives.map(patternFunction);
            return patterns.length > 1 ? `(?:${patterns.join("|")})` : patterns[0] || "";
        };
        const branches = String(phrase || "")
            .split(/\n/)
            .map((part) => part.trim())
            .filter(Boolean);
        if (!branches.length) return "";
        const generated = [];
        for (const branch of branches) {
            const tokens = branch.split(/\s+/).filter(Boolean);
            if (!tokens.length) continue;
            if (template === "K2") {
                const pipeIndex = tokens.findIndex((token) => token.includes("|"));
                let titleAlternatives = [];
                let nameTokens = [];
                if (pipeIndex !== -1) {
                    const pipeParts = tokens[pipeIndex].split("|");
                    titleAlternatives = [
                        [...tokens.slice(0, pipeIndex), pipeParts[0]].join(" "),
                        ...pipeParts.slice(1)
                    ].filter(Boolean);
                    nameTokens = tokens.slice(pipeIndex + 1);
                } else if (tokens.length >= 3) {
                    titleAlternatives = [tokens[0]];
                    nameTokens = tokens.slice(1);
                }
                if (titleAlternatives.length && nameTokens.length >= 2) {
                    const titlePattern = `(?:${titleAlternatives
                        .map((title) => title.split(/\s+/).map(tokenPattern).join(" "))
                        .join("|")})`;
                    const surname = buildToken(nameTokens[0], koreanTokenPattern);
                    const givenName = buildToken(nameTokens[nameTokens.length - 1], koreanTokenPattern);
                    // K2: optional title + optional surname + required given name,
                    // plus the title + surname form as a second accepted branch.
                    generated.push(`(?:${titlePattern} )?(?:${surname} )?${givenName}`);
                    generated.push(`${titlePattern} ${surname}`);
                } else if (nameTokens.length === 1) {
                    generated.push(buildToken(nameTokens[0], koreanTokenPattern));
                } else {
                    generated.push(tokens.map((token) => buildToken(token, koreanTokenPattern)).join(" "));
                }
                continue;
            }
            if (template === "Korean") {
                const pipeIndex = tokens.findIndex((token) => token.includes("|"));
                // Handle merged prefix alternatives, including multiword prefixes.
                if (pipeIndex !== -1 && pipeIndex < tokens.length - 1) {
                    const pipeParts = tokens[pipeIndex].split("|");
                    const prefixAlternatives = [
                        [...tokens.slice(0, pipeIndex), pipeParts[0]].join(" "),
                        ...pipeParts.slice(1)
                    ].filter(Boolean);
                    const nameTokens = tokens.slice(pipeIndex + 1);
                    const koreanTokens = nameTokens.map((token) => buildToken(token, koreanTokenPattern));
                    const prefixPattern = `(?:${prefixAlternatives
                        .map((prefix) => prefix.split(/\s+/).map(koreanTokenPattern).join(" ") + " ")
                        .join("|")})`;
                    const n = koreanTokens.length;
                    if (n === 1) {
                        generated.push(`${prefixPattern}?${koreanTokens[0]}`);
                        continue;
                    }
                    const middleTokens = koreanTokens.slice(0, n - 2);
                    const secondToLast = koreanTokens[n - 2];
                    const last = koreanTokens[n - 1];
                    const extendedPrefixes = prefixAlternatives.map((prefix) => {
                        const prefixTokens = prefix.split(/\s+/).map(koreanTokenPattern);
                        return [...prefixTokens, ...middleTokens].join(" ") + " ";
                    });
                    const optionalPrefix = `(?:${extendedPrefixes.join("|")})?`;
                    const optionalSecondToLast = `(?:${secondToLast} )?`;
                    generated.push(`${optionalPrefix}${optionalSecondToLast}${last}`);
                    // Shortened prefix + second-to-last-token alternative.
                    generated.push(`${prefixPattern}${secondToLast}`);
                    if (tokens.length === 4 && /^(?:Cheol[- ]?jung)$/i.test(cleanToken(tokens[tokens.length - 1]))) {
                        generated.push("Team Leader Kim");
                    }
                    continue;
                }
                const koreanTokens = tokens.map((token) => buildToken(token, koreanTokenPattern));
                const n = koreanTokens.length;
                if (n === 1) {
                    generated.push(koreanTokens[0]);
                    continue;
                }
                if (n === 2) {
                    generated.push(`(?:${koreanTokens[0]} )?${koreanTokens[1]}`);
                    continue;
                }
                const prefix = koreanTokens.slice(0, n - 2).join(" ");
                const optionalPrefix = prefix ? `(?:${prefix} )?` : "";
                const optionalSecondToLast = `(?:${koreanTokens[n - 2]} )?`;
                generated.push(`${optionalPrefix}${optionalSecondToLast}${koreanTokens[n - 1]}`);
                if (n === 4 && /^(?:Cheol[- ]?jung)$/i.test(cleanToken(tokens[n - 1]))) {
                    generated.push("Team Leader Kim");
                }
                continue;
            }
            if ((template === "Japanese" || template === "Japanese 2") && tokens.length === 2) {
                const first = buildToken(tokens[0], tokenPattern);
                const second = buildToken(tokens[1], tokenPattern);
                generated.push(`${first} ${second}`, `${second} ${first}`);
                if (template === "Japanese 2") {
                    generated.push(first);
                }
                continue;
            }
            const result = [];
            for (let i = 0; i < tokens.length; i++) {
                result.push(buildToken(tokens[i], tokenPattern));
                if (i < tokens.length - 1) {
                    const a = cleanToken(tokens[i]).replace(/\.+$/, "");
                    const b = cleanToken(tokens[i + 1]).replace(/\.+$/, "");
                    const initials = /^[A-ZĀĒĪŌŪ]$/.test(a) && /^[A-ZĀĒĪŌŪ]$/.test(b);
                    result.push(initials ? "(?:\\s*\\.\\s*| )" : " ");
                }
            }
            generated.push(result.join(""));
        }
        const uniquePatterns = [...new Set(generated.filter(Boolean))];
        if (!uniquePatterns.length) return "";
        return `${boundaryStart}(?:${uniquePatterns.join("|")})${boundaryEnd}`;
    }
    function ensureStyle() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement("style");
        style.id = STYLE_ID;
        style.textContent = `
            #${PANEL_ID} {
                position: fixed;
                z-index: 2147483647;
                display: flex;
                flex-direction: column;
                width: fit-content;
                max-width: calc(100vw - 24px);
                height: min(850px, calc(100vh - 24px));
                max-height: calc(100vh - 24px);
                overflow: hidden;
                box-sizing: border-box;
                background: #1c1e22 !important;
                color: #e8eaf0 !important;
                border: 1px solid #45484e;
                border-radius: 6px;
                box-shadow: 0 5px 24px rgba(0, 0, 0, 0.5);
                font:
                    14px/1 Arial,
                    sans-serif;
                color-scheme: dark;
            }
            #${PANEL_ID} *,
            #${PANEL_ID} *::before,
            #${PANEL_ID} *::after {
                box-sizing: border-box;
            }
            #${PANEL_ID}.fr-minimized {
                width: max-content;
                height: auto;
                max-height: none;
            }
            #${PANEL_ID} .fr-head {
                display: flex;
                align-items: center;
                gap: 6px;
                padding: 4px 8px;
                min-height: 34px;
                flex-shrink: 0;
                overflow: visible;
                white-space: nowrap;
                background: #292c32;
                border-bottom: 1px solid #45484e;
                cursor: move;
                user-select: none;
            }
            #${PANEL_ID} .fr-title {
                margin-right: 4px;
                color: #e8eaf0;
                font-weight: bold;
            }
            #${PANEL_ID} button,
            #${PANEL_ID} select {
                padding: 2px 6px;
                border: 1px solid #555;
                border-radius: 3px;
                background: #101216;
                color: #fff;
                font:
                    11px/1 Arial,
                    sans-serif;
                cursor: pointer;
            }
            #${PANEL_ID} button:hover {
                background: #363940;
            }
            #${PANEL_ID} .fr-regex-preview-row {
                display: flex;
                align-items: center;
                gap: 5px;
                min-width: 0;
                padding: 4px 8px;
                flex-shrink: 0;
                background: #1c1e22;
                border-bottom: 1px solid #45484e;
            }
            #${PANEL_ID} #fr-regex-preview {
                flex: 1;
                min-width: 0;
                width: 100%;
                padding: 3px 5px;
                border: 1px solid #555;
                border-radius: 3px;
                background: #101216;
                color: #ce9178;
                font:
                    11px ui-monospace,
                    monospace;
            }
            #${PANEL_ID}.fr-minimized .fr-regex-preview-row,
            #${PANEL_ID}.fr-minimized #fr-template,
            #${PANEL_ID}.fr-minimized #fr-scan,
            #${PANEL_ID}.fr-minimized #fr-empty,
            #${PANEL_ID}.fr-minimized #fr-tablewrap {
                display: none;
            }
            #${PANEL_ID} .fr-tablewrap {
                flex: 1 1 auto;
                min-width: 0;
                min-height: 0;
                overflow: auto;
                background: #1c1e22;
                scrollbar-gutter: stable;
            }
            #${PANEL_ID} table {
                width: max-content;
                min-width: 0;
                table-layout: auto;
                border-collapse: collapse;
                border-spacing: 0;
                font:
                    14px/1 Arial,
                    sans-serif;
            }
            #${PANEL_ID} th,
            #${PANEL_ID} td {
                width: fit-content;
                max-width: 600px;
                padding: 0;
                margin: 0;
                overflow: hidden;
                text-align: left;
                text-overflow: ellipsis;
                white-space: nowrap;
                font-size: 14px;
                line-height: 1;
            }
            #${PANEL_ID} th {
                position: sticky;
                top: 0;
                z-index: 1;
                padding: 4px 6px;
                border-bottom: 1px solid #363940;
                background: #25282e;
                color: #e8eaf0;
                font-weight: bold;
            }
            #${PANEL_ID} td {
                padding: 3px 6px;
                border-bottom: 1px solid #363940;
                vertical-align: middle;
            }
            #${PANEL_ID} tbody tr,
            #${PANEL_ID} tbody td {
                height: 30px;
            }
            #${PANEL_ID} td:nth-child(4) {
                max-width: 200px;
            }
            #${PANEL_ID} td:nth-child(5) {
                max-width: 400px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            #${PANEL_ID} td.fr-replace-text {
                width: max-content;
                max-width: 600px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
        `;
        document.head.appendChild(style);
    }
    function updateRegexPreview() {
        const editor = document.getElementById("fr-candidate-editor");
        const preview = document.getElementById("fr-regex-preview");
        if (!editor || !preview) return;
        preview.value = editor.value.trim() ? generateRegex(editor.value.trim(), state.settings.template) : "";
    }
    // ---------------------------------------------------------------------
    // FoxReplace database, import, compilation and matching
    // ---------------------------------------------------------------------
    function loadFoxReplaceDatabase() {
        try {
            const saved = GM_getValue(FOXREPLACE_STORE_KEY, null);
            return saved && Array.isArray(saved.groups) ? saved : { groups: [] };
        } catch {
            return { groups: [] };
        }
    }
    function validateFoxReplaceJSON(data) {
        if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.groups)) {
            throw new Error("Invalid FoxReplace JSON: groups array is missing.");
        }
        data.groups.forEach((group, gi) => {
            if (!group || typeof group !== "object" || Array.isArray(group) || !Array.isArray(group.substitutions)) {
                throw new Error(`Invalid FoxReplace group ${gi + 1}: substitutions array is missing.`);
            }
            if (group.enabled !== undefined && typeof group.enabled !== "boolean") {
                throw new Error(`Invalid enabled setting in group ${gi + 1}.`);
            }
            if (group.name !== undefined && typeof group.name !== "string") {
                throw new Error(`Invalid name in group ${gi + 1}.`);
            }
            if (group.title !== undefined && typeof group.title !== "string") {
                throw new Error(`Invalid title in group ${gi + 1}.`);
            }
            if (
                group.urls !== undefined &&
                (!Array.isArray(group.urls) || !group.urls.every((url) => typeof url === "string"))
            ) {
                throw new Error(`Invalid URL patterns in group ${gi + 1}.`);
            }
            group.substitutions.forEach((rule, ri) => {
                if (
                    !rule ||
                    typeof rule !== "object" ||
                    Array.isArray(rule) ||
                    typeof rule.input !== "string" ||
                    !rule.input.length ||
                    typeof rule.output !== "string"
                ) {
                    throw new Error(`Invalid FoxReplace rule ${gi + 1}.${ri + 1}.`);
                }
                if (rule.enabled !== undefined && typeof rule.enabled !== "boolean") {
                    throw new Error(`Invalid enabled setting in rule ${gi + 1}.${ri + 1}.`);
                }
                if (rule.inputType !== undefined && !["text", "wholewords", "regexp"].includes(rule.inputType)) {
                    throw new Error(`Invalid input type in rule ${gi + 1}.${ri + 1}.`);
                }
                if (rule.caseSensitive !== undefined && typeof rule.caseSensitive !== "boolean") {
                    throw new Error(`Invalid case setting in rule ${gi + 1}.${ri + 1}.`);
                }
                if (rule.inputType === "regexp") {
                    try {
                        new RegExp(rule.input, rule.caseSensitive === true ? "g" : "gi");
                    } catch (error) {
                        throw new Error(`Invalid regular expression in rule ${gi + 1}.${ri + 1}: ${error.message}`);
                    }
                }
            });
        });
        return data;
    }
    function importFoxReplaceJSON() {
        const picker = document.createElement("input");
        picker.type = "file";
        picker.accept = ".json,application/json";
        picker.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;";
        document.body.appendChild(picker);
        const cleanup = () => picker.remove();
        picker.addEventListener("change", async () => {
            const file = picker.files?.[0];
            try {
                if (!file) return;
                const parsed = validateFoxReplaceJSON(JSON.parse(await file.text()));
                if (typeof GM_setValue !== "function") {
                    throw new Error("Userscript storage is unavailable. Check GM_setValue permission.");
                }
                await Promise.resolve(GM_setValue(FOXREPLACE_STORE_KEY, parsed));
                state.foxReplaceDatabase = parsed;
                state.pageMatchedFoxReplaceRules = getPageMatchedFoxReplaceRules();
                renderRows();
                alert(`FoxReplace imported: ${parsed.groups.length} groups.`);
            } catch (error) {
                alert(`FoxReplace import failed: ${error.message}`);
                console.error("[WNC] FoxReplace import failed:", error);
            } finally {
                cleanup();
            }
        });
        picker.addEventListener("cancel", cleanup, { once: true });
        // Keep the picker opening synchronous with the import button click.
        picker.click();
    }
    function foxReplaceURLMatches(pattern, url) {
        const value = String(pattern || "").trim();
        if (!value) return true;
        if (value.startsWith("/")) {
            const lastSlash = value.lastIndexOf("/");
            if (lastSlash > 0) {
                try {
                    return new RegExp(value.slice(1, lastSlash), value.slice(lastSlash + 1)).test(url);
                } catch {
                    return false;
                }
            }
        }
        if (value.includes("*")) {
            const escaped = value
                .split("*")
                .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
                .join(".*");
            try {
                return new RegExp(escaped, "i").test(url);
            } catch {
                return false;
            }
        }
        return url.toLowerCase().includes(value.toLowerCase());
    }
    function compileFoxReplaceRule(rule) {
        const input = String(rule.input || "");
        const sensitive = rule.caseSensitive === true;
        if (rule.inputType === "regexp") return new RegExp(input, sensitive ? "gu" : "giu");
        const escaped = input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        // FoxReplace text and wholewords both require complete token boundaries.
        // This prevents "Bob" from matching "Bobert" while preserving phrase spaces.
        return new RegExp(
            `(?<![\\p{L}\\p{N}\\p{M}_])(?:${escaped})(?![\\p{L}\\p{N}\\p{M}_])`,
            sensitive ? "gu" : "giu"
        );
    }
    function getPageMatchedFoxReplaceRules() {
        // Keep every enabled rule available. Candidate matching and replacement-chain
        // discovery happen against the candidate itself, not against page-wide text.
        const rules = [];
        (state.foxReplaceDatabase.groups || []).forEach((group, groupIndex) => {
            if (!group || group.enabled === false) return;
            const urls = Array.isArray(group.urls) ? group.urls : [];
            const siteMatches = !urls.length || urls.some((pattern) => foxReplaceURLMatches(pattern, location.href));
            (group.substitutions || []).forEach((rule, ruleIndex) => {
                if (!rule || rule.enabled === false || typeof rule.input !== "string" || !rule.input) return;
                try {
                    // Compile once here to exclude malformed rules from matching and chains.
                    compileFoxReplaceRule({
                        inputType: rule.inputType || "text",
                        input: rule.input,
                        caseSensitive: rule.caseSensitive
                    });
                    rules.push({
                        group,
                        rule,
                        groupName: group.name || group.title || `Group ${groupIndex + 1}`,
                        groupIndex,
                        ruleIndex,
                        ruleId: `${groupIndex}:${ruleIndex}`,
                        siteMatches
                    });
                } catch (error) {
                    console.warn("[WNC] Invalid FoxReplace rule:", groupIndex, ruleIndex, error);
                }
            });
        });
        return rules;
    }
    function getCandidateFoxReplaceTokenCount(candidate, rule, value, useRulePattern) {
        const phrase = String(candidate.phrase || "").trim();
        const text = String(value || "").trim();
        if (!phrase || !text) return 0;
        try {
            if (useRulePattern && rule.inputType === "regexp") {
                const flags = rule.caseSensitive === true ? "u" : "iu";
                const exactRegex = new RegExp(`^(?:${text})$`, flags);
                return exactRegex.test(phrase)
                    ? (phrase.match(/[\p{L}\p{N}\p{M}]+/gu) || []).length
                    : 0;
            }
            const normalize = (value) => value.normalize("NFKC").replace(/[’‘]/g, "'");
            const left = normalize(phrase);
            const right = normalize(text);
            const equal = rule.caseSensitive === true ? left === right : left.toLocaleLowerCase() === right.toLocaleLowerCase();
            return equal ? (phrase.match(/[\p{L}\p{N}\p{M}]+/gu) || []).length : 0;
        } catch {
            return 0;
        }
    }
    function getCandidateFoxReplaceMatches(candidate) {
        const rules = state.pageMatchedFoxReplaceRules || [];
        const phrase = String(candidate.phrase || "").trim();
        if (!phrase) return [];

        const matchInput = (value, entry) =>
            getCandidateFoxReplaceTokenCount(
                { phrase: String(value || "") },
                entry.rule,
                entry.rule.input,
                true
            );

        // Candidate matches are rules whose INPUT matches the complete candidate.
        // Output relationships are collected separately and always displayed after
        // these direct candidate matches.
        const directMatches = rules
            .map((entry) => ({
                entry,
                tokenMatchCount: matchInput(phrase, entry)
            }))
            .filter((item) => item.tokenMatchCount > 0);
        if (!directMatches.length) return [];

        const relationPriority = { "duplicate output": 1, chain: 2, direct: 3 };
        const results = new Map();
        const addResult = (entry, relation, depth, rootId, tokenMatchCount = 0) => {
            let result = results.get(entry.ruleId);
            if (!result) {
                result = { ...entry, relation, depth, tokenMatchCount, rootIds: [] };
                results.set(entry.ruleId, result);
            } else if ((relationPriority[relation] || 0) > (relationPriority[result.relation] || 0)) {
                result.relation = relation;
                result.depth = depth;
                result.tokenMatchCount = tokenMatchCount;
            }
            if (!result.rootIds.includes(rootId)) result.rootIds.push(rootId);
        };

        // Walk each direct match independently, retaining its duplicate-output and
        // replacement-chain family for the existing display modes.
        for (const direct of directMatches) {
            const rootId = direct.entry.ruleId;
            addResult(direct.entry, "direct", 0, rootId, direct.tokenMatchCount);
            const queue = [];
            const visitedValues = new Set();

            const addDuplicateOutputs = (sourceEntry, depth) => {
                const sourceOutput = String(sourceEntry.rule.output ?? "");
                if (!sourceOutput) return;
                for (const duplicateEntry of rules) {
                    if (duplicateEntry.ruleId === sourceEntry.ruleId) continue;
                    if (String(duplicateEntry.rule.output ?? "") !== sourceOutput) continue;
                    addResult(duplicateEntry, "duplicate output", depth, rootId, 0);
                }
            };

            const initialOutput = String(direct.entry.rule.output || "");
            addDuplicateOutputs(direct.entry, 0);
            if (initialOutput) queue.push(initialOutput);

            while (queue.length) {
                const replacement = queue.shift();
                if (!replacement || visitedValues.has(replacement)) continue;
                visitedValues.add(replacement);

                // Continue only when a rule INPUT matches the entire prior OUTPUT.
                for (const nextEntry of rules) {
                    const chainTokenCount = matchInput(replacement, nextEntry);
                    if (!chainTokenCount) continue;

                    addResult(nextEntry, "chain", visitedValues.size, rootId, chainTokenCount);
                    const nextOutput = String(nextEntry.rule.output || "");
                    if (!nextOutput) continue;

                    addDuplicateOutputs(nextEntry, visitedValues.size);
                    if (!visitedValues.has(nextOutput)) queue.push(nextOutput);
                }
            }
        }

        // Order: direct candidate-input matches first; then output-related matches.
        // Within each section, site matches come first, followed by original
        // FoxReplace group/substitution order (never alphabetical or chain depth).
        return [...results.values()].sort(
            (a, b) =>
                Number(b.relation === "direct") - Number(a.relation === "direct") ||
                Number(b.siteMatches) - Number(a.siteMatches) ||
                a.groupIndex - b.groupIndex ||
                a.ruleIndex - b.ruleIndex
        );
    }
    function getDiscoveryCandidates(originalCandidates) {
        if (!originalCandidates.length) return [];
        const candidates = originalCandidates.map((candidate) => ({
            ...candidate,
            normalizedTokens: [...(candidate.normalizedTokens || [])]
        }));
        const getCount = (candidate) => Number(candidate.phraseCount ?? candidate.occurrences ?? 0);
        const compareRoots = (a, b) =>
            getCount(b) - getCount(a) ||
            (a.firstPos ?? 0) - (b.firstPos ?? 0) ||
            String(a.phrase || "").localeCompare(String(b.phrase || ""));
        const isSuffix = (shorter, longer) => {
            if (shorter.length >= longer.length) return false;
            const offset = longer.length - shorter.length;
            return shorter.every(
                (token, index) =>
                    String(token).toLocaleLowerCase() ===
                    String(longer[offset + index]).toLocaleLowerCase()
            );
        };

        // Build related-candidate groups from suffix relationships. The most
        // frequent candidate in each group is always its visible root.
        const parents = candidates.map((_, index) => index);
        const find = (index) => {
            let root = index;
            while (parents[root] !== root) root = parents[root];
            while (parents[index] !== index) {
                const next = parents[index];
                parents[index] = root;
                index = next;
            }
            return root;
        };
        const unite = (a, b) => {
            const rootA = find(a);
            const rootB = find(b);
            if (rootA !== rootB) parents[rootB] = rootA;
        };
        for (let i = 0; i < candidates.length; i++) {
            for (let j = i + 1; j < candidates.length; j++) {
                const a = candidates[i].normalizedTokens;
                const b = candidates[j].normalizedTokens;
                if (isSuffix(a, b) || isSuffix(b, a)) unite(i, j);
            }
        }

        const groupsByRoot = new Map();
        candidates.forEach((candidate, index) => {
            const root = find(index);
            if (!groupsByRoot.has(root)) groupsByRoot.set(root, []);
            groupsByRoot.get(root).push(candidate);
        });
        const groups = [...groupsByRoot.values()].map((members) => {
            members.sort(compareRoots);
            const root = members[0];
            const discovered = members.slice(1).sort(
                (a, b) =>
                    (a.firstPos ?? 0) - (b.firstPos ?? 0) ||
                    getCount(b) - getCount(a) ||
                    b.normalizedTokens.length - a.normalizedTokens.length ||
                    String(a.phrase || "").localeCompare(String(b.phrase || ""))
            );
            return [root, ...discovered];
        });
        groups.sort((a, b) => compareRoots(a[0], b[0]));
        return groups.flat();
    }
    function compareRightToLeftAlphabetical(a, b) {
        const reverseName = (value) =>
            Array.from(String(value ?? "").normalize("NFKC").trim()).reverse().join("");
        return reverseName(a).localeCompare(reverseName(b), undefined, {
            sensitivity: "base",
            numeric: true
        });
    }
    // ---------------------------------------------------------------------
    // UI rendering and scan orchestration
    // ---------------------------------------------------------------------
    function renderRows() {
        const tbody = document.getElementById("fr-rows");
        if (!tbody) return;
        let candidates =
            state.candidateSortMode === "discovery"
                ? getDiscoveryCandidates(state.currentCandidates)
                : [...state.currentCandidates];
        if (state.candidateFilterMode === "token-2-plus") {
            candidates = candidates.filter(
                (cand) => Array.isArray(cand.normalizedTokens) && cand.normalizedTokens.length >= 2
            );
        } else if (state.candidateFilterMode === "single-token") {
            candidates = candidates.filter(
                (cand) => Array.isArray(cand.normalizedTokens) && cand.normalizedTokens.length === 1
            );
        }
        if (state.candidateSortMode !== "discovery") {
            candidates.sort((a, b) => {
                switch (state.candidateSortMode) {
                    case "count-asc":
                        return a.phraseCount - b.phraseCount;
                    case "name-rtl":
                        return compareRightToLeftAlphabetical(
                            state.settings.edits[a.identityKey] ?? a.phrase,
                            state.settings.edits[b.identityKey] ?? b.phrase
                        );
                    case "count-desc":
                    default:
                        return b.phraseCount - a.phraseCount || a.firstPos - b.firstPos;
                }
            });
        }
        tbody.innerHTML = "";
        const mismatchButton = document.getElementById("fr-site-mismatches");
        if (mismatchButton) {
            const modeLabels = { first: "⚠ F", site: "⚠ S", all: "⚠ A" };
            const modeDescriptions = {
                first: "First matching FoxReplace rule and its related output matches",
                site: "Show only rules allowed on this site",
                all: "Show all matching rules, including site mismatches"
            };
            mismatchButton.textContent = modeLabels[foxReplaceDisplayMode] || modeLabels.first;
            mismatchButton.title = `${modeDescriptions[foxReplaceDisplayMode] || modeDescriptions.first} (click to change mode)`;
            mismatchButton.style.color = foxReplaceDisplayMode === "all" ? "#f44336" : "";
        }
        if (!candidates.length) {
            tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;color:#888;padding:15px;">No candidates found.</td></tr>`;
            return;
        }
        const columns = ["group", "replace", "with", "type", "case", "status"];
        const addCell = (row, value, title = "", className = "") => {
            const td = document.createElement("td");
            td.textContent = value == null || value === "" ? "—" : String(value);
            if (title) td.title = title;
            if (className) td.className = className;
            row.appendChild(td);
            return td;
        };
        for (const cand of candidates) {
            const name = state.settings.edits[cand.identityKey] ?? cand.phrase;
            const matches = getCandidateFoxReplaceMatches(cand);
            const visibleMatches = (() => {
                if (foxReplaceDisplayMode === "site") {
                    return matches.filter((match) => match.siteMatches);
                }
                if (foxReplaceDisplayMode === "all") {
                    return matches.filter((match) => {
                        if (match.siteMatches) return true;
                        const key = `${match.groupName}|${match.rule.inputType}|${match.rule.input}|${match.rule.output}|${match.rule.caseSensitive}`;
                        return !hiddenSiteMismatchRules.has(key);
                    });
                }
                const eligible = [...matches].filter((match) => {
                    if (match.siteMatches) return true;
                    const key = `${match.groupName}|${match.rule.inputType}|${match.rule.input}|${match.rule.output}|${match.rule.caseSensitive}`;
                    return !hiddenSiteMismatchRules.has(key);
                });
                const firstMatch = eligible
                    .filter((match) => match.relation === "direct")
                    .sort(
                        (a, b) =>
                            Number(b.siteMatches) - Number(a.siteMatches) ||
                            a.groupIndex - b.groupIndex ||
                            a.ruleIndex - b.ruleIndex
                    )[0];
                return firstMatch
                    ? eligible.filter((match) => match.rootIds.includes(firstMatch.ruleId))
                    : [];
            })();
            const ruleRows = visibleMatches.length ? visibleMatches : [null];
            ruleRows.forEach((match, ruleRowIndex) => {
                const tr = document.createElement("tr");
                if (ruleRowIndex === 0) {
                    addCell(tr, String(cand.firstPos + 1));
                    addCell(tr, String(cand.phraseCount));
                    const nameCell = document.createElement("td");
                    const nameButton = document.createElement("button");
                    nameButton.type = "button";
                    nameButton.textContent = name;
                    nameButton.title = "Load candidate into regex editor and copy name";
                    nameButton.style.cssText =
                        "border:0;background:transparent;color:#8ab4f8;padding:2px 0;text-align:left;max-width:300px;width:100%;white-space:normal;overflow-wrap:anywhere;";
                    nameButton.addEventListener("click", async (event) => {
                        event.stopPropagation();
                        const editor = document.getElementById("fr-candidate-editor");
                        if (editor) {
                            editor.value = name;
                            updateRegexPreview();
                        }
                        try {
                            if (navigator.clipboard?.writeText) {
                                await navigator.clipboard.writeText(name);
                                return;
                            }
                        } catch {}
                        const area = document.createElement("textarea");
                        area.value = name;
                        area.style.position = "fixed";
                        area.style.opacity = "0";
                        document.body.appendChild(area);
                        try {
                            area.select();
                            if (!document.execCommand("copy")) {
                                console.warn("[WNC] Candidate copy failed.");
                            }
                        } catch (error) {
                            console.warn("[WNC] Candidate copy failed:", error);
                        } finally {
                            area.remove();
                        }
                    });
                    nameCell.appendChild(nameButton);
                    tr.appendChild(nameCell);
                } else {
                    addCell(tr, "");
                    addCell(tr, "");
                    addCell(tr, "↳");
                }
                if (match) {
                    const rule = match.rule;
                    const type = rule.inputType === "regexp" ? "Rx" : rule.inputType === "wholewords" ? "Ww" : "Tx";
                    addCell(tr, match.groupName, match.groupName, "fr-rule-text");
                    const regexCell = addCell(tr, "", "", "fr-replace-text");
                    const regexButton = document.createElement("button");
                    regexButton.type = "button";
                    regexButton.textContent = rule.input;
                    const relationship = match.relation === "direct"
                        ? "Direct candidate input match"
                        : match.relation === "output"
                          ? "Candidate exactly matches rule output"
                          : match.relation === "chain"
                            ? `Replacement chain (step ${match.depth})`
                            : "Duplicate output match (exact output equality)";
                    regexButton.title = `${relationship}${match.siteMatches ? "" : " — click to hide this mismatched regex"}`;
                    regexButton.style.cssText =
                        "display:block;border:0;background:transparent;color:inherit;padding:0;text-align:left;width:max-content;max-width:600px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;";
                    if (!match.siteMatches) {
                        regexButton.style.color = "#f44336";
                        regexButton.addEventListener("click", (event) => {
                            event.stopPropagation();
                            const key = `${match.groupName}|${rule.inputType}|${rule.input}|${rule.output}|${rule.caseSensitive}`;
                            hiddenSiteMismatchRules.add(key);
                            renderRows();
                        });
                    }
                    regexCell.appendChild(regexButton);
                    addCell(tr, rule.output, rule.output, "fr-rule-text");
                    addCell(tr, type);
                    addCell(tr, rule.caseSensitive ? "Y" : "N");
                    const statusCell = document.createElement("td");
                    statusCell.textContent = "●";
                    statusCell.style.color = match.siteMatches ? "#4caf50" : "#f44336";
                    statusCell.title = match.siteMatches
                        ? "Rule matches this page and the site is allowed"
                        : "Rule matches this page, but the site does not match";
                    statusCell.style.textAlign = "center";
                    tr.appendChild(statusCell);
                } else {
                    columns.forEach(() => addCell(tr, ""));
                }
                tbody.appendChild(tr);
            });
        }
    }
    function renderAccumulatedScan() {
        state.currentCandidates = processCandidates(state.accumulatedOccurrences);
        state.pageMatchedFoxReplaceRules = getPageMatchedFoxReplaceRules();
        renderRows();
    }
    function runScan() {
        if (state.isScanning) return;
        state.isScanning = true;
        try {
            const extracted = extractVisibleText(document.body);
            const runs = extracted.segments;
            const newOccurrences = [];
            let position = 0;
            for (const run of runs) {
                const runNodes = run.segments.map((segment) => segment.node);
                const occurrences = extractRunOccurrences(run);
                for (const occurrence of occurrences) {
                    occurrence.sourceNodes = runNodes;
                    occurrence.position = position++;
                    newOccurrences.push(occurrence);
                }
            }
            state.accumulatedOccurrences = newOccurrences;
            renderAccumulatedScan();
            startScanObserver();
        } finally {
            state.isScanning = false;
        }
    }
    function startScanObserver() {
        if (state.observer) {
            state.observer.disconnect();
            state.observer = null;
        }
        if (state.observerFlushTimer !== null) {
            clearTimeout(state.observerFlushTimer);
            state.observerFlushTimer = null;
        }
        // Schedule a complete rescan after page content changes.
        const scheduleRescan = () => {
            if (state.observerFlushTimer !== null) {
                clearTimeout(state.observerFlushTimer);
            }
            state.observerFlushTimer = setTimeout(() => {
                state.observerFlushTimer = null;
                if (!document.getElementById(PANEL_ID) || state.isScanning) return;
                runScan();
            }, 250);
        };
        // Register Pagetual events only once.
        if (!startScanObserver.pagetualListenersAdded) {
            document.addEventListener("AutoPagerize_DOMNodeInserted", scheduleRescan, true);
            document.addEventListener("GM_AutoPagerizeNextPageLoaded", scheduleRescan, true);
            startScanObserver.pagetualListenersAdded = true;
        }
        // Also watch ordinary DOM changes from the website.
        const isWncNode = (node) => {
            if (!node) return false;
            const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
            return !!element && (element.id === PANEL_ID || !!element.closest(`#${PANEL_ID}`));
        };
        state.observer = new MutationObserver((mutations) => {
            if (!mutations.length) return;
            const hasPageMutation = mutations.some((mutation) => {
                // Ignore mutations originating inside WNC.
                if (isWncNode(mutation.target)) return false;
                // Ignore panel insertion/removal when the body is the mutation target.
                if (mutation.type === "childList") {
                    const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes];
                    if (changedNodes.length && changedNodes.every(isWncNode)) return false;
                }
                return true;
            });
            if (!hasPageMutation) return;
            scheduleRescan();
        });
        state.observer.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ["hidden", "aria-hidden", "style", "class", "inert"]
        });
    }
    function createPanel() {
        if (document.getElementById(PANEL_ID)) return;
        ensureStyle();
        const panel = document.createElement("div");
        panel.id = PANEL_ID;
        panel.style.left = `${Math.max(0, state.settings.x)}px`;
        panel.style.top = `${Math.max(0, state.settings.y)}px`;
        panel.innerHTML = `
        <div class="fr-head">
            <input
                id="fr-candidate-editor"
                class="fr-candidate-editor"
                type="text"
                placeholder="Select a candidate..."
                title="Edit candidate name for regex generation"
            />
            <label style="display:flex; align-items:center; gap:4px; margin-left: auto;" title="Template">
                <span style="font-size:11px;">Tm</span>
                <select id="fr-template" title="Template">
                    ${TEMPLATES.map(
                        (t) =>
                            `<option value="${t}" ${t === state.settings.template ? "selected" : ""}>${{ Other: "Ot", Korean: "Kr", K2: "K2", Japanese: "Jp", "Japanese 2": "J2" }[t] || t.slice(0, 2)}</option>`
                    ).join("")}
                </select>
            </label>
            <button id="fr-scan" title="Scan the page">🔍</button>
            <button id="fr-import-json" type="button" title="Import FoxReplace JSON">JSON</button>
            <button id="fr-site-mismatches" title="Show site-mismatched regex matches">⚠</button>
            <button id="fr-sort-filter" title="Sort and filters">So</button>
            <button id="fr-empty" title="Clear accumulated scan data">🗑</button>
            <button id="fr-minimize" title="Minimize panel">−</button>
            <button id="fr-close" title="Close Panel">×</button>
        </div>
        <div class="fr-regex-preview-row">
            <input
                id="fr-regex-preview"
                type="text"
                readonly
                placeholder="Generated regex preview"
                title="Generated regular expression"
            />
            <button id="fr-regex-preview-copy" title="Copy generated regular expression">📋</button>
        </div>
        <div class="fr-tablewrap" id="fr-tablewrap">
            <table id="fr-table">
                <thead>
                    <tr>
<th>P</th>
<th>Ct</th>
<th>Name</th>
<th>Group</th>
<th>Replace</th>
<th>With</th>
<th>Ty</th>
<th>Cs</th>
<th>St</th>
                    </tr>
                </thead>
                <tbody id="fr-rows"></tbody>
            </table>
        </div>
    `;
        document.body.appendChild(panel);
        const minimizeButton = panel.querySelector("#fr-minimize");
        minimizeButton.addEventListener("click", () => {
            const minimized = panel.classList.toggle("fr-minimized");
            minimizeButton.textContent = minimized ? "▢" : "—";
            minimizeButton.title = minimized ? "Restore panel" : "Minimize panel";
        });
        panel.querySelector("#fr-scan").addEventListener("click", runScan);
        // File pickers require a trusted page click; userscript menu callbacks may lack activation.
        panel.querySelector("#fr-import-json").addEventListener("click", importFoxReplaceJSON);
        panel.querySelector("#fr-site-mismatches").addEventListener("click", () => {
            const modes = ["first", "site", "all"];
            const currentIndex = modes.indexOf(foxReplaceDisplayMode);
            foxReplaceDisplayMode = modes[(currentIndex + 1) % modes.length];
            hiddenSiteMismatchRules.clear();
            renderRows();
        });
        panel.querySelector("#fr-sort-filter").addEventListener("click", () => {
            const existingMenu = document.getElementById("fr-sort-filter-menu");
            if (existingMenu) {
                existingMenu.remove();
                return;
            }
            const menu = document.createElement("div");
            menu.id = "fr-sort-filter-menu";
            menu.style.cssText = `
            position: absolute;
            top: 36px;
            right: 8px;
            z-index: 10;
            display: flex;
            flex-direction: column;
            gap: 6px;
            padding: 10px;
            background: #292c32;
            border: 1px solid #555;
            border-radius: 4px;
            box-shadow: 0 4px 12px rgba(0,0,0,.4);
        `;
            menu.innerHTML = `
            <strong style="font-size:12px;">Sort</strong>
            <button type="button" data-action="discovery">Disc</button>
            <button type="button" data-action="count-desc">Count</button>
            <button type="button" data-action="name-rtl">Name R→L</button>
            <hr style="width:100%;border:0;border-top:1px solid #555;">
            <strong style="font-size:12px;">Filters</strong>
            <button type="button" data-action="token-2-plus">2+</button>
            <button type="button" data-action="show-all">All</button>
            <button type="button" data-action="single-token">1</button>
        `;
            panel.appendChild(menu);
            menu.addEventListener("click", (e) => {
                const button = e.target.closest("button[data-action]");
                if (!button) return;
                switch (button.dataset.action) {
                    case "count-desc":
                        state.candidateSortMode = "count-desc";
                        break;
                    case "count-asc":
                        state.candidateSortMode = "count-asc";
                        break;
                    case "name-rtl":
                        state.candidateSortMode = "name-rtl";
                        break;
                    case "discovery":
                        state.candidateSortMode = "discovery";
                        break;
                    case "token-2-plus":
                        state.candidateFilterMode = "token-2-plus";
                        break;
                    case "show-all":
                        state.candidateFilterMode = "all";
                        break;
                    case "single-token":
                        state.candidateFilterMode = "single-token";
                        break;
                }
                menu.remove();
                renderRows();
            });
        });
        panel.querySelector("#fr-empty").addEventListener("click", () => {
            state.accumulatedOccurrences = [];
            state.currentCandidates = [];
            renderRows();
        });
        panel.querySelector("#fr-template").addEventListener("change", (e) => {
            state.settings.template = e.target.value;
            saveSettings();
            renderRows();
            updateRegexPreview();
        });
        panel.querySelector("#fr-candidate-editor").addEventListener("input", updateRegexPreview);
        panel.querySelector("#fr-regex-preview-copy").addEventListener("click", async () => {
            const preview = panel.querySelector("#fr-regex-preview");
            if (!preview.value) return;
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(preview.value);
                    return;
                }
            } catch {}
            preview.focus();
            preview.select();
            try {
                if (!document.execCommand("copy")) {
                    console.warn("[WNC] Regex copy failed.");
                }
            } finally {
                preview.setSelectionRange(0, 0);
            }
        });
        panel.querySelector("#fr-close").addEventListener("click", () => {
            saveSettings();
            if (state.observer) {
                state.observer.disconnect();
                state.observer = null;
            }
            if (state.observerFlushTimer !== null) {
                clearTimeout(state.observerFlushTimer);
                state.observerFlushTimer = null;
            }
            panel.remove();
        });
        makeDraggable(panel, panel.querySelector(".fr-head"));
        runScan();
    }
    function makeDraggable(panel, handle) {
        let isDragging = false;
        let startX, startY, initialLeft, initialTop;
        let activePointerId = null;
        function stopDragging() {
            if (!isDragging) return;
            isDragging = false;
            activePointerId = null;
            state.settings.x = panel.offsetLeft;
            state.settings.y = panel.offsetTop;
            saveSettings();
        }
        handle.addEventListener("pointerdown", (e) => {
            if (e.target.closest("button, select, input, label")) return;
            if (e.button !== 0) return;
            isDragging = true;
            activePointerId = e.pointerId;
            startX = e.clientX;
            startY = e.clientY;
            initialLeft = panel.offsetLeft;
            initialTop = panel.offsetTop;
            e.preventDefault();
            panel.setPointerCapture(e.pointerId);
        });
        panel.addEventListener("pointermove", (e) => {
            if (!isDragging || e.pointerId !== activePointerId) return;
            panel.style.left = `${Math.max(0, initialLeft + e.clientX - startX)}px`;
            panel.style.top = `${Math.max(0, initialTop + e.clientY - startY)}px`;
        });
        panel.addEventListener("pointerup", (e) => {
            if (e.pointerId !== activePointerId) return;
            stopDragging();
            if (panel.hasPointerCapture(e.pointerId)) {
                panel.releasePointerCapture(e.pointerId);
            }
        });
        panel.addEventListener("pointercancel", stopDragging);
        panel.addEventListener("lostpointercapture", stopDragging);
        window.addEventListener("blur", stopDragging);
    }
    if (typeof GM_registerMenuCommand === "function") {
        GM_registerMenuCommand("WNC → Open panel", createPanel);
    }
})();
