// ==UserScript==
// @name         Webnovel Cleaner
// @namespace    CPS
// @version      1.0.35
// @description  CPS scanner with FoxReplace rule matching.
// @match        *://*/*
// @downloadURL  https://github.com/GoroFourArms/GoroFourArms/raw/refs/heads/main/Webnovel-Cleaner/WC.js
// @updateURL    https://github.com/GoroFourArms/GoroFourArms/raw/refs/heads/main/Webnovel-Cleaner/WC.js
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// ==/UserScript==

(function () {
    "use strict";

    const STORAGE_KEY = "CPS_settings_v1";
    const FOXREPLACE_DB_KEY = "WNC_foxreplace_db_v1";
    const PANEL_ID = "CPS-panel";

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

    function loadSettings() {
        try {
            const raw =
                typeof GM_getValue === "function" ? GM_getValue(STORAGE_KEY, null) : localStorage.getItem(STORAGE_KEY);
            const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
            const src = parsed && typeof parsed === "object" ? parsed : {};
            return {
                activeTemplate: typeof src.activeTemplate === "string" ? src.activeTemplate : "Other",
                minimized: Boolean(src.minimized),
                discoverySortActive: src.discoverySortActive !== false,
                filterWords: Array.isArray(src.filterWords)
                    ? [
                          ...new Set(
                              src.filterWords
                                  .filter((word) => typeof word === "string")
                                  .map((word) => word.trim())
                                  .filter(Boolean)
                          )
                      ]
                    : [],
                edits: src.edits && typeof src.edits === "object" ? src.edits : {},
                panelPos:
                    src.panelPos && typeof src.panelPos === "object" ? src.panelPos : { top: 24, right: 24, left: null }
            };
        } catch {
            return {
                activeTemplate: "Other",
                minimized: false,
                discoverySortActive: true,
                filterWords: [],
                edits: {},
                panelPos: { top: 24, right: 24, left: null }
            };
        }
    }

    function saveSettings() {
        try {
            const serialized = JSON.stringify(state.settings);
            if (typeof GM_setValue === "function") GM_setValue(STORAGE_KEY, serialized);
            else localStorage.setItem(STORAGE_KEY, serialized);
        } catch (error) {
            console.warn("[WNC] Failed to save settings:", error);
        }
    }

    function normalizeFoxReplaceDatabase(raw) {
        const source = raw && typeof raw === "object" ? raw : {};
        const groupsSource = Array.isArray(source.groups)
            ? source.groups
            : Array.isArray(source.data)
              ? source.data
              : Array.isArray(source)
                ? source
                : [];
        const groups = groupsSource
            .filter((group) => group && typeof group === "object")
            .map((group, idx) => {
                const rulesSource = Array.isArray(group.substitutions)
                    ? group.substitutions
                    : Array.isArray(group.rules)
                      ? group.rules
                      : [];
                const substitutions = rulesSource
                    .filter((rule) => rule && typeof rule === "object" && typeof rule.input === "string")
                    .map((rule) => {
                        const rawType = String(rule.inputType ?? rule.type ?? "text").toLowerCase();
                        const inputType =
                            rawType === "regexp" || rawType === "regex"
                                ? "regexp"
                                : rawType === "wholewords" || rawType === "wholeword" || rawType === "word"
                                  ? "wholewords"
                                  : "text";
                        return {
                            name: typeof rule.name === "string" ? rule.name : "",
                            inputType,
                            input: rule.input,
                            output: typeof rule.output === "string" ? rule.output : "",
                            caseSensitive: Boolean(rule.caseSensitive),
                            enabled: rule.enabled !== false
                        };
                    });
                const urls = Array.isArray(group.urls)
                    ? group.urls.filter((u) => typeof u === "string")
                    : typeof group.url === "string" && group.url
                      ? [group.url]
                      : [];
                return {
                    name:
                        typeof group.name === "string" && group.name
                            ? group.name
                            : typeof group.title === "string" && group.title
                              ? group.title
                              : `Group ${idx + 1}`,
                    enabled: group.enabled !== false,
                    urls,
                    substitutions
                };
            });
        return {
            version: 1,
            importedAt: typeof source.importedAt === "string" ? source.importedAt : null,
            groups
        };
    }

    function loadFoxReplaceDatabase() {
        try {
            const raw =
                typeof GM_getValue === "function"
                    ? GM_getValue(FOXREPLACE_DB_KEY, null)
                    : localStorage.getItem(FOXREPLACE_DB_KEY);
            const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
            return normalizeFoxReplaceDatabase(parsed);
        } catch {
            return { version: 1, importedAt: null, groups: [] };
        }
    }

    function saveFoxReplaceDatabase(db) {
        const normalized = normalizeFoxReplaceDatabase({
            ...db,
            importedAt: new Date().toISOString()
        });
        state.foxReplaceDatabase = normalized;
        try {
            const serialized = JSON.stringify(normalized);
            if (typeof GM_setValue === "function") GM_setValue(FOXREPLACE_DB_KEY, serialized);
            else localStorage.setItem(FOXREPLACE_DB_KEY, serialized);
        } catch (error) {
            console.warn("[WNC] Failed to save FoxReplace database:", error);
        }
        return normalized;
    }

    // Centralized mutable state: algorithms and UI read/write the same explicit state object.
    const state = {
        settings: loadSettings(),
        currentCandidates: [],
        accumulatedOccurrences: [],
        accumulatedLowercaseEvidence: new Map(),
        lowercaseEvidenceScanKeys: new Set(),
        isScanning: false,
        foxReplaceDatabase: loadFoxReplaceDatabase(),
        pageMatchedFoxReplaceRules: [],
        foxReplaceFilePicker: null,
        expandedCandidateIdentities: new Set(),
        dragController: null
    };

    function wildcardPatternToRegExp(pattern) {
        const escaped = String(pattern || "")
            .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
            .replace(/\\\*/g, ".*")
            .replace(/\\\?/g, ".");
        return new RegExp(`^${escaped}$`, "i");
    }

    function foxReplaceURLMatches(pattern, href) {
        const trimmed = String(pattern || "").trim();
        if (!trimmed) return true;
        if (trimmed.startsWith("/") && trimmed.lastIndexOf("/") > 0) {
            const lastSlash = trimmed.lastIndexOf("/");
            const body = trimmed.slice(1, lastSlash);
            const flags = trimmed.slice(lastSlash + 1) || "i";
            try {
                return new RegExp(body, flags).test(href);
            } catch {
                return false;
            }
        }
        if (trimmed.includes("://") || trimmed.includes("*")) {
            return wildcardPatternToRegExp(trimmed).test(href);
        }
        try {
            const parsed = new URL(href);
            return parsed.hostname === trimmed || parsed.hostname.endsWith(`.${trimmed}`) || href.includes(trimmed);
        } catch {
            return href.includes(trimmed);
        }
    }

    function getPageMatchedFoxReplaceRules() {
        const db = state.foxReplaceDatabase || { groups: [] };
        const href = typeof location !== "undefined" && location.href ? location.href : "";
        const entries = [];
        (db.groups || []).forEach((group, groupIndex) => {
            if (!group || group.enabled === false) return;
            const urls = Array.isArray(group.urls) ? group.urls : [];
            const siteMatches = urls.length === 0 || urls.some((pat) => foxReplaceURLMatches(pat, href));
            (group.substitutions || []).forEach((rule, ruleIndex) => {
                if (!rule || rule.enabled === false || typeof rule.input !== "string") return;
                entries.push({
                    ruleId: `${groupIndex}:${ruleIndex}:${rule.inputType}:${rule.input}:${rule.output}`,
                    groupName: group.name,
                    groupIndex,
                    ruleIndex,
                    siteMatches,
                    rule
                });
            });
        });
        return entries;
    }

    function isNodeVisible(node) {
        const el = node && node.nodeType === Node.ELEMENT_NODE ? node : node && node.parentElement;
        if (!el || !el.isConnected) return false;
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) {
            return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function isIgnoredElement(el) {
        if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
        if (el.id === PANEL_ID || el.closest(`#${PANEL_ID}`)) return true;
        if (
            el.closest("script, style, noscript, textarea, input, select, option, code, pre, svg, canvas, video, audio")
        ) {
            return true;
        }
        return Boolean(el.closest('[contenteditable="true"], [role="textbox"]'));
    }

    function isBlockBoundaryElement(el) {
        if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
        if (
            /^(BR|HR|P|DIV|SECTION|ARTICLE|HEADER|FOOTER|ASIDE|MAIN|NAV|LI|UL|OL|BLOCKQUOTE|PRE|H[1-6]|TABLE|THEAD|TBODY|TR|TD|TH|CAPTION|FIGURE|FIGCAPTION)$/i.test(
                el.tagName
            )
        ) {
            return true;
        }
        const display = getComputedStyle(el).display;
        return display === "block" || display === "list-item" || display === "table-row" || display === "table-cell";
    }

    function collectVisibleTextSegments(root = document.body) {
        const segments = [];
        if (!root) return segments;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
            if (!node.nodeValue || !node.nodeValue.trim()) continue;
            if (isIgnoredElement(node.parentElement)) continue;
            if (!isNodeVisible(node)) continue;
            segments.push({ node, text: node.nodeValue });
        }
        return segments;
    }

    function buildTextRuns(segments) {
        const runs = [];
        let currentText = "";
        let currentSegments = [];
        let lastNode = null;

        const flush = () => {
            if (currentSegments.length > 0 && currentText.trim()) {
                runs.push({
                    text: currentText,
                    segments: currentSegments
                });
            }
            currentText = "";
            currentSegments = [];
        };

        const hasBlockBoundaryBetween = (prevNode, nextNode) => {
            if (!prevNode || !nextNode) return false;
            let anc = prevNode.parentElement;
            while (anc && anc !== document.body) {
                if (isBlockBoundaryElement(anc) && !anc.contains(nextNode)) {
                    let cur = anc;
                    while (cur && cur.parentElement && !cur.parentElement.contains(nextNode)) {
                        if (isBlockBoundaryElement(cur.parentElement)) return true;
                        cur = cur.parentElement;
                    }
                    return true;
                }
                anc = anc.parentElement;
            }
            return false;
        };

        for (const seg of segments) {
            if (lastNode && hasBlockBoundaryBetween(lastNode, seg.node)) {
                flush();
            }
            currentText += seg.text;
            currentSegments.push(seg);
            lastNode = seg.node;
        }
        flush();
        return runs;
    }

    function extractPageTextSegments(root = document.body) {
        const rawSegments = collectVisibleTextSegments(root);
        const segments = buildTextRuns(rawSegments);
        return {
            segments,
            text: segments.map((s) => s.text).join("\n")
        };
    }

    function endsWithSentenceBoundary(text) {
        const trimmed = String(text || "").replace(/[ \t"'“”‘’)\]}—–-]+$/, "");
        if (!trimmed) return false;
        const lastCh = trimmed[trimmed.length - 1];
        if (lastCh === "\n" || lastCh === "\r" || lastCh === "!" || lastCh === "?" || lastCh === "…") {
            return true;
        }
        if (lastCh === ".") {
            if (trimmed.endsWith("...")) return true;
            const beforeDot = trimmed.slice(0, -1);
            const prevWordMatch = beforeDot.match(/([\p{L}]+)$/u);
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

    function isSentenceStartPosition(text, startPos, options = {}) {
        let i = startPos - 1;
        while (i >= 0 && /[ \t"'“”‘’(\[{<—–-]/.test(text[i])) {
            i--;
        }
        if (i < 0) {
            if (options.precededBySentenceBoundary === true || options.isFirstRun === true) {
                return true;
            }
            return options.atBlockBoundary === true ? false : true;
        }
        const ch = text[i];
        if (ch === "\n" || ch === "\r" || ch === "!" || ch === "?" || ch === "…") {
            return true;
        }
        if (ch === ".") {
            if (i >= 2 && text.slice(i - 2, i + 1) === "...") {
                return true;
            }
            const beforeDot = text.slice(0, i);
            const prevWordMatch = beforeDot.match(/([\p{L}]+)$/u);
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

    function collectLowercaseEvidence(text, evidenceSet = new Map()) {
        const snapshot = String(text || "");
        const words = [...snapshot.matchAll(/\b[\p{Ll}][\p{L}\p{M}\p{N}'’-]*\b/gu)];
        const addEvidence = (value) => {
            const cleaned = String(value || "")
                .trim()
                .replace(/[’‘]/g, "'")
                .replace(/(?:'s|s')$/i, "");
            if (!cleaned) return;
            const key = cleaned.toLowerCase();
            if (evidenceSet instanceof Map) {
                evidenceSet.set(key, (evidenceSet.get(key) || 0) + 1);
            } else if (evidenceSet instanceof Set) {
                evidenceSet.add(key);
            }
        };

        // Count lowercase words and contiguous two-/three-word phrases. This
        // records phrases even when they are preceded by another lowercase word.
        for (let i = 0; i < words.length; i++) {
            addEvidence(words[i][0]);
            let phrase = words[i][0];
            for (let length = 2; length <= 3 && i + length <= words.length; length++) {
                const previous = words[i + length - 2];
                const next = words[i + length - 1];
                const gap = snapshot.slice(previous.index + previous[0].length, next.index);
                if (!/^\s+$/.test(gap)) break;
                phrase += ` ${next[0]}`;
                addEvidence(phrase);
            }
        }
        return evidenceSet;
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
            const atSentenceStart = isSentenceStartPosition(snapshot, match.index, options);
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
            if (diagnostics) diagnostics.push(occurrence);
            if (occurrence.accepted) occurrences.push(occurrence);
        }
        return occurrences;
    }

    const scannedTextNodeIds = new WeakMap();
    let nextScannedTextNodeId = 1;

    function getScannedTextNodeId(node) {
        if (!node || (typeof node !== "object" && typeof node !== "function")) return 0;
        let nodeId = scannedTextNodeIds.get(node) || 0;
        if (!nodeId) {
            nodeId = nextScannedTextNodeId++;
            scannedTextNodeIds.set(node, nodeId);
        }
        return nodeId;
    }

    function getOccurrenceScanKey(occurrence) {
        const snapshot = String(occurrence && occurrence.textSnapshot ? occurrence.textSnapshot : "");
        const startPos = Number.isFinite(occurrence && occurrence.startPos) ? occurrence.startPos : 0;
        const endPos = Number.isFinite(occurrence && occurrence.endPos) ? occurrence.endPos : startPos;
        const phrase = String(occurrence && occurrence.phrase ? occurrence.phrase : "");
        const node = occurrence && occurrence.sourceNode;
        const nodeId = getScannedTextNodeId(node);
        return `${nodeId}:${snapshot.length}:${startPos}:${endPos}:${phrase}`;
    }

    function meaningfulTokens(phrase) {
        const rawParts = String(phrase || "")
            .trim()
            .split(/\s+/)
            .filter(Boolean);
        const tokens = [];
        for (let i = 0; i < rawParts.length; i++) {
            let token = rawParts[i];
            if (/^[A-Z][a-z]+['’]s$/.test(token)) {
                token = token.slice(0, -2);
            } else if (/^[A-Z][a-z]+s['’]$/.test(token)) {
                token = token.slice(0, -1);
            }
            const clean = token.replace(/^(?:[’‘"“'(\[<{]+)|(?:[’‘"“')\]}>.,!?;:]+)$/g, "");
            if (!clean) continue;
            if (clean.length <= 1 && !/^[A-Z]$/.test(clean)) continue;
            if (/^(?:of|the|and|or|in|on|at|to|for|with|by|from)$/i.test(clean)) {
                if (tokens.length > 0 && i < rawParts.length - 1) {
                    tokens.push(clean.toLowerCase());
                }
                continue;
            }
            tokens.push(clean);
        }
        while (tokens.length > 0 && /^(?:of|the|and|or|in|on|at|to|for|with|by|from)$/i.test(tokens[0])) {
            tokens.shift();
        }
        while (
            tokens.length > 0 &&
            /^(?:of|the|and|or|in|on|at|to|for|with|by|from)$/i.test(tokens[tokens.length - 1])
        ) {
            tokens.pop();
        }
        return tokens;
    }

    function normalizeNameIdentity(phrase) {
        return String(phrase || "")
            .normalize("NFKD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase()
            .replace(/[’‘']/g, "")
            .replace(/[^a-z0-9]+/g, " ")
            .trim();
    }

    function hasPositionalCapitalizationEvidence(candidate, lowercaseEvidence) {
        const tokens = candidate.normalizedTokens || [];
        if (!tokens.length) return false;

        const phrase = String(candidate.phrase || "")
            .trim()
            .toLowerCase();
        const capitalizedCount = (candidate.sourceOccurrences || []).length;
        const lowercaseCount =
            lowercaseEvidence instanceof Map
                ? lowercaseEvidence.get(phrase) || 0
                : lowercaseEvidence instanceof Set && lowercaseEvidence.has(phrase)
                  ? 1
                  : 0;

        // A lowercase typo or isolated lowercase use must not erase a recurring name.
        // Only treat sentence-initial capitalization as positional when the exact
        // lowercase phrase occurs more often than the capitalized candidate.
        return lowercaseCount > capitalizedCount;
    }

    function isSentenceStartOnlyCandidate(candidate, lowercaseEvidence) {
        const occs = candidate.sourceOccurrences || [];
        if (!occs.length) return false;
        const hasNonSentenceStartOccurrence = occs.some((occ) => !occ.atSentenceStart);
        if (hasNonSentenceStartOccurrence) {
            return false;
        }
        return hasPositionalCapitalizationEvidence(candidate, lowercaseEvidence);
    }

    function applyEarlyRarityFilter(candidates) {
        // Candidate discovery must retain rare and one-off proper names.
        return Array.isArray(candidates) ? candidates : [];
    }

    function normalizeManualFilterEntry(value) {
        return String(value || "")
            .normalize("NFKC")
            .toLowerCase()
            .replace(/[^\p{L}\p{N}]+/gu, " ")
            .trim();
    }

    function isManuallyFilteredCandidate(candidate) {
        const candidateText = normalizeManualFilterEntry(candidate && candidate.phrase);
        if (!candidateText) return false;
        const paddedCandidate = ` ${candidateText} `;
        const entries = Array.isArray(state.settings.filterWords) ? state.settings.filterWords : [];
        return entries.some((entry) => {
            const normalizedEntry = normalizeManualFilterEntry(entry);
            return normalizedEntry && paddedCandidate.includes(` ${normalizedEntry} `);
        });
    }

    const STANDALONE_TITLE_PHRASES = new Set(["young master", "elder"]);

    function processCandidates(occurrences, lowercaseEvidence = new Map()) {
        const phraseMap = new Map();
        for (const occ of occurrences) {
            const phrase = String(occ.phrase || "").trim();
            if (!phrase) continue;
            if (!/[\p{Lu}]/u.test(phrase)) continue;

            const tokens = meaningfulTokens(phrase);
            if (!tokens.length) continue;
            const displayPhrase = tokens.join(" ");
            if (!/[\p{Lu}]/u.test(displayPhrase)) continue;
            if (STANDALONE_TITLE_PHRASES.has(normalizeNameIdentity(displayPhrase))) continue;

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
        const filteredBySentenceStart = [...phraseMap.values()].filter(
            (cand) => !isSentenceStartOnlyCandidate(cand, lowercaseEvidence)
        );
        const filteredByManualWords = filteredBySentenceStart.filter((cand) => !isManuallyFilteredCandidate(cand));
        // Keep one-off proper-name candidates; rarity is useful for sorting,
        // but must not silently remove legitimate names from the discovery list.
        return calculateCandidateCounts(filteredByManualWords);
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

    function escapeRegExp(str) {
        return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    function koreanSyllableVariants(syllable) {
        const lower = syllable.toLowerCase();
        const variantMap = {
            ae: ["ae", "e"],
            e: ["e", "ae"],
            eo: ["eo", "o", "u", "uh"],
            eu: ["eu", "u"],
            ui: ["ui", "e", "yi"],
            ye: ["ye", "e"],
            yeo: ["yeo", "yo"],
            wa: ["wa", "oa"],
            wae: ["wae", "we"],
            oe: ["oe", "we"],
            wo: ["wo", "o"],
            we: ["we", "wae", "oe"],
            wi: ["wi", "ui"],
            yu: ["yu", "u"],
            ya: ["ya", "ia"],
            yo: ["yo", "io"],
            si: ["si", "shi"],
            ssi: ["ssi", "sshi"],
            ji: ["ji", "zi"],
            jji: ["jji", "zzi"],
            chi: ["chi", "ti"],
            k: ["k", "g"],
            g: ["g", "k"],
            t: ["t", "d"],
            d: ["d", "t"],
            p: ["p", "b"],
            b: ["b", "p"],
            r: ["r", "l"],
            l: ["l", "r"]
        };
        const results = new Set([syllable]);
        for (const [key, alts] of Object.entries(variantMap)) {
            if (lower.includes(key) && key.length >= 2) {
                for (const alt of alts) {
                    const replaced = lower.replace(key, alt);
                    if (syllable[0] === syllable[0].toUpperCase()) {
                        results.add(replaced[0].toUpperCase() + replaced.slice(1));
                    } else {
                        results.add(replaced);
                    }
                }
            }
        }
        return [...results];
    }

    function buildToken(token, koreanMode = false) {
        const cleaned = String(token || "").trim();
        if (!cleaned) return "";
        if (cleaned.includes("-")) {
            const parts = cleaned.split("-").filter(Boolean);
            const joined = parts.map((p) => buildToken(p, koreanMode)).join("[- ]?");
            return joined;
        }
        if (koreanMode) {
            const variants = koreanSyllableVariants(cleaned);
            if (variants.length > 1) {
                return `(?:${variants.map(escapeRegExp).join("|")})`;
            }
        }
        if (/^[A-Z][a-z]+$/.test(cleaned)) {
            return `[${cleaned[0]}${cleaned[0].toLowerCase()}]${escapeRegExp(cleaned.slice(1))}`;
        }
        return escapeRegExp(cleaned);
    }

    function generateRegexPatterns(rawInput, template = "Other") {
        const lines = String(rawInput || "")
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
        const generated = [];
        for (const line of lines) {
            const tokens = line.split(/\s+/).filter(Boolean);
            if (!tokens.length) continue;
            const koreanTokenPattern = (tok) => buildToken(tok, true);
            const tokenPattern = (tok) => buildToken(tok, false);

            if (template === "Korean") {
                if (tokens.length >= 2) {
                    const surname = buildToken(tokens[0], true);
                    const givenName = tokens.slice(1).map(koreanTokenPattern).join("[- ]?");
                    generated.push(`(?:${surname}[-\\s]?)?${givenName}`);
                } else {
                    generated.push(buildToken(tokens[0], true));
                }
                continue;
            }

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
                    if (cleaned.includes("-")) {
                        return cleaned.split("-").filter(Boolean).map(escapeRegExp).join("[- ]?");
                    }
                    return escapeRegExp(cleaned);
                };

                if (nameTokens.length >= 2) {
                    const surname = k2TokenPattern(nameTokens[0]);
                    const givenName = nameTokens.slice(1).map(k2TokenPattern).join("[- ]?");
                    const titlePattern = titleAlternatives.length
                        ? `(?:${titleAlternatives.map((title) => title.split(/\s+/).map(tokenPattern).join(" ")).join("|")}) `
                        : "";
                    const optionalTitle = titlePattern ? `(?:${titlePattern})?` : "";
                    generated.push(`(?<![a-z])(?:${optionalTitle}(?:${surname} )?${givenName})(?![a-z])`);
                } else {
                    generated.push(`(?<![a-z])(?:${nameTokens.map(k2TokenPattern).join("[- ]?")})(?![a-z])`);
                }
                continue;
            }

            if (template === "Japanese") {
                if (tokens.length >= 2) {
                    const family = tokenPattern(tokens[0]);
                    const given = tokenPattern(tokens[tokens.length - 1]);
                    generated.push(`(?:${family}\\s+)?${given}(?:-(?:san|kun|chan|sama|sensei|senpai|dono))?`);
                } else {
                    generated.push(`${tokenPattern(tokens[0])}(?:-(?:san|kun|chan|sama|sensei|senpai|dono))?`);
                }
                continue;
            }

            if (template === "Japanese 2") {
                const honorifics = "(?:-san|-kun|-chan|-sama|-sensei|-senpai|-dono)?";
                if (tokens.length >= 2) {
                    const family = tokenPattern(tokens[0]);
                    const given = tokenPattern(tokens[tokens.length - 1]);
                    generated.push(`(?:${family}\\s+${given}|${given}\\s+${family}|${given})${honorifics}`);
                } else {
                    generated.push(`${tokenPattern(tokens[0])}${honorifics}`);
                }
                continue;
            }

            if (tokens.length >= 2) {
                const first = tokenPattern(tokens[0]);
                const last = tokenPattern(tokens[tokens.length - 1]);
                const middle = tokens
                    .slice(1, -1)
                    .map((t) => `(?:${tokenPattern(t)}\\s+)?`)
                    .join("");
                generated.push(`(?:${first}\\s+${middle})?${last}`);
            } else {
                generated.push(tokenPattern(tokens[0]));
            }
        }
        return [...new Set(generated)].join("|");
    }

    function updateRegexPreview() {
        const editor = document.getElementById("fr-candidate-editor");
        const preview = document.getElementById("fr-regex-preview");
        if (!editor || !preview) return;
        preview.value = generateRegexPatterns(editor.value, state.settings.activeTemplate || "Other");
    }

    // ---------------------------------------------------------------------
    // FoxReplace matching and discovery helpers
    // ---------------------------------------------------------------------

    function compileFoxReplaceRule(rule) {
        const input = String(rule.input || "");
        const sensitive = Boolean(rule.caseSensitive);
        const inputType = rule.inputType || "text";
        const flags = sensitive ? "gu" : "giu";

        if (inputType === "regexp") {
            return new RegExp(input, flags);
        }
        if (inputType === "wholewords") {
            const escaped = escapeRegExp(input);
            return new RegExp(`(?<![A-Za-z0-9_])(?:${escaped})(?![A-Za-z0-9_])`, flags);
        }
        const escaped = escapeRegExp(input);
        return new RegExp(escaped, flags);
    }

    function getCandidateFoxReplaceTokenCount(candidate, rule, text, matchMode = "input") {
        try {
            const normalize = (val) =>
                String(val || "")
                    .normalize("NFKC")
                    .replace(/\s+/g, " ")
                    .trim();
            const phrase = String(candidate.phrase || "");
            const left = normalize(phrase);
            const right = normalize(text);

            if (matchMode === "output") {
                const equal = rule.caseSensitive === true ? left === right : left.toLowerCase() === right.toLowerCase();
                return equal ? (phrase.match(/[A-Za-z0-9_]+/g) || []).length : 0;
            }

            const inputType = rule.inputType || "text";
            const flags = rule.caseSensitive === true ? "u" : "iu";

            if (inputType === "regexp") {
                const rx = new RegExp(text, flags);
                const m = left.match(rx);
                if (!m) return 0;
                const matchedText = m[0] || left;
                return (matchedText.match(/[A-Za-z0-9_]+/g) || []).length;
            }

            if (inputType === "wholewords") {
                const escaped = escapeRegExp(right);
                const wordRx = new RegExp(`(?<![A-Za-z0-9_])(?:${escaped})(?![A-Za-z0-9_])`, flags);
                if (!wordRx.test(left)) return 0;
                return (right.match(/[A-Za-z0-9_]+/g) || []).length;
            }

            const hay = rule.caseSensitive === true ? left : left.toLowerCase();
            const needle = rule.caseSensitive === true ? right : right.toLowerCase();
            if (!hay.includes(needle)) return 0;
            return (right.match(/[A-Za-z0-9_]+/g) || []).length;
        } catch {
            return 0;
        }
    }

    function getCandidateFoxReplaceMatches(candidate) {
        const rules = state.pageMatchedFoxReplaceRules || [];
        const phrase = String(candidate.phrase || "").trim();

        if (!phrase) return [];

        const matchInput = (value, entry) =>
            getCandidateFoxReplaceTokenCount({ phrase: String(value || "") }, entry.rule, entry.rule.input, "input");

        const matchOutput = (value, entry) =>
            getCandidateFoxReplaceTokenCount({ phrase: String(value || "") }, entry.rule, entry.rule.output, "output");

        const directMatches = rules
            .map((entry) => ({
                entry,
                tokenCount: matchInput(phrase, entry)
            }))
            .filter((item) => item.tokenCount > 0)
            .sort(
                (a, b) =>
                    b.tokenCount - a.tokenCount ||
                    a.entry.groupIndex - b.entry.groupIndex ||
                    a.entry.ruleIndex - b.entry.ruleIndex
            )
            .map((item) => ({
                ...item.entry,
                relation: "direct",
                depth: 0
            }));

        const matches = [...directMatches];
        const seenRuleIds = new Set(matches.map((m) => m.ruleId));

        for (const entry of rules) {
            if (seenRuleIds.has(entry.ruleId)) continue;
            const outputTokenCount = matchOutput(phrase, entry);
            if (outputTokenCount > 0) {
                seenRuleIds.add(entry.ruleId);
                matches.push({
                    ...entry,
                    relation: "output",
                    depth: 0
                });
            }
        }

        const frontier = matches
            .map((m) => m.rule.output)
            .filter((val) => typeof val === "string" && val.trim().length > 0);
        const visitedOutputs = new Set([phrase]);
        let depth = 1;

        while (frontier.length > 0 && depth <= 4) {
            const nextFrontier = [];
            for (const currentValue of frontier) {
                const normVal = currentValue;
                if (visitedOutputs.has(normVal)) continue;
                visitedOutputs.add(normVal);

                for (const entry of rules) {
                    if (seenRuleIds.has(entry.ruleId)) continue;
                    const chainTokenCount = matchInput(currentValue, entry);
                    if (chainTokenCount > 0) {
                        seenRuleIds.add(entry.ruleId);
                        matches.push({
                            ...entry,
                            relation: "chain",
                            depth
                        });
                        if (typeof entry.rule.output === "string" && entry.rule.output.trim()) {
                            nextFrontier.push(entry.rule.output);
                        }
                    }
                }
            }
            frontier.length = 0;
            frontier.push(...nextFrontier);
            depth++;
        }

        const outputOwners = matches
            .map((match) => ({
                rule: match.rule,
                output: String(match.rule.output || "").trim()
            }))
            .filter((owner) => owner.output);

        for (const entry of rules) {
            if (seenRuleIds.has(entry.ruleId)) continue;
            const output = String(entry.rule.output || "").trim();
            if (!output) continue;
            const hasDuplicateOutput = outputOwners.some((owner) => {
                if (owner.rule.caseSensitive === true && entry.rule.caseSensitive === true) {
                    return owner.output === output;
                }
                return owner.output.toLowerCase() === output.toLowerCase();
            });
            if (hasDuplicateOutput) {
                seenRuleIds.add(entry.ruleId);
                matches.push({
                    ...entry,
                    relation: "duplicate-output",
                    depth: 0
                });
            }
        }

        return matches;
    }

    function getDiscoveryCandidates(candidates) {
        if (!Array.isArray(candidates) || !candidates.length) return [];

        const getCount = (cand) => cand.phraseCount ?? cand.occurrences ?? 0;
        const compareByCountDesc = (a, b) =>
            getCount(b) - getCount(a) ||
            (a.firstPos ?? 0) - (b.firstPos ?? 0) ||
            String(a.phrase || "").localeCompare(String(b.phrase || ""));

        if (!state.settings.discoverySortActive) {
            return [...candidates].sort(compareByCountDesc).map((member, idx) => ({
                ...member,
                familyId: `flat-${idx}`
            }));
        }

        const getTokens = (cand) => {
            if (Array.isArray(cand.normalizedTokens) && cand.normalizedTokens.length) {
                return cand.normalizedTokens.map((t) => String(t).toLowerCase());
            }
            return String(cand.phrase || "")
                .toLowerCase()
                .split(/\s+/)
                .filter(Boolean);
        };

        const parent = candidates.map((_, idx) => idx);
        const find = (x) => {
            while (parent[x] !== x) {
                parent[x] = parent[parent[x]];
                x = parent[x];
            }
            return x;
        };
        const union = (a, b) => {
            const ra = find(a);
            const rb = find(b);
            if (ra !== rb) parent[rb] = ra;
        };

        const tokenToIndices = new Map();
        candidates.forEach((cand, idx) => {
            const toks = new Set(getTokens(cand));
            for (const tok of toks) {
                if (!tokenToIndices.has(tok)) tokenToIndices.set(tok, []);
                tokenToIndices.get(tok).push(idx);
            }
        });

        for (const indices of tokenToIndices.values()) {
            for (let i = 1; i < indices.length; i++) {
                union(indices[0], indices[i]);
            }
        }

        const groupsByRoot = new Map();
        candidates.forEach((cand, idx) => {
            const root = find(idx);
            if (!groupsByRoot.has(root)) groupsByRoot.set(root, []);
            groupsByRoot.get(root).push(cand);
        });

        const groups = [...groupsByRoot.entries()].map(([rootKey, members], idx) => {
            const sortedMembers = [...members].sort(compareByCountDesc);
            return sortedMembers.map((member) => ({
                ...member,
                familyId: `family-${rootKey}-${idx}`
            }));
        });
        groups.sort((a, b) => compareByCountDesc(a[0], b[0]));
        return groups.flat();
    }

    // ---------------------------------------------------------------------
    // Pre-render classification & two-table layout
    // ---------------------------------------------------------------------

    function isSecondaryMatchRelation(relation) {
        return relation === "chain" || relation === "output" || relation === "duplicate-output";
    }

    function partitionCandidatesForTables(candidates) {
        const primaryCandidates = [];
        const secondaryCandidates = [];

        for (const cand of candidates) {
            const matches = getVisibleFoxReplaceMatches(getCandidateFoxReplaceMatches(cand));
            const seenInPrimary = new Set();
            const seenInSecondary = new Set();
            const directMatches = [];
            const secondaryMatches = [];

            for (const m of matches) {
                const matchKey = `${m.ruleId}:${m.relation}:${m.depth ?? 0}`;
                if (m.relation === "direct") {
                    if (!seenInPrimary.has(matchKey)) {
                        seenInPrimary.add(matchKey);
                        directMatches.push(m);
                    }
                } else if (isSecondaryMatchRelation(m.relation)) {
                    if (!seenInSecondary.has(matchKey)) {
                        seenInSecondary.add(matchKey);
                        secondaryMatches.push(m);
                    }
                }
            }

            if (directMatches.length > 0) {
                primaryCandidates.push({
                    ...cand,
                    _resolvedMatches: directMatches
                });
            }

            if (secondaryMatches.length > 0) {
                secondaryCandidates.push({
                    ...cand,
                    _resolvedMatches: secondaryMatches
                });
            }
        }

        return { primaryCandidates, secondaryCandidates };
    }

    function getVisibleFoxReplaceMatches(matches) {
        return matches;
    }

    function renderCandidateTableBody(tbody, candidates, emptyMessage, includeRelationCol = false) {
        if (!tbody) return;
        tbody.innerHTML = "";
        const colSpan = includeRelationCol ? 10 : 9;

        if (!candidates.length) {
            tbody.innerHTML = `<tr><td colspan="${colSpan}" style="text-align:center;color:#888;padding:15px;">${emptyMessage}</td></tr>`;
            return;
        }

        const columns = includeRelationCol
            ? ["group", "replace", "with", "type", "case", "rel", "status"]
            : ["group", "replace", "with", "type", "case", "status"];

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
            const matches = Array.isArray(cand._resolvedMatches)
                ? cand._resolvedMatches
                : getVisibleFoxReplaceMatches(getCandidateFoxReplaceMatches(cand));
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
                    const siteWarning = match.siteMatches
                        ? ""
                        : " [Site mismatch warning: rule does not match this site]";
                    regexButton.title = `${relationship}${siteWarning}`;
                    regexButton.style.cssText =
                        "display:inline-block;border:0;background:transparent;color:inherit;padding:0;text-align:left;max-width:280px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;vertical-align:middle;cursor:pointer;";
                    if (!match.siteMatches) regexButton.style.color = "#f44336";
                    regexCell.appendChild(regexButton);
                    addCell(tr, rule.output, rule.output, "fr-rule-text");
                    addCell(tr, type);
                    addCell(tr, rule.caseSensitive ? "Y" : "N");
                    if (includeRelationCol) {
                        const relLabel =
                            match.relation === "direct"
                                ? "Direct"
                                : match.relation === "chain"
                                  ? `Chain ${match.depth}`
                                  : match.relation === "output"
                                    ? "Output"
                                    : "Duplicate Output";
                        addCell(tr, relLabel, `${relationship}${siteWarning}`);
                    }
                    const statusCell = document.createElement("td");
                    statusCell.textContent = match.siteMatches ? "●" : "⚠";
                    statusCell.style.color = match.siteMatches ? "#4caf50" : "#f44336";
                    statusCell.title = match.siteMatches
                        ? "Rule matches this page and the site is allowed"
                        : "Site mismatch warning: rule matches this page, but site restrictions do not match";
                    statusCell.style.textAlign = "center";
                    tr.appendChild(statusCell);
                } else {
                    addCell(tr, "", "", "fr-group-cell");
                    const emptyReplaceCell = document.createElement("td");
                    emptyReplaceCell.className = "fr-replace-text";
                    tr.appendChild(emptyReplaceCell);
                    columns.slice(2).forEach(() => addCell(tr, ""));
                }
                tbody.appendChild(tr);
            });
        }
    }

    function updateDiscoverySortButtonUI() {
        const btn = document.getElementById("fr-discovery-sort");
        if (!btn) return;
        const active = Boolean(state.settings.discoverySortActive);
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
        btn.title = active
            ? "Discovery Sort ON (grouped by shared name tokens) — click to switch to frequency sort"
            : "Discovery Sort OFF (sorted by frequency only) — click to group related name families";
    }

    function renderRows() {
        const primaryTbody = document.getElementById("fr-rows");
        const secondaryTbody = document.getElementById("fr-chain-dup-rows");
        if (!primaryTbody && !secondaryTbody) return;

        const orderedCandidates = getDiscoveryCandidates(state.currentCandidates);
        const { primaryCandidates, secondaryCandidates } = partitionCandidatesForTables(orderedCandidates);

        const primaryCountEl = document.getElementById("fr-primary-count");
        const secondaryCountEl = document.getElementById("fr-secondary-count");
        if (primaryCountEl) primaryCountEl.textContent = String(primaryCandidates.length);
        if (secondaryCountEl) secondaryCountEl.textContent = String(secondaryCandidates.length);

        renderCandidateTableBody(primaryTbody, primaryCandidates, "No direct FoxReplace matches found.", false);
        renderCandidateTableBody(secondaryTbody, secondaryCandidates, "No chain matches or output duplicates.", true);
    }

    function renderAccumulatedScan() {
        state.currentCandidates = processCandidates(state.accumulatedOccurrences, state.accumulatedLowercaseEvidence);
        state.pageMatchedFoxReplaceRules = getPageMatchedFoxReplaceRules();
        renderRows();
    }

    function runScan(root = document.body) {
        if (state.isScanning) return;
        state.isScanning = true;
        try {
            const extracted = extractPageTextSegments(root);
            const existingKeys = new Set(state.accumulatedOccurrences.map(getOccurrenceScanKey));
            const newOccurrences = [];
            let position = state.accumulatedOccurrences.length;

            let prevRunEndedWithSentenceBoundary = true;
            for (let runIdx = 0; runIdx < extracted.segments.length; runIdx++) {
                const run = extracted.segments[runIdx];
                const runNodes = run.segments.map((segment) => segment.node);
                const evidenceKey = `${getScannedTextNodeId(runNodes[0])}:${run.text}`;
                if (!state.lowercaseEvidenceScanKeys.has(evidenceKey)) {
                    collectLowercaseEvidence(run.text, state.accumulatedLowercaseEvidence);
                    state.lowercaseEvidenceScanKeys.add(evidenceKey);
                }
                const runOptions = {
                    isFirstRun: runIdx === 0,
                    precededBySentenceBoundary: prevRunEndedWithSentenceBoundary,
                    atBlockBoundary: runIdx > 0 && !prevRunEndedWithSentenceBoundary
                };
                const occurrences = extractOccurrences(run.text, runNodes[0] || null, runOptions);
                for (const occurrence of occurrences) {
                    occurrence.sourceNodes = runNodes;
                    const scanKey = getOccurrenceScanKey(occurrence);
                    if (existingKeys.has(scanKey)) continue;
                    existingKeys.add(scanKey);
                    occurrence.scanKey = scanKey;
                    occurrence.position = position++;
                    newOccurrences.push(occurrence);
                }
                prevRunEndedWithSentenceBoundary = endsWithSentenceBoundary(run.text);
            }

            if (newOccurrences.length > 0) {
                state.accumulatedOccurrences.push(...newOccurrences);
            }
            renderAccumulatedScan();
        } finally {
            state.isScanning = false;
        }
    }

    function importFoxReplaceJSONFile(file) {
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const parsed = JSON.parse(String(reader.result || "{}"));
                const saved = saveFoxReplaceDatabase(parsed);
                const totalRules = saved.groups.reduce(
                    (sum, g) => sum + (Array.isArray(g.substitutions) ? g.substitutions.length : 0),
                    0
                );
                console.info(`[WNC] Imported ${saved.groups.length} FoxReplace groups (${totalRules} rules).`);
                state.pageMatchedFoxReplaceRules = getPageMatchedFoxReplaceRules();
                renderRows();
            } catch (error) {
                console.error("[WNC] Failed to import FoxReplace JSON:", error);
            }
        };
        reader.readAsText(file);
    }

    function ensureFoxReplaceFilePicker() {
        if (state.foxReplaceFilePicker && state.foxReplaceFilePicker.isConnected) {
            return state.foxReplaceFilePicker;
        }
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".json,application/json";
        input.style.display = "none";
        input.addEventListener("change", () => {
            const file = input.files && input.files[0];
            if (file) importFoxReplaceJSONFile(file);
            input.value = "";
        });
        (document.body || document.documentElement).appendChild(input);
        state.foxReplaceFilePicker = input;
        return input;
    }

    function applyPanelPosition(panel) {
        if (!panel) return;
        const pos = state.settings.panelPos || {};
        panel.style.top = `${Number.isFinite(pos.top) ? pos.top : 24}px`;
        if (Number.isFinite(pos.left)) {
            panel.style.left = `${pos.left}px`;
            panel.style.right = "auto";
        } else {
            panel.style.right = `${Number.isFinite(pos.right) ? pos.right : 24}px`;
            panel.style.left = "auto";
        }
    }

    function setupDrag(panel, handle) {
        if (state.dragController && typeof state.dragController.destroy === "function") {
            state.dragController.destroy();
        }
        let dragging = false;
        let startX = 0;
        let startY = 0;
        let origLeft = 0;
        let origTop = 0;

        const onMouseDown = (event) => {
            if (event.button !== 0 || event.target.closest("button, input, select, textarea")) return;
            dragging = true;
            const rect = panel.getBoundingClientRect();
            startX = event.clientX;
            startY = event.clientY;
            origLeft = rect.left;
            origTop = rect.top;
            panel.style.left = `${origLeft}px`;
            panel.style.top = `${origTop}px`;
            panel.style.right = "auto";
            document.body.style.userSelect = "none";
        };

        const onMouseMove = (event) => {
            if (!dragging) return;
            const nextLeft = Math.max(0, origLeft + (event.clientX - startX));
            const nextTop = Math.max(0, origTop + (event.clientY - startY));
            panel.style.left = `${nextLeft}px`;
            panel.style.top = `${nextTop}px`;
        };

        const onMouseUp = () => {
            if (!dragging) return;
            dragging = false;
            document.body.style.userSelect = "";
            const rect = panel.getBoundingClientRect();
            state.settings.panelPos = {
                top: Math.round(rect.top),
                left: Math.round(rect.left),
                right: null
            };
            saveSettings();
        };

        handle.addEventListener("mousedown", onMouseDown);
        document.addEventListener("mousemove", onMouseMove);
        document.addEventListener("mouseup", onMouseUp);

        state.dragController = {
            destroy() {
                handle.removeEventListener("mousedown", onMouseDown);
                document.removeEventListener("mousemove", onMouseMove);
                document.removeEventListener("mouseup", onMouseUp);
            }
        };
    }

    function ensurePanel() {
        let panel = document.getElementById(PANEL_ID);
        if (panel) return panel;

        panel = document.createElement("div");
        panel.id = PANEL_ID;
        panel.innerHTML = `
        <style>
            #${PANEL_ID} {
                position: fixed;
                top: 24px;
                right: 24px;
                z-index: 2147483647;
                width: 980px;
                max-width: calc(100vw - 24px);
                max-height: calc(100vh - 32px);
                background: #181a1f;
                color: #e6e9ef;
                border: 1px solid #2e333d;
                border-radius: 8px;
                box-shadow: 0 10px 30px rgba(0, 0, 0, 0.55);
                font: 12px/1.4 Arial, sans-serif;
                display: flex;
                flex-direction: column;
                overflow: hidden;
            }
            #${PANEL_ID}.minimized .fr-body {
                display: none;
            }
            #${PANEL_ID} .fr-header {
                display: flex;
                align-items: center;
                gap: 6px;
                padding: 8px 10px;
                background: #20232a;
                border-bottom: 1px solid #2e333d;
                cursor: move;
                user-select: none;
            }
            #${PANEL_ID} .fr-title {
                font-weight: 700;
                font-size: 13px;
                margin-right: auto;
            }
            #${PANEL_ID} .fr-discovery-btn {
                display: inline-flex;
                align-items: center;
                padding: 2px 7px;
                border: 1px solid #3c4352;
                border-radius: 3px;
                background: #2b303b;
                color: #b8beca;
                font: 11px/1.2 Arial, sans-serif;
                cursor: pointer;
            }
            #${PANEL_ID} .fr-discovery-btn.active {
                border-color: #4c6b9a;
                background: #222c3a;
                color: #8ab4f8;
            }
            #${PANEL_ID} button {
                background: #2b303b;
                color: #e6e9ef;
                border: 1px solid #3c4352;
                border-radius: 4px;
                padding: 3px 8px;
                cursor: pointer;
                font-size: 12px;
            }
            #${PANEL_ID} button:hover {
                background: #363c4a;
            }
            #${PANEL_ID} .fr-body {
                display: flex;
                flex-direction: column;
                min-height: 0;
                flex: 1;
            }
            #${PANEL_ID} .fr-editor-row {
                display: flex;
                gap: 6px;
                padding: 8px 10px;
                border-bottom: 1px solid #2a2e37;
                background: #1c1f26;
            }
            #${PANEL_ID} .fr-editor-row input {
                flex: 1;
                background: #121418;
                color: #e6e9ef;
                border: 1px solid #363c4a;
                border-radius: 4px;
                padding: 5px 8px;
                font-family: Consolas, monospace;
                font-size: 12px;
            }
            #${PANEL_ID} .fr-templates {
                display: flex;
                flex-wrap: wrap;
                gap: 5px;
                padding: 6px 10px;
                border-bottom: 1px solid #2a2e37;
                background: #1b1e24;
            }
            #${PANEL_ID} .fr-filter-editor {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                margin-right: 4px;
            }
            #${PANEL_ID} .fr-filter-editor input {
                width: 118px;
                min-width: 90px;
                background: #121418;
                color: #e6e9ef;
                border: 1px solid #363c4a;
                border-radius: 4px;
                padding: 4px 6px;
                font: 11px Arial, sans-serif;
            }
            #${PANEL_ID} .fr-filter-editor button {
                padding: 3px 6px;
            }
            #${PANEL_ID} .fr-filter-chip {
                display: inline-flex;
                align-items: center;
                gap: 3px;
                padding: 2px 5px;
                border: 1px solid #414957;
                border-radius: 10px;
                background: #252a33;
                color: #cbd3df;
                font-size: 10px;
                white-space: nowrap;
            }
            #${PANEL_ID} .fr-filter-chip button {
                border: 0;
                padding: 0 2px;
                background: transparent;
                color: #e6a0a0;
                font-size: 11px;
                line-height: 1;
            }
            #${PANEL_ID} .fr-templates button.active {
                background: #3b6ea5;
                border-color: #5b92cf;
                color: #fff;
            }
            #${PANEL_ID} .fr-regex-preview-row {
                display: flex;
                gap: 6px;
                padding: 6px 10px;
                border-bottom: 1px solid #2a2e37;
                background: #191c22;
            }
            #${PANEL_ID} .fr-regex-preview-row input {
                flex: 1;
                background: #121418;
                color: #9cdcfe;
                border: 1px solid #323846;
                border-radius: 4px;
                padding: 4px 8px;
                font-family: Consolas, monospace;
                font-size: 12px;
            }
            #${PANEL_ID} .fr-tables-stack {
                overflow: auto;
                max-height: 460px;
                flex: 1;
                display: flex;
                flex-direction: column;
                gap: 10px;
                padding: 8px 10px 10px;
            }
            #${PANEL_ID} .fr-section-heading {
                display: flex;
                align-items: center;
                justify-content: space-between;
                font-size: 11px;
                font-weight: 700;
                color: #c7cedb;
                padding: 4px 6px;
                background: #20242c;
                border: 1px solid #2d323d;
                border-radius: 4px;
            }
            #${PANEL_ID} .fr-tablewrap {
                overflow: auto;
                max-height: 220px;
                border: 1px solid #2a2e37;
                border-radius: 4px;
            }
            #${PANEL_ID} table {
                width: 100%;
                border-collapse: collapse;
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
            #${PANEL_ID} th, #${PANEL_ID} td {
                border-bottom: 1px solid #262a32;
                padding: 5px 6px;
                text-align: left;
                vertical-align: top;
            }
            #${PANEL_ID} td.fr-rule-text {
                max-width: 220px;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
        </style>
        <div class="fr-header" id="fr-drag-handle">
            <span class="fr-title">Webnovel Cleaner</span>
            <button id="fr-discovery-sort" type="button" class="fr-discovery-btn">Discovery Sort</button>
            <button id="fr-scan" title="Scan the page">🔍</button>
            <button id="fr-import-json" type="button" title="Import FoxReplace JSON">JSON</button>
            <button id="fr-empty" title="Clear accumulated scan data">🗑</button>
            <button id="fr-minimize" title="Minimize panel">−</button>
            <button id="fr-close" title="Close Panel">×</button>
        </div>
        <div class="fr-body">
            <div class="fr-editor-row">
                <input id="fr-candidate-editor" type="text" placeholder="Selected candidate / text for regex generation" />
            </div>
            <div class="fr-templates" id="fr-templates">
                <div class="fr-filter-editor" title="Manually exclude matching candidate words or phrases">
                    <input id="fr-filter-word" type="text" placeholder="Add filter word" aria-label="Word or phrase to filter" />
                    <button id="fr-filter-add" type="button" title="Add word or phrase to filter">Add</button>
                </div>
                <span id="fr-filter-list" style="display: contents;"></span>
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
            <div class="fr-tables-stack" id="fr-tablewrap">
                <div class="fr-section-heading">
                    <span>1. Candidate Matches</span>
                    <span id="fr-primary-count">0</span>
                </div>
                <div class="fr-tablewrap">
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

                <div class="fr-section-heading">
                    <span>2. Chain Matches &amp; Output Duplicates</span>
                    <span id="fr-secondary-count">0</span>
                </div>
                <div class="fr-tablewrap">
                    <table id="fr-chain-dup-table">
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
                                <th>Rel</th>
                                <th>St</th>
                            </tr>
                        </thead>
                        <tbody id="fr-chain-dup-rows"></tbody>
                    </table>
                </div>
            </div>
        </div>
        `;

        (document.body || document.documentElement).appendChild(panel);
        applyPanelPosition(panel);
        if (state.settings.minimized) panel.classList.add("minimized");
        setupDrag(panel, panel.querySelector("#fr-drag-handle"));
        updateDiscoverySortButtonUI();

        panel.querySelector("#fr-discovery-sort").addEventListener("click", () => {
            state.settings.discoverySortActive = !state.settings.discoverySortActive;
            saveSettings();
            updateDiscoverySortButtonUI();
            renderRows();
        });

        const templatesWrap = panel.querySelector("#fr-templates");
        const filterInput = panel.querySelector("#fr-filter-word");
        const filterList = panel.querySelector("#fr-filter-list");

        const renderManualFilterList = () => {
            filterList.replaceChildren();
            const words = Array.isArray(state.settings.filterWords) ? state.settings.filterWords : [];
            for (const word of words) {
                const chip = document.createElement("span");
                chip.className = "fr-filter-chip";
                const label = document.createElement("span");
                label.textContent = word;
                const remove = document.createElement("button");
                remove.type = "button";
                remove.textContent = "×";
                remove.title = `Remove ${word} from the filter`;
                remove.setAttribute("aria-label", `Remove ${word}`);
                remove.addEventListener("click", () => {
                    state.settings.filterWords = state.settings.filterWords.filter((item) => item !== word);
                    saveSettings();
                    renderManualFilterList();
                    state.currentCandidates = processCandidates(
                        state.accumulatedOccurrences,
                        state.accumulatedLowercaseEvidence
                    );
                    renderRows();
                });
                chip.append(label, remove);
                filterList.appendChild(chip);
            }
        };

        const addManualFilterWord = () => {
            const value = String(filterInput.value || "").trim();
            const normalized = normalizeManualFilterEntry(value);
            if (!normalized) return;
            const existing = new Set(state.settings.filterWords.map(normalizeManualFilterEntry));
            if (!existing.has(normalized)) {
                state.settings.filterWords.push(value);
                saveSettings();
                renderManualFilterList();
                state.currentCandidates = processCandidates(
                    state.accumulatedOccurrences,
                    state.accumulatedLowercaseEvidence
                );
                renderRows();
            }
            filterInput.value = "";
            filterInput.focus();
        };

        panel.querySelector("#fr-filter-add").addEventListener("click", addManualFilterWord);
        filterInput.addEventListener("keydown", (event) => {
            if (event.key === "Enter") {
                event.preventDefault();
                addManualFilterWord();
            }
        });
        renderManualFilterList();

        for (const tpl of TEMPLATES) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.textContent = tpl;
            btn.dataset.template = tpl;
            if ((state.settings.activeTemplate || "Other") === tpl) btn.classList.add("active");
            btn.addEventListener("click", () => {
                state.settings.activeTemplate = tpl;
                saveSettings();
                templatesWrap.querySelectorAll("button").forEach((b) => {
                    b.classList.toggle("active", b.dataset.template === tpl);
                });
                updateRegexPreview();
            });
            templatesWrap.appendChild(btn);
        }

        panel.querySelector("#fr-candidate-editor").addEventListener("input", updateRegexPreview);
        panel.querySelector("#fr-regex-preview-copy").addEventListener("click", async () => {
            const preview = document.getElementById("fr-regex-preview");
            if (!preview || !preview.value) return;
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(preview.value);
                    return;
                }
            } catch {}
            const area = document.createElement("textarea");
            area.value = preview.value;
            area.style.position = "fixed";
            area.style.opacity = "0";
            document.body.appendChild(area);
            try {
                area.select();
                document.execCommand("copy");
            } catch (error) {
                console.warn("[WNC] Regex copy failed:", error);
            } finally {
                area.remove();
            }
        });

        panel.querySelector("#fr-scan").addEventListener("click", () => runScan(document.body));
        panel.querySelector("#fr-import-json").addEventListener("click", () => {
            const picker = ensureFoxReplaceFilePicker();
            picker.click();
        });
        panel.querySelector("#fr-empty").addEventListener("click", () => {
            state.accumulatedOccurrences = [];
            state.accumulatedLowercaseEvidence.clear();
            state.lowercaseEvidenceScanKeys.clear();
            state.currentCandidates = [];
            state.expandedCandidateIdentities.clear();
            renderRows();
        });
        panel.querySelector("#fr-minimize").addEventListener("click", () => {
            state.settings.minimized = !state.settings.minimized;
            panel.classList.toggle("minimized", state.settings.minimized);
            saveSettings();
        });
        panel.querySelector("#fr-close").addEventListener("click", () => {
            if (state.dragController && typeof state.dragController.destroy === "function") {
                state.dragController.destroy();
                state.dragController = null;
            }
            panel.remove();
        });

        renderRows();
        return panel;
    }

    function init() {
        if (typeof GM_registerMenuCommand === "function") {
            GM_registerMenuCommand("Toggle Webnovel Cleaner Panel", () => {
                const existing = document.getElementById(PANEL_ID);
                if (existing) {
                    if (state.dragController && typeof state.dragController.destroy === "function") {
                        state.dragController.destroy();
                        state.dragController = null;
                    }
                    existing.remove();
                } else ensurePanel();
            });
            GM_registerMenuCommand("Scan Page Now", () => {
                ensurePanel();
                runScan(document.body);
            });
            GM_registerMenuCommand("Import FoxReplace JSON", () => {
                ensurePanel();
                ensureFoxReplaceFilePicker().click();
            });
        }
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init, { once: true });
    } else {
        init();
    }
})();
