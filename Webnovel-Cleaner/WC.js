// ==UserScript==
// @name         Webnovel Cleaner
// @namespace    CPS
// @version      1.3.2
// @description  Proper-noun occurrence scanning, leading word filtering, and FoxReplace rule matching.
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
    const WORD_FILTER_STORE_KEY = "WNC_WORD_FILTER_V1";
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
    const CONNECTOR_TOKEN_PATTERN = /^(?:the|of|&)$/;
    // Capitalized high-frequency words are filtered only at the left edge.
    // Lowercase connectors inside names (e.g. "Lord of the Rings") are untouched.
    const WORD_FILTER = new Set([
        "After",
        "Ah",
        "All",
        "Am",
        "An",
        "And",
        "Are",
        "As",
        "At",
        "Because",
        "But",
        "Chapter",
        "Did",
        "Do",
        "During",
        "Even",
        "Following",
        "For",
        "He",
        "Her",
        "His",
        "How",
        "However",
        "I",
        "If",
        "In",
        "Is",
        "It",
        "Just",
        "Many",
        "Moreover",
        "My",
        "No",
        "Not",
        "Now",
        "Of",
        "Oh",
        "On",
        "Once",
        "Our",
        "She",
        "Since",
        "So",
        "Somehow",
        "Soon",
        "Still",
        "Thank",
        "That",
        "The",
        "Then",
        "There",
        "Therefore",
        "These",
        "They",
        "This",
        "Those",
        "To",
        "Tsk",
        "Under",
        "Unexpectedly",
        "Was",
        "We",
        "Well",
        "What",
        "When",
        "Who",
        "Why",
        "With",
        "Yeah",
        "Yes",
        "You"
    ]);

    // Load user-added filter words. Defaults remain in the script; additions persist separately.
    const savedWordFilter = readStoredValue(WORD_FILTER_STORE_KEY);
    if (Array.isArray(savedWordFilter)) {
        for (const word of savedWordFilter) {
            const value = String(word || "").trim();
            if (value) WORD_FILTER.add(value);
        }
    }

    function saveWordFilter() {
        const words = [...WORD_FILTER].sort((a, b) => a.localeCompare(b));
        const serialized = JSON.stringify(words);

        if (typeof GM_setValue === "function") {
            try {
                Promise.resolve(GM_setValue(WORD_FILTER_STORE_KEY, serialized)).catch(() => {});
                return;
            } catch {}
        }

        try {
            localStorage.setItem(WORD_FILTER_STORE_KEY, serialized);
        } catch {}
    }

    function addWordsToWordFilter() {
        const editor = document.getElementById("fr-candidate-editor");
        if (!editor) return;

        // If the editor was showing a selected candidate, restore its original
        // text so typing filter words does not accidentally change that candidate.
        const snapshot = state.wordFilterEditorSnapshot;
        if (snapshot && snapshot.identity === state.selectedCandidateIdentity) {
            updateCandidateEdit(snapshot.identity, snapshot.value);
        }

        const words = editor.value.trim().split(/\\s+/).filter(Boolean);
        if (!words.length) {
            alert("Enter one or more words in the box first.");
            return;
        }

        let added = 0;
        for (const word of words) {
            if (!WORD_FILTER.has(word)) {
                WORD_FILTER.add(word);
                added++;
            }
        }

        if (added) saveWordFilter();

        editor.value = "";
        state.selectedCandidateIdentity = null;
        state.wordFilterEditorSnapshot = null;
        updateRegexPreview();

        const status = document.getElementById("fr-scan-status");
        if (status)
            status.textContent = added
                ? `${added} word${added === 1 ? "" : "s"} added to Word Filter`
                : "Word Filter already contains those words";
    }

    function filterLeadingWords(tokens) {
        let first = 0;

        // Pass 1: Remove consecutive leading filter words.
        while (first < tokens.length && WORD_FILTER.has(tokens[first])) {
            first++;
        }

        // Pass 2: Remove connectors exposed by pass 1.
        while (first < tokens.length && isConnectorToken(tokens[first])) {
            first++;
        }

        return tokens.slice(first);
    }
    const ESCAPED_ABBREVIATIONS = [...ABBREVIATIONS]
        .sort((a, b) => b.length - a.length)
        .map((abbr) => abbr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("|");
    const CAPITALIZED_TOKEN_PATTERN = String.raw`(?:(?:${ESCAPED_ABBREVIATIONS})\.(?![A-Za-zÀ-ÖØ-öø-ÿĀ-ž])|(?:${ESCAPED_ABBREVIATIONS})(?![A-Za-zÀ-ÖØ-öø-ÿĀ-ž])|[A-Z](?:\.[A-Z]){1,}\.|[A-Z]\.|[A-Z]{2,}|[A-ZÀ-ÖØ-ÞĀ-Ž][A-Za-zà-öø-ÿā-ž0-9'’-]*)`;

    function isConnectorToken(token) {
        return CONNECTOR_TOKEN_PATTERN.test(String(token || "").trim());
    }

    function isCapitalizedNameToken(token) {
        return /^(?:[A-ZÀ-ÖØ-ÞĀ-Ž][A-Za-zà-öø-ÿā-ž0-9'’-]*|[A-Z]{2,}|[A-Z](?:\.[A-Z]){1,}\.|[A-Z]\.)$/.test(token);
    }

    // Centralized mutable state: algorithms and UI read/write the same explicit state object.
    const state = {
        settings: loadSettings(),
        currentCandidates: [],
        accumulatedOccurrences: [],
        isScanning: false,
        foxReplaceDatabase: loadFoxReplaceDatabase(),
        pageMatchedFoxReplaceRules: [],
        foxReplaceFilePicker: null,
        expandedCandidateIdentities: new Set(),
        selectedCandidateIdentity: null,
        removedPhrases: [],
        baseRemovedPhrases: [],
        extractionRemovedPhrases: []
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
        } catch (error) {}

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
                    Promise.resolve(GM_setValue(key, value)).catch((error) => {});
                } catch (error) {}
            }

            return;
        }

        try {
            for (const [key, value] of writes) {
                localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
            }
        } catch (error) {}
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
            } finally {
                cleanup();
            }
        });

        picker.addEventListener("cancel", cleanup, { once: true });

        try {
            picker.click();
        } catch (error) {
            cleanup();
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
    // Occurrence extraction. Every accepted occurrence becomes a candidate.
    // ---------------------------------------------------------------------
    function extractOccurrences(text, sourceNode = null) {
        const occurrences = [];
        const snapshot = String(text || "");
        const connectorPattern = String.raw`(?:of|the|&)`;
        const regex = new RegExp(
            `(${CAPITALIZED_TOKEN_PATTERN}(?:[ \t]+(?:${connectorPattern}[ \t]+)*${CAPITALIZED_TOKEN_PATTERN})*)`,
            "g"
        );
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
                    accepted: rejectionReason === null,
                    rejectionReason,
                    textSnapshot: snapshot
                };
                if (occurrence.accepted) occurrences.push(occurrence);
                retained = [];
            };

            for (let tokenIndex = 0; tokenIndex < tokenMatches.length; tokenIndex++) {
                const tokenMatch = tokenMatches[tokenIndex];
                const token = tokenMatch[0];
                if (isContraction(token)) {
                    flushRetained();
                    continue;
                }
                // the/of/& are connectors, never name tokens. Preserve their
                // spelling inside a phrase only when capitalized name tokens
                // exist on both sides; otherwise discard the connector.
                if (/^(?:the|of|&)$/.test(token)) {
                    // Treat consecutive connectors as one run. This preserves
                    // phrases such as "Lord of the Rings".
                    let connectorEnd = tokenIndex;
                    while (
                        connectorEnd + 1 < tokenMatches.length &&
                        /^(?:the|of|&)$/.test(tokenMatches[connectorEnd + 1][0])
                    ) {
                        connectorEnd++;
                    }

                    const nextToken = tokenMatches[connectorEnd + 1]?.[0] || "";
                    const keepConnectors = retained.length > 0 && isCapitalizedNameToken(nextToken);

                    if (keepConnectors) {
                        for (let index = tokenIndex; index <= connectorEnd; index++) {
                            retained.push({
                                token: tokenMatches[index][0],
                                offset: tokenMatches[index].index,
                                connector: true
                            });
                        }
                    } else {
                        const connectorWords = tokenMatches.slice(tokenIndex, connectorEnd + 1).map((item) => item[0]);
                        const connectorContext = [...retained.map((item) => item.token), ...connectorWords, nextToken]
                            .filter(Boolean)
                            .join(" ");
                        state.extractionRemovedPhrases.push({
                            phrase: connectorContext,
                            count: 1,
                            reason: "Connector is not between name tokens",
                            stage: "Connector",
                            reassignedTo:
                                [...retained.map((item) => item.token), nextToken].filter(Boolean).join(" ") || null
                        });
                        flushRetained();
                    }

                    tokenIndex = connectorEnd;
                    continue;
                }
                retained.push({
                    token,
                    offset: tokenMatch.index
                });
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
        const runOccurrences = extractOccurrences(run.text);
        return runOccurrences.map((occurrence) => ({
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
        return (
            String(phrase || "")
                .normalize("NFKC")
                .trim()
                .split(/\s+/)
                .filter(Boolean)
                // Check connector spelling before lowercasing so capitalized
                // words such as "The" and "Of" remain ordinary name tokens.
                .filter((token) => !/^(?:the|of|&)$/.test(token))
                .map((token) =>
                    token
                        .toLocaleLowerCase()
                        .replace(/[‐‑‒–—]/g, "-")
                        .replace(/\.+$/, "")
                        .replace(/-/g, "")
                )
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

    function recordRemovedPhrase(removedPhrases, phrase, count, reason, stage, reassignedTo = null) {
        if (!phrase) return;
        removedPhrases.push({
            phrase: String(phrase),
            count: Number(count || 0),
            reason: String(reason),
            stage: String(stage),
            reassignedTo: reassignedTo ? String(reassignedTo) : null
        });
    }

    function deduplicateOccurrences(occurrences, recordRemoval) {
        const unique = new Map();
        for (const occurrence of occurrences || []) {
            const tokens = String(occurrence?.phrase || "")
                .split(/\s+/)
                .filter(Boolean);
            if (!occurrence || !tokens.length || tokens.some((token) => isContraction(token))) continue;
            const key = occurrence.scanKey || getOccurrenceScanKey(occurrence);
            if (unique.has(key)) {
                recordRemoval(occurrence.phrase, 1, "Duplicate occurrence", "Occurrence deduplication");
                continue;
            }
            unique.set(key, occurrence);
        }
        return [...unique.values()];
    }

    function prepareCandidateOccurrences(occurrences, knownTokens, hyphenatedNameAliases) {
        return occurrences
            .map((occurrence) => {
                const original = String(occurrence.phrase || "").trim();
                const originalTokens = original.split(/\s+/).filter(Boolean);
                const rawTokens = filterLeadingWords(originalTokens);
                const normalizedTokens = normalizeHyphenatedNameForms(
                    rawTokens.map((token) => normalizeToken(token, knownTokens)),
                    hyphenatedNameAliases
                );
                return {
                    occurrence,
                    original,
                    rawTokens,
                    removedLeadingWords: rawTokens.length !== originalTokens.length,
                    phrase: normalizedTokens.join(" ")
                };
            })
            .filter((item) => /[A-ZÀ-ÖØ-ÞĀ-Ž]/.test(item.original));
    }

    function addCandidateOccurrence(phraseMap, phrase, normalizedTokens, occurrence) {
        const identity = normalizeNameIdentity(phrase);
        if (!identity) return;
        if (!phraseMap.has(identity)) {
            phraseMap.set(identity, {
                identity,
                identityKey: identity,
                phrase,
                // Connectors are display-only; they are not name tokens.
                normalizedTokens: normalizedTokens.filter((token) => !isConnectorToken(token)),
                sourceOccurrences: [],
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
        }
        candidate.firstPos = Math.min(
            candidate.firstPos ?? Infinity,
            occurrence?.position ?? occurrence?.startPos ?? Infinity
        );
    }

    function countCandidateTokenFrequency(phraseMap) {
        const frequencies = new Map();
        for (const candidate of phraseMap.values()) {
            for (const occurrence of candidate.sourceOccurrences) {
                for (const token of candidate.normalizedTokens) {
                    const key = normalizeNameIdentity(token);
                    if (key) frequencies.set(key, (frequencies.get(key) || 0) + 1);
                }
            }
        }
        return frequencies;
    }

    function addOccurrencesToCandidate(target, occurrences) {
        for (const occurrence of occurrences || []) {
            const key = occurrence?.scanKey || getOccurrenceScanKey(occurrence);
            const alreadyAdded = target.sourceOccurrences.some(
                (item) => (item?.scanKey || getOccurrenceScanKey(item)) === key
            );
            if (alreadyAdded) continue;
            target.sourceOccurrences.push(occurrence);
        }
    }

    function applyTokenFrequencyFilter(phraseMap, removedTokens, recordRemoval) {
        const filteredPhraseMap = new Map();

        // Establish valid destinations before attempting to reassign evidence.
        for (const candidate of phraseMap.values()) {
            const containsRemovedToken = candidate.normalizedTokens.some((token) =>
                removedTokens.has(normalizeNameIdentity(token))
            );
            if (containsRemovedToken) continue;

            const identity = normalizeNameIdentity(candidate.phrase);
            if (!filteredPhraseMap.has(identity)) {
                filteredPhraseMap.set(identity, {
                    ...candidate,
                    identity,
                    identityKey: identity,
                    sourceOccurrences: []
                });
            }
            const target = filteredPhraseMap.get(identity);
            addOccurrencesToCandidate(target, candidate.sourceOccurrences);
            target.firstPos = Math.min(target.firstPos ?? Infinity, candidate.firstPos ?? Infinity);
        }

        // Remove phrases containing rare tokens; reassign only to an exact
        // destination that independently survived the token filter.
        for (const candidate of phraseMap.values()) {
            const retainedTokens = candidate.normalizedTokens.filter(
                (token) => !removedTokens.has(normalizeNameIdentity(token))
            );
            if (retainedTokens.length === candidate.normalizedTokens.length) continue;

            const shortenedPhrase = retainedTokens.join(" ");
            const targetIdentity = retainedTokens.length ? normalizeNameIdentity(shortenedPhrase) : "";
            const target = targetIdentity ? filteredPhraseMap.get(targetIdentity) : null;
            if (!target) {
                recordRemoval(
                    candidate.phrase,
                    candidate.sourceOccurrences.length,
                    "Contains low-frequency token(s)",
                    "Token-frequency filter"
                );
                continue;
            }
            addOccurrencesToCandidate(target, candidate.sourceOccurrences);
            target.firstPos = Math.min(target.firstPos ?? Infinity, candidate.firstPos ?? Infinity);
            recordRemoval(
                candidate.phrase,
                candidate.sourceOccurrences.length,
                "Contains low-frequency token(s)",
                "Token-frequency filter",
                target.phrase
            );
        }
        return filteredPhraseMap;
    }

    function applyPhraseFrequencyFilter(phraseMap, recordRemoval) {
        const phraseCounts = [...phraseMap.values()].map((candidate) => ({
            candidate,
            count: candidate.sourceOccurrences.length
        }));
        const maximumPhraseFrequency = phraseCounts.reduce((maximum, item) => Math.max(maximum, item.count), 0);
        const threshold = maximumPhraseFrequency * 0.05;
        const retained = [];

        for (const item of phraseCounts) {
            if (item.count === 1 || item.count <= threshold) {
                recordRemoval(
                    item.candidate.phrase,
                    item.count,
                    "Phrase is below the rarity threshold",
                    "Phrase-rarity filter"
                );
            } else {
                retained.push(item.candidate);
            }
        }
        return retained;
    }

    function processCandidates(occurrences) {
        const removedPhrases = [];
        const recordRemoval = (...args) => recordRemovedPhrase(removedPhrases, ...args);
        const phraseMap = new Map();

        // Prepare the occurrence results once; chapter text is not rescanned.
        const occurrenceSource = deduplicateOccurrences(occurrences, recordRemoval);
        const knownTokens = buildKnownTokens(occurrenceSource);
        const hyphenatedNameAliases = buildHyphenatedNameAliases(occurrenceSource, knownTokens);
        const preparedOccurrences = prepareCandidateOccurrences(occurrenceSource, knownTokens, hyphenatedNameAliases);

        // Every extracted occurrence is a candidate after leading-word filtering.
        for (const item of preparedOccurrences) {
            if (item.removedLeadingWords) {
                recordRemoval(
                    item.original,
                    1,
                    "Leading high-frequency word(s) removed",
                    "Word filter",
                    item.phrase || null
                );
            }
            if (!item.phrase) continue;
            addCandidateOccurrence(phraseMap, item.phrase, item.phrase.split(/\s+/).filter(Boolean), item.occurrence);
        }

        // Count the completed candidate evidence before applying rarity rules.
        for (const candidate of phraseMap.values()) {
            candidate.phraseCount = candidate.sourceOccurrences.length;
            candidate.occurrences = candidate.phraseCount;
        }

        const tokenFrequencies = countCandidateTokenFrequency(phraseMap);
        const maximumTokenFrequency = [...tokenFrequencies.values()].reduce(
            (maximum, count) => Math.max(maximum, count),
            0
        );
        const removedTokens = new Set(
            [...tokenFrequencies.entries()]
                .filter(([, count]) => count === 1 || count <= maximumTokenFrequency * 0.05)
                .map(([token]) => token)
        );
        const tokenFilteredCandidates = applyTokenFrequencyFilter(phraseMap, removedTokens, recordRemoval);
        const phraseFilteredCandidates = applyPhraseFrequencyFilter(tokenFilteredCandidates, recordRemoval);

        const counted = phraseFilteredCandidates.map((candidate) => {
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

        state.baseRemovedPhrases = [...(state.extractionRemovedPhrases || []), ...removedPhrases];
        state.removedPhrases = [...state.baseRemovedPhrases];
        return counted.sort(
            (a, b) => Number(b.phraseCount || 0) - Number(a.phraseCount || 0) || (a.firstPos ?? 0) - (b.firstPos ?? 0)
        );
    }

    // ---------------------------------------------------------------------
    // 3. Regex generation (ASCII-compatible templates + K2 fix + longer-phrase matching)
    // ---------------------------------------------------------------------
    function generateRegex(phrase, template) {
        const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const boundaryStart = "(?<![a-z-])";
        const boundaryEnd = "(?![a-z-])";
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
                } catch (error) {}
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
            .map((token) => token.replace(/[‐‑‒–—]/g, "-").replace(/\.+$/, ""))
            .filter((token) => !/^(?:the|of|&)$/.test(token));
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
    function getAlignedTokenSearchPriority(members, getCount) {
        const eligibleTokens = (candidate) =>
            getDiscoveryTokenParts(candidate.phrase)
                .filter((token) => /^[A-ZÀ-ÖØ-ÞĀ-Ž]/.test(token) && !/(?:['’]s|s['’])$/i.test(token))
                .map((token) => ({ display: token, key: getDiscoveryCompactToken(token) }))
                .filter((token) => token.key);

        const tokenTotals = new Map();
        const candidateTokens = members.map((candidate) => {
            const tokens = eligibleTokens(candidate);
            const seen = new Set();
            for (const token of tokens) {
                if (seen.has(token.key)) continue;
                seen.add(token.key);
                tokenTotals.set(token.key, (tokenTotals.get(token.key) || 0) + getCount(candidate));
            }
            return { candidate, tokens };
        });

        if (!tokenTotals.size) {
            return { anchorKey: "", anchorTotal: 0, tokenOrder: [], memberRank: new Map() };
        }

        const anchor = [...tokenTotals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
        const anchorKey = anchor[0];
        const aligned = candidateTokens
            .map(({ candidate, tokens }) => {
                const anchorIndex = tokens.findIndex((token) => token.key === anchorKey);
                return { candidate, tail: anchorIndex < 0 ? [] : tokens.slice(anchorIndex + 1) };
            })
            .filter((item) => item.tail.length || item.candidate);

        let farthestSlot = 0;
        for (const item of aligned) farthestSlot = Math.max(farthestSlot, item.tail.length);

        const slotTotals = new Map();
        for (let slot = farthestSlot; slot >= 1; slot--) {
            const totals = new Map();
            for (const item of aligned) {
                const token = item.tail[slot - 1];
                if (!token) continue;
                totals.set(token.key, (totals.get(token.key) || 0) + getCount(item.candidate));
            }
            const ordered = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
            for (const [key, total] of ordered) {
                if (!slotTotals.has(key)) slotTotals.set(key, { key, total, slot });
            }
        }

        const slotOrder = [...slotTotals.values()];
        const farthestTokens = slotOrder.filter((item) => item.slot === farthestSlot);
        const nearerTokens = slotOrder.filter((item) => item.slot !== farthestSlot);
        // Process the farthest-slot continuations first, then return to the
        // anchor group before working through shorter aligned slots.
        const tokenOrder = [
            ...farthestTokens,
            { key: anchorKey, total: anchor[1], slot: 0, isAnchor: true },
            ...nearerTokens
        ];
        const tokenRank = new Map(tokenOrder.map((item, index) => [item.key, index]));
        const memberRank = new Map();
        for (const item of aligned) {
            const ranks = item.tail.map((token) => tokenRank.get(token.key)).filter(Number.isFinite);
            memberRank.set(item.candidate, ranks.length ? Math.min(...ranks) : tokenRank.get(anchorKey));
        }

        return { anchorKey, anchorTotal: anchor[1], tokenOrder, memberRank };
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
            for (const member of members) {
                if (member === representative) continue;
                state.removedPhrases.push({
                    phrase: member.phrase,
                    count: getCount(member),
                    reason: "Merged into normalized equivalent",
                    stage: "Normalization",
                    reassignedTo: representative.phrase
                });
            }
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
                phraseCount: count,
                occurrences: count,
                _discoveryMembers: members
            });
        }

        // Full token coverage is a multiset check: every token occurrence in
        // the shorter phrase must be accounted for by the stronger phrase.
        // Order and adjacency are not required, but duplicate tokens cannot be
        // covered by a single occurrence of that token.
        const hasFullTokenCoverage = (containerTokens, requiredTokens) => {
            const available = new Map();
            for (const token of containerTokens || []) {
                available.set(token, (available.get(token) || 0) + 1);
            }
            for (const token of requiredTokens || []) {
                const count = available.get(token) || 0;
                if (!count) return false;
                if (count === 1) available.delete(token);
                else available.set(token, count - 1);
            }
            return (requiredTokens || []).length > 0;
        };

        // Consume lower-count standalone/shorter candidates only when every one
        // of their name tokens is represented by a stronger phrase.
        const consumed = new Set();
        for (let shortIndex = 0; shortIndex < normalizedGroups.length; shortIndex++) {
            const shorter = normalizedGroups[shortIndex];
            const shortTokens = getDiscoveryTokenParts(shorter.phrase)
                .filter((token) => /^[A-ZÀ-ÖØ-ÞĀ-Ž]/.test(token))
                .map(getDiscoveryCompactToken)
                .filter(Boolean);
            if (!shortTokens.length) continue;
            for (let longIndex = 0; longIndex < normalizedGroups.length; longIndex++) {
                if (shortIndex === longIndex) continue;
                const longer = normalizedGroups[longIndex];
                if (getCount(longer) <= getCount(shorter)) continue;
                const longTokens = getDiscoveryTokenParts(longer.phrase)
                    .filter((token) => /^[A-ZÀ-ÖØ-ÞĀ-Ž]/.test(token))
                    .map(getDiscoveryCompactToken)
                    .filter(Boolean);
                if (hasFullTokenCoverage(longTokens, shortTokens)) {
                    consumed.add(shortIndex);
                    state.removedPhrases.push({
                        phrase: shorter.phrase,
                        count: getCount(shorter),
                        reason: "Merged into a higher-count phrase with 100% token coverage",
                        stage: "Phrase consumption",
                        reassignedTo: longer.phrase
                    });
                    break;
                }
            }
        }
        if (consumed.size) {
            const retainedGroups = normalizedGroups.filter((_, index) => !consumed.has(index));
            normalizedGroups.splice(0, normalizedGroups.length, ...retainedGroups);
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
            getDiscoveryTokenParts(candidate.phrase)
                .filter((token) => /^[A-ZÀ-ÖØ-ÞĀ-Ž]/.test(token) && !/(?:['’]s|s['’])$/i.test(token))
                .map(getDiscoveryCompactToken)
                .filter(Boolean)
        );

        for (let left = 0; left < normalizedGroups.length; left++) {
            const leftTokens = tokenLists[left];
            if (!leftTokens.length) continue;
            const leftRightToken = leftTokens[leftTokens.length - 1];

            for (let right = left + 1; right < normalizedGroups.length; right++) {
                const rightTokens = tokenLists[right];
                if (!rightTokens.length) continue;
                const rightRightToken = rightTokens[rightTokens.length - 1];

                // Group only when one phrase's right edge joins the other's
                // left edge. A shared surname/rightmost token alone is not enough.
                const leftJoinsRight = leftRightToken === rightTokens[0];
                const rightJoinsLeft = rightRightToken === leftTokens[0];

                // A stronger, more specific phrase containing all tokens of one
                // candidate claims that relationship and blocks a weaker cross-group.
                const isClaimedByStrongerPhrase = normalizedGroups.some((third, thirdIndex) => {
                    if (thirdIndex === left || thirdIndex === right) return false;
                    if (
                        getCount(third) <= Math.min(getCount(normalizedGroups[left]), getCount(normalizedGroups[right]))
                    )
                        return false;
                    const thirdTokens = getDiscoveryTokenParts(third.phrase)
                        .filter((token) => /^[A-ZÀ-ÖØ-ÞĀ-Ž]/.test(token))
                        .map(getDiscoveryCompactToken)
                        .filter(Boolean);
                    const containsLeft = hasFullTokenCoverage(thirdTokens, leftTokens);
                    const containsRight = hasFullTokenCoverage(thirdTokens, rightTokens);
                    return (
                        (containsLeft && getCount(third) > getCount(normalizedGroups[right])) ||
                        (containsRight && getCount(third) > getCount(normalizedGroups[left]))
                    );
                });

                if (!isClaimedByStrongerPhrase && (leftJoinsRight || rightJoinsLeft)) {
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
                const searchPriority = getAlignedTokenSearchPriority(members, getCount);
                const sortedMembers = [...members].sort(
                    (a, b) =>
                        (searchPriority.memberRank.get(a) ?? Number.MAX_SAFE_INTEGER) -
                            (searchPriority.memberRank.get(b) ?? Number.MAX_SAFE_INTEGER) ||
                        sortDiscoveryByFrequency(a, b)
                );
                return {
                    members: sortedMembers,
                    anchorTotal: searchPriority.anchorTotal,
                    tokenOrder: searchPriority.tokenOrder,
                    totalCount: getFamilyTotal(sortedMembers)
                };
            })
            .sort(
                (left, right) =>
                    right.anchorTotal - left.anchorTotal ||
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
        state.removedPhrases = [...(state.baseRemovedPhrases || [])];
        const candidates = getDiscoveryCandidates(renderableCandidates);

        const directCount = candidates.filter((candidate) =>
            (candidate._foxReplaceMatches || []).some((match) => match.relation === "direct")
        ).length;

        const status = document.getElementById("fr-scan-status");
        if (status) status.textContent = `${renderableCandidates.length} candidates · ${directCount} direct`;

        renderCandidateTableBody(
            primaryBody,
            candidates,
            "No direct FoxReplace matches found. Check the scan status and FoxReplace JSON import."
        );
        renderRemovedPhraseTable();
    }

    function renderRemovedPhraseTable() {
        const tbody = document.getElementById("fr-removed-rows");
        if (!tbody) return;
        tbody.replaceChildren();

        // One row per phrase. Show the stage and reason together in one
        // concise explanation column.
        const grouped = new Map();
        for (const entry of state.removedPhrases || []) {
            if (!entry || !String(entry.phrase || "").trim()) continue;
            const phrase = String(entry.phrase).trim();
            const key = normalizeNameIdentity(phrase);
            if (!grouped.has(key)) {
                grouped.set(key, {
                    phrase,
                    count: Number(entry.count || 0),
                    explanations: [],
                    destinations: []
                });
            }
            const item = grouped.get(key);
            item.count = Math.max(item.count, Number(entry.count || 0));
            const reason = String(entry.reason || "").trim();
            const stage = String(entry.stage || "").trim();
            const explanation = [stage, reason].filter(Boolean).join(": ");
            const destination = String(entry.reassignedTo || "").trim();
            if (explanation && !item.explanations.includes(explanation)) item.explanations.push(explanation);
            if (destination && !item.destinations.includes(destination)) item.destinations.push(destination);
        }

        if (!grouped.size) {
            const row = document.createElement("tr");
            const cell = document.createElement("td");
            cell.colSpan = 3;
            cell.textContent = "No phrases removed";
            cell.style.cssText = "text-align:center;color:#888;padding:10px;";
            row.appendChild(cell);
            tbody.appendChild(row);
            return;
        }

        for (const item of grouped.values()) {
            const row = document.createElement("tr");
            const values = [
                `${item.phrase} (${item.count})`,
                item.explanations.join("; ") || "—",
                item.destinations.join("; ") || "—"
            ];
            for (const value of values) {
                const cell = document.createElement("td");
                cell.textContent = String(value ?? "—");
                row.appendChild(cell);
            }
            tbody.appendChild(row);
        }
    }

    function renderAccumulatedScan() {
        state.currentCandidates = processCandidates(state.accumulatedOccurrences);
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

    function buildCurrentTextNodeSnapshots(extractedRuns) {
        const snapshots = new Map();
        for (const run of extractedRuns || []) {
            for (const segment of run.segments || []) {
                snapshots.set(segment.node, segment.textSnapshot);
            }
        }
        return snapshots;
    }

    function isOccurrenceFromCurrentText(occurrence, currentNodeSnapshots) {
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
    }

    function pruneStaleOccurrences(occurrences, currentNodeSnapshots) {
        return (occurrences || []).filter((occurrence) =>
            isOccurrenceFromCurrentText(occurrence, currentNodeSnapshots)
        );
    }

    function indexOccurrencesByScanKey(occurrences) {
        const indexed = new Map();
        for (const occurrence of occurrences || []) {
            const key = occurrence.scanKey || getOccurrenceScanKey(occurrence);
            occurrence.scanKey = key;
            if (!indexed.has(key)) indexed.set(key, occurrence);
        }
        return indexed;
    }

    // One chapter-text scan: collect all accepted occurrences.
    function scanOccurrencesFromRuns(runs, existingByKey, firstPosition) {
        const newOccurrences = [];
        let textCharacters = 0;
        let position = firstPosition;

        for (const run of runs || []) {
            const runText = String(run.text || "");
            textCharacters += runText.length;
            const runNodes = run.segments.map((segment) => segment.node);
            for (const occurrence of extractRunOccurrences(run)) {
                occurrence.sourceNodes = runNodes;
                const scanKey = getOccurrenceScanKey(occurrence);
                const existing = existingByKey.get(scanKey);
                if (existing) {
                    continue;
                }
                occurrence.scanKey = scanKey;
                existingByKey.set(scanKey, occurrence);
                occurrence.position = position++;
                newOccurrences.push(occurrence);
            }
        }
        return { newOccurrences, textCharacters };
    }

    function runScan() {
        if (state.isScanning) return;
        state.isScanning = true;
        const status = document.getElementById("fr-scan-status");
        if (status) status.textContent = "Scanning…";

        try {
            state.extractionRemovedPhrases = [];
            const extracted = extractVisibleText(document.body);
            const runs = extracted.segments || [];

            // Discard records whose source text disappeared, became excluded,
            // or changed since the previous scan.
            const currentNodeSnapshots = buildCurrentTextNodeSnapshots(runs);
            state.accumulatedOccurrences = pruneStaleOccurrences(state.accumulatedOccurrences, currentNodeSnapshots);
            const existingByKey = indexOccurrencesByScanKey(state.accumulatedOccurrences);
            state.accumulatedOccurrences = [...existingByKey.values()];

            const firstPosition = state.accumulatedOccurrences.reduce(
                (maximum, occurrence) => Math.max(maximum, (occurrence.position ?? -1) + 1),
                0
            );

            const { newOccurrences, textCharacters } = scanOccurrencesFromRuns(runs, existingByKey, firstPosition);

            state.accumulatedOccurrences.push(...newOccurrences);
            renderAccumulatedScan();
            if (status && !textCharacters) status.textContent = "No visible chapter text found";
        } catch (error) {
            if (status) {
                status.textContent = "Scan failed";
                status.title = error?.message || "The scan failed.";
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
            flex: 0 0 auto;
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
            flex: 0 0 auto;
            min-width: 0;
            min-height: 0;
            width: 100%;
            overflow: visible;
            background: #1c1e22;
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

        #${PANEL_ID} .fr-results-panel {
            display: flex;
            flex-direction: column;
            min-height: 0;
            overflow: auto;
            scrollbar-gutter: stable;
        }

        #${PANEL_ID} #fr-removed-wrap {
            flex: 0 0 auto;
            max-height: none;
            overflow: visible;
            border-top: 2px solid #45484e;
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
            <button id="fr-add-word-filter" type="button" title="Add the words in the box to Word Filter">Add to Word Filter</button>\n            <button id="fr-import-json" type="button" title="Import FoxReplace JSON (replaces previous FoxReplace rules)">JSON</button>
            <select id="fr-template" title="Template">
                ${TEMPLATES.map(
                    (t) =>
                        `<option value="${t}" ${t === state.settings.template ? "selected" : ""}>${{ Other: "Ot", Korean: "Kr", K2: "K2", Japanese: "Jp", "Japanese 2": "J2" }[t] || t.slice(0, 2)}</option>`
                ).join("")}
            </select>
            <button id="fr-scan" title="Scan the page">🔍</button>
            <span id="fr-scan-status" title="Scan status">0 candidates</span>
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
                <div class="fr-tablewrap" id="fr-removed-wrap">
                    <div class="fr-table-heading">Removed Phrases</div>
                    <table id="fr-removed-table">
                        <thead><tr><th>Phrase (Count)</th><th>Why Removed</th><th>Reassigned To</th></tr></thead>
                        <tbody id="fr-removed-rows"></tbody>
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

        editor.addEventListener("focus", () => {
            state.wordFilterEditorSnapshot = {
                identity: state.selectedCandidateIdentity,
                value: editor.value
            };
        });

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
        panel.querySelector("#fr-add-word-filter").addEventListener("click", addWordsToWordFilter);
        panel.querySelector("#fr-import-json").addEventListener("click", importFoxReplaceJSON);

        panel.querySelector("#fr-empty").addEventListener("click", () => {
            state.accumulatedOccurrences = [];
            state.currentCandidates = [];
            state.expandedCandidateIdentities.clear();

            state.removedPhrases = [];
            state.baseRemovedPhrases = [];
            state.extractionRemovedPhrases = [];
            renderRows();
            renderRemovedPhraseTable();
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
                saveSettings();
                existing.remove();
            } else {
                createPanel();
            }
        });
    }

    // Keep the panel closed on page load; the menu command opens it on demand.
})();
