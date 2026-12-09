// ==UserScript==
// @name         Webnovel Cleaner
// @namespace    CPS
// @version      1.1.5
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
        dragController: null,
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
                if (value !== null && value !== undefined) return parseStoredValue(value);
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

    function loadSettings() {
        const legacy = readStoredValue(STORE_KEY) || {};
        const modern = readStoredValue(MODERN_STORE_KEY) || {};
        const modernPosition = modern.panelPos && typeof modern.panelPos === "object" ? modern.panelPos : {};

        const panelSize = modern.panelSize && typeof modern.panelSize === "object" ? modern.panelSize : {};

        const modernRightPanelWidth =
            Number.isFinite(panelSize.width) && panelSize.width >= 560 ? panelSize.width : 560;

        const modernRightX =
            Number.isFinite(modernPosition.right) && typeof window !== "undefined" && Number.isFinite(window.innerWidth)
                ? Math.max(0, window.innerWidth - modernPosition.right - modernRightPanelWidth)
                : null;

        const edits = {
            ...(legacy.edits && typeof legacy.edits === "object" && !Array.isArray(legacy.edits) ? legacy.edits : {}),
            ...(modern.edits && typeof modern.edits === "object" && !Array.isArray(modern.edits) ? modern.edits : {})
        };

        return {
            x: Number.isFinite(modern.x)
                ? modern.x
                : Number.isFinite(modernPosition.left)
                  ? modernPosition.left
                  : Number.isFinite(modernRightX)
                    ? modernRightX
                    : Number.isFinite(legacy.x)
                      ? legacy.x
                      : 20,

            y: Number.isFinite(modern.y)
                ? modern.y
                : Number.isFinite(modernPosition.top)
                  ? modernPosition.top
                  : Number.isFinite(legacy.y)
                    ? legacy.y
                    : 20,

            template: TEMPLATES.includes(modern.activeTemplate)
                ? modern.activeTemplate
                : TEMPLATES.includes(legacy.template)
                  ? legacy.template
                  : "Other",

            minimized: Boolean(modern.minimized),
            discoverySortActive: modern.discoverySortActive !== false,
            edits,

            panelSize: {
                width: Number.isFinite(panelSize.width) && panelSize.width >= 560 ? panelSize.width : null,
                height: Number.isFinite(panelSize.height) && panelSize.height >= 300 ? panelSize.height : null
            }
        };
    }

    function saveSettings() {
        const settings = state.settings;

        const modern = {
            activeTemplate: settings.template,
            minimized: Boolean(settings.minimized),
            discoverySortActive: settings.discoverySortActive !== false,
            edits: { ...(settings.edits || {}) },
            panelPos: { top: settings.y, left: settings.x, right: null },
            panelSize: { ...(settings.panelSize || {}) }
        };

        const legacy = {
            x: settings.x,
            y: settings.y,
            template: settings.template,
            edits: { ...(settings.edits || {}) }
        };

        try {
            if (typeof GM_setValue === "function") {
                for (const [key, value] of [
                    [MODERN_STORE_KEY, JSON.stringify(modern)],
                    [STORE_KEY, legacy]
                ]) {
                    try {
                        Promise.resolve(GM_setValue(key, value)).catch((error) =>
                            console.warn(`[WNC] Settings save failed for ${key}:`, error)
                        );
                    } catch (error) {
                        console.warn(`[WNC] Settings save failed for ${key}:`, error);
                    }
                }
            } else {
                localStorage.setItem(MODERN_STORE_KEY, JSON.stringify(modern));
                localStorage.setItem(STORE_KEY, JSON.stringify(legacy));
            }
        } catch (error) {
            console.warn("[WNC] Settings save failed:", error);
        }
    }

    function createEmptyFoxReplaceDatabase() {
        return { version: 1, groups: [], importedAt: null };
    }

    function validateFoxReplaceJSON(data, options = {}) {
        const source = Array.isArray(data) ? { groups: data } : data;
        if (!source || typeof source !== "object" || Array.isArray(source)) {
            throw new Error("Invalid FoxReplace JSON root. Expected an object containing groups.");
        }
        const rawGroups =
            Array.isArray(source.groups) && source.groups.length
                ? source.groups
                : Array.isArray(source.substitutionGroups) && source.substitutionGroups.length
                  ? source.substitutionGroups
                  : Array.isArray(source.data) && source.data.length
                    ? source.data
                    : Array.isArray(source.groups)
                      ? source.groups
                      : Array.isArray(source.substitutionGroups)
                        ? source.substitutionGroups
                        : Array.isArray(source.data)
                          ? source.data
                          : null;
        if (!rawGroups) throw new Error("Missing groups array in FoxReplace JSON.");

        const groups = rawGroups.map((rawGroup, groupIndex) => {
            if (!rawGroup || typeof rawGroup !== "object" || Array.isArray(rawGroup)) {
                throw new Error(`Invalid FoxReplace group at index ${groupIndex}.`);
            }
            const rawRules =
                Array.isArray(rawGroup.substitutions) && rawGroup.substitutions.length
                    ? rawGroup.substitutions
                    : Array.isArray(rawGroup.rules)
                      ? rawGroup.rules
                      : Array.isArray(rawGroup.substitutions)
                        ? rawGroup.substitutions
                        : [];
            if (options.strictRegex === true) {
                rawRules.forEach((rule, ruleIndex) => {
                    if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
                        throw new Error(`Invalid FoxReplace rule in group ${groupIndex + 1}, rule ${ruleIndex + 1}.`);
                    }
                    const input = [rule.input, rule.find, rule.search].find(
                        (value) => typeof value === "string" && value.trim()
                    );
                    if (typeof input !== "string") {
                        throw new Error(`Missing rule input in group ${groupIndex + 1}, rule ${ruleIndex + 1}.`);
                    }
                });
            }
            const substitutions = rawRules
                .filter((rule) => rule && typeof rule === "object" && !Array.isArray(rule))
                .map((rule) => {
                    const inputValue = [rule.input, rule.find, rule.search].find(
                        (value) => typeof value === "string" && value.trim()
                    );
                    if (typeof inputValue !== "string") return null;
                    const outputValue =
                        typeof rule.output === "string"
                            ? rule.output
                            : typeof rule.replace === "string"
                              ? rule.replace
                              : "";
                    const rawType = String(rule.inputType ?? rule.type ?? "").toLowerCase();
                    let inputType = "text";
                    if (["regexp", "regex"].includes(rawType) || rule.regex === true || rule.isRegex === true) {
                        inputType = "regexp";
                    } else if (["wholewords", "wholeword", "word"].includes(rawType) || rule.wholeWords === true) {
                        inputType = "wholewords";
                    } else if (["text", "plain", "string"].includes(rawType)) {
                        inputType = "text";
                    }
                    const normalizedRule = {
                        ...rule,
                        input: inputValue,
                        output: outputValue,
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
                })
                .filter(Boolean);
            const rawUrls =
                Array.isArray(rawGroup.urls) && rawGroup.urls.length
                    ? rawGroup.urls
                    : Array.isArray(rawGroup.sites)
                      ? rawGroup.sites
                      : typeof rawGroup.url === "string"
                        ? [rawGroup.url]
                        : Array.isArray(rawGroup.urls)
                          ? rawGroup.urls
                          : [];
            const urls = rawUrls.map((url) => String(url || "").trim()).filter(Boolean);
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
        });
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

    function mergeFoxReplaceDatabases(first, second) {
        const mergedGroups = [
            ...(first?.groups || []).map((group) => ({ ...group, substitutions: [...(group.substitutions || [])] }))
        ];
        for (const group of second?.groups || []) {
            const signature = `${String(group.id ?? group.uuid ?? "").toLowerCase()}|${String(group.name || "").toLowerCase()}|${(
                group.urls || []
            )
                .map((url) => String(url).toLowerCase())
                .sort()
                .join(";")}`;
            const existing = mergedGroups.find((candidate) => {
                const candidateSignature = `${String(candidate.id ?? candidate.uuid ?? "").toLowerCase()}|${String(candidate.name || "").toLowerCase()}|${(
                    candidate.urls || []
                )
                    .map((url) => String(url).toLowerCase())
                    .sort()
                    .join(";")}`;
                return candidateSignature === signature;
            });
            if (!existing) {
                mergedGroups.push({ ...group, substitutions: [...(group.substitutions || [])] });
                continue;
            }
            for (const [key, value] of Object.entries(group)) {
                if (existing[key] === undefined) existing[key] = value;
            }
            const ruleSignatures = new Set(existing.substitutions.map((rule) => JSON.stringify(rule)));
            for (const rule of group.substitutions || []) {
                const ruleSignature = JSON.stringify(rule);
                if (!ruleSignatures.has(ruleSignature)) {
                    existing.substitutions.push(rule);
                    ruleSignatures.add(ruleSignature);
                }
            }
        }
        return {
            version: 1,
            importedAt: first?.importedAt || second?.importedAt || null,
            importMode: null,
            groups: mergedGroups
        };
    }

    function loadFoxReplaceDatabase() {
        const legacyRaw = readStoredValue(FOXREPLACE_STORE_KEY);
        const modernRaw = readStoredValue(MODERN_FOXREPLACE_STORE_KEY);
        let legacy = null;
        let modern = null;
        try {
            if (legacyRaw) legacy = validateFoxReplaceJSON(legacyRaw);
        } catch (error) {
            console.warn("[WNC] Legacy FoxReplace data could not be normalized:", error);
        }
        try {
            if (modernRaw) modern = validateFoxReplaceJSON(modernRaw);
        } catch (error) {
            console.warn("[WNC] Newer FoxReplace data could not be normalized:", error);
        }
        if (!legacy && !modern) return createEmptyFoxReplaceDatabase();
        if (!legacy) return modern;
        if (!modern) return legacy;
        const legacyTime = Date.parse(legacy.importedAt || "") || 0;
        const modernTime = Date.parse(modern.importedAt || "") || 0;
        // A database saved by this version carries an explicit replace marker. It prevents
        // an older, partially updated storage key from resurrecting rules after an import.
        if (legacy.importMode === "replace" || modern.importMode === "replace") {
            if (legacyTime !== modernTime) return legacyTime > modernTime ? legacy : modern;
            return legacy.importMode === "replace" ? legacy : modern;
        }
        // During first migration, merge copies if only one has a timestamp but neither
        // carries the explicit replacement marker. If both are timestamped, newest wins.
        if (legacyTime && modernTime && legacyTime !== modernTime) return legacyTime > modernTime ? legacy : modern;
        if (!legacy.groups.length) return modern;
        if (!modern.groups.length) return legacy;
        return mergeFoxReplaceDatabases(legacy, modern);
    }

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
            // Both keys are updated so an older installation cannot resurrect an imported-away database.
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
            if (!successes) throw new Error("Could not save the imported FoxReplace database to userscript storage.");
            if (successes !== results.length)
                console.warn(
                    "[WNC] FoxReplace import saved to only one storage key; the newer timestamp will prevent the older copy from replacing it."
                );
        } else {
            const results = [];
            for (const [key, value] of [
                [MODERN_FOXREPLACE_STORE_KEY, serialized],
                [FOXREPLACE_STORE_KEY, serialized]
            ]) {
                try {
                    localStorage.setItem(key, value);
                    results.push(true);
                } catch (error) {
                    results.push(false);
                    console.warn(`[WNC] Could not save ${key}:`, error);
                }
            }
            if (!results.some(Boolean)) throw new Error("Could not save the imported FoxReplace database.");
        }
        state.foxReplaceDatabase = normalized;
        return normalized;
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
            if (state.foxReplaceFilePicker === picker) state.foxReplaceFilePicker = null;
        };
        picker.addEventListener("change", async () => {
            const file = picker.files?.[0];
            try {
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
        while (i >= 0 && /[—–\- \t\r\n"'“”‘’(\[{<:]/.test(text[i])) {
            if (text[i] === "\n" || text[i] === "\r") {
                return true;
            }
            i--;
        }
        if (i < 0) return true;
        const ch = text[i];
        if (ch === ":" || ch === "\n" || ch === "\r") {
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
                    .replace(/\.+$/, "")
                    .replace(/[-‐‑‒–—]/g, "")
            );
    }

    function containsTokenSequence(container, sequence) {
        if (!sequence.length || sequence.length > container.length) return false;
        for (let start = 0; start <= container.length - sequence.length; start++) {
            if (sequence.every((token, offset) => container[start + offset] === token)) return true;
        }
        return false;
    }

    function mergeCandidateRecords(target, source) {
        const seen = new Set(target.sourceOccurrences || []);
        for (const occurrence of source.sourceOccurrences || []) {
            if (!seen.has(occurrence)) {
                seen.add(occurrence);
                target.sourceOccurrences.push(occurrence);
            }
        }
        target.nonSentenceStartCount = (target.nonSentenceStartCount || 0) + (source.nonSentenceStartCount || 0);
        target.sentenceStartCount = (target.sentenceStartCount || 0) + (source.sentenceStartCount || 0);
        target.phraseCount = target.sourceOccurrences.length;
        target.occurrences = target.phraseCount;
        target.maxTokenCount = target.phraseCount;
        target.sortedTokenCounts = [target.phraseCount];
        target.tokenCountsStr = String(target.phraseCount);
        target.firstPos = Math.min(target.firstPos ?? Infinity, source.firstPos ?? Infinity);
    }

    function absorbContainedCandidates(candidates) {
        const ordered = [...candidates].sort(
            (a, b) =>
                Number(b.phraseCount || 0) - Number(a.phraseCount || 0) ||
                getCandidateTokens(b.phrase).length - getCandidateTokens(a.phrase).length ||
                (a.firstPos ?? 0) - (b.firstPos ?? 0)
        );
        const absorbed = new Set();
        for (let index = 0; index < ordered.length; index++) {
            const parent = ordered[index];
            if (absorbed.has(parent)) continue;
            const parentTokens = getCandidateTokens(parent.phrase);
            for (let childIndex = index + 1; childIndex < ordered.length; childIndex++) {
                const child = ordered[childIndex];
                if (absorbed.has(child)) continue;
                const childTokens = getCandidateTokens(child.phrase);
                if (childTokens.length >= parentTokens.length) continue;
                if (Number(parent.phraseCount || 0) < Number(child.phraseCount || 0)) continue;
                if (!containsTokenSequence(parentTokens, childTokens)) continue;
                mergeCandidateRecords(parent, child);
                absorbed.add(child);
            }
        }
        return ordered.filter((candidate) => !absorbed.has(candidate));
    }

    function resolveCandidateBridges(candidates, hiddenPhrases) {
        if (candidates.length < 2) return candidates;
        const parents = candidates.map((_, index) => index);
        const find = (index) => {
            if (parents[index] !== index) parents[index] = find(parents[index]);
            return parents[index];
        };
        const unite = (left, right) => {
            const a = find(left);
            const b = find(right);
            if (a !== b) parents[b] = a;
        };
        const bridges = [
            ...(hiddenPhrases || []).map((item) => ({ phrase: item.phrase })),
            ...candidates.map((item) => ({ phrase: item.phrase }))
        ];
        const spansFor = (bridgeTokens, candidateTokens) => {
            const spans = [];
            for (let start = 0; start <= bridgeTokens.length - candidateTokens.length; start++) {
                if (candidateTokens.every((token, offset) => bridgeTokens[start + offset] === token)) {
                    spans.push([start, start + candidateTokens.length]);
                }
            }
            return spans;
        };
        const bridgeChoices = [];
        for (const bridge of bridges) {
            const bridgeTokens = getCandidateTokens(bridge.phrase);
            if (bridgeTokens.length < 3) continue;
            const displayTokens = String(bridge.phrase).trim().split(/\s+/).filter(Boolean);
            const matches = [];
            for (let index = 0; index < candidates.length; index++) {
                const candidateTokens = getCandidateTokens(candidates[index].phrase);
                if (candidateTokens.length < 2) continue;
                const spans = spansFor(bridgeTokens, candidateTokens);
                if (spans.length) matches.push({ index, spans });
            }
            for (let left = 0; left < matches.length; left++) {
                for (let right = left + 1; right < matches.length; right++) {
                    const a = matches[left];
                    const b = matches[right];
                    const overlap = a.spans.some(([a0, a1]) =>
                        b.spans.some(([b0, b1]) => Math.max(a0, b0) < Math.min(a1, b1))
                    );
                    if (!overlap) continue;
                    unite(a.index, b.index);
                    const start = Math.min(...a.spans.map((span) => span[0]), ...b.spans.map((span) => span[0]));
                    const end = Math.max(...a.spans.map((span) => span[1]), ...b.spans.map((span) => span[1]));
                    bridgeChoices.push({
                        left: a.index,
                        right: b.index,
                        phrase: displayTokens.slice(start, end).join(" "),
                        spanLength: end - start,
                        bridgeLength: displayTokens.length
                    });
                }
            }
        }

        const groups = new Map();
        candidates.forEach((candidate, index) => {
            const root = find(index);
            if (!groups.has(root)) groups.set(root, []);
            groups.get(root).push({ candidate, index });
        });
        const output = [];
        for (const [root, entries] of groups) {
            const members = entries.map((entry) => entry.candidate);
            if (members.length === 1) {
                output.push(members[0]);
                continue;
            }
            const merged = { ...members[0], sourceOccurrences: [...(members[0].sourceOccurrences || [])] };
            for (let index = 1; index < members.length; index++) mergeCandidateRecords(merged, members[index]);
            const memberIndices = new Set(entries.map((entry) => entry.index));
            const matchingBridge = bridgeChoices
                .filter((choice) => memberIndices.has(choice.left) && memberIndices.has(choice.right))
                .sort((a, b) => b.spanLength - a.spanLength || a.bridgeLength - b.bridgeLength)[0];
            if (matchingBridge?.phrase) merged.phrase = matchingBridge.phrase;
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
        const knownTokens = buildKnownTokens(source);
        const prepared = [];

        const addHidden = (phrase) => {
            const existing = hiddenMap.get(phrase) || { phrase, count: 0, sentenceStartCount: 0 };
            existing.count++;
            existing.sentenceStartCount++;
            hiddenMap.set(phrase, existing);
        };

        for (const occurrence of source) {
            const original = String(occurrence.phrase || "").trim();
            if (!original || !/[A-ZÀ-ÖØ-ÞĀ-Ž]/.test(original)) continue;
            const tokens = original
                .split(/\s+/)
                .filter(Boolean)
                .map((token) => normalizeToken(token, knownTokens));
            if (!tokens.length) continue;
            prepared.push({ occurrence, original, phrase: tokens.join(" "), atStart: !!occurrence.atSentenceStart });
        }

        // Stage 1: only non-sentence-start occurrences establish candidate identities.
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
        const candidateMatchMap = new Map();
        for (const candidate of established) {
            const compactKey = getCandidateTokens(candidate.phrase).join("");
            if (!candidateMatchMap.has(compactKey)) candidateMatchMap.set(compactKey, []);
            candidateMatchMap.get(compactKey).push(candidate);
        }

        // Stage 2: sentence-start phrases only add counts to the longest existing suffix match.
        // Compact comparison also recognizes Tae-min / Taemin / Tae Min without merging
        // those independently established spellings until discovery normalization.
        for (const item of prepared) {
            if (!item.atStart) continue;
            addHidden(item.original);
            const tokens = item.phrase.split(/\s+/).filter(Boolean);
            let best = null;
            let bestLength = 0;
            for (let start = 0; start < tokens.length; start++) {
                const suffix = tokens.slice(start).join(" ");
                const compactKey = getCandidateTokens(suffix).join("");
                const matching = candidateMatchMap.get(compactKey) || [];
                const candidate = [...matching].sort(
                    (a, b) =>
                        Number(b.nonSentenceStartCount || 0) - Number(a.nonSentenceStartCount || 0) ||
                        String(a.phrase || "").localeCompare(String(b.phrase || ""))
                )[0];
                const length = tokens.length - start;
                if (candidate && length > bestLength) {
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

        // Stage 3: finalize counts, absorb contained phrases, then apply rarity without token exemptions.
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

        state.hiddenPhrases = [...hiddenMap.values()].sort(
            (a, b) => b.count - a.count || a.phrase.localeCompare(b.phrase)
        );

        // Stage 4: hidden sentence-start phrases bridge surviving established candidates.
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
        const flags = sensitive ? "gu" : "giu";
        if (rule.inputType === "regexp") {
            try {
                return new RegExp(input, flags);
            } catch (error) {
                // FoxReplace regexes may use legacy identity escapes (for example \- or \_).
                // Retry without Unicode mode for those patterns; this preserves their legacy meaning.
                if (
                    flags.includes("u") &&
                    /invalid (?:identity )?escape|invalid escape/i.test(String(error?.message || error))
                ) {
                    return new RegExp(input, flags.replace("u", ""));
                }
                throw error;
            }
        }
        const escaped = input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return new RegExp(`(?<![\\p{L}\\p{N}\\p{M}_])(?:${escaped})(?![\\p{L}\\p{N}\\p{M}_])`, flags);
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
                // Zero-width regexes match every candidate without identifying any text.
                if (!found || !found.length || found[0] === "") return 0;
                return Math.max(1, countMatchedWordTokens(found[0]));
            }

            const normalizedInput = normalizeComparableText(inputText);
            if (!normalizedInput) return 0;
            const escaped = normalizedInput.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const flags = rule.caseSensitive === true ? "gu" : "giu";
            const boundaryPattern = new RegExp(
                `(?<![\\p{L}\\p{N}\\p{M}_])(?:${escaped})(?![\\p{L}\\p{N}\\p{M}_])`,
                flags
            );
            const found = phrase.match(boundaryPattern);
            if (!found || !found.length) return 0;
            return Math.max(1, countMatchedWordTokens(found[0]));
        } catch {
            return 0;
        }
    }

    // Output matching: 100% exact equality required exclusively for output matches.
    function matchFoxReplaceOutputExact(targetText, rule) {
        const phrase = normalizeComparableText(targetText);
        const rawOutput = String(rule?.output ?? "");
        if (rawOutput.includes("$")) return 0;
        const outputText = normalizeComparableText(rawOutput);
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

                if (!sourceOutput || sourceOutput.includes("$")) return;

                for (const duplicateEntry of rules) {
                    if (duplicateEntry.ruleId === sourceEntry.ruleId) continue;

                    const rawDuplicateOutput = String(duplicateEntry.rule.output ?? "");
                    if (rawDuplicateOutput.includes("$")) continue;
                    const duplicateOutput = normalizeComparableText(rawDuplicateOutput);
                    const normalizedSourceOutput = normalizeComparableText(sourceOutput);
                    const outputsMatch =
                        sourceEntry.rule.caseSensitive === true && duplicateEntry.rule.caseSensitive === true
                            ? normalizedSourceOutput === duplicateOutput
                            : normalizedSourceOutput.toLocaleLowerCase() === duplicateOutput.toLocaleLowerCase();
                    if (!outputsMatch) continue;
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
    function normalizeDiscoveryTokens(candidate) {
        return getCandidateTokens(candidate.phrase || "");
    }

    function getDiscoveryCandidates(originalCandidates) {
        if (!Array.isArray(originalCandidates) || !originalCandidates.length) return [];
        const getCount = (candidate) => Number(candidate.phraseCount ?? candidate.occurrences ?? 0);
        const candidates = originalCandidates.map((candidate) => ({
            ...candidate,
            discoveryTokens: normalizeDiscoveryTokens(candidate)
        }));
        const sortByFrequency = (a, b) =>
            getCount(b) - getCount(a) ||
            (a.firstPos ?? 0) - (b.firstPos ?? 0) ||
            String(a.phrase || "").localeCompare(String(b.phrase || ""));

        if (state.settings.discoverySortActive === false) {
            return candidates.sort(sortByFrequency).map((candidate, index) => ({
                ...candidate,
                familyId: `flat-${index}`,
                familyTotalCount: getCount(candidate),
                familyMaxCount: getCount(candidate)
            }));
        }

        // Only complete compact-phrase equivalence is grouped. Shared tokens never create a relationship.
        const groups = new Map();
        for (const candidate of candidates) {
            const key = candidate.discoveryTokens.join("");
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(candidate);
        }

        const output = [];
        for (const members of groups.values()) {
            const representative = [...members].sort(sortByFrequency)[0];
            const spellings = new Set(members.map((member) => String(member.phrase || "").trim()));
            let displayPhrase = representative.phrase;
            const hasHyphen = [...spellings].some((phrase) => /[-‐‑‒–—]/.test(phrase));
            const hasSegmentationVariant = members.some(
                (member) => member.discoveryTokens.length !== representative.discoveryTokens.length
            );
            if (spellings.size > 1 && (hasHyphen || hasSegmentationVariant)) {
                const shortest = [...members].sort(
                    (a, b) =>
                        a.discoveryTokens.length - b.discoveryTokens.length ||
                        (hasHyphen
                            ? Number(!/[-‐‑‒–—]/.test(String(a.phrase || ""))) -
                              Number(!/[-‐‑‒–—]/.test(String(b.phrase || "")))
                            : 0) ||
                        sortByFrequency(a, b)
                )[0];
                const baseTokens = String(shortest.phrase || "")
                    .trim()
                    .split(/\s+/)
                    .filter(Boolean);
                const alternatives = members
                    .filter((member) => member.discoveryTokens.length > baseTokens.length)
                    .sort((a, b) => b.discoveryTokens.length - a.discoveryTokens.length);
                let canonicalTokens = baseTokens.map((token) =>
                    token
                        .replace(/[-‐‑‒–—]/g, " ")
                        .split(/\s+/)
                        .filter(Boolean)
                        .join("-")
                );
                for (const alternative of alternatives) {
                    const parts = String(alternative.phrase || "")
                        .trim()
                        .split(/\s+/)
                        .filter(Boolean);
                    const aligned = [];
                    let partIndex = 0;
                    let valid = true;
                    for (const baseToken of baseTokens) {
                        const target = getCandidateTokens(baseToken).join("");
                        let combined = "";
                        const group = [];
                        while (partIndex < parts.length && combined.length < target.length) {
                            const piece = parts[partIndex++];
                            group.push(piece);
                            combined += getCandidateTokens(piece).join("");
                            if (combined === target) break;
                            if (!target.startsWith(combined)) {
                                valid = false;
                                break;
                            }
                        }
                        if (!valid || combined !== target) {
                            valid = false;
                            break;
                        }
                        aligned.push(
                            group
                                .map((piece) =>
                                    piece
                                        .replace(/[-‐‑‒–—]/g, " ")
                                        .split(/\s+/)
                                        .filter(Boolean)
                                        .map((part) => part.charAt(0).toLocaleUpperCase() + part.slice(1))
                                        .join("-")
                                )
                                .join("-")
                        );
                    }
                    if (valid && partIndex === parts.length) {
                        canonicalTokens = aligned;
                        break;
                    }
                }
                displayPhrase = canonicalTokens
                    .map((token) =>
                        token
                            .split("-")
                            .map((part) => part.charAt(0).toLocaleUpperCase() + part.slice(1))
                            .join("-")
                    )
                    .join(" ");
            }
            const sourceOccurrences = [...new Set(members.flatMap((member) => member.sourceOccurrences || []))];
            const summedCount = members.reduce((sum, member) => sum + getCount(member), 0);
            const count = sourceOccurrences.length || summedCount;
            const merged = {
                ...representative,
                phrase: displayPhrase,
                identity: normalizeNameIdentity(displayPhrase),
                identityKey: normalizeNameIdentity(displayPhrase),
                normalizedTokens: displayPhrase.split(/\s+/).filter(Boolean),
                discoveryTokens: getCandidateTokens(displayPhrase),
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
                familyMaxCount: Math.max(...members.map(getCount))
            };
            output.push(merged);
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

        const version = ++state.renderVersion;
        const candidates = getDiscoveryCandidates(state.currentCandidates).map((candidate) => ({
            ...candidate,
            _foxReplaceMatches: getCandidateFoxReplaceMatches(candidate)
        }));

        // Diagnostics count candidates with matches, not individual rules.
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

        const sortButton = document.getElementById("fr-discovery-sort");

        if (sortButton) {
            const active = state.settings.discoverySortActive !== false;

            sortButton.textContent = "↕";
            sortButton.setAttribute("aria-pressed", active ? "true" : "false");
            sortButton.title = active
                ? "Discovery Sort ON: merge only equivalent complete normalized phrases; sort by combined count. Click for frequency-only sort."
                : "Discovery Sort OFF: frequency-only sort without equivalence grouping. Click to group equivalent complete phrases.";
        }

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
                z-index: 2147483647;
                display: flex;
                flex-direction: column;
                width: fit-content;
                max-width: calc(100vw - 24px);
                height: min(850px, calc(100vh - 24px));
                max-height: calc(100vh - 24px);
                overflow: hidden;
                resize: both;
                min-width: min(560px, calc(100vw - 24px));
                min-height: min(300px, calc(100vh - 24px));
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
                width: max-content !important;
                height: auto !important;
                min-width: 0 !important;
                min-height: 0 !important;
                max-height: none !important;
                resize: none !important;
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
                cursor: move;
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
            #${PANEL_ID}.fr-minimized #fr-scan-status,
            #${PANEL_ID}.fr-minimized #fr-tables,
            #${PANEL_ID}.fr-minimized .fr-tabs {
                display: none;
            }

            #${PANEL_ID} .fr-tabs { display:flex; gap:2px; flex:0 0 auto; }
            #${PANEL_ID} .fr-tabs .fr-tab { min-width:22px; padding:3px 6px; font-weight:bold; }
            #${PANEL_ID} .fr-tabs .fr-tab.active { background:#35445a; border-color:#8ab4f8; color:#fff; }
            #${PANEL_ID} .fr-tab-panel { display:flex; flex:1 1 auto; min-width:0; min-height:0; overflow:hidden; }
            #${PANEL_ID} .fr-tab-panel[hidden] { display:none !important; }
            #${PANEL_ID} .fr-tab-panel > .fr-tablewrap { flex:1 1 auto; }
            #${PANEL_ID} .fr-hidden-panel { gap:4px; }
            #${PANEL_ID} .fr-hidden-column { display:flex; flex:1 1 100%; flex-direction:column; min-width:0; min-height:0; overflow:hidden; }
            #${PANEL_ID} .fr-hidden-column .fr-tablewrap { flex:1 1 auto; }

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
        if (state.settings.panelSize?.width) panel.style.width = `${state.settings.panelSize.width}px`;
        if (state.settings.panelSize?.height) panel.style.height = `${state.settings.panelSize.height}px`;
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
            <button id="fr-discovery-sort" class="fr-discovery-sort-btn" type="button" aria-pressed="true" title="Discovery Sort">↕</button>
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
                <div class="fr-hidden-column"><div class="fr-table-heading">Hidden phrases · occurrence count</div><div class="fr-tablewrap"><table><thead><tr><th>Phrase</th><th>Ct</th></tr></thead><tbody id="fr-hidden-rows"></tbody></table></div></div>
            </div>
        </div>
    `;
        document.body.appendChild(panel);
        if (state.settings.minimized) panel.classList.add("fr-minimized");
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

        panel.querySelector("#fr-discovery-sort").addEventListener("click", () => {
            state.settings.discoverySortActive = state.settings.discoverySortActive === false;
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
        minimizeButton.textContent = state.settings.minimized ? "▢" : "−";
        minimizeButton.title = state.settings.minimized ? "Restore panel" : "Minimize panel";
        minimizeButton.addEventListener("click", () => {
            const minimized = panel.classList.toggle("fr-minimized");
            state.settings.minimized = minimized;
            minimizeButton.textContent = minimized ? "▢" : "−";
            minimizeButton.title = minimized ? "Restore panel" : "Minimize panel";
            saveSettings();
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

        let resizingPanel = false;
        panel.addEventListener(
            "pointerdown",
            (event) => {
                const rect = panel.getBoundingClientRect();
                resizingPanel = event.clientX >= rect.right - 22 && event.clientY >= rect.bottom - 22;
            },
            { signal: dragController.signal }
        );
        document.addEventListener(
            "pointerup",
            () => {
                if (!resizingPanel) return;
                resizingPanel = false;
                state.settings.panelSize = { width: panel.offsetWidth, height: panel.offsetHeight };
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
