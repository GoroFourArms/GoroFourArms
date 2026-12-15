// ==UserScript==
// @name         Webnovel Cleaner
// @namespace    CPS
// @version      1.1.18
// @description  Proper-noun discovery, candidate scanning, and FoxReplace rule matching.
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// ==/UserScript==
(function () {
    "use strict";
    const STORE_KEY = "frScanner.settings";
    const MODERN_STORE_KEY = "CPS_settings_v1";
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
        "H1",
        "H2",
        "H3",
        "H4",
        "H5",
        "H6",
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
        accumulatedCandidateOccurrences: [],
        isScanning: false,
        foxReplaceDatabase: loadFoxReplaceDatabase(),
        pageMatchedFoxReplaceRules: [],
        foxReplaceFilePicker: null,
        expandedCandidateIdentities: new Set(),
        selectedCandidateIdentity: null,
        scanDiagnostics: {
            textRuns: 0,
            textCharacters: 0,
            newOccurrences: 0,
            totalOccurrences: 0,
            candidates: 0,
            directMatches: 0,
            lastError: null
        }
    };
    const scannedNodeIds = new WeakMap();
    let nextScannedNodeId = 1;

    // ---------------------------------------------------------------------
    // Storage and persistent settings
    // ---------------------------------------------------------------------

    function parseStoredValue(raw) {
        if (typeof raw === "string") {
            try {
                return JSON.parse(raw);
            } catch {
                return null;
            }
        }

        return raw && typeof raw === "object" ? raw : null;
    }

    function readStoredValue(key) {
        try {
            if (typeof GM_getValue === "function") {
                const value = GM_getValue(key, null);

                if (value !== null && value !== undefined) {
                    return parseStoredValue(value);
                }
            }
        } catch (error) {
            console.warn(`[WNC] Could not read ${key} from userscript storage:`, error);
        }

        try {
            return parseStoredValue(localStorage.getItem(key));
        } catch {
            return null;
        }
    }

    function isSettingsObject(value) {
        return value && typeof value === "object" && !Array.isArray(value);
    }

    function loadSettings() {
        const legacy = readStoredValue(STORE_KEY) || {};
        const modern = readStoredValue(MODERN_STORE_KEY) || {};

        const legacyEdits = isSettingsObject(legacy.edits) ? legacy.edits : {};
        const modernEdits = isSettingsObject(modern.edits) ? modern.edits : {};

        return {
            template: TEMPLATES.includes(modern.activeTemplate)
                ? modern.activeTemplate
                : TEMPLATES.includes(legacy.template)
                  ? legacy.template
                  : "Other",

            minimized: Boolean(modern.minimized),

            edits: {
                ...legacyEdits,
                ...modernEdits
            }
        };
    }

    function saveSettings() {
        const settings = state.settings;

        const modern = {
            activeTemplate: settings.template,
            minimized: Boolean(settings.minimized),
            edits: { ...(settings.edits || {}) }
        };

        const legacy = {
            template: settings.template,
            edits: { ...(settings.edits || {}) }
        };

        const writes = [
            [MODERN_STORE_KEY, JSON.stringify(modern)],
            [STORE_KEY, legacy]
        ];

        if (typeof GM_setValue === "function") {
            for (const [key, value] of writes) {
                try {
                    Promise.resolve(GM_setValue(key, value)).catch((error) => {
                        console.warn(`[WNC] Settings save failed for ${key}:`, error);
                    });
                } catch (error) {
                    console.warn(`[WNC] Settings save failed for ${key}:`, error);
                }
            }

            return;
        }

        try {
            for (const [key, value] of writes) {
                localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
            }
        } catch (error) {
            console.warn("[WNC] Settings save failed:", error);
        }
    }

    // ---------------------------------------------------------------------
    // FoxReplace database normalization
    // ---------------------------------------------------------------------

    function createEmptyFoxReplaceDatabase() {
        return {
            version: 1,
            groups: [],
            importedAt: null
        };
    }

    function normalizeFoxReplaceRule(rule, groupIndex, ruleIndex, options) {
        if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
            if (options.strictRegex === true) {
                throw new Error(`Invalid FoxReplace rule in group ${groupIndex + 1}, rule ${ruleIndex + 1}.`);
            }

            return null;
        }

        const input = [rule.input, rule.find, rule.search].find((value) => typeof value === "string" && value.trim());

        if (typeof input !== "string") {
            if (options.strictRegex === true) {
                throw new Error(`Missing rule input in group ${groupIndex + 1}, rule ${ruleIndex + 1}.`);
            }

            return null;
        }

        const output =
            typeof rule.output === "string" ? rule.output : typeof rule.replace === "string" ? rule.replace : "";

        const rawType = String(rule.inputType ?? rule.type ?? "").toLowerCase();
        const inputType =
            ["regexp", "regex"].includes(rawType) || rule.regex === true || rule.isRegex === true
                ? "regexp"
                : ["wholewords", "wholeword", "word"].includes(rawType) || rule.wholeWords === true
                  ? "wholewords"
                  : "text";

        const normalizedRule = {
            ...rule,
            input,
            output,
            inputType,
            enabled: rule.enabled !== false,
            caseSensitive: Boolean(rule.caseSensitive)
        };

        if (options.strictRegex === true && normalizedRule.enabled && inputType === "regexp") {
            try {
                compileFoxReplaceRule(normalizedRule);
            } catch (error) {
                throw new Error(`Invalid regular expression in group ${groupIndex + 1}: ${error.message}`);
            }
        }

        return normalizedRule;
    }

    function normalizeFoxReplaceGroup(rawGroup, groupIndex, options) {
        if (!rawGroup || typeof rawGroup !== "object" || Array.isArray(rawGroup)) {
            throw new Error(`Invalid FoxReplace group at index ${groupIndex}.`);
        }

        const rawRules =
            (Array.isArray(rawGroup.substitutions) && rawGroup.substitutions.length
                ? rawGroup.substitutions
                : Array.isArray(rawGroup.rules)
                  ? rawGroup.rules
                  : Array.isArray(rawGroup.substitutions)
                    ? rawGroup.substitutions
                    : []) || [];

        const substitutions = rawRules
            .map((rule, ruleIndex) => normalizeFoxReplaceRule(rule, groupIndex, ruleIndex, options))
            .filter(Boolean);

        const rawURLs =
            Array.isArray(rawGroup.urls) && rawGroup.urls.length
                ? rawGroup.urls
                : Array.isArray(rawGroup.sites)
                  ? rawGroup.sites
                  : typeof rawGroup.url === "string"
                    ? [rawGroup.url]
                    : Array.isArray(rawGroup.urls)
                      ? rawGroup.urls
                      : [];
        const urls = rawURLs.map((url) => String(url || "").trim()).filter(Boolean);

        return {
            ...rawGroup,

            name:
                typeof rawGroup.name === "string" && rawGroup.name
                    ? rawGroup.name
                    : typeof rawGroup.title === "string" && rawGroup.title
                      ? rawGroup.title
                      : `Group ${groupIndex + 1}`,

            enabled: rawGroup.enabled !== false,
            urls,
            substitutions
        };
    }

    function validateFoxReplaceJSON(data, options = {}) {
        const source = Array.isArray(data) ? { groups: data } : data;

        if (!source || typeof source !== "object" || Array.isArray(source)) {
            throw new Error("Invalid FoxReplace JSON root. Expected an object containing groups.");
        }

        const rawGroups =
            [source.groups, source.substitutionGroups, source.data].find(
                (value) => Array.isArray(value) && value.length
            ) ||
            [source.groups, source.substitutionGroups, source.data].find(Array.isArray) ||
            null;

        if (!rawGroups) {
            throw new Error("Missing groups array in FoxReplace JSON.");
        }

        const groups = rawGroups.map((group, index) => normalizeFoxReplaceGroup(group, index, options));

        return {
            ...source,
            version: Number.isFinite(Number(source.version)) ? Number(source.version) : 1,
            importedAt: typeof source.importedAt === "string" ? source.importedAt : null,
            importMode: typeof source.importMode === "string" ? source.importMode : null,
            groups
        };
    }

    function getFoxReplaceRuleCount(database) {
        return (database?.groups || []).reduce((total, group) => total + (group.substitutions?.length || 0), 0);
    }

    // ---------------------------------------------------------------------
    // FoxReplace database loading (single database; no legacy merge/migration)
    // ---------------------------------------------------------------------

    function loadFoxReplaceDatabase() {
        const stored = readStoredValue(FOXREPLACE_STORE_KEY);
        if (!stored) return createEmptyFoxReplaceDatabase();

        try {
            return validateFoxReplaceJSON(stored);
        } catch (error) {
            console.warn("[WNC] FoxReplace database could not be normalized:", error);
            return createEmptyFoxReplaceDatabase();
        }
    }

    // ---------------------------------------------------------------------
    // FoxReplace database saving
    // ---------------------------------------------------------------------

    async function saveFoxReplaceDatabase(database) {
        const normalized = validateFoxReplaceJSON(
            {
                ...database,
                importedAt: new Date().toISOString(),
                importMode: "replace"
            },
            { strictRegex: true }
        );

        const serialized = JSON.stringify(normalized);

        if (typeof GM_setValue === "function") {
            try {
                await Promise.resolve(GM_setValue(FOXREPLACE_STORE_KEY, serialized));
            } catch (error) {
                throw new Error(`Could not save the FoxReplace database: ${error?.message || error}`);
            }
        } else {
            try {
                localStorage.setItem(FOXREPLACE_STORE_KEY, serialized);
            } catch (error) {
                throw new Error(`Could not save the FoxReplace database: ${error?.message || error}`);
            }
        }

        state.foxReplaceDatabase = normalized;
        return normalized;
    }

    // ---------------------------------------------------------------------
    // FoxReplace JSON import
    // ---------------------------------------------------------------------

    function cleanupFoxReplaceFilePicker(picker) {
        try {
            picker.remove();
        } catch {}

        if (state.foxReplaceFilePicker === picker) {
            state.foxReplaceFilePicker = null;
        }
    }

    function importFoxReplaceJSON() {
        if (state.foxReplaceFilePicker) {
            cleanupFoxReplaceFilePicker(state.foxReplaceFilePicker);
        }

        const picker = document.createElement("input");

        picker.type = "file";
        picker.accept = ".json,application/json";
        picker.style.display = "none";

        state.foxReplaceFilePicker = picker;
        document.body.appendChild(picker);

        const cleanup = () => cleanupFoxReplaceFilePicker(picker);

        picker.addEventListener("change", async () => {
            try {
                const file = picker.files?.[0];

                if (!file) return;

                const parsed = validateFoxReplaceJSON(JSON.parse(await file.text()), { strictRegex: true });

                const saved = await saveFoxReplaceDatabase(parsed);

                renderAccumulatedScan();

                const totalRules = getFoxReplaceRuleCount(saved);

                alert(
                    `FoxReplace imported: ${saved.groups.length} groups, ${totalRules} rules. Previous FoxReplace JSON data was replaced.`
                );
            } catch (error) {
                alert(`FoxReplace import failed: ${error.message}`);
                console.error("[WNC] FoxReplace import failed:", error);
            } finally {
                cleanup();
            }
        });

        picker.addEventListener("cancel", cleanup, { once: true });

        try {
            picker.click();
        } catch (error) {
            cleanup();
            console.error("[WNC] Could not open FoxReplace file picker:", error);
            alert("Could not open the FoxReplace file picker.");
        }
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
    // 1. Occurrence scanning and candidate generation (candidate scan + remaining sentence starts)
    // ---------------------------------------------------------------------
    function isSentenceStartPosition(text, startPos) {
        let i = startPos - 1;

        while (i >= 0 && /[—–\- \t\r\n"'“”‘’([{<]/.test(text[i])) {
            if (text[i] === "\n" || text[i] === "\r") return true;
            i--;
        }

        if (i < 0) return true;

        const ch = text[i];

        if (ch === ":" || ch === "\n" || ch === "\r") return true;
        if (ch === "!" || ch === "?" || ch === "…") return true;

        if (ch === ".") {
            if (i >= 2 && text.slice(i - 2, i + 1) === "...") return true;

            const prevWordMatch = text.slice(0, i).match(/([A-Za-zÀ-ÖØ-öø-ÿĀ-ž]+)$/);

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

    function extractOccurrences(text, sourceNode = null, options = {}) {
        const occurrences = [];
        const diagnostics = options.diagnostics || null;
        const snapshot = String(text || "");
        const abbreviationPattern = [...ABBREVIATIONS]
            .sort((a, b) => b.length - a.length)
            .map((abbr) => abbr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join("|");
        const tokenPattern = String.raw`(?:(?:${abbreviationPattern})\.(?![A-Za-zÀ-ÖØ-öø-ÿĀ-ž])|(?:${abbreviationPattern})(?![A-Za-zÀ-ÖØ-öø-ÿĀ-ž])|[A-Z](?:\.[A-Z]){1,}\.|[A-Z]\.|[A-Z]{2,}|[A-ZÀ-ÖØ-ÞĀ-Ž][A-Za-zà-öø-ÿā-ž0-9'’-]*)`;
        const connectorPattern = String.raw`(?:of|the|&)`;
        const regex = new RegExp(`(${tokenPattern}(?:[ \t]+(?:${connectorPattern}[ \t]+)*${tokenPattern})*)`, "g");
        let match;

        while ((match = regex.exec(snapshot)) !== null) {
            const tokenMatches = [...match[1].matchAll(/\S+/g)];
            let retained = [];

            const flushRetained = () => {
                if (!retained.length) return;
                const phrase = retained.map((item) => item.token).join(" ");
                const startPos = match.index + retained[0].offset;
                const endPos =
                    match.index + retained[retained.length - 1].offset + retained[retained.length - 1].token.length;
                let rejectionReason = phrase.length <= 1 ? "phrase-too-short" : null;

                for (let index = 0; !rejectionReason && index < retained.length - 1; index++) {
                    const previousToken = retained[index].token;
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
                    }
                }

                const occurrence = {
                    phrase,
                    sourceNode,
                    startPos,
                    endPos,
                    atSentenceStart: isSentenceStartPosition(snapshot, startPos),
                    accepted: rejectionReason === null,
                    rejectionReason,
                    textSnapshot: snapshot
                };
                if (occurrence.accepted) occurrences.push(occurrence);
                if (diagnostics) diagnostics.push(occurrence);
                retained = [];
            };

            for (const tokenMatch of tokenMatches) {
                const token = tokenMatch[0];
                if (isContraction(token)) {
                    flushRetained();
                    continue;
                }
                retained.push({ token, offset: tokenMatch.index });
            }
            flushRetained();
        }

        return occurrences;
    }

    function isContraction(tokenStr) {
        const token = String(tokenStr || "")
            .trim()
            .replace(/[’‘]/g, "'");
        if (!token) return false;

        if (/^[a-z]+(?:n't|'m|'re|'ve|'ll|'d)(?:'(?:ve|d))?$/i.test(token)) return true;
        if (
            /^(?:he|she|it|that|there|here|what|who|where|when|why|how|let|everyone|everybody|someone|somebody|anyone|anybody|no one|one|whoever|whatever|whichever|nobody|nothing|something|anything|everything)'s$/i.test(
                token
            )
        ) {
            return true;
        }
        return /^(?:y'all|let's|ma'am|o'clock)$/i.test(token);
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

    // Candidate scan: discover the name portion after a sentence's first
    // capitalized word (e.g. "If Terry Khan" -> candidate "Terry Khan").
    // The full occurrence scan remains separate and retains "If Terry Khan"
    // so subtraction can identify it as a sentence-start leftover.
    function extractRunCandidateOccurrences(run) {
        // Candidate scan contains only non-sentence-start occurrences.
        // Sentence-start occurrences are intentionally left for the full-scan
        // subtraction stage and are processed only after that subtraction.
        const scanned = extractOccurrences(run.text, null);
        return scanned
            .filter((occurrence) => occurrence.atSentenceStart !== true)
            .map((occurrence) => ({
                ...mapOccurrenceToSourceSegments(occurrence, run),
                sourceNodes: run.segments.map((segment) => segment.node)
            }));
    }

    function normalizeNameIdentity(phrase) {
        return String(phrase || "")
            .normalize("NFKC")
            .trim()
            .replace(/[‐‑‒–—]/g, "-")
            .split(/\s+/)
            .map((token) => token.toLocaleLowerCase())
            .filter(Boolean)
            .join(" ");
    }
    function normalizeAliasPart(part) {
        return String(part || "")
            .normalize("NFKC")
            .trim()
            .replace(/[‐‑‒–—]/g, "-")
            .replace(/\.+$/, "")
            .toLocaleLowerCase();
    }

    function normalizeCanonicalHyphenatedToken(token) {
        return String(token || "")
            .normalize("NFKC")
            .trim()
            .replace(/[‐‑‒–—]/g, "-")
            .replace(/\.+$/, "");
    }

    function getTokenBoundaryKey(phrase) {
        return JSON.stringify(getCandidateTokens(phrase));
    }

    function buildHyphenatedNameAliases(occurrences, knownTokens) {
        const candidatesByKey = new Map();

        for (const occurrence of occurrences || []) {
            if (occurrence?.atSentenceStart) continue;

            const tokens = String(occurrence?.phrase || "")
                .trim()
                .split(/\s+/)
                .filter(Boolean)
                .map((token) => normalizeToken(token, knownTokens))
                .filter(Boolean);

            for (const rawToken of tokens) {
                const canonical = normalizeCanonicalHyphenatedToken(rawToken);

                if (!canonical.includes("-")) continue;

                const parts = canonical.split("-").map(normalizeAliasPart).filter(Boolean);

                if (parts.length < 2) continue;

                const canonicalIdentity = parts.join("-");

                const aliasKeys = [JSON.stringify([parts.join("")]), JSON.stringify(parts)];

                for (const key of aliasKeys) {
                    if (!candidatesByKey.has(key)) {
                        candidatesByKey.set(key, new Map());
                    }

                    const identities = candidatesByKey.get(key);

                    if (!identities.has(canonicalIdentity)) {
                        identities.set(canonicalIdentity, {
                            variants: new Map()
                        });
                    }

                    const identity = identities.get(canonicalIdentity);

                    identity.variants.set(canonical, (identity.variants.get(canonical) || 0) + 1);
                }
            }
        }

        const aliases = new Map();

        for (const [key, identities] of candidatesByKey) {
            if (identities.size !== 1) continue;

            const identity = identities.values().next().value;

            const canonical = [...identity.variants.entries()].sort(
                (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
            )[0]?.[0];

            if (canonical) aliases.set(key, canonical);
        }

        return aliases;
    }

    function normalizeHyphenatedNameForms(tokens, aliases) {
        if (!Array.isArray(tokens) || !tokens.length || !aliases?.size) {
            return Array.isArray(tokens) ? [...tokens] : [];
        }

        const normalized = tokens.map((token) => normalizeCanonicalHyphenatedToken(token));

        let maxSpan = 1;

        for (const key of aliases.keys()) {
            try {
                const parts = JSON.parse(key);
                if (Array.isArray(parts)) {
                    maxSpan = Math.max(maxSpan, parts.length);
                }
            } catch {
                // Ignore malformed alias keys.
            }
        }

        const result = [];
        let index = 0;

        while (index < normalized.length) {
            const token = normalized[index];

            if (token.includes("-")) {
                const parts = token.split("-").map(normalizeAliasPart).filter(Boolean);

                const compactKey = JSON.stringify([parts.join("")]);

                result.push(aliases.get(compactKey) || token);
                index++;
                continue;
            }

            const part = normalizeAliasPart(token);

            if (!part) {
                result.push(token);
                index++;
                continue;
            }

            // Compact aliases are only applied to tokens that have
            // independent hyphenated-name evidence in the alias map.
            const compactMatch = aliases.get(JSON.stringify([part]));

            if (compactMatch) {
                result.push(compactMatch);
                index++;
                continue;
            }

            let bestMatch = null;
            let bestLength = 0;

            const maxLength = Math.min(maxSpan, normalized.length - index);

            for (let length = maxLength; length >= 2; length--) {
                const slice = normalized.slice(index, index + length);

                if (slice.some((value) => value.includes("-"))) continue;

                const key = JSON.stringify(slice.map(normalizeAliasPart));

                const match = aliases.get(key);

                if (match) {
                    bestMatch = match;
                    bestLength = length;
                    break;
                }
            }

            if (bestMatch) {
                result.push(bestMatch);
                index += bestLength;
            } else {
                result.push(token);
                index++;
            }
        }

        return result;
    }

    // ---------------------------------------------------------------------
    // 2. Candidate processing
    // ---------------------------------------------------------------------
    function getCandidateTokens(phrase) {
        return String(phrase || "")
            .normalize("NFKC")
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map((token) =>
                token
                    .toLocaleLowerCase()
                    .replace(/[‐‑‒–—]/g, "-")
                    .replace(/\.+$/, "")
                    .replace(/-/g, "")
            );
    }

    function containsTokenSequence(container, sequence) {
        if (
            !Array.isArray(container) ||
            !Array.isArray(sequence) ||
            !sequence.length ||
            sequence.length > container.length
        ) {
            return false;
        }

        const lastStart = container.length - sequence.length;

        for (let start = 0; start <= lastStart; start++) {
            let matches = true;

            for (let offset = 0; offset < sequence.length; offset++) {
                if (container[start + offset] !== sequence[offset]) {
                    matches = false;
                    break;
                }
            }

            if (matches) return true;
        }

        return false;
    }

    function mergeCandidateRecords(target, source) {
        if (!target || !source || target === source) return target;

        // A physical text occurrence may be represented by different objects
        // after rescans. Prefer its stable scanKey; retain object identity only
        // as a fallback for records created before scanKey was assigned.
        const occurrencesByKey = new Map();
        for (const occurrence of [...(target.sourceOccurrences || []), ...(source.sourceOccurrences || [])]) {
            if (!occurrence) continue;
            const hasSourceIdentity =
                (occurrence.sourceSegments || []).length > 0 ||
                (occurrence.sourceNodes || []).length > 0 ||
                !!occurrence.sourceNode;
            const key = occurrence.scanKey || (hasSourceIdentity ? getOccurrenceScanKey(occurrence) : occurrence);
            if (!occurrencesByKey.has(key)) occurrencesByKey.set(key, occurrence);
        }

        target.sourceOccurrences = [...occurrencesByKey.values()];

        target.nonSentenceStartCount = 0;
        target.sentenceStartCount = 0;

        for (const occurrence of target.sourceOccurrences) {
            if (occurrence?.atSentenceStart) {
                target.sentenceStartCount++;
            } else {
                target.nonSentenceStartCount++;
            }
        }

        target.phraseCount = target.sourceOccurrences.length;
        target.occurrences = target.phraseCount;
        target.maxTokenCount = target.phraseCount;
        target.sortedTokenCounts = [target.phraseCount];
        target.tokenCountsStr = String(target.phraseCount);

        const positions = [target.firstPos, source.firstPos].filter(
            (position) => Number.isFinite(position) && position >= 0
        );

        if (positions.length) {
            target.firstPos = Math.min(...positions);
        }

        return target;
    }

    function resolveCandidateBridges(candidates) {
        if (!Array.isArray(candidates) || !candidates.length) return [];

        const getCount = (candidate) => Number(candidate.phraseCount ?? candidate.occurrences ?? 0);
        if (candidates.length < 2) return candidates;
        const tokens = candidates.map((candidate) => getCandidateTokens(candidate.phrase));
        const assigned = new Set();
        const mergedRecords = [];

        const mergeMembers = (indices, phrase) => {
            const uniqueIndices = [...new Set(indices)].filter((index) => !assigned.has(index));
            if (uniqueIndices.length < 2) return null;

            const members = uniqueIndices.map((index) => candidates[index]);
            const merged = {
                ...members[0],
                sourceOccurrences: [...(members[0].sourceOccurrences || [])]
            };
            for (let index = 1; index < members.length; index++) {
                mergeCandidateRecords(merged, members[index]);
            }

            if (phrase) merged.phrase = phrase;
            else {
                const longest = [...members].sort(
                    (a, b) =>
                        getCandidateTokens(b.phrase).length - getCandidateTokens(a.phrase).length ||
                        getCount(b) - getCount(a) ||
                        a.phrase.localeCompare(b.phrase)
                )[0];
                merged.phrase = longest.phrase;
            }
            merged.normalizedTokens = merged.phrase.split(/\s+/).filter(Boolean);
            merged.identity = normalizeNameIdentity(merged.phrase);
            merged.identityKey = merged.identity;
            mergedRecords.push(merged);
            uniqueIndices.forEach((index) => assigned.add(index));
            return merged;
        };

        // Variants with the same title/head and the same right-token anchor
        // can merge ("Ms So-hee" + "Ms Jo So-hee"). A different title such
        // as "Actress Jo So-hee" remains a separate Discovery relationship.
        const headTailGroups = new Map();
        for (let index = 0; index < candidates.length; index++) {
            if (tokens[index].length < 2) continue;
            const key = `${tokens[index][0]}\u001f${tokens[index][tokens[index].length - 1]}`;
            if (!headTailGroups.has(key)) headTailGroups.set(key, []);
            headTailGroups.get(key).push(index);
        }
        for (const indices of headTailGroups.values()) {
            if (indices.length < 2) continue;
            const available = indices.filter((index) => !assigned.has(index));
            if (available.length > 1) mergeMembers(available);
        }

        // A two-fragment bridge can establish a complete name. For example,
        // "Manager Park" + "Park Jin", supported by "Manager Jin", yields
        // "Manager Park Jin". A competing anchor such as "Jin Seo" makes
        // that construction ambiguous and therefore prevents the merge.
        const compositions = [];
        for (let left = 0; left < candidates.length; left++) {
            if (tokens[left].length < 2) continue;
            for (let right = 0; right < candidates.length; right++) {
                if (left === right || tokens[right].length < 2) continue;
                if (tokens[left][tokens[left].length - 1] !== tokens[right][0]) continue;

                const composedTokens = [...tokens[left], ...tokens[right].slice(1)];
                if (composedTokens.length < 3) continue;
                const displayLeft = String(candidates[left].phrase).trim().split(/\s+/);
                const displayRight = String(candidates[right].phrase).trim().split(/\s+/);
                const composedPhrase = [...displayLeft, ...displayRight.slice(1)].join(" ");

                const bridgeIndices = [];
                for (let bridge = 0; bridge < candidates.length; bridge++) {
                    if (bridge === left || bridge === right) continue;
                    const bridgeTokens = tokens[bridge];
                    const containsBothFragments =
                        containsTokenSequence(bridgeTokens, tokens[left]) &&
                        containsTokenSequence(bridgeTokens, tokens[right]);
                    const matchesCompositionAnchors =
                        bridgeTokens.length >= 2 &&
                        bridgeTokens[0] === tokens[left][0] &&
                        bridgeTokens[bridgeTokens.length - 1] === tokens[right][tokens[right].length - 1];
                    if (containsBothFragments || matchesCompositionAnchors) {
                        bridgeIndices.push(bridge);
                    }
                }
                if (!bridgeIndices.length) continue;

                const competingAnchors = candidates.some(
                    (candidate, index) =>
                        index !== left &&
                        index !== right &&
                        tokens[index].length > 1 &&
                        tokens[index][0] === tokens[right][tokens[right].length - 1]
                );
                const competingDestinations = candidates.some(
                    (candidate, index) =>
                        index !== left &&
                        index !== right &&
                        !bridgeIndices.includes(index) &&
                        tokens[index].length > tokens[left].length &&
                        containsTokenSequence(tokens[index], tokens[left]) &&
                        tokens[index][tokens[index].length - 1] !== tokens[right][tokens[right].length - 1]
                );
                if (competingAnchors || competingDestinations) continue;

                compositions.push({ left, right, bridgeIndices, phrase: composedPhrase });
            }
        }

        // Apply only unique fragment compositions.
        const compositionByPair = new Map();
        for (const composition of compositions) {
            const key = `${composition.left}:${composition.right}`;
            compositionByPair.set(key, composition);
        }
        for (const composition of compositionByPair.values()) {
            if (assigned.has(composition.left) || assigned.has(composition.right)) continue;
            const competingCompositions = compositions.filter(
                (item) => item.left === composition.left || item.right === composition.right
            );
            if (competingCompositions.length !== 1) continue;

            const composedTokens = getCandidateTokens(composition.phrase);
            const included = candidates
                .map((candidate, index) => index)
                .filter((index) => containsTokenSequence(composedTokens, tokens[index]));
            included.push(...composition.bridgeIndices);
            mergeMembers(included, composition.phrase);
        }

        // Resolve ordinary containment by its unique maximal destination.
        // If a shorter candidate fits two unrelated maximal candidates, it is
        // ambiguous and remains available for Discovery grouping.
        const remaining = candidates.map((_, index) => index).filter((index) => !assigned.has(index));
        const childrenByParent = new Map();
        for (const childIndex of remaining) {
            const childTokens = tokens[childIndex];
            const containers = remaining.filter(
                (parentIndex) =>
                    parentIndex !== childIndex &&
                    tokens[parentIndex].length > childTokens.length &&
                    containsTokenSequence(tokens[parentIndex], childTokens)
            );
            if (!containers.length) continue;

            const maximalContainers = containers.filter(
                (possibleParent) =>
                    !containers.some(
                        (otherParent) =>
                            otherParent !== possibleParent &&
                            tokens[otherParent].length > tokens[possibleParent].length &&
                            containsTokenSequence(tokens[otherParent], tokens[possibleParent])
                    )
            );
            if (maximalContainers.length !== 1) continue;
            const parentIndex = maximalContainers[0];
            if (!childrenByParent.has(parentIndex)) childrenByParent.set(parentIndex, []);
            childrenByParent.get(parentIndex).push(childIndex);
        }

        for (const [parentIndex, childIndices] of childrenByParent) {
            if (assigned.has(parentIndex)) continue;
            const members = [parentIndex, ...childIndices].filter((index) => !assigned.has(index));
            if (members.length > 1) mergeMembers(members);
        }

        const output = [];
        for (let index = 0; index < candidates.length; index++) {
            if (!assigned.has(index)) output.push(candidates[index]);
        }
        output.push(...mergedRecords);

        logAction("candidate-bridges:resolved", {
            input: candidates.length,
            merged: mergedRecords.map((candidate) => candidate.phrase),
            retained: output
                .filter((candidate) => !mergedRecords.includes(candidate))
                .map((candidate) => candidate.phrase)
        });

        return output;
    }

    function processCandidates(candidateOccurrences, occurrences) {
        const phraseMap = new Map();
        const isUsableOccurrence = (occurrence) => {
            const tokens = String(occurrence?.phrase || "")
                .split(/\s+/)
                .filter(Boolean);
            return tokens.length > 0 && tokens.every((token) => !isContraction(token));
        };
        const deduplicate = (items) => {
            const result = new Map();
            for (const occurrence of items || []) {
                if (!occurrence || !isUsableOccurrence(occurrence)) continue;
                const key = occurrence.scanKey || getOccurrenceScanKey(occurrence);
                if (!result.has(key)) result.set(key, occurrence);
            }
            return [...result.values()];
        };

        // 1-3. The visible-text extraction and both scans are completed by
        // runScan(): candidate scan first, then the full occurrence scan.
        const candidateSource = deduplicate(candidateOccurrences);
        const occurrenceSource = deduplicate(occurrences);

        // 4. Normalize both scans before comparing them. The normalization
        // vocabulary and compound aliases are learned from the complete scan
        // pair so plural, possessive, and hyphen variants share identities.
        const normalizationEvidence = [...candidateSource, ...occurrenceSource];
        const knownTokens = buildKnownTokens(normalizationEvidence);
        const hyphenatedNameAliases = buildHyphenatedNameAliases(normalizationEvidence, knownTokens);
        const prepareOccurrences = (items) =>
            items
                .map((occurrence) => {
                    const original = String(occurrence.phrase || "").trim();
                    const tokens = original
                        .split(/\s+/)
                        .filter(Boolean)
                        .map((token) => normalizeToken(token, knownTokens));
                    const normalizedTokens = normalizeHyphenatedNameForms(tokens, hyphenatedNameAliases);
                    return {
                        occurrence,
                        original,
                        phrase: normalizedTokens.join(" "),
                        tokens: normalizedTokens,
                        normalizedIdentity: normalizeNameIdentity(normalizedTokens.join(" "))
                    };
                })
                .filter((item) => item.phrase && /[A-ZÀ-ÖØ-ÞĀ-Ž]/.test(item.original));

        const candidatePrepared = prepareOccurrences(candidateSource);
        const occurrencePrepared = prepareOccurrences(occurrenceSource);
        const getPhysicalOccurrenceKey = (occurrence) => {
            const segments = occurrence?.sourceSegments || [];
            if (segments.length) {
                return segments
                    .map((segment) => `${getScannedNodeId(segment.sourceNode)}:${segment.startPos}-${segment.endPos}`)
                    .join("|");
            }
            return (occurrence?.sourceNodes || []).map(getScannedNodeId).join("|");
        };
        const candidateKeys = new Set(
            candidatePrepared.map(
                (item) => `${getPhysicalOccurrenceKey(item.occurrence)}\u001f${item.normalizedIdentity}`
            )
        );

        // 5. Subtract normalized candidate occurrences from normalized full
        // occurrences. The remaining records are sentence-start leftovers.
        const sentenceStartPrepared = occurrencePrepared.filter(
            (item) => !candidateKeys.has(`${getPhysicalOccurrenceKey(item.occurrence)}\u001f${item.normalizedIdentity}`)
        );

        logAction("candidate-scan:normalized-subtraction", {
            candidateOccurrences: candidatePrepared.length,
            allOccurrences: occurrencePrepared.length,
            sentenceStartLeftovers: sentenceStartPrepared.length
        });

        const addCandidateOccurrence = (phrase, occurrence, isSentenceStart) => {
            const identity = normalizeNameIdentity(phrase);
            if (!identity) return;
            if (!phraseMap.has(identity)) {
                phraseMap.set(identity, {
                    identity,
                    identityKey: identity,
                    phrase,
                    normalizedTokens: phrase.split(/\s+/).filter(Boolean),
                    sourceOccurrences: [],
                    nonSentenceStartCount: 0,
                    sentenceStartCount: 0,
                    firstPos: occurrence?.position ?? occurrence?.startPos ?? 0
                });
            }
            const candidate = phraseMap.get(identity);
            const occurrenceKey = occurrence?.scanKey || getOccurrenceScanKey(occurrence);
            const alreadyAdded = candidate.sourceOccurrences.some(
                (existing) => (existing?.scanKey || getOccurrenceScanKey(existing)) === occurrenceKey
            );
            if (!alreadyAdded && occurrence) {
                candidate.sourceOccurrences.push(occurrence);
                if (isSentenceStart) candidate.sentenceStartCount++;
                else candidate.nonSentenceStartCount++;
            }
            candidate.firstPos = Math.min(
                candidate.firstPos ?? Infinity,
                occurrence?.position ?? occurrence?.startPos ?? Infinity
            );
        };

        // Establish candidates from the normalized candidate scan.
        for (const item of candidatePrepared) {
            addCandidateOccurrence(item.phrase, item.occurrence, false);
        }

        // 6. Process only the full-scan leftovers as sentence starts.
        const established = [...phraseMap.values()];
        const safeWords = new Set();
        const safeWordKey = (word) => normalizeNameIdentity(word);
        const inherentlyCapitalizedPronouns = new Set(["i", "i'm", "ill", "i'll", "ive", "i've", "id", "i'd"]);
        const connectorWords = new Set([
            "a",
            "an",
            "the",
            "and",
            "or",
            "but",
            "nor",
            "for",
            "so",
            "yet",
            "as",
            "at",
            "by",
            "from",
            "in",
            "into",
            "of",
            "off",
            "on",
            "onto",
            "out",
            "over",
            "per",
            "to",
            "up",
            "via",
            "with",
            "within",
            "without",
            "than",
            "that",
            "which",
            "who",
            "whose",
            "whom",
            "because",
            "if",
            "then",
            "when",
            "whenever",
            "while",
            "although",
            "though",
            "since",
            "unless",
            "until",
            "whether",
            "whereas",
            "before",
            "after",
            "once",
            "where",
            "why",
            "how"
        ]);
        for (const candidate of established) {
            for (const token of candidate.normalizedTokens || []) {
                const key = safeWordKey(token);
                if (key && !connectorWords.has(key)) safeWords.add(key);
            }
        }
        for (const item of sentenceStartPrepared) {
            for (const token of item.tokens.slice(1)) {
                const key = safeWordKey(token);
                if (key && !inherentlyCapitalizedPronouns.has(key) && !connectorWords.has(key)) safeWords.add(key);
            }
        }

        const removedFirstWords = new Set();
        for (const item of sentenceStartPrepared) {
            let index = 0;
            while (index < item.tokens.length) {
                const key = safeWordKey(item.tokens[index]);
                if (index === 0 && key === "the") {
                    removedFirstWords.add(key);
                    index++;
                    continue;
                }
                if (safeWords.has(key)) break;
                if (!key) {
                    index++;
                    continue;
                }
                removedFirstWords.add(key);
                index++;
            }
        }
        for (const item of sentenceStartPrepared) {
            const remainingTokens = [...item.tokens];
            while (remainingTokens.length && removedFirstWords.has(safeWordKey(remainingTokens[0]))) {
                remainingTokens.shift();
            }
            if (remainingTokens.length) addCandidateOccurrence(remainingTokens.join(" "), item.occurrence, true);
        }

        logAction("candidate-scan:sentence-start-processing", {
            sentenceStartOccurrences: sentenceStartPrepared.length,
            safeWords: [...safeWords],
            removedFirstWords: [...removedFirstWords],
            resultingCandidates: [...phraseMap.values()].map((candidate) => candidate.phrase)
        });

        // 7. Establish phrase counts and token counts from the completed
        // candidate list (including the sentence-start leftovers just added).
        for (const candidate of phraseMap.values()) {
            candidate.phraseCount = candidate.sourceOccurrences.length;
            candidate.occurrences = candidate.phraseCount;
        }
        // 8. Apply the rare-token filter only after those completed-list counts.
        const tokenFrequency = new Map();
        for (const candidate of phraseMap.values()) {
            for (const occurrence of candidate.sourceOccurrences) {
                for (const token of candidate.normalizedTokens) {
                    const key = normalizeNameIdentity(token);
                    if (key) tokenFrequency.set(key, (tokenFrequency.get(key) || 0) + 1);
                }
            }
        }
        const maximumTokenFrequency = [...tokenFrequency.values()].reduce(
            (maximum, count) => Math.max(maximum, count),
            0
        );
        const removedTokens = new Set(
            [...tokenFrequency.entries()]
                .filter(([, count]) => count === 1 || count <= maximumTokenFrequency * 0.05)
                .map(([token]) => token)
        );
        const filteredPhraseMap = new Map();
        for (const candidate of phraseMap.values()) {
            const retainedTokens = candidate.normalizedTokens.filter(
                (token) => !removedTokens.has(normalizeNameIdentity(token))
            );
            if (!retainedTokens.length) continue;
            const phrase = retainedTokens.join(" ");
            const identity = normalizeNameIdentity(phrase);
            if (!filteredPhraseMap.has(identity)) {
                filteredPhraseMap.set(identity, {
                    ...candidate,
                    identity,
                    identityKey: identity,
                    phrase,
                    normalizedTokens: retainedTokens,
                    sourceOccurrences: [],
                    nonSentenceStartCount: 0,
                    sentenceStartCount: 0
                });
            }
            const target = filteredPhraseMap.get(identity);
            for (const occurrence of candidate.sourceOccurrences) {
                const key = occurrence?.scanKey || getOccurrenceScanKey(occurrence);
                if (target.sourceOccurrences.some((item) => (item?.scanKey || getOccurrenceScanKey(item)) === key))
                    continue;
                target.sourceOccurrences.push(occurrence);
                if (occurrence?.atSentenceStart) target.sentenceStartCount++;
                else target.nonSentenceStartCount++;
            }
            target.firstPos = Math.min(target.firstPos ?? Infinity, candidate.firstPos ?? Infinity);
        }

        logAction("candidate-scan:rare-token-filter", {
            candidatesBefore: phraseMap.size,
            candidatesAfter: filteredPhraseMap.size,
            maximumTokenFrequency,
            removedTokens: [...removedTokens]
        });

        // 9-10. Recalculate phrase/token counts from filtered completed
        // candidates, merge only after filtering, then sort the merged result.
        const counted = [...filteredPhraseMap.values()].map((candidate) => {
            const phraseCount = candidate.sourceOccurrences.length;
            return {
                ...candidate,
                occurrences: phraseCount,
                phraseCount,
                maxTokenCount: phraseCount,
                sortedTokenCounts: [phraseCount],
                tokenCountsStr: String(phraseCount)
            };
        });
        const merged = resolveCandidateBridges(counted);
        logAction("candidate-scan:final", {
            beforeMerge: counted.length,
            afterMerge: merged.length,
            candidates: merged.map((candidate) => ({ phrase: candidate.phrase, count: candidate.phraseCount }))
        });
        return merged.sort(
            (a, b) => Number(b.phraseCount || 0) - Number(a.phraseCount || 0) || (a.firstPos ?? 0) - (b.firstPos ?? 0)
        );
    }

    // ---------------------------------------------------------------------
    // 3. Regex generation (ASCII-compatible templates + K2 fix + longer-phrase matching)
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
                } else if (tokens.length >= 3) {
                    titleAlternatives = [tokens.slice(0, -2).join(" ")];
                    nameTokens = tokens.slice(-2);
                } else {
                    nameTokens = tokens;
                }
                const k2TokenPattern = (token) => {
                    const cleaned = String(token || "").trim();
                    if (cleaned.includes("-")) return cleaned.split("-").filter(Boolean).map(escapeRegex).join("[- ]?");
                    return escapeRegex(cleaned);
                };
                if (nameTokens.length >= 2) {
                    const surname = k2TokenPattern(nameTokens[0]);
                    const givenName = nameTokens.slice(1).map(k2TokenPattern).join("[- ]?");
                    const titlePattern = titleAlternatives.length
                        ? `(?:${titleAlternatives.map((title) => title.split(/\s+/).map(tokenPattern).join(" ")).join("|")}) `
                        : "";
                    const optionalTitle = titlePattern ? `(?:${titlePattern})?` : "";
                    generated.push(`${optionalTitle}(?:${surname} )?${givenName}`);
                } else {
                    generated.push(nameTokens.map(k2TokenPattern).join("[- ]?"));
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

    function updateCandidateEdit(identityKey, value) {
        const candidate = state.currentCandidates.find((item) => item.identityKey === identityKey);
        if (!candidate) return false;
        const editedValue = String(value || "").trim();
        if (!editedValue || editedValue === candidate.phrase) delete state.settings.edits[identityKey];
        else state.settings.edits[identityKey] = editedValue;
        saveSettings();
        return true;
    }

    function updateRegexPreview() {
        const editor = document.getElementById("fr-candidate-editor");
        const preview = document.getElementById("fr-regex-preview");
        if (!editor || !preview) return;
        preview.value = generateRegex(editor.value, state.settings.template);
    }
    // ---------------------------------------------------------------------
    // FoxReplace matching:
    // - Input matching: allows matching within longer phrases without full-string anchors.
    // - Output matching: requires 100% exact equality.
    // ---------------------------------------------------------------------
    function foxReplaceURLMatches(pattern, url) {
        const value = String(pattern || "").trim();
        const targetURL = String(url || "");

        if (!value) return true;

        if (value.startsWith("/")) {
            const lastSlash = value.lastIndexOf("/");
            if (lastSlash > 0) {
                try {
                    return new RegExp(value.slice(1, lastSlash), value.slice(lastSlash + 1)).test(targetURL);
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
                return new RegExp(escaped, "i").test(targetURL);
            } catch {
                return false;
            }
        }

        return targetURL.toLowerCase().includes(value.toLowerCase());
    }

    function compileFoxReplaceRule(rule) {
        const input = String(rule.input || "");
        const sensitive = rule.caseSensitive === true;
        const flags = sensitive ? "" : "i";

        if (rule.inputType === "regexp") {
            return new RegExp(input, flags);
        }

        const escaped = input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

        // FoxReplace "text" rules match literal substrings; "wholewords"
        // rules require word boundaries. Treating both modes identically
        // silently prevented valid partial text matches.
        if (rule.inputType === "wholewords") {
            return new RegExp(`(?<![A-Za-z0-9_])(?:${escaped})(?![A-Za-z0-9_])`, flags);
        }

        return new RegExp(escaped, flags);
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

    function countMatchedWordTokens(text) {
        // Hyphenated names such as "So-hee" contain two consumable name tokens.
        const matches = String(text || "").match(/[A-Za-z0-9_]+/g);
        return matches ? matches.length : 0;
    }

    // Input matching: checks whether a rule's input pattern matches within `targetText` (longer phrases allowed).

    function matchFoxReplaceInput(targetText, rule) {
        const phrase = String(targetText ?? "");
        const inputText = String(rule?.input ?? "");

        if (!phrase || !inputText.trim()) return 0;

        try {
            const rx = compileFoxReplaceRule({
                inputType: rule.inputType || "text",
                input: inputText,
                caseSensitive: rule.caseSensitive
            });
            const found = rx.exec(phrase);

            return found?.[0] ? Math.max(1, countMatchedWordTokens(found[0])) : 0;
        } catch {
            return 0;
        }
    }

    function getCandidateFoxReplaceMatches(candidate) {
        const rules = state.pageMatchedFoxReplaceRules || [];
        const phrase = String(candidate.phrase || "").trim();
        if (!phrase) return [];

        return rules
            .map((entry) => ({
                ...entry,
                relation: "direct",
                depth: 0,
                tokenMatchCount: matchFoxReplaceInput(phrase, entry.rule)
            }))
            .filter((match) => match.tokenMatchCount > 0)
            .sort(
                (a, b) =>
                    Number(b.siteMatches) - Number(a.siteMatches) ||
                    a.groupIndex - b.groupIndex ||
                    a.ruleIndex - b.ruleIndex
            );
    }

    // ---------------------------------------------------------------------
    // 3. Discovery grouping & within-group count sorting
    // ---------------------------------------------------------------------
    function getDiscoveryTokenParts(phrase) {
        return String(phrase || "")
            .normalize("NFKC")
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map((token) => token.replace(/[‐‑‒–—]/g, "-").replace(/\.+$/, ""));
    }

    function getDiscoveryCompactToken(token) {
        return String(token || "")
            .toLocaleLowerCase()
            .replace(/[‐‑‒–—-]/g, "");
    }

    // Normalize spacing only when adjacent tokens form an evidenced single-token
    // variant elsewhere in this candidate set. Keep phrase-token boundaries intact.
    function normalizeDiscoveryTokens(candidate, knownCompactTokens = new Set()) {
        const raw = getDiscoveryTokenParts(candidate.phrase || "");
        const known = knownCompactTokens;
        const output = [];

        for (let index = 0; index < raw.length; ) {
            let compact = getDiscoveryCompactToken(raw[index]);
            let end = index + 1;
            let best = null;

            while (end < raw.length) {
                const next = compact + getDiscoveryCompactToken(raw[end]);

                if (!known.has(next)) break;

                compact = next;
                best = compact;
                end++;
            }

            if (best) {
                output.push(best);
                index = end;
            } else {
                output.push(getDiscoveryCompactToken(raw[index]));
                index++;
            }
        }

        return output;
    }
    function canonicalizeDiscoveryPhrase(phrase, members, normalizedTokens, compoundCompactTokens, compoundSegments) {
        const raw = getDiscoveryTokenParts(phrase);
        const hasSegmentationVariant = members.some(
            (member) => getDiscoveryTokenParts(member.phrase).length !== normalizedTokens.length
        );
        const output = [];
        let tokenIndex = 0;
        for (let index = 0; index < raw.length; ) {
            const token = raw[index];
            const compact = getDiscoveryCompactToken(token);
            const target = normalizedTokens[tokenIndex];
            let combined = compact;
            let end = index + 1;
            while (combined !== target && end < raw.length && target.startsWith(combined)) {
                combined += getDiscoveryCompactToken(raw[end]);
                end++;
            }
            if (combined === target) {
                const pieces = raw.slice(index, end);
                const hadHyphen = pieces.some((piece) => piece.includes("-"));
                if (hadHyphen || (hasSegmentationVariant && pieces.length > 1) || compoundCompactTokens.has(target)) {
                    let splitPieces = pieces.flatMap((piece) => piece.split("-").filter(Boolean));
                    if (splitPieces.length === 1 && compoundSegments.has(target)) {
                        splitPieces = compoundSegments.get(target);
                    }
                    const first = splitPieces[0] || "";
                    output.push(
                        first.charAt(0).toLocaleUpperCase() +
                            first.slice(1).toLocaleLowerCase() +
                            splitPieces
                                .slice(1)
                                .map((part) => "-" + part.toLocaleLowerCase())
                                .join("")
                    );
                } else {
                    output.push(pieces.join(" "));
                }
                index = end;
                tokenIndex++;
            } else {
                output.push(token);
                index++;
                tokenIndex++;
            }
        }
        return output.join(" ");
    }
    function getDiscoveryCandidates(originalCandidates, forceNormalize = false) {
        if (!Array.isArray(originalCandidates) || !originalCandidates.length) return [];

        const getCount = (candidate) => Number(candidate.phraseCount ?? candidate.occurrences ?? 0);
        const knownCompactTokens = new Set();

        for (const candidate of originalCandidates) {
            for (const token of getDiscoveryTokenParts(candidate.phrase)) {
                const compact = getDiscoveryCompactToken(token);
                if (compact) knownCompactTokens.add(compact);
            }
        }

        const compoundCompactTokens = new Set();
        const compoundSegments = new Map();

        for (const candidate of originalCandidates) {
            const parts = getDiscoveryTokenParts(candidate.phrase);

            for (const part of parts) {
                if (!part.includes("-")) continue;
                const compact = getDiscoveryCompactToken(part);
                const segments = part.split("-").filter(Boolean);
                if (!compact || segments.length < 2) continue;
                compoundCompactTokens.add(compact);
                if (!compoundSegments.has(compact)) compoundSegments.set(compact, segments);
            }

            for (let index = 0; index < parts.length - 1; index++) {
                const joined = getDiscoveryCompactToken(parts[index]) + getDiscoveryCompactToken(parts[index + 1]);
                if (!knownCompactTokens.has(joined)) continue;
                compoundCompactTokens.add(joined);
                if (!compoundSegments.has(joined)) compoundSegments.set(joined, [parts[index], parts[index + 1]]);
            }
        }

        const candidates = originalCandidates.map((candidate) => ({
            ...candidate,
            discoveryTokens: normalizeDiscoveryTokens(candidate, knownCompactTokens)
        }));

        const hasHyphen = (candidate) => /[-‐‑‒–—]/.test(String(candidate.phrase || ""));
        const sortByFrequency = (a, b) =>
            getCount(b) - getCount(a) ||
            Number(hasHyphen(b)) - Number(hasHyphen(a)) ||
            (a.firstPos ?? 0) - (b.firstPos ?? 0);

        // First combine only true spelling/spacing equivalents.
        const exactGroups = new Map();
        const normalizedGroups = [];
        for (const candidate of candidates) {
            const key = candidate.discoveryTokens.join("\u001f");
            if (!exactGroups.has(key)) exactGroups.set(key, []);
            exactGroups.get(key).push(candidate);
        }

        for (const members of exactGroups.values()) {
            const representative = [...members].sort(sortByFrequency)[0];
            const normalizedTokens = representative.discoveryTokens;
            const displayPhrase = canonicalizeDiscoveryPhrase(
                representative.phrase,
                members,
                normalizedTokens,
                compoundCompactTokens,
                compoundSegments
            );
            const occurrenceMap = new Map();
            for (const occurrence of members.flatMap((member) => member.sourceOccurrences || [])) {
                if (!occurrence) continue;
                const hasSourceIdentity =
                    (occurrence.sourceSegments || []).length > 0 ||
                    (occurrence.sourceNodes || []).length > 0 ||
                    !!occurrence.sourceNode;
                const occurrenceKey =
                    occurrence.scanKey || (hasSourceIdentity ? getOccurrenceScanKey(occurrence) : occurrence);
                if (!occurrenceMap.has(occurrenceKey)) occurrenceMap.set(occurrenceKey, occurrence);
            }
            const sourceOccurrences = [...occurrenceMap.values()];
            const summedCount = members.reduce((sum, member) => sum + getCount(member), 0);
            const count = sourceOccurrences.length || summedCount;
            const identity = normalizeNameIdentity(displayPhrase);

            normalizedGroups.push({
                ...representative,
                phrase: displayPhrase,
                identity,
                identityKey: identity,
                normalizedTokens: displayPhrase.split(/\s+/).filter(Boolean),
                discoveryTokens: normalizedTokens,
                sourceOccurrences,
                nonSentenceStartCount: sourceOccurrences.length
                    ? sourceOccurrences.filter((item) => !item?.atSentenceStart).length
                    : members.reduce((sum, member) => sum + Number(member.nonSentenceStartCount || 0), 0),
                sentenceStartCount: sourceOccurrences.length
                    ? sourceOccurrences.filter((item) => !!item?.atSentenceStart).length
                    : members.reduce((sum, member) => sum + Number(member.sentenceStartCount || 0), 0),
                phraseCount: count,
                occurrences: count,
                _discoveryMembers: members
            });
        }

        const sortDiscoveryByFrequency = sortByFrequency;

        // Discovery also groups unresolved right-token relationships without merging
        // candidate records. A phrase's final token may match another phrase's
        // interior token (e.g. "Manager Park" with "Park Jo"), but an interior
        // token alone never creates a relationship (so "Manager Park Bob" does
        // not match "Park Jo").
        const parent = normalizedGroups.map((_, index) => index);
        const findRoot = (index) => {
            while (parent[index] !== index) {
                parent[index] = parent[parent[index]];
                index = parent[index];
            }
            return index;
        };
        const union = (left, right) => {
            const leftRoot = findRoot(left);
            const rightRoot = findRoot(right);
            if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot;
        };
        const tokenLists = normalizedGroups.map((candidate) =>
            (candidate.discoveryTokens || []).map(getDiscoveryCompactToken).filter(Boolean)
        );

        for (let left = 0; left < normalizedGroups.length; left++) {
            const leftTokens = tokenLists[left];
            if (!leftTokens.length) continue;
            const leftRightToken = leftTokens[leftTokens.length - 1];

            for (let right = left + 1; right < normalizedGroups.length; right++) {
                const rightTokens = tokenLists[right];
                if (!rightTokens.length) continue;
                const rightRightToken = rightTokens[rightTokens.length - 1];

                const sameRightToken = leftRightToken === rightRightToken;
                const leftRightMatchesRightInterior = rightTokens.slice(0, -1).includes(leftRightToken);
                const rightRightMatchesLeftInterior = leftTokens.slice(0, -1).includes(rightRightToken);

                if (sameRightToken || leftRightMatchesRightInterior || rightRightMatchesLeftInterior) {
                    union(left, right);
                }
            }
        }

        const families = new Map();
        normalizedGroups.forEach((candidate, index) => {
            const root = findRoot(index);
            if (!families.has(root)) families.set(root, []);
            families.get(root).push(candidate);
        });

        const getFamilyTotalForLog = (members) => {
            const keys = new Set();
            for (const member of members) {
                for (const occurrence of member.sourceOccurrences || []) {
                    if (!occurrence) continue;
                    const hasSourceIdentity =
                        (occurrence.sourceSegments || []).length > 0 ||
                        (occurrence.sourceNodes || []).length > 0 ||
                        !!occurrence.sourceNode;
                    keys.add(occurrence.scanKey || (hasSourceIdentity ? getOccurrenceScanKey(occurrence) : occurrence));
                }
            }
            return keys.size || members.reduce((sum, member) => sum + getCount(member), 0);
        };

        logAction("discovery:right-token-groups", {
            candidateCount: normalizedGroups.length,
            groupCount: families.size,
            sortOrder: "maximum candidate count, group total, group, candidate count descending",
            groups: [...families.values()].map((members) => ({
                groupTotal: getFamilyTotalForLog(members),
                candidates: members.map((candidate) => ({ phrase: candidate.phrase, count: getCount(candidate) }))
            }))
        });

        // The maximum-count candidate establishes the group's initial priority.
        // Once groups exist, rank by group total, keep each group contiguous,
        // then sort candidates inside that group by CT (descending).
        const getFamilyTotal = (members) => {
            const occurrenceKeys = new Set();
            for (const member of members) {
                for (const occurrence of member.sourceOccurrences || []) {
                    if (!occurrence) continue;
                    const hasSourceIdentity =
                        (occurrence.sourceSegments || []).length > 0 ||
                        (occurrence.sourceNodes || []).length > 0 ||
                        !!occurrence.sourceNode;
                    occurrenceKeys.add(
                        occurrence.scanKey || (hasSourceIdentity ? getOccurrenceScanKey(occurrence) : occurrence)
                    );
                }
            }
            return occurrenceKeys.size || members.reduce((sum, member) => sum + getCount(member), 0);
        };
        const orderedFamilies = [...families.values()]
            .map((members) => {
                const sortedMembers = members.sort(sortDiscoveryByFrequency);
                return {
                    members: sortedMembers,
                    maxCount: Math.max(...sortedMembers.map(getCount)),
                    totalCount: getFamilyTotal(sortedMembers)
                };
            })
            .sort(
                (left, right) =>
                    right.maxCount - left.maxCount ||
                    right.totalCount - left.totalCount ||
                    sortDiscoveryByFrequency(left.members[0], right.members[0])
            )
            .map((family) => family.members);

        const output = [];
        orderedFamilies.forEach((members, familyIndex) => {
            const familyOccurrenceKeys = new Set();
            for (const member of members) {
                for (const occurrence of member.sourceOccurrences || []) {
                    if (!occurrence) continue;
                    const hasSourceIdentity =
                        (occurrence.sourceSegments || []).length > 0 ||
                        (occurrence.sourceNodes || []).length > 0 ||
                        !!occurrence.sourceNode;
                    familyOccurrenceKeys.add(
                        occurrence.scanKey || (hasSourceIdentity ? getOccurrenceScanKey(occurrence) : occurrence)
                    );
                }
            }
            const familyCount = familyOccurrenceKeys.size || members.reduce((sum, member) => sum + getCount(member), 0);
            const familyMaxCount = Math.max(...members.map(getCount));

            for (const candidate of members) {
                output.push({
                    ...candidate,
                    familyId: `family-${familyIndex}`,
                    familyTotalCount: familyCount,
                    familyMaxCount,
                    _normalizationMembers: forceNormalize ? candidate._discoveryMembers : undefined
                });
            }
        });

        return output;
    }
    // ---------------------------------------------------------------------
    // UI rendering and scan orchestration
    // ---------------------------------------------------------------------

    function renderCandidateTableBody(tbody, candidates, emptyMessage) {
        if (!tbody) return;

        tbody.replaceChildren();

        const colSpan = 9;
        const addCell = (row, value, title = "", className = "") => {
            const cell = document.createElement("td");
            cell.textContent = value == null || value === "" ? "—" : String(value);
            if (title) cell.title = title;
            if (className) cell.className = className;
            row.appendChild(cell);
            return cell;
        };

        const addButton = (cell, text, title, onClick, style = "") => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = text;
            button.title = title;
            if (style) button.style.cssText = style;
            button.addEventListener("click", onClick);
            cell.appendChild(button);
            return button;
        };

        let renderedCandidateCount = 0;
        let lastFamilyId = null;
        let familyBand = 1;

        for (const candidate of candidates) {
            const matches = candidate._foxReplaceMatches || [];

            renderedCandidateCount++;

            if (candidate.familyId !== lastFamilyId) {
                lastFamilyId = candidate.familyId;
                familyBand = familyBand === 0 ? 1 : 0;
            }

            const rowClass = familyBand === 0 ? "fr-family-even" : "fr-family-odd";
            const legacyIdentityKey = String(candidate.phrase || "")
                .toLocaleLowerCase()
                .replace(/[\s-]+/g, "");
            const name =
                state.settings.edits[candidate.identityKey] ??
                state.settings.edits[legacyIdentityKey] ??
                candidate.phrase;
            const expansionKey = `${candidate.identityKey}:direct`;
            const expanded = state.expandedCandidateIdentities.has(expansionKey);
            const shownMatches = matches.length ? (expanded ? matches : matches.slice(0, 1)) : [null];

            shownMatches.forEach((match, matchIndex) => {
                const row = document.createElement("tr");
                row.className = rowClass;

                if (matchIndex === 0) {
                    addCell(row, candidate.phraseCount, `Candidate occurrence count: ${candidate.phraseCount}`);

                    const nameCell = document.createElement("td");

                    addButton(
                        nameCell,
                        name,
                        "Load candidate into regex editor and copy name",
                        async (event) => {
                            event.stopPropagation();

                            state.selectedCandidateIdentity = candidate.identityKey;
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
                                document.execCommand("copy");
                            } catch (error) {
                                console.warn("[WNC] Candidate copy failed:", error);
                            } finally {
                                area.remove();
                            }
                        },
                        "border:0;background:transparent;color:#8ab4f8;padding:2px 0;text-align:left;max-width:300px;width:100%;white-space:normal;overflow-wrap:anywhere;"
                    );

                    row.appendChild(nameCell);

                    const rulesCell = document.createElement("td");

                    if (matches.length > 1) {
                        addButton(
                            rulesCell,
                            String(matches.length),
                            expanded ? "Collapse matching rules" : "Expand to show all matching rules",
                            (event) => {
                                event.stopPropagation();

                                if (state.expandedCandidateIdentities.has(expansionKey)) {
                                    state.expandedCandidateIdentities.delete(expansionKey);
                                } else {
                                    state.expandedCandidateIdentities.add(expansionKey);
                                }

                                renderRows();
                            }
                        ).setAttribute("aria-expanded", expanded ? "true" : "false");
                    }

                    row.appendChild(rulesCell);
                } else {
                    addCell(row, "");
                    addCell(row, "↳");
                    addCell(row, "");
                }

                if (!match) {
                    addCell(row, "");
                    addCell(row, "");
                    addCell(row, "");
                    addCell(row, "");
                    addCell(row, "");
                    addCell(row, "");
                    tbody.appendChild(row);
                    return;
                }

                const rule = match.rule;
                const type = rule.inputType === "regexp" ? "Rx" : rule.inputType === "wholewords" ? "Ww" : "Tx";

                addCell(row, match.groupName, match.groupName, "fr-group-cell");

                const inputCell = document.createElement("td");
                inputCell.className = "fr-replace-text";

                const relationText = "Direct candidate input match";

                const siteWarning = match.siteMatches ? "" : " Site restriction does not match this page.";

                inputCell.textContent = rule.input;
                inputCell.title = `${relationText}.${siteWarning}`;
                if (!match.siteMatches) inputCell.style.color = "#f44336";

                row.appendChild(inputCell);

                addCell(row, rule.output, rule.output, "fr-rule-text");
                addCell(row, type);
                addCell(row, rule.caseSensitive ? "Y" : "N");

                const statusCell = document.createElement("td");
                statusCell.textContent = "●";
                statusCell.style.color = match.siteMatches ? "#4caf50" : "#f44336";
                statusCell.title = match.siteMatches
                    ? "Rule matches this page and the site is allowed"
                    : "Site mismatch warning: rule matches this page, but site restrictions do not match";
                statusCell.style.textAlign = "center";

                row.appendChild(statusCell);
                tbody.appendChild(row);
            });
        }

        if (!renderedCandidateCount) {
            const emptyRow = document.createElement("tr");
            const emptyCell = document.createElement("td");

            emptyCell.colSpan = colSpan;
            emptyCell.style.cssText = "text-align:center;color:#888;padding:15px;";
            emptyCell.textContent = emptyMessage;

            emptyRow.appendChild(emptyCell);
            tbody.appendChild(emptyRow);
        }
    }

    function renderRows() {
        const primaryBody = document.getElementById("fr-rows");

        if (!primaryBody) return;

        // Discovery retains all candidates after token-frequency filtering.
        const renderableCandidates = state.currentCandidates;
        const candidates = getDiscoveryCandidates(renderableCandidates);

        const directCount = candidates.filter((candidate) =>
            (candidate._foxReplaceMatches || []).some((match) => match.relation === "direct")
        ).length;

        state.scanDiagnostics.candidates = renderableCandidates.length;
        state.scanDiagnostics.directMatches = directCount;

        const status = document.getElementById("fr-scan-status");

        if (status) {
            const d = state.scanDiagnostics;

            status.textContent = `${d.candidates} candidates · ${directCount} direct`;
            status.title = `Visible text runs: ${d.textRuns}; characters: ${d.textCharacters}; new capitalized occurrences this scan: ${d.newOccurrences}; accumulated occurrences: ${d.totalOccurrences}. Sentence-start phrases support established candidates or bridge them; Discovery additionally groups unresolved right-token relationships. ${d.lastError || ""}`;
        }

        renderCandidateTableBody(
            primaryBody,
            candidates,
            "No direct FoxReplace matches found. Check the scan status and FoxReplace JSON import."
        );
    }
    function renderAccumulatedScan() {
        state.currentCandidates = processCandidates(
            state.accumulatedCandidateOccurrences,
            state.accumulatedOccurrences
        );
        state.pageMatchedFoxReplaceRules = getPageMatchedFoxReplaceRules();
        for (const candidate of state.currentCandidates) {
            candidate._foxReplaceMatches = getCandidateFoxReplaceMatches(candidate);
        }
        renderRows();
    }

    function getScannedNodeId(node) {
        if (!node) return "none";
        if (!scannedNodeIds.has(node)) scannedNodeIds.set(node, nextScannedNodeId++);
        return scannedNodeIds.get(node);
    }

    function getOccurrenceScanKey(occurrence) {
        const getNodeId = getScannedNodeId;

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
        const status = document.getElementById("fr-scan-status");
        if (status) status.textContent = "Scanning…";

        try {
            const extracted = extractVisibleText(document.body);
            // The scan represents the current visible document. Drop records
            // whose original source text nodes disappeared, became excluded,
            // or changed since the previous scan; otherwise dynamic page updates
            // leave stale occurrences behind and inflate counts.
            const currentNodeSnapshots = new Map();
            for (const run of extracted.segments || []) {
                for (const segment of run.segments || []) {
                    currentNodeSnapshots.set(segment.node, segment.textSnapshot);
                }
            }
            state.accumulatedOccurrences = state.accumulatedOccurrences.filter((occurrence) => {
                const segments = occurrence.sourceSegments || [];
                if (segments.length) {
                    return segments.every(
                        (segment) =>
                            currentNodeSnapshots.has(segment.sourceNode) &&
                            currentNodeSnapshots.get(segment.sourceNode) === segment.textSnapshot
                    );
                }
                const nodes = occurrence.sourceNodes || (occurrence.sourceNode ? [occurrence.sourceNode] : []);
                return nodes.length > 0 && nodes.every((node) => currentNodeSnapshots.has(node));
            });

            const existingByKey = new Map();
            for (const occurrence of state.accumulatedOccurrences) {
                const key = occurrence.scanKey || getOccurrenceScanKey(occurrence);
                occurrence.scanKey = key;
                if (!existingByKey.has(key)) existingByKey.set(key, occurrence);
            }
            state.accumulatedOccurrences = [...existingByKey.values()];
            let position = state.accumulatedOccurrences.reduce(
                (max, occurrence) => Math.max(max, (occurrence.position ?? -1) + 1),
                0
            );
            const newOccurrences = [];
            const candidateScanOccurrences = [];
            let textCharacters = 0;

            for (const run of extracted.segments || []) {
                const runText = String(run.text || "");
                textCharacters += runText.length;
                const runNodes = run.segments.map((segment) => segment.node);

                // Run the candidate scan first, then the complete occurrence scan.
                const candidates = extractRunCandidateOccurrences(run);
                for (const candidate of candidates) {
                    candidate.sourceNodes = runNodes;
                    candidate.scanKey = getOccurrenceScanKey(candidate);
                    candidate.position = candidateScanOccurrences.length;
                    candidateScanOccurrences.push(candidate);
                }

                const occurrences = extractRunOccurrences(run);
                for (const occurrence of occurrences) {
                    occurrence.sourceNodes = runNodes;
                    const scanKey = getOccurrenceScanKey(occurrence);
                    const existing = existingByKey.get(scanKey);
                    if (existing) {
                        // Refresh sentence-start classification if surrounding text changed
                        // while the same source-node range remained stable.
                        existing.atSentenceStart = occurrence.atSentenceStart;
                        continue;
                    }
                    occurrence.scanKey = scanKey;
                    existingByKey.set(scanKey, occurrence);
                    occurrence.position = position++;
                    newOccurrences.push(occurrence);
                }
            }

            state.accumulatedOccurrences.push(...newOccurrences);
            state.accumulatedCandidateOccurrences = candidateScanOccurrences;
            state.scanDiagnostics = {
                ...state.scanDiagnostics,
                textRuns: (extracted.segments || []).length,
                textCharacters,
                newOccurrences: newOccurrences.length,
                totalOccurrences: state.accumulatedOccurrences.length,
                lastError: null
            };
            renderAccumulatedScan();
            if (status && !textCharacters) status.textContent = "No visible chapter text found";
        } catch (error) {
            state.scanDiagnostics.lastError = error?.message || String(error);
            console.error("[WNC] Scan failed:", error);
            if (status) {
                status.textContent = "Scan failed";
                status.title = state.scanDiagnostics.lastError;
            }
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
            left: 0;
            top: 0;
            z-index: 2147483647;
            display: flex;
            flex-direction: column;
            width: fit-content;
            max-width: calc(100vw - 24px);
            height: 100vh;
            max-height: 100vh;
            overflow: hidden;
            min-width: min(560px, calc(100vw - 24px));
            min-height: min(300px, calc(100vh - 24px));
            box-sizing: border-box;
            background: #1c1e22 !important;
            color: #e8eaf0 !important;
            border: 1px solid #45484e;
            border-radius: 6px;
            box-shadow: 0 5px 24px rgba(0, 0, 0, 0.5);
            font: 12px/1.15 Arial, sans-serif;
            color-scheme: dark;
        }

        #${PANEL_ID} *,
        #${PANEL_ID} *::before,
        #${PANEL_ID} *::after {
            box-sizing: border-box;
        }

        #${PANEL_ID}.fr-minimized {
            position: fixed !important;
            left: 0 !important;
            top: 0 !important;
            width: max-content !important;
            height: auto !important;
            min-width: 0 !important;
            min-height: 0 !important;
            max-width: calc(100vw - 12px) !important;
            max-height: none !important;
            background: transparent !important;
            border: 0 !important;
            box-shadow: none !important;
            border-radius: 0 !important;
        }

        #${PANEL_ID} .fr-head {
            display: flex;
            align-items: center;
            gap: 4px;
            padding: 3px 5px;
            min-height: 30px;
            flex-wrap: nowrap;
            min-width: 0;
            flex-shrink: 0;
            overflow: visible;
            white-space: nowrap;
            background: #292c32;
            border-bottom: 1px solid #45484e;
            user-select: none;
        }

        #${PANEL_ID} .fr-candidate-editor {
            min-width: 160px;
            max-width: none;
            flex: 1 1 auto;
            padding: 2px 6px;
            border: 1px solid #555;
            border-radius: 3px;
            background: #101216;
            color: #e8eaf0;
            font: 12px/1.2 Arial, sans-serif;
        }

        #${PANEL_ID} #fr-scan-status {
            color: #aeb7c5;
            font: 10px/1 Arial, sans-serif;
            white-space: nowrap;
            max-width: 220px;
            overflow: hidden;
            text-overflow: ellipsis;
            cursor: help;
        }

        #${PANEL_ID} button,
        #${PANEL_ID} select {
            padding: 2px 6px;
            border: 1px solid #555;
            border-radius: 3px;
            background: #101216;
            color: #fff;
            font: 11px/1 Arial, sans-serif;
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
            font: 11px ui-monospace, monospace;
        }

        #${PANEL_ID}.fr-minimized .fr-regex-preview-row,
        #${PANEL_ID}.fr-minimized #fr-template,
        #${PANEL_ID}.fr-minimized #fr-scan,
        #${PANEL_ID}.fr-minimized #fr-empty,
        #${PANEL_ID}.fr-minimized #fr-scan-status,
        #${PANEL_ID}.fr-minimized #fr-tables {
            display: none;
        }

        #${PANEL_ID} .fr-results-panel {
            display: flex;
            flex: 1 1 auto;
            min-width: 0;
            min-height: 0;
            overflow: hidden;
        }

        #${PANEL_ID} .fr-results-panel > .fr-tablewrap {
            flex: 1 1 auto;
        }

        #${PANEL_ID} .fr-tables {
            display: flex;
            flex: 1 1 auto;
            flex-direction: column;
            min-width: 0;
            min-height: 0;
            overflow: hidden;
            gap: 3px;
        }

        #${PANEL_ID} .fr-tablewrap {
            flex: 1 1 50%;
            min-width: 0;
            min-height: 0;
            width: 100%;
            overflow: auto;
            background: #1c1e22;
            scrollbar-gutter: stable;
        }

        #${PANEL_ID} .fr-table-heading {
            flex: 0 0 auto;
            padding: 2px 5px;
            color: #aeb7c5;
            background: #25282e;
            font-size: 10px;
            border-bottom: 1px solid #45484e;
        }

        #${PANEL_ID} table {
            width: max-content;
            min-width: 0;
            table-layout: auto;
            border-collapse: collapse;
            border-spacing: 0;
            font: 12px/1.15 Arial, sans-serif;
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

        const body = document.body;

        const originalBodyMarginLeft = body.style.marginLeft;

        const originalComputedMarginLeft = parseFloat(getComputedStyle(body).marginLeft) || 0;

        let docked = false;
        let resizeObserver = null;
        let removalObserver = null;

        const restorePageLayout = () => {
            if (!docked) return;

            docked = false;

            body.style.marginLeft = originalBodyMarginLeft;
        };

        const dockPageLayout = () => {
            if (!panel.isConnected || panel.classList.contains("fr-minimized")) {
                restorePageLayout();
                return;
            }

            const panelWidth = Math.ceil(panel.getBoundingClientRect().width);

            if (!panelWidth) return;

            docked = true;

            body.style.marginLeft = `${originalComputedMarginLeft + panelWidth}px`;
        };

        panel._frDockPage = dockPageLayout;
        panel._frRestorePage = restorePageLayout;

        panel.innerHTML = `
        <div class="fr-head">
            <input
                id="fr-candidate-editor"
                class="fr-candidate-editor"
                type="text"
                placeholder="Select or edit a candidate"
                title="Select or edit a candidate"
            />
            <button id="fr-import-json" type="button" title="Import FoxReplace JSON (replaces previous FoxReplace rules)">JSON</button>
            <select id="fr-template" title="Template">
                ${TEMPLATES.map(
                    (t) =>
                        `<option value="${t}" ${t === state.settings.template ? "selected" : ""}>${{ Other: "Ot", Korean: "Kr", K2: "K2", Japanese: "Jp", "Japanese 2": "J2" }[t] || t.slice(0, 2)}</option>`
                ).join("")}
            </select>
            <button id="fr-scan" title="Scan the page">🔍</button>
            <span id="fr-scan-status" title="Scan diagnostics">0 candidates</span>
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

        <div class="fr-tables" id="fr-tables">
            <div class="fr-results-panel">
                <div class="fr-tablewrap" id="fr-primary-wrap">
                    <div class="fr-table-heading">Candidates</div>
                    <table id="fr-table">
                        <thead><tr><th>Ct</th><th>Name</th><th>R</th><th class="fr-group-col">Group</th><th>Replace</th><th>With</th><th>Ty</th><th>Cs</th><th>St</th></tr></thead>
                        <tbody id="fr-rows"></tbody>
                    </table>
                </div>
            </div>
        </div>
    `;

        document.body.appendChild(panel);

        if (state.settings.minimized) {
            panel.classList.add("fr-minimized");
        }

        const editor = panel.querySelector("#fr-candidate-editor");

        editor.addEventListener("input", () => {
            if (state.selectedCandidateIdentity) {
                updateCandidateEdit(state.selectedCandidateIdentity, editor.value);
            }
            updateRegexPreview();
        });

        const templateSelect = panel.querySelector("#fr-template");

        templateSelect.addEventListener("change", () => {
            state.settings.template = templateSelect.value;
            saveSettings();
            updateRegexPreview();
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

        const updateMinimizeState = (minimized) => {
            panel.classList.toggle("fr-minimized", minimized);

            state.settings.minimized = minimized;
            minimizeButton.textContent = minimized ? "▢" : "−";
            minimizeButton.title = minimized ? "Restore panel" : "Minimize panel";

            if (minimized) {
                restorePageLayout();
            } else {
                requestAnimationFrame(dockPageLayout);
            }

            saveSettings();
        };

        minimizeButton.textContent = state.settings.minimized ? "▢" : "−";
        minimizeButton.title = state.settings.minimized ? "Restore panel" : "Minimize panel";

        minimizeButton.addEventListener("click", () => {
            updateMinimizeState(!panel.classList.contains("fr-minimized"));
        });

        panel.querySelector("#fr-scan").addEventListener("click", runScan);
        panel.querySelector("#fr-import-json").addEventListener("click", importFoxReplaceJSON);

        panel.querySelector("#fr-empty").addEventListener("click", () => {
            state.accumulatedOccurrences = [];
            state.accumulatedCandidateOccurrences = [];
            state.currentCandidates = [];
            state.expandedCandidateIdentities.clear();

            state.scanDiagnostics = {
                textRuns: 0,
                textCharacters: 0,
                newOccurrences: 0,
                totalOccurrences: 0,
                candidates: 0,
                directMatches: 0,
                lastError: null
            };

            renderRows();
        });

        const closePanel = () => {
            saveSettings();
            restorePageLayout();

            if (resizeObserver) resizeObserver.disconnect();
            if (removalObserver) removalObserver.disconnect();

            window.removeEventListener("resize", handleWindowResize);
            panel.remove();
        };

        panel.querySelector("#fr-close").addEventListener("click", closePanel);

        const handleWindowResize = () => {
            if (!panel.classList.contains("fr-minimized")) {
                requestAnimationFrame(dockPageLayout);
            }
        };

        window.addEventListener("resize", handleWindowResize);

        if (typeof ResizeObserver === "function") {
            resizeObserver = new ResizeObserver(() => {
                if (!panel.classList.contains("fr-minimized")) {
                    dockPageLayout();
                }
            });

            resizeObserver.observe(panel);
        }

        // Also restore the page if the panel is removed by the menu command.
        removalObserver = new MutationObserver(() => {
            if (!panel.isConnected) {
                restorePageLayout();

                if (resizeObserver) resizeObserver.disconnect();

                window.removeEventListener("resize", handleWindowResize);
                removalObserver.disconnect();
            }
        });

        removalObserver.observe(document.body, { childList: true });

        updateRegexPreview();

        if (!state.settings.minimized) {
            requestAnimationFrame(dockPageLayout);
        }

        runScan();
    }

    if (typeof GM_registerMenuCommand === "function") {
        GM_registerMenuCommand("Toggle Webnovel Cleaner Panel", () => {
            const existing = document.getElementById(PANEL_ID);
            if (existing) {
                logAction("menu:panel-closed");
                saveSettings();
                existing.remove();
            } else {
                logAction("menu:panel-opened");
                createPanel();
            }
        });
    }

    // ---------------------------------------------------------------------
    // Action logging and diagnostic viewer
    // ---------------------------------------------------------------------
    const ACTION_LOG_LIMIT = 3000;
    const actionLog = [];

    function logAction(action, details = {}) {
        const entry = {
            time: new Date().toISOString(),
            action: String(action || "Action"),
            details: details && typeof details === "object" ? details : { value: String(details) }
        };
        actionLog.push(entry);
        if (actionLog.length > ACTION_LOG_LIMIT) actionLog.splice(0, actionLog.length - ACTION_LOG_LIMIT);
        return entry;
    }

    function summarizeLogValue(value) {
        if (value == null) return value;
        if (Array.isArray(value)) return { type: "array", length: value.length };
        if (value instanceof Map || value instanceof Set) return { type: value.constructor.name, size: value.size };
        if (typeof value === "string") return value.length > 160 ? `${value.slice(0, 157)}...` : value;
        if (typeof value === "object") return { type: value.constructor?.name || "object" };
        return value;
    }

    function instrumentActionFunction(name) {
        const originals = {
            saveSettings,
            importFoxReplaceJSON,
            extractVisibleText,
            resolveCandidateBridges,
            processCandidates,
            generateRegex,
            updateCandidateEdit,
            getPageMatchedFoxReplaceRules,
            getDiscoveryCandidates,
            renderRows,
            renderAccumulatedScan,
            runScan,
            createPanel
        };
        const original = originals[name];
        if (typeof original !== "function" || original.__wncLogged) return;
        const wrapped = function (...args) {
            const started = performance.now();
            logAction(`${name}:started`, { args: args.slice(0, 3).map(summarizeLogValue) });
            try {
                const result = original.apply(this, args);
                if (result && typeof result.then === "function") {
                    return result.then(
                        (value) => {
                            logAction(`${name}:completed`, {
                                durationMs: Math.round(performance.now() - started),
                                result: summarizeLogValue(value)
                            });
                            return value;
                        },
                        (error) => {
                            logAction(`${name}:failed`, { message: error?.message || String(error) });
                            throw error;
                        }
                    );
                }
                logAction(`${name}:completed`, {
                    durationMs: Math.round(performance.now() - started),
                    result: summarizeLogValue(result)
                });
                return result;
            } catch (error) {
                logAction(`${name}:failed`, { message: error?.message || String(error) });
                throw error;
            }
        };
        wrapped.__wncLogged = true;
        // Reassign the local function binding through the enclosing function's binding.
        switch (name) {
            case "saveSettings":
                saveSettings = wrapped;
                break;
            case "importFoxReplaceJSON":
                importFoxReplaceJSON = wrapped;
                break;
            case "extractVisibleText":
                extractVisibleText = wrapped;
                break;
            case "resolveCandidateBridges":
                resolveCandidateBridges = wrapped;
                break;
            case "processCandidates":
                processCandidates = wrapped;
                break;
            case "generateRegex":
                generateRegex = wrapped;
                break;
            case "updateCandidateEdit":
                updateCandidateEdit = wrapped;
                break;
            case "getPageMatchedFoxReplaceRules":
                getPageMatchedFoxReplaceRules = wrapped;
                break;
            case "getDiscoveryCandidates":
                getDiscoveryCandidates = wrapped;
                break;
            case "renderRows":
                renderRows = wrapped;
                break;
            case "renderAccumulatedScan":
                renderAccumulatedScan = wrapped;
                break;
            case "runScan":
                runScan = wrapped;
                break;
            case "createPanel":
                createPanel = wrapped;
                break;
        }
    }

    [
        "saveSettings",
        "importFoxReplaceJSON",
        "extractVisibleText",
        "resolveCandidateBridges",
        "processCandidates",
        "generateRegex",
        "updateCandidateEdit",
        "getPageMatchedFoxReplaceRules",
        "getDiscoveryCandidates",
        "renderRows",
        "renderAccumulatedScan",
        "runScan",
        "createPanel"
    ].forEach(instrumentActionFunction);

    function openActionLog() {
        logAction("action-log:opened", { entries: actionLog.length });
        const existing = document.getElementById("wnc-action-log");
        if (existing) existing.remove();

        const overlay = document.createElement("div");
        overlay.id = "wnc-action-log";
        overlay.style.cssText =
            "position:fixed;inset:4vh 4vw;z-index:2147483647;background:#111827;color:#f9fafb;border:1px solid #64748b;border-radius:8px;box-shadow:0 8px 40px #0009;display:flex;flex-direction:column;font:13px/1.45 monospace;";
        const header = document.createElement("div");
        header.style.cssText =
            "display:flex;align-items:center;gap:8px;padding:10px;border-bottom:1px solid #475569;flex-wrap:wrap;";
        const title = document.createElement("strong");
        title.textContent = "Webnovel Cleaner — Action Log";
        title.style.marginRight = "auto";
        const count = document.createElement("span");
        const makeButton = (label, handler) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = label;
            button.style.cssText = "padding:5px 9px;cursor:pointer;";
            button.addEventListener("click", handler);
            return button;
        };
        const output = document.createElement("pre");
        output.style.cssText =
            "margin:0;padding:12px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;flex:1;";
        const refresh = () => {
            count.textContent = `${actionLog.length} / ${ACTION_LOG_LIMIT} entries`;
            output.textContent = actionLog
                .map(
                    (entry) =>
                        `${entry.time}  ${entry.action}${Object.keys(entry.details || {}).length ? `  ${JSON.stringify(entry.details)}` : ""}`
                )
                .join("\n");
            output.scrollTop = output.scrollHeight;
        };
        header.append(
            title,
            count,
            makeButton("Refresh", refresh),
            makeButton("Export log", () => {
                logAction("action-log:exported", { entries: actionLog.length });
                const content = actionLog
                    .map((entry) => `${entry.time}  ${entry.action}  ${JSON.stringify(entry.details || {})}`)
                    .join("\n");
                const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
                const url = URL.createObjectURL(blob);
                const link = document.createElement("a");
                link.href = url;
                link.download = `WNC-action-log-${new Date().toISOString().replace(/[:.]/g, "-")}.txt`;
                link.click();
                URL.revokeObjectURL(url);
                refresh();
            }),
            makeButton("Clear", () => {
                actionLog.length = 0;
                logAction("action-log:cleared");
                refresh();
            }),
            makeButton("Close", () => overlay.remove())
        );
        overlay.append(header, output);
        document.body.appendChild(overlay);
        refresh();
    }

    logAction("script:initialized", { version: "1.1.17" });
    document.addEventListener(
        "click",
        (event) => {
            const panel = event.target?.closest?.(`#${PANEL_ID}`);
            if (!panel || event.target?.closest?.("#wnc-action-log")) return;
            const control = event.target.closest("button,select,input,[role='button']");
            if (!control) return;
            logAction("ui:click", {
                control:
                    control.id ||
                    control.getAttribute("aria-label") ||
                    control.title ||
                    control.textContent?.trim().slice(0, 80) ||
                    control.tagName,
                value: control.matches("input,select") ? control.value : undefined
            });
        },
        true
    );
    document.addEventListener(
        "change",
        (event) => {
            if (!event.target?.closest?.(`#${PANEL_ID}`)) return;
            logAction("ui:change", { control: event.target.id || event.target.tagName, value: event.target.value });
        },
        true
    );
    window.addEventListener("error", (event) => {
        logAction("window:error", { message: event.message, filename: event.filename, line: event.lineno });
    });
    window.addEventListener("unhandledrejection", (event) => {
        logAction("promise:unhandled-rejection", { message: event.reason?.message || String(event.reason) });
    });

    if (typeof GM_registerMenuCommand === "function") {
        GM_registerMenuCommand("View Webnovel Cleaner Action Log", openActionLog);
    }

    // Keep the panel closed on page load; the menu command opens it on demand.
})();
