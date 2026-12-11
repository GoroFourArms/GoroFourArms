// ==UserScript==
// @name         Webnovel Cleaner
// @namespace    CPS
// @version      1.1.6
// @description  Proper-noun discovery, candidate counting, and FoxReplace rule matching.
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
    const MODERN_FOXREPLACE_STORE_KEY = "WNC_foxreplace_db_v1";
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
        hiddenPhrases: [],
        activeTab: "C",
        accumulatedOccurrences: [],
        isScanning: false,
        foxReplaceDatabase: loadFoxReplaceDatabase(),
        pageMatchedFoxReplaceRules: [],
        foxReplaceFilePicker: null,
        expandedCandidateIdentities: new Set(),
        selectedCandidateIdentity: null,
        renderVersion: 0,
        scanDiagnostics: {
            textRuns: 0,
            textCharacters: 0,
            newOccurrences: 0,
            totalOccurrences: 0,
            candidates: 0,
            directMatches: 0,
            secondaryMatches: 0,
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
            discoverySortActive: modern.discoverySortActive !== false,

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
            discoverySortActive: settings.discoverySortActive !== false,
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
    // FoxReplace database merging
    // ---------------------------------------------------------------------

    function getFoxReplaceGroupSignature(group) {
        const id = String(group.id ?? group.uuid ?? "").toLowerCase();
        const name = String(group.name || "").toLowerCase();

        const urls = (group.urls || [])
            .map((url) => String(url).toLowerCase())
            .sort()
            .join(";");

        return `${id}|${name}|${urls}`;
    }

    function cloneFoxReplaceGroup(group) {
        return {
            ...group,
            substitutions: [...(group.substitutions || [])]
        };
    }

    function mergeFoxReplaceGroup(existing, incoming) {
        for (const [key, value] of Object.entries(incoming)) {
            if (existing[key] === undefined) {
                existing[key] = value;
            }
        }

        const ruleSignatures = new Set(existing.substitutions.map((rule) => JSON.stringify(rule)));

        for (const rule of incoming.substitutions || []) {
            const signature = JSON.stringify(rule);

            if (ruleSignatures.has(signature)) continue;

            existing.substitutions.push(rule);
            ruleSignatures.add(signature);
        }
    }

    function mergeFoxReplaceDatabases(first, second) {
        const mergedGroups = (first?.groups || []).map(cloneFoxReplaceGroup);

        const groupsBySignature = new Map(mergedGroups.map((group) => [getFoxReplaceGroupSignature(group), group]));

        for (const group of second?.groups || []) {
            const signature = getFoxReplaceGroupSignature(group);
            const existing = groupsBySignature.get(signature);

            if (!existing) {
                const clone = cloneFoxReplaceGroup(group);

                mergedGroups.push(clone);
                groupsBySignature.set(signature, clone);

                continue;
            }

            mergeFoxReplaceGroup(existing, group);
        }

        return {
            version: 1,
            importedAt: first?.importedAt || second?.importedAt || null,
            importMode: null,
            groups: mergedGroups
        };
    }

    // ---------------------------------------------------------------------
    // FoxReplace database loading and migration
    // ---------------------------------------------------------------------

    function loadFoxReplaceDatabase() {
        const legacyRaw = readStoredValue(FOXREPLACE_STORE_KEY);
        const modernRaw = readStoredValue(MODERN_FOXREPLACE_STORE_KEY);

        let legacy = null;
        let modern = null;

        try {
            if (legacyRaw) {
                legacy = validateFoxReplaceJSON(legacyRaw);
            }
        } catch (error) {
            console.warn("[WNC] Legacy FoxReplace data could not be normalized:", error);
        }

        try {
            if (modernRaw) {
                modern = validateFoxReplaceJSON(modernRaw);
            }
        } catch (error) {
            console.warn("[WNC] Newer FoxReplace data could not be normalized:", error);
        }

        if (!legacy && !modern) {
            return createEmptyFoxReplaceDatabase();
        }

        if (!legacy) return modern;
        if (!modern) return legacy;

        const legacyTime = Date.parse(legacy.importedAt || "") || 0;
        const modernTime = Date.parse(modern.importedAt || "") || 0;

        // Explicit replacement markers prevent old data from being resurrected.
        if (legacy.importMode === "replace" || modern.importMode === "replace") {
            if (legacyTime !== modernTime) {
                return legacyTime > modernTime ? legacy : modern;
            }

            return legacy.importMode === "replace" ? legacy : modern;
        }

        // Migration: the newer timestamp wins when both copies are timestamped.
        if (legacyTime && modernTime && legacyTime !== modernTime) {
            return legacyTime > modernTime ? legacy : modern;
        }

        if (!legacy.groups.length) return modern;
        if (!modern.groups.length) return legacy;

        return mergeFoxReplaceDatabases(legacy, modern);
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
            const write = (key, value) => {
                try {
                    return Promise.resolve(GM_setValue(key, value));
                } catch (error) {
                    return Promise.reject(error);
                }
            };

            const results = await Promise.allSettled([
                write(MODERN_FOXREPLACE_STORE_KEY, serialized),
                write(FOXREPLACE_STORE_KEY, normalized)
            ]);

            const successes = results.filter((result) => result.status === "fulfilled").length;

            if (!successes) {
                throw new Error("Could not save the imported FoxReplace database to userscript storage.");
            }

            if (successes !== results.length) {
                console.warn(
                    "[WNC] FoxReplace import saved to only one storage key; the newer timestamp will prevent the older copy from replacing it."
                );
            }
        } else {
            const results = [];

            for (const key of [MODERN_FOXREPLACE_STORE_KEY, FOXREPLACE_STORE_KEY]) {
                try {
                    localStorage.setItem(key, serialized);
                    results.push(true);
                } catch (error) {
                    results.push(false);
                    console.warn(`[WNC] Could not save ${key}:`, error);
                }
            }

            if (!results.some(Boolean)) {
                throw new Error("Could not save the imported FoxReplace database.");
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

                state.pageMatchedFoxReplaceRules = getPageMatchedFoxReplaceRules();

                renderRows();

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
    // 1. Scanning and candidate generation (Candidate Scan + Sentence-Start Scan)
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
    function applyEarlyRarityFilter(candidates) {
        if (!Array.isArray(candidates) || !candidates.length) return [];
        const maxCount = candidates.reduce(
            (maximum, candidate) => Math.max(maximum, Number(candidate.phraseCount || 0)),
            0
        );
        const minimumCount = Math.max(2, maxCount * 0.05);
        return candidates.filter((candidate) => Number(candidate.phraseCount || 0) >= minimumCount);
    }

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

        const occurrences = new Set([...(target.sourceOccurrences || []), ...(source.sourceOccurrences || [])]);

        target.sourceOccurrences = [...occurrences];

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

    function absorbContainedCandidates(candidates) {
        const ordered = [...(candidates || [])].sort(
            (a, b) =>
                Number(b.phraseCount || 0) - Number(a.phraseCount || 0) ||
                getCandidateTokens(b.phrase).length - getCandidateTokens(a.phrase).length ||
                (a.firstPos ?? 0) - (b.firstPos ?? 0)
        );

        const tokenCache = new Map(ordered.map((candidate) => [candidate, getCandidateTokens(candidate.phrase)]));

        const possibleParents = new Map();

        // Find every candidate that could safely contain each shorter candidate.
        for (const child of ordered) {
            const childTokens = tokenCache.get(child);
            const parents = [];

            for (const parent of ordered) {
                if (parent === child) continue;

                const parentTokens = tokenCache.get(parent);

                if (parentTokens.length <= childTokens.length) continue;

                if (Number(parent.phraseCount || 0) < Number(child.phraseCount || 0)) {
                    continue;
                }

                if (containsTokenSequence(parentTokens, childTokens)) {
                    parents.push(parent);
                }
            }

            possibleParents.set(child, parents);
        }

        const absorbed = new Set();

        // Absorb only when there is exactly one eligible parent.
        for (const child of ordered) {
            const parents = possibleParents.get(child) || [];

            if (parents.length !== 1) continue;

            const parent = parents[0];

            if (absorbed.has(parent)) continue;

            mergeCandidateRecords(parent, child);
            absorbed.add(child);
        }

        return ordered.filter((candidate) => !absorbed.has(candidate));
    }
    function resolveCandidateBridges(candidates, hiddenPhrases) {
        if (!Array.isArray(candidates) || candidates.length < 2) {
            return candidates || [];
        }

        const candidateTokens = candidates.map((candidate) => getCandidateTokens(candidate.phrase));

        const bridges = [
            ...(hiddenPhrases || []).map((item) => item.phrase),
            ...candidates.map((candidate) => candidate.phrase)
        ];

        const bridgeEvidence = [];

        // Find bridges that contain multiple complete candidates.
        for (const phrase of bridges) {
            const displayTokens = String(phrase || "")
                .trim()
                .split(/\s+/)
                .filter(Boolean);

            const bridgeTokens = getCandidateTokens(phrase);

            if (bridgeTokens.length < 3) continue;

            const matches = [];

            for (let index = 0; index < candidates.length; index++) {
                const tokens = candidateTokens[index];

                if (tokens.length < 2 || tokens.length > bridgeTokens.length) {
                    continue;
                }

                const spans = [];

                for (let start = 0; start <= bridgeTokens.length - tokens.length; start++) {
                    let valid = true;

                    for (let offset = 0; offset < tokens.length; offset++) {
                        if (bridgeTokens[start + offset] !== tokens[offset]) {
                            valid = false;
                            break;
                        }
                    }

                    if (valid) spans.push([start, start + tokens.length]);
                }

                if (spans.length) {
                    matches.push({ index, spans });
                }
            }

            for (let left = 0; left < matches.length; left++) {
                for (let right = left + 1; right < matches.length; right++) {
                    const a = matches[left];
                    const b = matches[right];

                    let bestOverlap = null;

                    for (const spanA of a.spans) {
                        for (const spanB of b.spans) {
                            const start = Math.max(spanA[0], spanB[0]);
                            const end = Math.min(spanA[1], spanB[1]);

                            if (start >= end) continue;

                            const length = end - start;

                            if (!bestOverlap || length > bestOverlap.length) {
                                bestOverlap = {
                                    start: Math.min(spanA[0], spanB[0]),
                                    end: Math.max(spanA[1], spanB[1]),
                                    length
                                };
                            }
                        }
                    }

                    if (!bestOverlap) continue;

                    bridgeEvidence.push({
                        left: a.index,
                        right: b.index,
                        phrase: displayTokens.slice(bestOverlap.start, bestOverlap.end).join(" "),
                        start: bestOverlap.start,
                        end: bestOverlap.end,
                        spanLength: bestOverlap.end - bestOverlap.start,
                        bridgeLength: displayTokens.length,
                        bridgeTokens
                    });
                }
            }
        }

        // A group is valid only when one actual bridge independently
        // contains every complete candidate in that group.
        const validGroups = [];
        const assigned = new Set();

        const orderedEvidence = [...bridgeEvidence].sort(
            (a, b) => b.bridgeLength - a.bridgeLength || b.spanLength - a.spanLength || a.phrase.localeCompare(b.phrase)
        );

        for (const evidence of orderedEvidence) {
            const members = [];

            for (let index = 0; index < candidates.length; index++) {
                if (containsTokenSequence(evidence.bridgeTokens, candidateTokens[index])) {
                    members.push(index);
                }
            }

            if (members.length < 2) continue;

            // Do not merge candidates already assigned to another group.
            if (members.some((index) => assigned.has(index))) continue;

            members.forEach((index) => assigned.add(index));

            validGroups.push({
                indices: members,
                phrase: evidence.bridgeTokens.length ? evidence.phrase : candidates[members[0]].phrase,
                bridgeTokens: evidence.bridgeTokens
            });
        }

        const output = [];

        for (let index = 0; index < candidates.length; index++) {
            if (assigned.has(index)) continue;
            output.push(candidates[index]);
        }

        for (const group of validGroups) {
            const members = group.indices.map((index) => candidates[index]);

            const merged = {
                ...members[0],
                sourceOccurrences: [...(members[0].sourceOccurrences || [])]
            };

            for (let index = 1; index < members.length; index++) {
                mergeCandidateRecords(merged, members[index]);
            }

            // Use the complete actual bridge phrase, not its pairwise overlap.
            const coveringBridges = bridges
                .map((phrase) => ({
                    phrase: String(phrase || "").trim(),
                    tokens: getCandidateTokens(phrase)
                }))
                .filter(
                    (bridge) =>
                        bridge.tokens.length > 0 &&
                        group.indices.every((memberIndex) =>
                            containsTokenSequence(bridge.tokens, candidateTokens[memberIndex])
                        )
                )
                .sort((a, b) => b.tokens.length - a.tokens.length || a.phrase.localeCompare(b.phrase));

            if (coveringBridges.length) {
                merged.phrase = coveringBridges[0].phrase;
            } else {
                const longest = [...members].sort(
                    (a, b) =>
                        getCandidateTokens(b.phrase).length - getCandidateTokens(a.phrase).length ||
                        Number(b.phraseCount || 0) - Number(a.phraseCount || 0) ||
                        a.phrase.localeCompare(b.phrase)
                )[0];

                merged.phrase = longest.phrase;
            }

            merged.normalizedTokens = merged.phrase.split(/\s+/).filter(Boolean);
            merged.identity = normalizeNameIdentity(merged.phrase);
            merged.identityKey = merged.identity;

            output.push(merged);
        }

        return output;
    }

    function processCandidates(occurrences) {
        const phraseMap = new Map();
        const hiddenMap = new Map();

        const source = (occurrences || []).filter((occurrence) => {
            const tokens = String(occurrence?.phrase || "")
                .split(/\s+/)
                .filter(Boolean);

            return tokens.length > 0 && tokens.every((token) => !isContraction(token));
        });

        // Build shared normalization data once.
        const knownTokens = buildKnownTokens(source);
        const knownDiscoveryTokens = new Set([...knownTokens].map(getDiscoveryCompactToken).filter(Boolean));

        // Only non-sentence-start evidence establishes aliases.
        const hyphenatedNameAliases = buildHyphenatedNameAliases(source, knownTokens);

        const prepared = [];

        const addHidden = (phrase) => {
            const existing = hiddenMap.get(phrase) || {
                phrase,
                count: 0,
                sentenceStartCount: 0
            };

            existing.count++;
            existing.sentenceStartCount++;

            hiddenMap.set(phrase, existing);
        };

        // Normalize every occurrence once, before candidate counting.
        for (const occurrence of source) {
            const original = String(occurrence.phrase || "").trim();

            if (!original || !/[A-ZÀ-ÖØ-ÞĀ-Ž]/.test(original)) {
                continue;
            }

            const tokens = original
                .split(/\s+/)
                .filter(Boolean)
                .map((token) => normalizeToken(token, knownTokens));

            if (!tokens.length) continue;

            const normalizedTokens = normalizeHyphenatedNameForms(tokens, hyphenatedNameAliases);

            const phrase = normalizedTokens.join(" ");

            prepared.push({
                occurrence,
                original,
                phrase,
                atStart: !!occurrence.atSentenceStart
            });
        }

        // Stage 1: only non-sentence-start occurrences establish candidates.
        for (const item of prepared) {
            if (item.atStart) continue;

            const identity = normalizeNameIdentity(item.phrase);

            if (!phraseMap.has(identity)) {
                phraseMap.set(identity, {
                    identity,
                    identityKey: identity,
                    phrase: item.phrase,
                    normalizedTokens: item.phrase.split(/\s+/).filter(Boolean),
                    sourceOccurrences: [],
                    nonSentenceStartCount: 0,
                    sentenceStartCount: 0,
                    firstPos: item.occurrence.position ?? item.occurrence.startPos ?? 0
                });
            }

            const candidate = phraseMap.get(identity);

            candidate.sourceOccurrences.push(item.occurrence);
            candidate.nonSentenceStartCount++;

            candidate.firstPos = Math.min(
                candidate.firstPos,
                item.occurrence.position ?? item.occurrence.startPos ?? 0
            );
        }

        const established = [...phraseMap.values()];

        // Index established candidates using token-boundary-preserving keys.
        const candidateMatchMap = new Map();

        for (const candidate of established) {
            const key = getTokenBoundaryKey(candidate.phrase);

            if (!candidateMatchMap.has(key)) {
                candidateMatchMap.set(key, []);
            }

            candidateMatchMap.get(key).push(candidate);
        }

        // Stage 2: sentence-start phrases add counts to an
        // unambiguous longest existing suffix match.
        for (const item of prepared) {
            if (!item.atStart) continue;

            addHidden(item.phrase);

            const tokens = item.phrase.split(/\s+/).filter(Boolean);

            let best = null;
            let bestLength = 0;

            for (let start = 0; start < tokens.length; start++) {
                const suffix = tokens.slice(start).join(" ");
                const key = getTokenBoundaryKey(suffix);
                const matching = candidateMatchMap.get(key) || [];

                if (matching.length !== 1) continue;

                const candidate = matching[0];
                const length = tokens.length - start;

                if (length > bestLength) {
                    best = candidate;
                    bestLength = length;
                }
            }

            if (best) {
                best.sourceOccurrences.push(item.occurrence);
                best.sentenceStartCount++;

                best.firstPos = Math.min(
                    best.firstPos ?? Infinity,
                    item.occurrence.position ?? item.occurrence.startPos ?? Infinity
                );
            }
        }

        // Stage 3: finalize counts, absorb contained phrases,
        // then apply rarity filtering.
        const counted = established.map((candidate) => {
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

        const absorbed = absorbContainedCandidates(counted);
        const rareFiltered = applyEarlyRarityFilter(absorbed);

        // Stage 4: remove hidden phrases that exactly match
        // a surviving candidate after discovery normalization.
        const normalizedCandidates = getDiscoveryCandidates(rareFiltered, true);

        const candidateKeys = new Set(
            normalizedCandidates.map((candidate) => candidate.discoveryTokens.join("\u001f"))
        );

        const hiddenPhrases = [...hiddenMap.values()]
            .filter((hidden) => {
                const normalized = normalizeDiscoveryTokens({ phrase: hidden.phrase }, knownDiscoveryTokens);

                return !candidateKeys.has(normalized.join("\u001f"));
            })
            .sort((a, b) => b.count - a.count || a.phrase.localeCompare(b.phrase));

        state.hiddenPhrases = hiddenPhrases;

        // Stage 5: remaining hidden sentence-start phrases bridge
        // surviving established candidates.
        const bridged = resolveCandidateBridges(rareFiltered, state.hiddenPhrases);

        return bridged.sort(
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
    // - Input matching (direct and chain): allows matching within longer phrases without full-string anchors.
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

        return new RegExp(`(?<![A-Za-z0-9_])(?:${escaped})(?![A-Za-z0-9_])`, flags);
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
        const matches = String(text || "").match(/[A-Za-z0-9_-]+/g);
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

    function matchFoxReplaceOutputExact(targetText, rule) {
        const phrase = String(targetText ?? "");
        const outputText = String(rule?.output ?? "");

        if (!phrase || !outputText || outputText.includes("$")) return 0;

        const matches =
            rule.caseSensitive === true ? phrase === outputText : phrase.toLowerCase() === outputText.toLowerCase();

        return matches ? Math.max(1, countMatchedWordTokens(phrase)) : 0;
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

        const getCaseInsensitiveOutputKey = (value) => String(value ?? "").toLowerCase();

        const outputsMatch = (firstEntry, secondEntry) => {
            const first = String(firstEntry.rule.output ?? "");
            const second = String(secondEntry.rule.output ?? "");

            if (!first || !second || first.includes("$") || second.includes("$")) {
                return false;
            }

            if (firstEntry.rule.caseSensitive === true && secondEntry.rule.caseSensitive === true) {
                return first === second;
            }

            return getCaseInsensitiveOutputKey(first) === getCaseInsensitiveOutputKey(second);
        };

        for (const direct of directMatches) {
            const rootId = direct.entry.ruleId;

            addResult(direct.entry, "direct", 0, rootId, direct.tokenMatchCount);

            const queue = [];
            const visitedValues = new Set();

            const addDuplicateOutputs = (sourceEntry, depth) => {
                for (const duplicateEntry of rules) {
                    if (duplicateEntry.ruleId === sourceEntry.ruleId) continue;
                    if (!outputsMatch(sourceEntry, duplicateEntry)) continue;

                    addResult(duplicateEntry, "duplicate output", depth, rootId);
                }
            };

            const initialOutput = String(direct.entry.rule.output ?? "");

            addDuplicateOutputs(direct.entry, 0);

            if (initialOutput && !initialOutput.includes("$")) {
                queue.push(initialOutput);
            }

            let queueIndex = 0;

            while (queueIndex < queue.length) {
                const replacement = queue[queueIndex++];
                if (!replacement || visitedValues.has(replacement)) {
                    continue;
                }

                visitedValues.add(replacement);

                for (const nextEntry of rules) {
                    const tokenCount = matchFoxReplaceInput(replacement, nextEntry.rule);

                    if (!tokenCount) continue;

                    addResult(nextEntry, "chain", visitedValues.size, rootId, tokenCount);

                    const nextOutput = String(nextEntry.rule.output ?? "");

                    if (!nextOutput || nextOutput.includes("$")) continue;

                    addDuplicateOutputs(nextEntry, visitedValues.size);

                    if (!visitedValues.has(nextOutput)) {
                        queue.push(nextOutput);
                    }
                }
            }
        }

        for (const outputMatch of outputMatches) {
            addResult(outputMatch.entry, "output", 0, outputMatch.entry.ruleId, outputMatch.tokenMatchCount);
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

            // Preserve segmentation from already-hyphenated evidence.
            for (const part of parts) {
                if (!part.includes("-")) continue;

                const compact = getDiscoveryCompactToken(part);
                const segments = part.split("-").filter(Boolean);

                if (!compact || segments.length < 2) continue;

                compoundCompactTokens.add(compact);

                if (!compoundSegments.has(compact)) {
                    compoundSegments.set(compact, segments);
                }
            }

            // Also recognize spaced variants supported by a known compact token.
            for (let index = 0; index < parts.length - 1; index++) {
                const joined = getDiscoveryCompactToken(parts[index]) + getDiscoveryCompactToken(parts[index + 1]);

                if (!knownCompactTokens.has(joined)) continue;

                compoundCompactTokens.add(joined);

                if (!compoundSegments.has(joined)) {
                    compoundSegments.set(joined, [parts[index], parts[index + 1]]);
                }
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

        if (state.settings.discoverySortActive === false && !forceNormalize) {
            return candidates.sort(sortByFrequency).map((candidate, index) => ({
                ...candidate,
                familyId: `flat-${index}`,
                familyTotalCount: getCount(candidate),
                familyMaxCount: getCount(candidate)
            }));
        }

        // Preserve complete phrase-token boundaries.
        const groups = new Map();

        for (const candidate of candidates) {
            const key = candidate.discoveryTokens.join("\u001f");

            if (!groups.has(key)) groups.set(key, []);

            groups.get(key).push(candidate);
        }

        const output = [];

        for (const members of groups.values()) {
            const representative = [...members].sort(sortByFrequency)[0];
            const normalizedTokens = representative.discoveryTokens;

            const displayPhrase = canonicalizeDiscoveryPhrase(
                representative.phrase,
                members,
                normalizedTokens,
                compoundCompactTokens,
                compoundSegments
            );

            const sourceOccurrences = [...new Set(members.flatMap((member) => member.sourceOccurrences || []))];

            const summedCount = members.reduce((sum, member) => sum + getCount(member), 0);
            const count = sourceOccurrences.length || summedCount;

            const identity = normalizeNameIdentity(displayPhrase);

            output.push({
                ...representative,
                phrase: displayPhrase,
                identity,
                identityKey: identity,
                normalizedTokens: displayPhrase.split(/\s+/).filter(Boolean),
                discoveryTokens: normalizedTokens,
                sourceOccurrences,
                nonSentenceStartCount: members.reduce(
                    (sum, member) => sum + Number(member.nonSentenceStartCount || 0),
                    0
                ),
                sentenceStartCount: members.reduce((sum, member) => sum + Number(member.sentenceStartCount || 0), 0),
                phraseCount: count,
                occurrences: count,
                familyId: `family-${output.length}`,
                familyTotalCount: count,
                familyMaxCount: Math.max(...members.map(getCount)),
                ...(forceNormalize ? { _normalizationMembers: members } : {})
            });
        }

        return output.sort(sortByFrequency).map((candidate, index) => ({
            ...candidate,
            familyId: `family-${index}`
        }));
    }
    // ---------------------------------------------------------------------
    // UI rendering and scan orchestration
    // ---------------------------------------------------------------------

    function renderCandidateTableBody(tbody, candidates, relationMode, includeRelationColumn, emptyMessage) {
        if (!tbody) return;

        tbody.replaceChildren();

        const colSpan = includeRelationColumn ? 10 : 9;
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
            const allMatches = candidate._foxReplaceMatches || getCandidateFoxReplaceMatches(candidate);
            const matches = allMatches.filter((match) =>
                relationMode === "direct" ? match.relation === "direct" : match.relation !== "direct"
            );

            if (relationMode !== "direct" && !matches.length) continue;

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
            const expansionKey = `${candidate.identityKey}:${relationMode}`;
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

                const relationText =
                    match.relation === "direct"
                        ? "Direct candidate input match"
                        : match.relation === "output"
                          ? "Candidate exactly matches rule output"
                          : match.relation === "chain"
                            ? `Replacement chain (step ${match.depth})`
                            : "Duplicate output match";

                const siteWarning = match.siteMatches ? "" : " Site restriction does not match this page.";

                inputCell.textContent = rule.input;
                inputCell.title = `${relationText}.${siteWarning}`;
                if (!match.siteMatches) inputCell.style.color = "#f44336";

                row.appendChild(inputCell);

                addCell(row, rule.output, rule.output, "fr-rule-text");
                addCell(row, type);
                addCell(row, rule.caseSensitive ? "Y" : "N");

                if (includeRelationColumn) {
                    const relationLabel =
                        match.relation === "chain"
                            ? `Chain ${match.depth}`
                            : match.relation === "output"
                              ? "Output"
                              : "Duplicate";

                    addCell(row, relationLabel, relationText);
                }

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
        const secondaryBody = document.getElementById("fr-secondary-rows");

        if (!primaryBody) return;

        const sortButton = document.getElementById("fr-discovery-sort");
        if (sortButton) {
            sortButton.setAttribute("aria-pressed", String(state.settings.discoverySortActive !== false));
        }

        const version = ++state.renderVersion;

        const candidates = getDiscoveryCandidates(state.currentCandidates).map((candidate) => ({
            ...candidate,
            _foxReplaceMatches: getCandidateFoxReplaceMatches(candidate)
        }));

        const directCount = candidates.filter((candidate) =>
            candidate._foxReplaceMatches.some((match) => match.relation === "direct")
        ).length;

        const secondaryCount = candidates.filter((candidate) =>
            candidate._foxReplaceMatches.some((match) => match.relation !== "direct")
        ).length;

        state.scanDiagnostics.candidates = state.currentCandidates.length;
        state.scanDiagnostics.directMatches = directCount;
        state.scanDiagnostics.secondaryMatches = secondaryCount;

        const status = document.getElementById("fr-scan-status");

        if (status) {
            const d = state.scanDiagnostics;

            status.textContent = `${d.candidates} candidates · ${directCount} direct · ${secondaryCount} secondary`;
            status.title = `Visible text runs: ${d.textRuns}; characters: ${d.textCharacters}; new capitalized occurrences this scan: ${d.newOccurrences}; accumulated occurrences: ${d.totalOccurrences}. Sentence-start phrases support established candidates or bridge them; they never establish candidates. ${d.lastError || ""}`;
        }

        renderCandidateTableBody(
            primaryBody,
            candidates,
            "direct",
            false,
            "No direct FoxReplace matches found. Check the scan status and FoxReplace JSON import."
        );

        renderHiddenTables();

        const renderSecondary = () => {
            if (version !== state.renderVersion) return;

            renderCandidateTableBody(
                secondaryBody,
                candidates,
                "secondary",
                true,
                "No chain, output, or duplicate matches found."
            );
        };

        if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(() => requestAnimationFrame(renderSecondary));
        } else {
            setTimeout(renderSecondary, 0);
        }
    }

    function renderHiddenTables() {
        const hiddenBody = document.getElementById("fr-hidden-rows");

        if (hiddenBody) {
            hiddenBody.replaceChildren();

            for (const item of state.hiddenPhrases || []) {
                const row = document.createElement("tr");
                const phrase = document.createElement("td");
                phrase.textContent = item.phrase;

                const count = document.createElement("td");
                count.textContent = String(item.count);
                count.title = `${item.sentenceStartCount} sentence-start occurrence(s)`;

                row.append(phrase, count);
                hiddenBody.appendChild(row);
            }

            if (!hiddenBody.children.length) {
                const row = document.createElement("tr");
                row.innerHTML = '<td colspan="2">No hidden phrases</td>';
                hiddenBody.appendChild(row);
            }
        }
    }
    function renderAccumulatedScan() {
        state.currentCandidates = processCandidates(state.accumulatedOccurrences);
        state.pageMatchedFoxReplaceRules = getPageMatchedFoxReplaceRules();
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
            const existingByKey = new Map(
                state.accumulatedOccurrences.map((occurrence) => [occurrence.scanKey, occurrence])
            );
            let position = state.accumulatedOccurrences.reduce(
                (max, occurrence) => Math.max(max, (occurrence.position ?? -1) + 1),
                0
            );
            const newOccurrences = [];
            let textCharacters = 0;

            for (const run of extracted.segments || []) {
                const runText = String(run.text || "");
                textCharacters += runText.length;
                const runNodes = run.segments.map((segment) => segment.node);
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

        #${PANEL_ID} .fr-discovery-sort-btn {
            border-color: #6b7280;
            background: #1e2430;
            color: #c7d2fe;
            min-width: 25px;
            padding: 2px 5px;
            font-size: 14px;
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
        #${PANEL_ID}.fr-minimized #fr-discovery-sort,
        #${PANEL_ID}.fr-minimized #fr-scan,
        #${PANEL_ID}.fr-minimized #fr-empty,
        #${PANEL_ID}.fr-minimized #fr-scan-status,
        #${PANEL_ID}.fr-minimized #fr-tables,
        #${PANEL_ID}.fr-minimized .fr-tabs {
            display: none;
        }

        #${PANEL_ID} .fr-tabs {
            display: flex;
            gap: 2px;
            flex: 0 0 auto;
        }

        #${PANEL_ID} .fr-tabs .fr-tab {
            min-width: 22px;
            padding: 3px 6px;
            font-weight: bold;
        }

        #${PANEL_ID} .fr-tabs .fr-tab.active {
            background: #35445a;
            border-color: #8ab4f8;
            color: #fff;
        }

        #${PANEL_ID} .fr-tab-panel {
            display: flex;
            flex: 1 1 auto;
            min-width: 0;
            min-height: 0;
            overflow: hidden;
        }

        #${PANEL_ID} .fr-tab-panel[hidden] {
            display: none !important;
        }

        #${PANEL_ID} .fr-tab-panel > .fr-tablewrap {
            flex: 1 1 auto;
        }

        #${PANEL_ID} .fr-hidden-panel {
            gap: 4px;
        }

        #${PANEL_ID} .fr-hidden-column {
            display: flex;
            flex: 1 1 100%;
            flex-direction: column;
            min-width: 0;
            min-height: 0;
            overflow: hidden;
        }

        #${PANEL_ID} .fr-hidden-column .fr-tablewrap {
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
            <button id="fr-discovery-sort" class="fr-discovery-sort-btn" type="button" aria-pressed="${state.settings.discoverySortActive !== false}" title="Discovery Sort">↕</button>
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
            <div class="fr-tabs" role="tablist" aria-label="Results">
                <button type="button" class="fr-tab active" data-tab="C" aria-selected="true">C</button>
                <button type="button" class="fr-tab" data-tab="R" aria-selected="false">R</button>
                <button type="button" class="fr-tab" data-tab="H" aria-selected="false">H</button>
            </div>
        </div>

        <div class="fr-tables" id="fr-tables">
            <div class="fr-tab-panel" id="fr-tab-C">
                <div class="fr-tablewrap" id="fr-primary-wrap">
                    <div class="fr-table-heading">Candidates</div>
                    <table id="fr-table">
                        <thead><tr><th>Ct</th><th>Name</th><th>R</th><th class="fr-group-col">Group</th><th>Replace</th><th>With</th><th>Ty</th><th>Cs</th><th>St</th></tr></thead>
                        <tbody id="fr-rows"></tbody>
                    </table>
                </div>
            </div>

            <div class="fr-tab-panel" id="fr-tab-R" hidden>
                <div class="fr-tablewrap" id="fr-secondary-wrap">
                    <div class="fr-table-heading">Chain, Output &amp; Duplicate Matches / Warnings</div>
                    <table id="fr-secondary-table">
                        <thead><tr><th>Ct</th><th>Name</th><th>R</th><th class="fr-group-col">Group</th><th>Replace</th><th>With</th><th>Ty</th><th>Cs</th><th>Rel</th><th>St</th></tr></thead>
                        <tbody id="fr-secondary-rows"></tbody>
                    </table>
                </div>
            </div>

            <div class="fr-tab-panel fr-hidden-panel" id="fr-tab-H" hidden>
                <div class="fr-hidden-column">
                    <div class="fr-table-heading">Hidden phrases · occurrence count</div>
                    <div class="fr-tablewrap">
                        <table>
                            <thead><tr><th>Phrase</th><th>Ct</th></tr></thead>
                            <tbody id="fr-hidden-rows"></tbody>
                        </table>
                    </div>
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

        const discoverySortButton = panel.querySelector("#fr-discovery-sort");

        discoverySortButton.addEventListener("click", () => {
            state.settings.discoverySortActive = state.settings.discoverySortActive === false;

            discoverySortButton.setAttribute("aria-pressed", String(state.settings.discoverySortActive));

            saveSettings();
            renderRows();
        });

        panel.querySelectorAll(".fr-tab").forEach((button) =>
            button.addEventListener("click", () => {
                state.activeTab = button.dataset.tab;

                panel.querySelectorAll(".fr-tab").forEach((tab) => {
                    const active = tab === button;
                    tab.classList.toggle("active", active);
                    tab.setAttribute("aria-selected", active ? "true" : "false");
                });

                panel.querySelectorAll(".fr-tab-panel").forEach((content) => {
                    content.hidden = content.id !== `fr-tab-${state.activeTab}`;
                });
            })
        );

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
            state.currentCandidates = [];
            state.hiddenPhrases = [];
            state.expandedCandidateIdentities.clear();

            state.scanDiagnostics = {
                textRuns: 0,
                textCharacters: 0,
                newOccurrences: 0,
                totalOccurrences: 0,
                candidates: 0,
                directMatches: 0,
                secondaryMatches: 0,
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
                saveSettings();
                existing.remove();
            } else {
                createPanel();
            }
        });
    }

    // Keep the panel closed on page load; the menu command opens it on demand.
})();
