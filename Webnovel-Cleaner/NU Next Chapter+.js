// ==UserScript==
// @name         NU Next Chapter+
// @namespace    http://violentmonkey.github.io/
// @version      32.50
// @match        https://www.novelupdates.com/reading-list/*
// @grant        none
// ==/UserScript==

(function () {
    "use strict";

    // ---------------------------------------------------------------------
    // Page scope and configuration
    // ---------------------------------------------------------------------
    const ALLOWED_SEARCHES = new Set(["", "?list=0", "?list=1", "?list=2", "?list=8"]);

    function isAllowedReadingListUrl() {
        const path = location.pathname.replace(/\/+$/, "");
        if (path !== "/reading-list") return false;
        const normalizedSearch = location.search.trim().toLowerCase();
        return ALLOWED_SEARCHES.has(normalizedSearch) || /^\?list=\d+$/.test(normalizedSearch);
    }

    if (!isAllowedReadingListUrl()) {
        return;
    }

    const CACHE_KEY = "nu_next_chp_cached_by_series_v32_50";
    const LEGACY_CACHE_KEYS = [
        "nu_next_chp_cached_by_series_v32_49",
        "nu_next_chp_cached_by_series_v32_48",
        "nu_next_chp_cached_by_series_v32_47",
        "nu_next_chp_cached_by_series_v32_46",
        "nu_next_chp_cached_by_series_v32_45"
    ];
    const MAX_CACHE_ENTRIES = 1000;
    const MIN_FETCH_INTERVAL_MS = 1200;
    const MAX_CONCURRENT_FETCHES = 1;
    const MAX_FETCH_RETRIES = 2;
    const STATUS_UPDATE_LOCK_MS = 2500;
    const NEXT_COL_CLASS = "nu-next-chp-col";
    const NEXT_LINK_CLASS = "nu-next-chp-link";
    const STYLE_ID = "nu-next-chp-compact-style";

    let activeFetches = 0;
    let lastFetchTime = 0;
    let backoffUntil = 0;
    let backoffStepMs = 10000;
    let queueTimer = null;

    const fetchQueue = [];
    const queuedKeys = new Set();
    const memoryCache = new Map();
    const inflightByCacheKey = new Map();

    let isApplyingMutations = false;
    let debounceTimer = null;
    let observer = null;
    let parsersRegistered = false;

    // ---------------------------------------------------------------------
    // URL, row identity, and cache
    // ---------------------------------------------------------------------
    function normalizeFetchUrl(rawUrl, baseUrl = location.href) {
        if (!rawUrl) return "";
        try {
            return new URL(rawUrl, baseUrl).href;
        } catch (err) {
            return "";
        }
    }

    function extractRidFromUrl(fetchUrl) {
        if (!fetchUrl) return "";
        try {
            const parsed = new URL(fetchUrl, location.origin);
            return (parsed.searchParams.get("rid") || "").trim();
        } catch (err) {
            return "";
        }
    }

    function getRowSid(row) {
        if (!row) return "";
        if (row.dataset && row.dataset.sid) {
            return String(row.dataset.sid).trim();
        }
        const attrSid = row.getAttribute && (row.getAttribute("data-sid") || row.getAttribute("sid"));
        if (attrSid) return String(attrSid).trim();
        const sidEl = row.querySelector && row.querySelector("[data-sid]");
        if (sidEl && sidEl.dataset && sidEl.dataset.sid) {
            return String(sidEl.dataset.sid).trim();
        }
        return "";
    }

    function getRowCacheKey(row, fetchUrl) {
        const sid = getRowSid(row);
        if (sid) return `sid:${sid}`;
        if (!fetchUrl) return "";
        const rid = extractRidFromUrl(fetchUrl);
        if (rid) return `rid:${rid}`;
        return `url:${fetchUrl}`;
    }

    function isRowRecentlyUpdated(row, windowMs = STATUS_UPDATE_LOCK_MS) {
        const updatedAt = Number(row && row.dataset ? row.dataset.nuStatusUpdatedAt : 0);
        return Boolean(updatedAt && Date.now() - updatedAt < windowMs);
    }

    function touchMemoryCacheEntry(key, entry) {
        if (memoryCache.has(key)) {
            memoryCache.delete(key);
        }
        memoryCache.set(key, entry);
        while (memoryCache.size > MAX_CACHE_ENTRIES) {
            const oldestKey = memoryCache.keys().next().value;
            memoryCache.delete(oldestKey);
        }
    }

    function loadCache() {
        for (const storageName of ["sessionStorage", "localStorage"]) {
            try {
                const store = window[storageName];
                if (!store) continue;

                for (const keyName of LEGACY_CACHE_KEYS) {
                    store.removeItem(keyName);
                }

                const raw = store.getItem(CACHE_KEY);
                if (!raw) continue;

                const parsed = JSON.parse(raw);
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;

                Object.entries(parsed).forEach(([key, entry]) => {
                    if (entry && typeof entry === "object" && entry.text && entry.href && !memoryCache.has(key)) {
                        touchMemoryCacheEntry(key, {
                            text: String(entry.text),
                            href: normalizeFetchUrl(String(entry.href)),
                            onmousedown: entry.onmousedown ? String(entry.onmousedown) : "",
                            rid: entry.rid ? String(entry.rid) : ""
                        });
                    }
                });
            } catch (err) {
                // Storage can be unavailable or blocked; continue with other sources.
            }
        }
    }

    function saveCache() {
        try {
            while (memoryCache.size > MAX_CACHE_ENTRIES) {
                const oldestKey = memoryCache.keys().next().value;
                memoryCache.delete(oldestKey);
            }
            const serialized = JSON.stringify(Object.fromEntries(memoryCache.entries()));
            for (const storageName of ["sessionStorage", "localStorage"]) {
                try {
                    const store = window[storageName];
                    if (store) {
                        store.setItem(CACHE_KEY, serialized);
                    }
                } catch (e) {
                    // Ignore storage quota or security errors
                }
            }
        } catch (err) {
            // Ignore serialization errors
        }
    }

    // ---------------------------------------------------------------------
    // Chapter text normalization and sorting
    // ---------------------------------------------------------------------
    function padChapter3(chpStr) {
        const s = String(chpStr).replace(/^0+(?=\d)/, "") || "0";
        return s.length >= 3 ? s : s.padStart(3, "0");
    }

    function compressRange(startStr, endStr) {
        const a = String(startStr);
        const b = String(endStr).replace(/^0+(?=\d)/, "") || "0";
        if (b.length <= a.length) {
            let i = 0;
            while (i < b.length - 1 && a[i] === b[i]) {
                i++;
            }
            return `${a}-${b.slice(i)}`;
        }
        return `${a}-${b}`;
    }

    function abbreviateUnreplacedLongWords(str) {
        const tokens = [];
        const protectedStr = str.replace(/\x00\d+\x00/g, (m) => {
            tokens.push(m);
            return `\x01${tokens.length - 1}\x01`;
        });

        const shortened = protectedStr.replace(/[a-z]{4,}/gi, (w) => w.slice(0, 3));

        return shortened.replace(/\x01(\d+)\x01/g, (_, idx) => tokens[Number(idx)] || "");
    }

    function formatDotRange(startRaw, endRaw) {
        const startNum = Number(startRaw);
        const endClean = String(endRaw).replace(/^0+(?=\d)/, "") || "0";
        if (String(endRaw).length < String(startRaw).length) {
            const placeValue = 10 ** String(endRaw).length;
            let candidate = Math.floor(startNum / placeValue) * placeValue + Number(endRaw);
            if (candidate < startNum) {
                candidate += placeValue;
            }
            const diffSuffix = String(candidate).slice(String(startNum).length - String(endRaw).length);
            return `${startNum}.${diffSuffix || endClean}`;
        }
        return `${startNum}.${endClean}`;
    }

    function abbreviateChapterText(text) {
        if (!text) return "";
        const cleaned = text.trim().toLowerCase().replace(/\s+/g, " ");

        if (/^(?:v\d+\s*)?prologue$/i.test(cleaned)) {
            return "0";
        }

        const sideNumMatch = cleaned.match(
            /^(?:v\d+\s*)?(?:bonus\s*)?(?:side\s*story|side|extra|short\s*story|ss)\s*[-_.:#]?\s*(\d+)$/i
        );
        if (sideNumMatch) {
            return `s${Number(sideNumMatch[1])}`;
        }

        const volChpPartMatch = cleaned.match(
            /^v\s*(\d+)\s*c?\s*(\d+)\s*(?:part\s*|\.)\s*(\d+)(?:\s*(?:[-–—+]|\bwith\b|\band\b)?\s*epilogue)?$/i
        );
        if (volChpPartMatch) {
            const vol = Number(volChpPartMatch[1]);
            const chp = Number(volChpPartMatch[2]);
            const part = Number(volChpPartMatch[3]);
            const hasEpilogue = /\bepilogue\b/i.test(cleaned);
            return hasEpilogue ? `${vol}.${chp}.${part}.~` : `${vol}.${chp}.${part}`;
        }

        const volChpMatch = cleaned.match(/^v\s*(\d+)\s*c?\s*(\d+)(?:\s*(?:[-–—+]|\bwith\b|\band\b)?\s*epilogue)?$/i);
        if (volChpMatch) {
            const vol = Number(volChpMatch[1]);
            const chp = Number(volChpMatch[2]);
            const hasEpilogue = /\bepilogue\b/i.test(cleaned);
            return hasEpilogue ? `${vol}.${chp}.~` : `${vol}.${chp}`;
        }

        const chpPartMatch = cleaned.match(
            /^(?:chapter|chp|c)?\s*(\d+)\s*(?:part\s*|\.)\s*(\d+)(?:\s*(?:[-–—+]|\bwith\b|\band\b)?\s*epilogue)?$/i
        );
        if (chpPartMatch) {
            const chp = Number(chpPartMatch[1]);
            const part = Number(chpPartMatch[2]);
            const hasEpilogue = /\bepilogue\b/i.test(cleaned);
            return hasEpilogue ? `${chp}.${part}.~` : `${chp}.${part}`;
        }

        const rangeMatch = cleaned.match(/^(?:chapter|chp|c)?\s*(\d+)\s*[-–—]\s*(?:chapter|chp|c)?\s*(\d+)$/i);
        if (rangeMatch) {
            return formatDotRange(rangeMatch[1], rangeMatch[2]);
        }

        const chpOnlyMatch = cleaned.match(
            /^(?:chapter|chp|c)\s*(\d+)(?:\s*(?:[-–—+]|\bwith\b|\band\b)?\s*epilogue)?$/i
        );
        if (chpOnlyMatch) {
            const chp = Number(chpOnlyMatch[1]);
            const hasEpilogue = /\bepilogue\b/i.test(cleaned);
            return hasEpilogue ? `${chp}.~` : `${chp}`;
        }

        const bareNumMatch = cleaned.match(/^(\d+)$/);
        if (bareNumMatch) {
            return `${Number(bareNumMatch[1])}`;
        }

        const protectedReplacements = [];
        function stash(val) {
            const key = `\x00${protectedReplacements.length}\x00`;
            protectedReplacements.push(val);
            return key;
        }

        let result = cleaned
            .replace(/\bprologue\b/gi, () => stash("0"))
            .replace(/\bepilogue\b/gi, () => stash("~"))
            .replace(/\b(?:bonus\s*)?(?:side\s*story|side|extra|short\s*story|ss)\b/gi, () => stash("s"))
            .replace(/\binterlude\b/gi, () => stash("in"))
            .replace(/\billus(?:trations?)?\b/gi, () => stash("il"))
            .replace(/\bafter(?:word)?\b/gi, () => stash("a"))
            .replace(/\bpart\s*(\d+)/gi, (_, p) => stash(`.${Number(p)}`))
            .replace(/\bpart\b/gi, () => stash("."));

        result = result.replace(/\bv\s*(\d+)\s*c?\s*(\d+)/gi, (_, v, c) => stash(`${Number(v)}.${Number(c)}`));
        result = result.replace(/\b(?:chapter|chp|c)\s*(\d+)/gi, (_, c) => stash(`${Number(c)}`));
        result = result.replace(/\b(\d+)\s*[-–—]\s*(\d+)\b/g, (_, a, b) => stash(formatDotRange(a, b)));

        result = abbreviateUnreplacedLongWords(result);
        result = result.replace(/\x00(\d+)\x00/g, (_, idx) => protectedReplacements[Number(idx)] || "");
        return result.replace(/\s+/g, "").trim();
    }

    function tokenizeChapterSequence(label) {
        const raw = String(label || "")
            .trim()
            .toLowerCase();
        if (!raw) return [Number.POSITIVE_INFINITY];

        const normalized = abbreviateChapterText(raw) || raw;
        const tokens = [];
        const re = /(\d+)|([a-z~]+)|([^0-9a-z~\s]+)/g;
        let match;

        while ((match = re.exec(normalized)) !== null) {
            if (match[1] !== undefined) {
                tokens.push({ type: "num", value: Number(match[1]), raw: match[1] });
            } else if (match[2] !== undefined) {
                tokens.push({ type: "str", value: match[2], raw: match[2] });
            } else if (match[3] !== undefined) {
                tokens.push({ type: "sep", value: match[3], raw: match[3] });
            }
        }

        return tokens.length ? tokens : [{ type: "str", value: normalized, raw: normalized }];
    }

    function compareChapterSequences(aText, bText) {
        const aTokens = tokenizeChapterSequence(aText);
        const bTokens = tokenizeChapterSequence(bText);

        if (Array.isArray(aTokens) && aTokens[0] === Number.POSITIVE_INFINITY) {
            return Array.isArray(bTokens) && bTokens[0] === Number.POSITIVE_INFINITY ? 0 : 1;
        }
        if (Array.isArray(bTokens) && bTokens[0] === Number.POSITIVE_INFINITY) {
            return -1;
        }

        const len = Math.max(aTokens.length, bTokens.length);
        for (let i = 0; i < len; i++) {
            const ta = aTokens[i];
            const tb = bTokens[i];
            if (!ta) return -1;
            if (!tb) return 1;

            if (ta.type === tb.type && ta.type === "sep") {
                if (ta.value !== tb.value) {
                    return ta.value === "." ? -1 : tb.value === "." ? 1 : ta.value.localeCompare(tb.value);
                }
                continue;
            }

            if (ta.type === "num" && tb.type === "num") {
                if (ta.value !== tb.value) return ta.value - tb.value;
                continue;
            }

            if (ta.type !== tb.type) {
                if (ta.type === "num") return -1;
                if (tb.type === "num") return 1;
                return ta.type.localeCompare(tb.type);
            }

            if (ta.value !== tb.value) {
                return String(ta.value).localeCompare(String(tb.value), undefined, { numeric: true });
            }
        }

        return 0;
    }

    // ---------------------------------------------------------------------
    // Reading list table inspection and chapter selection
    // ---------------------------------------------------------------------
    function getReadingListTable() {
        return (
            document.querySelector("table.tablesorter") ||
            document.querySelector('table[id*="my_reading_list"]') ||
            document.querySelector("table.my_reading_list") ||
            document.querySelector("#content table") ||
            document.querySelector("table")
        );
    }

    function getTableBodyRows(table) {
        return table ? Array.from(table.tBodies).flatMap((tbody) => Array.from(tbody.rows)) : [];
    }

    function getLayoutColumnIndex(layoutInfo) {
        return typeof layoutInfo === "number"
            ? layoutInfo
            : layoutInfo && typeof layoutInfo.colIndex === "number"
              ? layoutInfo.colIndex
              : -1;
    }

    function getNextColumnCell(row, colIndex) {
        if (!row || colIndex < 0) return null;
        const indexedCell = row.cells[colIndex];
        if (indexedCell && indexedCell.classList.contains(NEXT_COL_CLASS)) {
            return indexedCell;
        }
        return Array.from(row.cells).find((cell) => cell.classList.contains(NEXT_COL_CLASS)) || null;
    }

    function getRowStatusText(row) {
        if (!row) return "";

        const statusControl = row.querySelector('select[name*="status"]');
        if (statusControl) {
            const opt = statusControl.selectedOptions && statusControl.selectedOptions[0];
            return (opt ? opt.textContent : statusControl.value || "").trim().toLowerCase();
        }

        const statusCell = row.querySelector('td.status, td[class*="status"]');
        if (statusCell) {
            return (statusCell.textContent || "").trim().toLowerCase();
        }

        return "";
    }

    function isCompletedStatus(row) {
        const status = getRowStatusText(row);
        return /\b(complete|completed|dropped)\b/i.test(status);
    }

    function hasNextChapterIcon(row) {
        if (!row) return false;
        return Boolean(
            row.querySelector('#bmicon, .bmicon, [id*="bmicon"], [class*="bmicon"], .updateread, a[href*="/read/"]')
        );
    }

    function getRawChapterCellText(container) {
        if (!container) return "";
        if (container.tagName === "INPUT") {
            if (container.type === "hidden") return "";
            return String(container.dataset.chpLabel || container.title || container.value || "").trim();
        }
        const anchor =
            container.matches && container.matches("a")
                ? container
                : container.querySelector && container.querySelector("a");
        const target = anchor || container;
        if (target.dataset && target.dataset.chpLabel) {
            return String(target.dataset.chpLabel).trim();
        }
        if (target.title && target.title.trim()) {
            return target.title.trim();
        }
        return (target.textContent || "").replace(/\s+/g, " ").trim();
    }

    function getCurrentChapterText(row) {
        if (!row) return "";

        const statusAnchor = row.querySelector('a[id^="mystatus"], a.chp-release:not(.latest)');
        if (statusAnchor) {
            const text = getRawChapterCellText(statusAnchor);
            if (text) return text;
        }

        const table = row.closest("table");
        const headerRow =
            table && table.tHead && table.tHead.rows.length ? table.tHead.rows[table.tHead.rows.length - 1] : null;

        if (headerRow) {
            const statusIndex = Array.from(headerRow.cells).findIndex((th) => {
                const label = (th.dataset.nuOrigHeader || th.textContent || "").trim();
                return /\b(status|current|read)\b/i.test(label);
            });

            if (statusIndex >= 0 && row.cells[statusIndex]) {
                const text = getRawChapterCellText(row.cells[statusIndex]);
                if (text) return text;
            }
        }

        const candidates = [
            row.querySelector('a[href*="/read/"]'),
            row.querySelector('td.chp-release a, td[class*="chp"] a, td[class*="read"] a'),
            row.querySelector('td.chp-release, td[class*="chp"], td[class*="read"]')
        ];

        for (const el of candidates) {
            if (!el) continue;
            const text = getRawChapterCellText(el);
            if (text) return text;
        }

        return "";
    }

    function getRowFetchUrl(row) {
        if (!row) return "";

        const popTrigger = row.querySelector('.show-pop[data-url], [data-url*="readinglist_getchp.php"]');
        if (popTrigger) {
            const dataUrl = (popTrigger.getAttribute("data-url") || "").trim();
            if (dataUrl) {
                return normalizeFetchUrl(dataUrl);
            }
        }

        const links = Array.from(row.querySelectorAll("a[href]"));
        for (const a of links) {
            const href = a.getAttribute("href") || "";
            if (/\/ext\.php\b|\/go\.php\b|\/rdr\b|rid=/i.test(href)) {
                return normalizeFetchUrl(href);
            }
        }
        const chpLink = row.querySelector('a[href*="/read/"], td[class*="chp"] a[href], td[class*="read"] a[href]');
        if (chpLink && chpLink.getAttribute("href")) {
            return normalizeFetchUrl(chpLink.getAttribute("href"));
        }
        return "";
    }

    function extractOnmousedown(el) {
        if (!el) return "";
        const attr = el.getAttribute("onmousedown");
        if (attr && attr.trim()) return attr.trim();
        const rawHandler = el.onmousedown;
        if (typeof rawHandler === "function") {
            const src = rawHandler.toString();
            const match = src.match(/\{([\s\S]*)\}/);
            return match ? match[1].trim() : "";
        }
        return "";
    }

    function isStandardNumericSequenceText(normalizedText) {
        return /^\d+(?:\.(?:\d+|~))*$/.test(String(normalizedText || "").trim());
    }

    function isLikelyChapterAnchor(a, label, href, onmousedown) {
        if (!a || !label || !href) return false;
        if (/^(?:https?:)?\/\//i.test(label) || /\b[a-z0-9-]+\.[a-z]{2,}(?:\/|$)/i.test(label)) {
            return false;
        }
        if (
            /^(?:browser?|broser|acc|account|login|register|sign\s*(?:in|up)|home|profile|settings|privacy|terms|dmca|patreon|discord|report|close|cancel|edit|delete|next|prev|previous|more)$/i.test(
                label
            )
        ) {
            return false;
        }
        const hasChapterHrefOrRid =
            /\/ext\.php\b|\/go\.php\b|\/rdr\b|\/read\b|[?&]rid=\d+/i.test(href) || /\b\d+\b/.test(onmousedown);
        const hasChapterLabel =
            /\d/.test(label) ||
            /\b(?:prologue|epilogue|interlude|side\s*story|side|extra|short\s*story|ss|afterword|illustration|bonus|special|chp|chapter|vol|part)\b/i.test(
                label
            );
        return hasChapterHrefOrRid || hasChapterLabel;
    }

    function pickNextChapterFromFragment(htmlText, currentChapterText, baseUrl) {
        if (!htmlText) return null;
        const parser = new DOMParser();
        const doc = parser.parseFromString(htmlText, "text/html");
        const anchors = Array.from(doc.querySelectorAll("a[href]"));
        if (!anchors.length) return null;

        const currentSeq = currentChapterText ? currentChapterText.trim() : "";
        const candidates = [];

        for (let i = 0; i < anchors.length; i++) {
            const a = anchors[i];
            const label = (a.textContent || "").replace(/\s+/g, " ").trim();
            const rawHref = (a.getAttribute("href") || "").trim();
            if (!label || !rawHref || rawHref === "#" || /^javascript:/i.test(rawHref)) {
                continue;
            }

            const href = normalizeFetchUrl(rawHref, baseUrl || location.href);
            if (!href) continue;

            const onmousedown = extractOnmousedown(a);
            if (!isLikelyChapterAnchor(a, label, href, onmousedown)) {
                continue;
            }

            const ridMatch = onmousedown.match(/['"](\d+)['"]/) || href.match(/[?&]rid=(\d+)/i);
            const rid = ridMatch ? ridMatch[1] : extractRidFromUrl(href);
            const normalized = abbreviateChapterText(label) || label.toLowerCase();

            candidates.push({
                text: label,
                href,
                onmousedown,
                rid,
                normalized,
                isNumericSeq: isStandardNumericSequenceText(normalized),
                domIndex: candidates.length
            });
        }

        if (!candidates.length) return null;

        if (!currentSeq) {
            return candidates[0];
        }

        // If the link immediately following Status has an unusual/non-numeric label, pick it
        const statusIdx = candidates.findIndex((cand) => compareChapterSequences(cand.text, currentSeq) === 0);
        if (statusIdx !== -1 && statusIdx + 1 < candidates.length) {
            const nextInDom = candidates[statusIdx + 1];
            if (!nextInDom.isNumericSeq) {
                return {
                    text: nextInDom.text,
                    href: nextInDom.href,
                    onmousedown: nextInDom.onmousedown,
                    rid: nextInDom.rid
                };
            }
        }

        // Otherwise find the smallest numeric chapter sequence strictly greater than Status
        let best = null;
        for (const cand of candidates) {
            if (!cand.isNumericSeq) continue;
            if (compareChapterSequences(cand.text, currentSeq) <= 0) continue;

            if (!best || compareChapterSequences(cand.text, best.text) < 0) {
                best = cand;
            }
        }

        if (!best) {
            return null;
        }

        return {
            text: best.text,
            href: best.href,
            onmousedown: best.onmousedown,
            rid: best.rid
        };
    }

    // ---------------------------------------------------------------------
    // Compact layout, normalization, and Tablesorter integration
    // ---------------------------------------------------------------------
    function ensureCompactStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement("style");
        style.id = STYLE_ID;
        style.textContent = `
      table.tablesorter {
        table-layout: auto;
        width: 100%;
      }
      table.tablesorter th.nu-col-compact,
      table.tablesorter td.nu-col-compact {
        width: 1%;
        white-space: nowrap;
        padding-left: 6px;
        padding-right: 6px;
      }
      table.tablesorter th.nu-col-latest,
      table.tablesorter td.nu-col-latest {
        width: 72px;
        min-width: 72px;
        white-space: nowrap;
      }
      table.tablesorter td.nu-col-latest a {
        padding: 0 !important;
      }
      table.tablesorter th.nu-col-fit,
      table.tablesorter td.nu-col-fit {
        width: 1%;
        white-space: nowrap;
        padding-left: 6px;
        padding-right: 6px;
      }
      table.tablesorter th.${NEXT_COL_CLASS},
      table.tablesorter td.${NEXT_COL_CLASS} {
        width: 1%;
        white-space: nowrap;
        padding-left: 6px;
        padding-right: 6px;
      }
      #bmicon, .bmhide, .updateread {
        vertical-align: middle;
      }
    `;
        (document.head || document.documentElement).appendChild(style);
    }

    function abbreviateHeaderCell(th) {
        if (!th) return;
        if (!th.dataset.nuOrigHeader) {
            th.dataset.nuOrigHeader = (th.textContent || "").replace(/\s+/g, " ").trim();
        }
        const orig = th.dataset.nuOrigHeader.toLowerCase();
        let shortLabel = "";

        if (/\bstatus\b|\bcurrent\b|\bread\b/i.test(orig)) {
            shortLabel = "Status";
        } else if (/\blatest\b/i.test(orig)) {
            shortLabel = "Latest";
        } else if (/\bnext\b/i.test(orig)) {
            shortLabel = "Next";
        }

        if (shortLabel) {
            th.classList.add("nu-col-compact");
            if (shortLabel === "Latest") th.classList.add("nu-col-latest");
            if (!th.title) th.title = th.dataset.nuOrigHeader;
            if (th.textContent !== shortLabel) {
                th.textContent = shortLabel;
            }
        }
    }

    function normalizeExistingChapterCell(cell) {
        if (!cell || cell.classList.contains(NEXT_COL_CLASS)) return;

        const link = cell.querySelector("a");
        const target = link || cell;

        // Ignore visible controls, but allow hidden inputs used for row metadata.
        if (cell.querySelector('select, button, input:not([type="hidden"])')) return;

        const currentText = (target.textContent || "").trim();
        if (!currentText || currentText === "-" || currentText === "—" || currentText === "N/A") {
            return;
        }

        const rawLabel = target.dataset.chpLabel || currentText;
        const normalized = abbreviateChapterText(rawLabel);
        if (!normalized) return;

        target.dataset.chpLabel = rawLabel;
        if (!target.title) target.title = rawLabel;

        if (target.textContent !== normalized) {
            target.textContent = normalized;
        }
    }

    function ensureNextColumn(table) {
        if (!table || !table.tHead || !table.tHead.rows.length) return -1;
        ensureCompactStyles();

        const headerRow = table.tHead.rows[table.tHead.rows.length - 1];
        Array.from(headerRow.cells).forEach((th) => abbreviateHeaderCell(th));

        let colIndex = Array.from(headerRow.cells).findIndex((th) => th.classList.contains(NEXT_COL_CLASS));
        if (colIndex === -1) {
            const latestIndex = Array.from(headerRow.cells).findIndex((th) =>
                /\blatest\b/i.test((th.dataset.nuOrigHeader || th.textContent || "").trim())
            );
            const th = document.createElement("th");
            th.className = `${NEXT_COL_CLASS} nu-col-compact`;
            th.dataset.nuOrigHeader = "Next Chp";
            th.textContent = "Next";
            if (latestIndex !== -1 && latestIndex < headerRow.cells.length) {
                headerRow.insertBefore(th, headerRow.cells[latestIndex]);
                colIndex = latestIndex;
            } else {
                headerRow.appendChild(th);
                colIndex = headerRow.cells.length - 1;
            }
        }

        const chapterColIndices = new Set([colIndex]);
        const seriesColIndex = Array.from(headerRow.cells).findIndex((th) => {
            const label = (th.dataset.nuOrigHeader || th.textContent || "").trim();
            return /^series\b/i.test(label);
        });

        Array.from(headerRow.cells).forEach((th, idx) => {
            const label = (th.dataset.nuOrigHeader || th.textContent || "").toLowerCase();
            if (/\b(status|current|read|latest|next)\b/i.test(label)) {
                chapterColIndices.add(idx);
            }
            if (seriesColIndex !== -1 && idx > seriesColIndex) {
                th.classList.add("nu-col-fit");
            }
        });

        const bodyRows = getTableBodyRows(table);
        for (const row of bodyRows) {
            if (!row || row.classList.contains("tablesorter-childRow")) continue;

            Array.from(row.cells).forEach((td, idx) => {
                const headerTh = headerRow.cells[idx];
                if (headerTh && headerTh.classList.contains("nu-col-fit")) {
                    td.classList.add("nu-col-fit");
                }
                if (idx !== colIndex && headerTh && headerTh.classList.contains("nu-col-compact")) {
                    td.classList.add("nu-col-compact");
                }
                if (headerTh && headerTh.classList.contains("nu-col-latest")) {
                    td.classList.add("nu-col-latest");
                }
                if (chapterColIndices.has(idx) && idx !== colIndex) {
                    normalizeExistingChapterCell(td);
                }
            });

            let cell = row.cells[colIndex];
            if (!cell || !cell.classList.contains(NEXT_COL_CLASS)) {
                cell = Array.from(row.cells).find((td) => td.classList.contains(NEXT_COL_CLASS));
            }
            if (!cell) {
                while (row.cells.length < colIndex) {
                    const filler = document.createElement("td");
                    row.appendChild(filler);
                }
                cell = document.createElement("td");
                cell.className = `${NEXT_COL_CLASS} nu-col-compact`;
                if (colIndex < row.cells.length) {
                    row.insertBefore(cell, row.cells[colIndex]);
                } else {
                    row.appendChild(cell);
                }
            } else {
                cell.classList.add(NEXT_COL_CLASS, "nu-col-compact");
            }
        }

        return { colIndex, chapterColIndices };
    }

    function registerAndSyncTablesorter(table, layoutInfo) {
        const colIndex = typeof layoutInfo === "number" ? layoutInfo : layoutInfo && layoutInfo.colIndex;
        const chapterColIndices =
            layoutInfo && layoutInfo.chapterColIndices ? layoutInfo.chapterColIndices : new Set([colIndex]);

        const jq = window.jQuery || window.$;
        if (!jq || !jq.tablesorter || !table || colIndex < 0) return;

        const $table = jq(table);

        if (!parsersRegistered) {
            jq.tablesorter.addParser({
                id: "nuNextChp",
                is: function () {
                    return false;
                },
                format: function (s, tableEl, cellEl) {
                    const el = cellEl || null;
                    const link = el && el.querySelector ? el.querySelector("a") : null;
                    const raw =
                        (link && link.dataset && link.dataset.chpLabel) ||
                        (el && el.dataset && el.dataset.chpLabel) ||
                        (link ? link.textContent : "") ||
                        s ||
                        "";
                    const trimmed = String(raw).trim();
                    if (!trimmed || trimmed === "-" || trimmed === "—" || trimmed === "...") {
                        return "\uffff";
                    }
                    const tokens = tokenizeChapterSequence(trimmed);
                    if (Array.isArray(tokens) && tokens[0] === Number.POSITIVE_INFINITY) {
                        return "\uffff";
                    }
                    return tokens
                        .map((t) => {
                            if (t.type === "num") return String(t.value).padStart(8, "0");
                            if (t.type === "sep") return t.value === "." ? "0" : "1";
                            return `z${String(t.value)}`;
                        })
                        .join("|");
                },
                type: "text"
            });
            parsersRegistered = true;
        }

        const headerRow = table.tHead && table.tHead.rows.length ? table.tHead.rows[table.tHead.rows.length - 1] : null;

        if (headerRow) {
            chapterColIndices.forEach((idx) => {
                const headerCell = headerRow.cells[idx];
                if (headerCell) {
                    headerCell.setAttribute("data-sorter", "nuNextChp");
                }
            });
        }

        if ($table.data("tablesorter")) {
            try {
                $table.trigger("updateAll", [true]);
            } catch (err) {
                try {
                    $table.trigger("update", [true]);
                } catch (err2) {
                    // Ignore tablesorter update errors on dynamic tables
                }
            }
        }
    }

    function renderNextChapterCell(row, colIndex, data) {
        if (!row || colIndex < 0) return;
        const cell = getNextColumnCell(row, colIndex);
        if (!cell) return;

        const existingLink = cell.querySelector(`a.${NEXT_LINK_CLASS}`);
        if (!data || !data.text || !data.href) {
            const placeholder = data && data.placeholder ? data.placeholder : "";
            if (cell.textContent !== placeholder || existingLink) {
                cell.textContent = placeholder;
            }
            return;
        }

        const displayLabel = abbreviateChapterText(data.text) || data.text;
        let link = existingLink;
        if (!link) {
            cell.textContent = "";
            link = document.createElement("a");
            link.className = NEXT_LINK_CLASS;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            cell.appendChild(link);
        }

        if (link.href !== data.href) {
            link.href = data.href;
        }
        if (link.textContent !== displayLabel) {
            link.textContent = displayLabel;
        }
        link.title = data.text;
        link.dataset.chpLabel = data.text;
        if (data.rid) {
            link.dataset.rid = data.rid;
        }
        if (data.onmousedown) {
            link.setAttribute("onmousedown", data.onmousedown);
        } else {
            link.removeAttribute("onmousedown");
        }
    }

    function getExistingNextLinkEntry(row, colIndex) {
        if (!row || colIndex < 0) return null;
        const cell = getNextColumnCell(row, colIndex);
        if (!cell) return null;

        const link = cell.querySelector(`a.${NEXT_LINK_CLASS}`);
        if (!link) return null;

        const href = (link.getAttribute("href") || "").trim();
        const text = String((link.dataset && link.dataset.chpLabel) || link.textContent || "").trim();
        if (!href || !text || text === "-" || text === "—" || text === "...") return null;

        return {
            text: link.dataset && link.dataset.chpLabel ? String(link.dataset.chpLabel).trim() : text,
            href: normalizeFetchUrl(href),
            onmousedown: link.getAttribute("onmousedown") ? String(link.getAttribute("onmousedown")).trim() : "",
            rid: link.dataset && link.dataset.rid ? String(link.dataset.rid).trim() : extractRidFromUrl(href)
        };
    }

    // ---------------------------------------------------------------------
    // Fetch queue and pipeline
    // ---------------------------------------------------------------------
    function scheduleQueueDrain(delayMs = 50) {
        if (queueTimer !== null) return;
        queueTimer = window.setTimeout(
            () => {
                queueTimer = null;
                drainFetchQueue();
            },
            Math.max(0, delayMs)
        );
    }

    function enqueueRowFetch(row, fetchUrl, currentChapterText, cacheKey, retryCount = 0) {
        if (!fetchUrl || !cacheKey) return;
        const dedupeKey = `${cacheKey}::${retryCount}`;
        if (queuedKeys.has(dedupeKey)) return;

        queuedKeys.add(dedupeKey);
        fetchQueue.push({
            row,
            fetchUrl,
            currentChapterText,
            cacheKey,
            retryCount
        });
        scheduleQueueDrain(25);
    }

    async function executeSingleFetch(item) {
        const { row, fetchUrl, currentChapterText, cacheKey, retryCount } = item;
        activeFetches++;
        lastFetchTime = Date.now();

        try {
            const response = await fetch(fetchUrl, {
                credentials: "same-origin",
                headers: {
                    "X-Requested-With": "XMLHttpRequest"
                }
            });

            if (response.status === 429 || response.status === 503) {
                backoffUntil = Date.now() + backoffStepMs;
                backoffStepMs = Math.min(backoffStepMs * 2, 120000);
                if (retryCount < MAX_FETCH_RETRIES) {
                    enqueueRowFetch(row, fetchUrl, currentChapterText, cacheKey, retryCount + 1);
                }
                return;
            }

            if (!response.ok) {
                if (retryCount < MAX_FETCH_RETRIES && response.status >= 500) {
                    enqueueRowFetch(row, fetchUrl, currentChapterText, cacheKey, retryCount + 1);
                }
                return;
            }

            backoffStepMs = 10000;
            const htmlText = await response.text();
            const picked = pickNextChapterFromFragment(htmlText, currentChapterText, response.url || fetchUrl);
            if (picked && picked.text && picked.href) {
                touchMemoryCacheEntry(cacheKey, picked);
                saveCache();
                applyResultToMatchingRows(cacheKey, picked);
            }
        } catch (err) {
            if (retryCount < MAX_FETCH_RETRIES) {
                enqueueRowFetch(row, fetchUrl, currentChapterText, cacheKey, retryCount + 1);
            }
        } finally {
            activeFetches = Math.max(0, activeFetches - 1);
            inflightByCacheKey.delete(cacheKey);
            scheduleQueueDrain(MIN_FETCH_INTERVAL_MS);
        }
    }

    function drainFetchQueue() {
        if (queueTimer !== null) {
            window.clearTimeout(queueTimer);
            queueTimer = null;
        }

        const now = Date.now();
        if (now < backoffUntil) {
            scheduleQueueDrain(backoffUntil - now + 50);
            return;
        }

        if (activeFetches >= MAX_CONCURRENT_FETCHES || !fetchQueue.length) {
            return;
        }

        const elapsedSinceLast = now - lastFetchTime;
        if (elapsedSinceLast < MIN_FETCH_INTERVAL_MS) {
            scheduleQueueDrain(MIN_FETCH_INTERVAL_MS - elapsedSinceLast);
            return;
        }

        while (activeFetches < MAX_CONCURRENT_FETCHES && fetchQueue.length > 0) {
            const item = fetchQueue.shift();
            const dedupeKey = `${item.cacheKey}::${item.retryCount}`;
            queuedKeys.delete(dedupeKey);

            const table = getReadingListTable();
            const matchingRow = table
                ? getTableBodyRows(table).find((row) => {
                      if (!row || row.classList.contains("tablesorter-childRow")) return false;
                      const rowUrl = getRowFetchUrl(row);
                      return getRowCacheKey(row, rowUrl) === item.cacheKey;
                  })
                : null;

            if (!matchingRow) {
                inflightByCacheKey.delete(item.cacheKey);
                continue;
            }

            item.row = matchingRow;
            if (isCompletedStatus(item.row)) {
                inflightByCacheKey.delete(item.cacheKey);
                continue;
            }

            executeSingleFetch(item);
        }
    }

    function applyResultToMatchingRows(targetCacheKey, entry) {
        const table = getReadingListTable();
        if (!table) return;

        withMutationsSuppressed(() => {
            const layoutInfo = ensureNextColumn(table);
            const colIndex = getLayoutColumnIndex(layoutInfo);
            if (colIndex < 0) return;

            const bodyRows = getTableBodyRows(table);
            let updatedAny = false;

            for (const row of bodyRows) {
                if (!row || row.classList.contains("tablesorter-childRow")) continue;
                const fetchUrl = getRowFetchUrl(row);
                const key = getRowCacheKey(row, fetchUrl);
                if (key !== targetCacheKey) continue;

                if (isCompletedStatus(row)) {
                    renderNextChapterCell(row, colIndex, { placeholder: "" });
                    updatedAny = true;
                    continue;
                }

                renderNextChapterCell(row, colIndex, entry);
                updatedAny = true;
            }

            if (updatedAny) {
                registerAndSyncTablesorter(table, layoutInfo);
            }
        });
    }

    function isCachedEntryValidForRow(cached, currentChapterText) {
        if (!cached || !cached.text || !cached.href) return false;
        if (!currentChapterText) return true;
        return compareChapterSequences(cached.text, currentChapterText) > 0;
    }

    function processReadingListPipeline() {
        if (isApplyingMutations) return;

        const table = getReadingListTable();
        if (!table) return;

        withMutationsSuppressed(() => {
            const layoutInfo = ensureNextColumn(table);
            const colIndex = getLayoutColumnIndex(layoutInfo);
            if (colIndex < 0) return;

            const bodyRows = getTableBodyRows(table);
            let needsFetch = false;

            for (const row of bodyRows) {
                if (!row || row.classList.contains("tablesorter-childRow")) continue;

                if (isRowRecentlyUpdated(row)) {
                    continue;
                }

                if (isCompletedStatus(row)) {
                    renderNextChapterCell(row, colIndex, { placeholder: "" });
                    continue;
                }

                if (!hasNextChapterIcon(row)) {
                    renderNextChapterCell(row, colIndex, { placeholder: "" });
                    continue;
                }

                const currentChapterText = getCurrentChapterText(row);
                const fetchUrl = getRowFetchUrl(row);
                const cacheKey = getRowCacheKey(row, fetchUrl);
                const cached = cacheKey ? memoryCache.get(cacheKey) : null;

                if (cached && isCachedEntryValidForRow(cached, currentChapterText)) {
                    touchMemoryCacheEntry(cacheKey, cached);
                    renderNextChapterCell(row, colIndex, cached);
                    continue;
                }

                const existingNext = getExistingNextLinkEntry(row, colIndex);
                if (existingNext && isCachedEntryValidForRow(existingNext, currentChapterText)) {
                    if (cacheKey) {
                        touchMemoryCacheEntry(cacheKey, existingNext);
                        saveCache();
                    }
                    renderNextChapterCell(row, colIndex, existingNext);
                    continue;
                }

                renderNextChapterCell(row, colIndex, { placeholder: "..." });

                if (fetchUrl && cacheKey && !inflightByCacheKey.has(cacheKey)) {
                    inflightByCacheKey.set(cacheKey, true);
                    needsFetch = true;
                    enqueueRowFetch(row, fetchUrl, currentChapterText, cacheKey, 0);
                }
            }

            registerAndSyncTablesorter(table, layoutInfo);

            if (needsFetch) {
                scheduleQueueDrain(25);
            }
        });
    }

    // ---------------------------------------------------------------------
    // MutationObserver & lifecycle
    // ---------------------------------------------------------------------
    function withMutationsSuppressed(fn) {
        isApplyingMutations = true;
        try {
            return fn();
        } finally {
            window.setTimeout(() => {
                isApplyingMutations = false;
            }, 0);
        }
    }

    function schedulePipelineRun(delayMs = 80) {
        if (isApplyingMutations) return;
        if (debounceTimer !== null) {
            window.clearTimeout(debounceTimer);
        }
        debounceTimer = window.setTimeout(() => {
            debounceTimer = null;
            processReadingListPipeline();
        }, delayMs);
    }

    function isRelevantMutation(mutation) {
        if (!mutation) return false;
        const target = mutation.target;
        if (!target) return false;

        const el = target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement;
        if (!el) return false;

        if (
            el.classList &&
            (el.classList.contains(NEXT_COL_CLASS) ||
                el.classList.contains(NEXT_LINK_CLASS) ||
                el.closest(`.${NEXT_COL_CLASS}`))
        ) {
            return false;
        }

        if (mutation.type === "attributes") {
            const attrName = mutation.attributeName || "";
            if (attrName === "class" && el.tagName === "TH") {
                return false;
            }
            if (attrName === "data-nu-status-updated-at") {
                return true;
            }
        }

        return true;
    }

    function startObserver() {
        if (observer) return;
        const targetNode = getReadingListTable() || document.body;
        if (!targetNode) return;

        observer = new MutationObserver((mutations) => {
            if (isApplyingMutations) return;
            const hasRelevant = mutations.some(isRelevantMutation);
            if (hasRelevant) {
                schedulePipelineRun(100);
            }
        });

        observer.observe(targetNode, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["class", "data-status", "data-nu-status-updated-at"]
        });
    }

    function init() {
        loadCache();
        processReadingListPipeline();
        startObserver();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init, { once: true });
    } else {
        init();
    }
})();
