// ==UserScript==
// @name         Webnovel Cleaner
// @namespace    CPS
// @version      1.0.26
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
    const PRESERVED_TITLE_PATTERNS = [
        /^young\s+master$/i,
        /^young\s+lady$/i,
        /^young\s+miss$/i,
        /^young\s+lord$/i,
        /^sect\s+master$/i,
        /^sect\s+leader$/i,
        /^guild\s+master$/i,
        /^pavilion\s+master$/i,
        /^palace\s+master$/i,
        /^clan\s+head$/i,
        /^clan\s+leader$/i,
        /^family\s+head$/i,
        /^patriarch$/i,
        /^matriarch$/i,
        /^grand\s+elder$/i,
        /^great\s+elder$/i,
        /^first\s+elder$/i,
        /^second\s+elder$/i,
        /^third\s+elder$/i,
        /^supreme\s+elder$/i,
        /^elder$/i,
        /^master$/i,
        /^grandmaster$/i,
        /^lord$/i,
        /^lady$/i,
        /^duke$/i,
        /^duchess$/i,
        /^count$/i,
        /^countess$/i,
        /^marquis$/i,
        /^baron$/i,
        /^viscount$/i,
        /^prince$/i,
        /^princess$/i,
        /^emperor$/i,
        /^empress$/i,
        /^king$/i,
        /^queen$/i,
        /^chief$/i,
        /^captain$/i,
        /^commander$/i,
        /^general$/i,
        /^director$/i,
        /^chairman$/i,
        /^president$/i,
        /^vice\s+president$/i,
        /^manager$/i,
        /^team\s+leader$/i,
        /^department\s+head$/i,
        /^professor$/i,
        /^doctor$/i,
        /^sir$/i,
        /^madam$/i,
        /^senior\s+brother$/i,
        /^senior\s+sister$/i,
        /^junior\s+brother$/i,
        /^junior\s+sister$/i,
        /^eldest\s+brother$/i,
        /^eldest\s+sister$/i,
        /^martial\s+uncle$/i,
        /^martial\s+aunt$/i,
        /^daoist$/i,
        /^venerable$/i
    ];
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
        settings: loadSettings(),
        currentCandidates: [],
        accumulatedOccurrences: [],
        accumulatedLowercaseEvidence: new Set(),
        isScanning: false,
        foxReplaceDatabase: loadFoxReplaceDatabase(),
        pageMatchedFoxReplaceRules: [],
        foxReplaceFilePicker: null,
        expandedCandidateIdentities: new Set(),
        dragController: null
    };
    const scannedNodeIds = new WeakMap();
    let nextScannedNodeId = 1;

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

    function createEmptyFoxReplaceDatabase() {
        return {
            version: 1,
            groups: []
        };
    }

    function loadFoxReplaceDatabase() {
        try {
            const saved = GM_getValue(FOXREPLACE_STORE_KEY, null);
            if (!saved || typeof saved !== "object") {
                return createEmptyFoxReplaceDatabase();
            }
            return validateFoxReplaceJSON(saved);
        } catch {
            return createEmptyFoxReplaceDatabase();
        }
    }

    function validateFoxReplaceJSON(data) {
        if (!data || typeof data !== "object" || Array.isArray(data)) {
            throw new Error("Invalid FoxReplace JSON root object.");
        }
        const rawGroups = Array.isArray(data.groups)
            ? data.groups
            : Array.isArray(data.substitutionGroups)
              ? data.substitutionGroups
              : null;
        if (!rawGroups) {
            throw new Error("Missing groups array in FoxReplace JSON.");
        }
        const groups = rawGroups.map((group, idx) => {
            if (!group || typeof group !== "object" || Array.isArray(group)) {
                throw new Error(`Invalid group at index ${idx}.`);
            }
            const rawSubs = Array.isArray(group.substitutions)
                ? group.substitutions
                : Array.isArray(group.rules)
                  ? group.rules
                  : [];
            const substitutions = rawSubs
                .filter((rule) => rule && typeof rule === "object" && !Array.isArray(rule))
                .map((rule) => ({
                    enabled: rule.enabled !== false,
                    input: typeof rule.input === "string" ? rule.input : String(rule.find ?? rule.search ?? ""),
                    output: typeof rule.output === "string" ? rule.output : String(rule.replace ?? ""),
                    inputType:
                        rule.inputType === "regexp" || rule.inputType === "wholewords" || rule.inputType === "text"
                            ? rule.inputType
                            : rule.regex === true || rule.isRegex === true
                              ? "regexp"
                              : rule.wholeWords === true
                                ? "wholewords"
                                : "text",
                    caseSensitive: Boolean(rule.caseSensitive)
                }));
            const urls = Array.isArray(group.urls)
                ? group.urls.map((u) => String(u)).filter(Boolean)
                : Array.isArray(group.sites)
                  ? group.sites.map((u) => String(u)).filter(Boolean)
                  : [];
            return {
                name:
                    typeof group.name === "string"
                        ? group.name
                        : typeof group.title === "string"
                          ? group.title
                          : `Group ${idx + 1}`,
                enabled: group.enabled !== false,
                urls,
                substitutions
            };
        });
        return {
            version: Number.isFinite(Number(data.version)) ? Number(data.version) : 1,
            groups
        };
    }

    function importFoxReplaceJSON() {
        if (state.foxReplaceFilePicker) {
            try {
                state.foxReplaceFilePicker.remove();
            } catch {}
            state.foxReplaceFilePicker = null;
        }
        const picker = document.createElement("input");
        picker.type = "file";
        picker.accept = ".json,application/json";
        picker.style.display = "none";
        state.foxReplaceFilePicker = picker;
        document.body.appendChild(picker);

        const cleanup = () => {
            try {
                picker.remove();
            } catch {}
            if (state.foxReplaceFilePicker === picker) {
                state.foxReplaceFilePicker = null;
            }
        };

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
        picker.click();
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

    // ---------------------------------------------------------------------
    // 1. Scanning and candidate generation (Candidate Scan + Sentence-Start Scan)
    // ---------------------------------------------------------------------
    function isSentenceStartPosition(text, startPos) {
        let i = startPos - 1;
        while (i >= 0 && /[ \t"'“”‘’(\[{<—–-]/.test(text[i])) {
            if (text[i] === "\n" || text[i] === "\r") {
                return true;
            }
            i--;
        }
        if (i < 0) return true;
        const ch = text[i];
        if (ch === "\n" || ch === "\r") {
            return true;
        }
        if (ch === "!" || ch === "?" || ch === "…") {
            return true;
        }
        if (ch === ".") {
            if (i >= 2 && text.slice(i - 2, i + 1) === "...") {
                return true;
            }
            const beforeDot = text.slice(0, i);
            const prevWordMatch = beforeDot.match(/([A-Za-zÀ-ÖØ-öø-ÿĀ-ž]+)$/);
            if (prevWordMatch) {
                const prevWord = prevWordMatch[1];
                if (ABBREVIATIONS.has(prevWord) || /^[A-Z]$/.test(prevWord)) {
                    return false;
                }
            }
            return true;
        }
        return false;
    }

    function isPreservedTitleOrFormOfAddress(phrase) {
        const normalized = String(phrase || "")
            .trim()
            .replace(/\s+/g, " ");
        if (!normalized) return false;
        if (PRESERVED_TITLE_PATTERNS.some((rx) => rx.test(normalized))) {
            return true;
        }
        const tokens = normalized.split(/\s+/);
        if (tokens.length >= 2) {
            const firstOne = tokens[0];
            const firstTwo = `${tokens[0]} ${tokens[1]}`;
            if (
                PRESERVED_TITLE_PATTERNS.some((rx) => rx.test(firstOne)) ||
                PRESERVED_TITLE_PATTERNS.some((rx) => rx.test(firstTwo))
            ) {
                return true;
            }
        }
        return false;
    }

    // Separate Sentence-Start / Lowercase-Evidence Scan:
    // Collects lowercase words/phrases strictly as exclusion evidence (never as candidates).
    function collectLowercaseEvidence(text, evidenceSet = new Set()) {
        const snapshot = String(text || "");
        const lowerRegex = /\b[a-zà-öø-ÿā-ž][a-zà-öø-ÿā-ž'’-]*(?:\s+[a-zà-öø-ÿā-ž][a-zà-öø-ÿā-ž'’-]*){0,2}\b/g;
        let match;
        while ((match = lowerRegex.exec(snapshot)) !== null) {
            const raw = match[0]
                .trim()
                .replace(/[’‘]/g, "'")
                .replace(/(?:'s|s')$/i, "");
            if (!raw) continue;
            evidenceSet.add(raw.toLowerCase());
            for (const part of raw.split(/\s+/)) {
                const cleaned = part.replace(/(?:'s|s')$/i, "");
                if (cleaned) {
                    evidenceSet.add(cleaned.toLowerCase());
                }
            }
        }
        return evidenceSet;
    }

    // Primary Candidate Scan: discovers capitalized candidate phrases and tags sentence-start position.
    function extractOccurrences(text, sourceNode = null, options = {}) {
        const occurrences = [];
        const diagnostics = options.diagnostics || null;
        const snapshot = String(text || "");
        const abbreviationPattern = [...ABBREVIATIONS]
            .sort((a, b) => b.length - a.length)
            .map((abbr) => abbr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join("|");
        const tokenPattern = String.raw`(?:(?:${abbreviationPattern})\.(?![A-Za-zÀ-ÖØ-öø-ÿĀ-ž])|(?:${abbreviationPattern})(?![A-Za-zÀ-ÖØ-öø-ÿĀ-ž])|[A-Z](?:\.[A-Z]){1,}\.|[A-Z]\.|[A-Z]{2,}|[A-ZÀ-ÖØ-ÞĀ-Ž][A-Za-zà-öø-ÿā-ž0-9'’-]*)`;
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
            const atSentenceStart = isSentenceStartPosition(snapshot, match.index);
            const occurrence = {
                phrase,
                sourceNode,
                startPos: match.index,
                endPos: match.index + match[1].length,
                atSentenceStart,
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
        const rawTokens = expanded.trim().split(/\s+/).filter(Boolean);
        return rawTokens.map((rawToken) => {
            const base = rawToken.replace(/\.+$/, "");
            const original = ABBREVIATIONS.has(base) ? `${base}.` : rawToken.replace(/\./g, "");
            return {
                original,
                normalized: null,
                filterDecision: null,
                filterReason: null,
                identity: null
            };
        });
    }

    function normalizeTokens(tokens, knownTokens) {
        return tokens.map((record) => {
            const normalized = normalizeToken(record.original, knownTokens);
            const abbreviation = record.original.replace(/\.$/, "");
            return {
                ...record,
                normalized: ABBREVIATIONS.has(abbreviation) ? `${normalized}.` : normalized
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
        const remaining = normalized.filter(
            (record) => !All_Words.has(record.original) && !isContraction(record.original)
        );
        if (!remaining.length) return [];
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

    // ---------------------------------------------------------------------
    // 2. Sentence-start exclusion & Early rarity filtering
    // ---------------------------------------------------------------------
    function hasPositionalCapitalizationEvidence(candidate, lowercaseEvidence) {
        const lowerPhrase = String(candidate.phrase || "").toLowerCase();
        if (lowerPhrase && lowercaseEvidence.has(lowerPhrase)) {
            return true;
        }
        const tokens = candidate.normalizedTokens || [];
        if (tokens.length === 1) {
            const singleToken = String(tokens[0] || "");
            const singleLower = singleToken.toLowerCase();
            if (
                lowercaseEvidence.has(singleLower) ||
                All_Words.has(singleToken) ||
                WORD_FILTER.has(singleToken) ||
                singleToken.length <= 1
            ) {
                return true;
            }
        }
        return false;
    }

    function isSentenceStartOnlyCandidate(candidate, lowercaseEvidence) {
        if (isPreservedTitleOrFormOfAddress(candidate.phrase)) {
            return false;
        }
        const occs = candidate.sourceOccurrences || [];
        if (!occs.length) return false;
        const hasQualifyingMidSentenceOccurrence = occs.some((occ) => !occ.atSentenceStart);
        if (hasQualifyingMidSentenceOccurrence) {
            return false;
        }
        return hasPositionalCapitalizationEvidence(candidate, lowercaseEvidence);
    }

    function applyEarlyRarityFilter(candidates) {
        if (!candidates.length) return [];
        const maxCount = candidates.reduce((max, cand) => Math.max(max, cand.phraseCount), 0);

        const candidateTokenSets = candidates.map((cand) => {
            const set = new Set();
            for (const tok of cand.normalizedTokens || []) {
                const lower = String(tok || "")
                    .trim()
                    .toLowerCase();
                if (lower) set.add(lower);
            }
            return set;
        });

        return candidates.filter((cand, idx) => {
            const count = cand.phraseCount;
            const isRare = count < 2 || count < maxCount * 0.05;
            if (!isRare) return true;

            const ownTokens = candidateTokenSets[idx];
            let hasMatchingToken = false;
            for (let otherIdx = 0; otherIdx < candidates.length; otherIdx++) {
                if (otherIdx === idx) continue;
                const otherTokens = candidateTokenSets[otherIdx];
                for (const tok of ownTokens) {
                    if (otherTokens.has(tok)) {
                        hasMatchingToken = true;
                        break;
                    }
                }
                if (hasMatchingToken) break;
            }

            const shouldRemove = isRare && !hasMatchingToken;
            return !shouldRemove;
        });
    }

    function processCandidates(occurrences, lowercaseEvidence = new Set()) {
        const knownTokens = buildKnownTokens(occurrences);
        const phraseMap = new Map();
        for (const occ of occurrences) {
            const phrase = String(occ.phrase || "").trim();
            if (!phrase) continue;
            if (!/[A-ZÀ-ÖØ-ÞĀ-Ž]/.test(phrase)) continue;

            const tokens = meaningfulTokens(phrase, knownTokens);
            if (!tokens.length) continue;
            const displayPhrase = tokens.join(" ");
            if (!/[A-ZÀ-ÖØ-ÞĀ-Ž]/.test(displayPhrase)) continue;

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

        const nonSentenceStartCandidates = [...phraseMap.values()].filter(
            (cand) => !isSentenceStartOnlyCandidate(cand, lowercaseEvidence)
        );

        const countedCandidates = calculateCandidateCounts(nonSentenceStartCandidates);
        return applyEarlyRarityFilter(countedCandidates);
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

    // ---------------------------------------------------------------------
    // 4. Regex generation (ASCII-compatible templates + K2 fix + longer-phrase matching)
    // ---------------------------------------------------------------------
    function generateRegex(phrase, template) {
        const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const boundaryStart = "(?<![a-z])";
        const boundaryEnd = "(?![a-z])";
        const cleanToken = (token) => token.replace(/[’‘]/g, "'").replace(/(?:'s|s')$/i, "");
        const tokenPattern = (token) => {
            const clean = cleanToken(token);
            const base = clean.replace(/\.+$/, "");
            if (ABBREVIATIONS.has(base)) return escapeRegex(base) + "\\.";
            if (/^[A-ZĀĒĪŌŪ]$/.test(base)) return escapeRegex(base) + "\\.?";
            return escapeRegex(base);
        };
        const koreanTokenPattern = (token) => {
            const base = cleanToken(token).replace(/\.+$/, "");
            const pattern = escapeRegex(base).replace(/-/g, "[- ]?");
            return ABBREVIATIONS.has(base) ? pattern + "\\." : pattern;
        };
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
                } else if (tokens.length >= 4) {
                    titleAlternatives = [tokens.slice(0, tokens.length - 2).join(" ")];
                    nameTokens = tokens.slice(tokens.length - 2);
                } else if (tokens.length === 3) {
                    titleAlternatives = [tokens[0]];
                    nameTokens = tokens.slice(1);
                }
                if (titleAlternatives.length && nameTokens.length >= 2) {
                    const titlePattern =
                        titleAlternatives.length > 1
                            ? `(?:${titleAlternatives
                                  .map((title) => title.split(/\s+/).map(tokenPattern).join(" "))
                                  .join("|")})`
                            : titleAlternatives[0].split(/\s+/).map(tokenPattern).join(" ");
                    const surname = buildToken(nameTokens[0], koreanTokenPattern);
                    const givenName = buildToken(nameTokens[nameTokens.length - 1], koreanTokenPattern);
                    generated.push(`(?:${titlePattern} )?(?:${surname} )?${givenName}`);
                    generated.push(`(?:${titlePattern} )${surname}`);
                } else if (nameTokens.length === 1) {
                    generated.push(buildToken(nameTokens[0], koreanTokenPattern));
                } else {
                    generated.push(tokens.map((token) => buildToken(token, koreanTokenPattern)).join(" "));
                }
                continue;
            }
            if (template === "Korean") {
                const pipeIndex = tokens.findIndex((token) => token.includes("|"));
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

    function updateRegexPreview() {
        const editor = document.getElementById("fr-candidate-editor");
        const preview = document.getElementById("fr-regex-preview");
        if (!editor || !preview) return;
        preview.value = generateRegex(editor.value, state.settings.template);
    }
    // ---------------------------------------------------------------------
    // FoxReplace matching:
    // - Input matching (direct and chain): allows matching within longer phrases without full-string anchors.
    // - Output matching: requires 100% exact equality.
    // ---------------------------------------------------------------------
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
        return new RegExp(
            `(?<![\\p{L}\\p{N}\\p{M}_])(?:${escaped})(?![\\p{L}\\p{N}\\p{M}_])`,
            sensitive ? "gu" : "giu"
        );
    }

    function getPageMatchedFoxReplaceRules() {
        const rules = [];
        (state.foxReplaceDatabase.groups || []).forEach((group, groupIndex) => {
            if (!group || group.enabled === false) return;
            const urls = Array.isArray(group.urls) ? group.urls : [];
            const siteMatches = !urls.length || urls.some((pattern) => foxReplaceURLMatches(pattern, location.href));
            (group.substitutions || []).forEach((rule, ruleIndex) => {
                if (!rule || rule.enabled === false || typeof rule.input !== "string" || !rule.input) return;
                try {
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

    function normalizeComparableText(val) {
        return String(val ?? "")
            .normalize("NFKC")
            .replace(/[’‘]/g, "'")
            .replace(/\s+/g, " ")
            .trim();
    }

    function countMatchedWordTokens(text) {
        const matches = String(text || "").match(/[\p{L}\p{N}\p{M}_-]+/gu);
        return matches ? matches.length : 0;
    }

    // Input matching: checks whether a rule's input pattern matches within `targetText` (longer phrases allowed).
    function matchFoxReplaceInput(targetText, rule) {
        const phrase = normalizeComparableText(targetText);
        const inputText = String(rule?.input ?? "").trim();
        if (!phrase || !inputText) return 0;

        try {
            if (rule.inputType === "regexp") {
                const flags = rule.caseSensitive === true ? "gu" : "giu";
                const rx = new RegExp(inputText, flags);
                const found = phrase.match(rx);
                if (!found || !found.length) return 0;
                return Math.max(1, countMatchedWordTokens(found[0]));
            }

            const normalizedInput = normalizeComparableText(inputText);
            if (!normalizedInput) return 0;
            const left = rule.caseSensitive === true ? phrase : phrase.toLowerCase();
            const right = rule.caseSensitive === true ? normalizedInput : normalizedInput.toLowerCase();
            if (!left.includes(right)) return 0;
            return Math.max(1, countMatchedWordTokens(right));
        } catch {
            return 0;
        }
    }

    // Output matching: 100% exact equality required exclusively for output matches.
    function matchFoxReplaceOutputExact(targetText, rule) {
        const phrase = normalizeComparableText(targetText);
        const outputText = normalizeComparableText(rule?.output ?? "");
        if (!phrase || !outputText) return 0;

        const left = rule.caseSensitive === true ? phrase : phrase.toLowerCase();
        const right = rule.caseSensitive === true ? outputText : outputText.toLowerCase();
        if (left !== right) return 0;
        return Math.max(1, countMatchedWordTokens(phrase));
    }

    function getCandidateFoxReplaceMatches(candidate) {
        const rules = state.pageMatchedFoxReplaceRules || [];
        const phrase = String(candidate.phrase || "").trim();

        if (!phrase) return [];

        const directMatches = rules
            .map((entry) => ({
                entry,
                tokenMatchCount: matchFoxReplaceInput(phrase, entry.rule)
            }))
            .filter((item) => item.tokenMatchCount > 0);

        const outputMatches = rules
            .map((entry) => ({
                entry,
                tokenMatchCount: matchFoxReplaceOutputExact(phrase, entry.rule)
            }))
            .filter((item) => item.tokenMatchCount > 0);

        const relationPriority = {
            direct: 4,
            chain: 3,
            "duplicate output": 2,
            output: 1
        };

        const results = new Map();

        const addResult = (entry, relation, depth, rootId, tokenMatchCount = 0) => {
            let result = results.get(entry.ruleId);

            if (!result) {
                result = {
                    ...entry,
                    relation,
                    depth,
                    tokenMatchCount,
                    rootIds: []
                };

                results.set(entry.ruleId, result);
            } else if (relationPriority[relation] > relationPriority[result.relation]) {
                result.relation = relation;
                result.depth = depth;
                result.tokenMatchCount = tokenMatchCount;
            }

            if (!result.rootIds.includes(rootId)) {
                result.rootIds.push(rootId);
            }
        };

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

                    if (String(duplicateEntry.rule.output ?? "") !== sourceOutput) {
                        continue;
                    }

                    addResult(duplicateEntry, "duplicate output", depth, rootId);
                }
            };

            const initialOutput = String(direct.entry.rule.output ?? "");

            addDuplicateOutputs(direct.entry, 0);

            if (initialOutput) {
                queue.push(initialOutput);
            }

            while (queue.length) {
                const replacement = queue.shift();

                if (!replacement || visitedValues.has(replacement)) {
                    continue;
                }

                visitedValues.add(replacement);

                for (const nextEntry of rules) {
                    const tokenCount = matchFoxReplaceInput(replacement, nextEntry.rule);

                    if (!tokenCount) continue;

                    addResult(nextEntry, "chain", visitedValues.size, rootId, tokenCount);

                    const nextOutput = String(nextEntry.rule.output ?? "");

                    if (!nextOutput) continue;

                    addDuplicateOutputs(nextEntry, visitedValues.size);

                    if (!visitedValues.has(nextOutput)) {
                        queue.push(nextOutput);
                    }
                }
            }
        }

        for (const outputMatch of outputMatches) {
            const entry = outputMatch.entry;

            addResult(entry, "output", 0, entry.ruleId, outputMatch.tokenMatchCount);
        }

        const relationOrder = {
            direct: 0,
            chain: 1,
            "duplicate output": 2,
            output: 3
        };

        return [...results.values()].sort(
            (a, b) =>
                Number(b.siteMatches) - Number(a.siteMatches) ||
                relationOrder[a.relation] - relationOrder[b.relation] ||
                a.groupIndex - b.groupIndex ||
                a.ruleIndex - b.ruleIndex
        );
    }

    // ---------------------------------------------------------------------
    // 3. Discovery grouping & within-group count sorting
    // ---------------------------------------------------------------------
    function getDiscoveryCandidates(originalCandidates) {
        if (!originalCandidates.length) return [];
        const candidates = originalCandidates.map((candidate) => ({
            ...candidate,
            normalizedTokens: [...(candidate.normalizedTokens || [])]
        }));
        const getCount = (candidate) => Number(candidate.phraseCount ?? candidate.occurrences ?? 0);
        const compareByCountDesc = (a, b) =>
            getCount(b) - getCount(a) ||
            (a.firstPos ?? 0) - (b.firstPos ?? 0) ||
            String(a.phrase || "").localeCompare(String(b.phrase || ""));
        const isSuffix = (shorter, longer) => {
            if (shorter.length >= longer.length) return false;
            const offset = longer.length - shorter.length;
            return shorter.every(
                (token, index) =>
                    String(token).toLocaleLowerCase() === String(longer[offset + index]).toLocaleLowerCase()
            );
        };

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

        const groups = [...groupsByRoot.entries()].map(([familyId, members], idx) => {
            const sortedMembers = [...members].sort(compareByCountDesc);
            return sortedMembers.map((member) => ({
                ...member,
                familyId: `family-${familyId}-${idx}`
            }));
        });

        groups.sort((a, b) => compareByCountDesc(a[0], b[0]));
        return groups.flat();
    }

    // ---------------------------------------------------------------------
    // UI rendering and scan orchestration
    // ---------------------------------------------------------------------
    function getVisibleFoxReplaceMatches(matches) {
        return matches;
    }

    function renderRows() {
        const tbody = document.getElementById("fr-rows");
        if (!tbody) return;

        const candidates = getDiscoveryCandidates(state.currentCandidates);

        tbody.innerHTML = "";
        if (!candidates.length) {
            tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;color:#888;padding:15px;">No candidates found.</td></tr>`;
            return;
        }

        const addCell = (row, value, title = "", className = "") => {
            const td = document.createElement("td");
            td.textContent = value == null || value === "" ? "—" : String(value);
            if (title) td.title = title;
            if (className) td.className = className;
            row.appendChild(td);
            return td;
        };

        let lastFamilyId = null;
        let familyBand = 1;

        for (const cand of candidates) {
            if (cand.familyId !== lastFamilyId) {
                lastFamilyId = cand.familyId;
                familyBand = familyBand === 0 ? 1 : 0;
            }
            const familyRowClass = familyBand === 0 ? "fr-family-even" : "fr-family-odd";

            const name = state.settings.edits[cand.identityKey] ?? cand.phrase;
            const matches = getVisibleFoxReplaceMatches(getCandidateFoxReplaceMatches(cand));
            const expanded = state.expandedCandidateIdentities.has(cand.identityKey);
            const shownMatches = expanded ? matches : matches.slice(0, 1);
            const ruleRows = shownMatches.length ? shownMatches : [null];

            ruleRows.forEach((match, ruleRowIndex) => {
                const tr = document.createElement("tr");
                tr.className = familyRowClass;

                if (ruleRowIndex === 0) {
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

                    const rulesCell = document.createElement("td");
                    if (matches.length > 1) {
                        const countButton = document.createElement("button");
                        countButton.type = "button";
                        countButton.textContent = String(matches.length);
                        countButton.title = expanded ? "Collapse matching rules" : "Expand to show all matching rules";
                        countButton.setAttribute("aria-expanded", expanded ? "true" : "false");
                        countButton.addEventListener("click", (event) => {
                            event.stopPropagation();
                            if (state.expandedCandidateIdentities.has(cand.identityKey)) {
                                state.expandedCandidateIdentities.delete(cand.identityKey);
                            } else {
                                state.expandedCandidateIdentities.add(cand.identityKey);
                            }
                            renderRows();
                        });
                        rulesCell.appendChild(countButton);
                    } else {
                        rulesCell.textContent = "";
                    }
                    tr.appendChild(rulesCell);
                } else {
                    addCell(tr, "");
                    addCell(tr, "↳");
                    const emptyRulesCell = document.createElement("td");
                    emptyRulesCell.textContent = "";
                    tr.appendChild(emptyRulesCell);
                }

                if (match) {
                    const rule = match.rule;
                    const type = rule.inputType === "regexp" ? "Rx" : rule.inputType === "wholewords" ? "Ww" : "Tx";
                    addCell(tr, match.groupName, match.groupName, "fr-group-cell");
                    const regexCell = document.createElement("td");
                    regexCell.className = "fr-replace-text";
                    tr.appendChild(regexCell);
                    const regexButton = document.createElement("button");
                    regexButton.type = "button";
                    regexButton.textContent = rule.input;
                    const relationship =
                        match.relation === "direct"
                            ? "Direct candidate input match"
                            : match.relation === "output"
                              ? "Candidate exactly matches rule output"
                              : match.relation === "chain"
                                ? `Replacement chain (step ${match.depth})`
                                : "Duplicate output match (exact output equality)";
                    regexButton.title = relationship;
                    regexButton.style.cssText =
                        "display:inline-block;border:0;background:transparent;color:inherit;padding:0;text-align:left;max-width:280px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;vertical-align:middle;cursor:pointer;";
                    if (!match.siteMatches) regexButton.style.color = "#f44336";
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
                    addCell(tr, "", "", "fr-group-cell");
                    const emptyReplaceCell = document.createElement("td");
                    emptyReplaceCell.className = "fr-replace-text";
                    tr.appendChild(emptyReplaceCell);
                    addCell(tr, "");
                    addCell(tr, "");
                    addCell(tr, "");
                    addCell(tr, "");
                }
                tbody.appendChild(tr);
            });
        }
    }

    function renderAccumulatedScan() {
        state.currentCandidates = processCandidates(state.accumulatedOccurrences, state.accumulatedLowercaseEvidence);
        state.pageMatchedFoxReplaceRules = getPageMatchedFoxReplaceRules();
        renderRows();
    }

    function getOccurrenceScanKey(occurrence) {
        const getNodeId = (node) => {
            if (!node) return "none";
            if (!scannedNodeIds.has(node)) {
                scannedNodeIds.set(node, nextScannedNodeId++);
            }
            return scannedNodeIds.get(node);
        };

        const segments = occurrence.sourceSegments || [];
        if (segments.length) {
            return [
                occurrence.phrase,
                ...segments.map((segment) => `${getNodeId(segment.sourceNode)}:${segment.startPos}-${segment.endPos}`)
            ].join("|");
        }

        return [occurrence.phrase, ...(occurrence.sourceNodes || []).map(getNodeId)].join("|");
    }

    function runScan() {
        if (state.isScanning) return;
        state.isScanning = true;
        try {
            const extracted = extractVisibleText(document.body);
            const existingKeys = new Set(state.accumulatedOccurrences.map((occurrence) => occurrence.scanKey));
            let position = state.accumulatedOccurrences.reduce(
                (max, occurrence) => Math.max(max, (occurrence.position ?? -1) + 1),
                0
            );
            const newOccurrences = [];

            for (const run of extracted.segments) {
                collectLowercaseEvidence(run.text, state.accumulatedLowercaseEvidence);

                const runNodes = run.segments.map((segment) => segment.node);
                const occurrences = extractRunOccurrences(run);
                for (const occurrence of occurrences) {
                    occurrence.sourceNodes = runNodes;
                    const scanKey = getOccurrenceScanKey(occurrence);
                    if (existingKeys.has(scanKey)) continue;
                    existingKeys.add(scanKey);
                    occurrence.scanKey = scanKey;
                    occurrence.position = position++;
                    newOccurrences.push(occurrence);
                }
            }

            state.accumulatedOccurrences.push(...newOccurrences);
            renderAccumulatedScan();
        } finally {
            state.isScanning = false;
        }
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
                    12px/1.15 Arial,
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
                gap: 4px;
                padding: 3px 5px;
                min-height: 30px;
                flex-wrap: wrap;
                flex-shrink: 0;
                overflow: visible;
                white-space: nowrap;
                background: #292c32;
                border-bottom: 1px solid #45484e;
                cursor: move;
                user-select: none;
            }
            #${PANEL_ID} .fr-candidate-editor {
                min-width: 140px;
                max-width: 240px;
                padding: 2px 6px;
                border: 1px solid #555;
                border-radius: 3px;
                background: #101216;
                color: #e8eaf0;
                font: 12px/1.2 Arial, sans-serif;
            }
            #${PANEL_ID} .fr-discovery-sort-btn {
                border-color: #6b7280;
                background: #1e2430;
                color: #c7d2fe;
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
                    12px/1.15 Arial,
                    sans-serif;
            }
            #${PANEL_ID} th,
            #${PANEL_ID} td {
                width: fit-content;
                max-width: 360px;
                padding: 2px 4px;
                margin: 0;
                overflow: hidden;
                text-align: left;
                border-bottom: 1px solid #2e3137;
                vertical-align: middle;
            }
            #${PANEL_ID} th {
                position: sticky;
                top: 0;
                z-index: 1;
                background: #25282e;
                color: #b8beca;
                font-size: 11px;
            }
            #${PANEL_ID} tbody tr.fr-family-even {
                background: #1c1e22;
            }
            #${PANEL_ID} tbody tr.fr-family-odd {
                background: #252830;
            }
            #${PANEL_ID} th.fr-group-col,
            #${PANEL_ID} td.fr-group-cell {
                max-width: 200px;
                width: 200px;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            #${PANEL_ID} .fr-replace-text button {
                display: inline-block !important;
                max-width: 280px !important;
                white-space: nowrap !important;
                vertical-align: middle;
            }
        `;
        document.head.appendChild(style);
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
            <button id="fr-discovery-sort" class="fr-discovery-sort-btn" type="button" title="Discovery grouping and within-group count sort active">Discovery Sort</button>
            <button id="fr-scan" title="Scan the page">🔍</button>
            <button id="fr-import-json" type="button" title="Import FoxReplace JSON">JSON</button>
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
                        <th>Ct</th>
                        <th>Name</th>
                        <th>R</th>
                        <th class="fr-group-col">Group</th>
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
        const initialRect = panel.getBoundingClientRect();
        const initialLeft = Math.min(Math.max(0, state.settings.x), Math.max(0, window.innerWidth - initialRect.width));
        const initialTop = Math.min(
            Math.max(0, state.settings.y),
            Math.max(0, window.innerHeight - initialRect.height)
        );
        panel.style.left = `${initialLeft}px`;
        panel.style.top = `${initialTop}px`;
        state.settings.x = initialLeft;
        state.settings.y = initialTop;

        const editor = panel.querySelector("#fr-candidate-editor");
        editor.addEventListener("input", () => {
            const trimmed = editor.value.trim();
            const matched = state.currentCandidates.find(
                (cand) => (state.settings.edits[cand.identityKey] ?? cand.phrase) === trimmed
            );
            if (matched && trimmed !== matched.phrase) {
                state.settings.edits[matched.identityKey] = editor.value;
                saveSettings();
            }
            updateRegexPreview();
        });

        const templateSelect = panel.querySelector("#fr-template");
        templateSelect.addEventListener("change", () => {
            state.settings.template = templateSelect.value;
            saveSettings();
            updateRegexPreview();
        });

        panel.querySelector("#fr-discovery-sort").addEventListener("click", () => {
            renderRows();
        });

        panel.querySelector("#fr-regex-preview-copy").addEventListener("click", async () => {
            const preview = document.getElementById("fr-regex-preview");
            const text = preview?.value || "";
            if (!text) return;
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(text);
                    return;
                }
            } catch {}
            const area = document.createElement("textarea");
            area.value = text;
            area.style.position = "fixed";
            area.style.opacity = "0";
            document.body.appendChild(area);
            try {
                area.select();
                document.execCommand("copy");
            } finally {
                area.remove();
            }
        });

        const minimizeButton = panel.querySelector("#fr-minimize");
        minimizeButton.addEventListener("click", () => {
            const minimized = panel.classList.toggle("fr-minimized");
            minimizeButton.textContent = minimized ? "▢" : "−";
            minimizeButton.title = minimized ? "Restore panel" : "Minimize panel";
        });

        panel.querySelector("#fr-scan").addEventListener("click", runScan);
        panel.querySelector("#fr-import-json").addEventListener("click", importFoxReplaceJSON);

        panel.querySelector("#fr-empty").addEventListener("click", () => {
            state.accumulatedOccurrences = [];
            state.accumulatedLowercaseEvidence = new Set();
            state.currentCandidates = [];
            renderRows();
        });

        panel.querySelector("#fr-close").addEventListener("click", () => {
            saveSettings();
            dragController.abort();
            if (state.dragController === dragController) state.dragController = null;
            panel.remove();
        });

        const header = panel.querySelector(".fr-head");
        if (state.dragController) state.dragController.abort();
        const dragController = new AbortController();
        state.dragController = dragController;
        let dragging = false;
        let offsetX = 0;
        let offsetY = 0;

        header.addEventListener("mousedown", (event) => {
            if (event.target.closest("button, input, select, label")) return;
            dragging = true;
            const rect = panel.getBoundingClientRect();
            offsetX = event.clientX - rect.left;
            offsetY = event.clientY - rect.top;
            document.body.style.userSelect = "none";
        });

        document.addEventListener(
            "mousemove",
            (event) => {
                if (!dragging) return;
                const maxX = Math.max(0, window.innerWidth - panel.offsetWidth);
                const maxY = Math.max(0, window.innerHeight - panel.offsetHeight);
                const left = Math.min(maxX, Math.max(0, event.clientX - offsetX));
                const top = Math.min(maxY, Math.max(0, event.clientY - offsetY));
                panel.style.left = `${left}px`;
                panel.style.top = `${top}px`;
                state.settings.x = left;
                state.settings.y = top;
            },
            { signal: dragController.signal }
        );

        document.addEventListener(
            "mouseup",
            () => {
                if (!dragging) return;
                dragging = false;
                document.body.style.userSelect = "";
                saveSettings();
            },
            { signal: dragController.signal }
        );

        updateRegexPreview();
        runScan();
    }

    if (typeof GM_registerMenuCommand === "function") {
        GM_registerMenuCommand("Toggle Webnovel Cleaner Panel", () => {
            const existing = document.getElementById(PANEL_ID);
            if (existing) {
                saveSettings();
                if (state.dragController) state.dragController.abort();
                state.dragController = null;
                existing.remove();
            } else {
                createPanel();
            }
        });
    }

    // Keep the panel closed on page load; the menu command opens it on demand.
})();
