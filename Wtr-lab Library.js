// ==UserScript==
// @name         Library Compact Spreadsheet (9 Columns)
// @namespace    https://violentmonkey.github.io/
// @version      3.1
// @description  Compact, sortable 9-column layout with vertically centered titles and content-sized columns
// @match        https://wtr-lab.com/en/library*
// @run-at       document-end
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  const LIST_SELECTOR = '.layout-body .library-list';
  const HEADER_CLASS = 'sheet-header';
  const ROW_CLASS = 'sheet-row';
  const GENERATED_SELECTOR = [
    `.${HEADER_CLASS}`,
    '.sheet-val-read',
    '.sheet-val-updated',
    '.sheet-val-progress',
    '.sheet-val-rating',
    '.sheet-val-available',
    '.sheet-continue-icon'
  ].join(', ');

  const GRID_TEMPLATE = '34px minmax(150px, 1fr) 48px 48px 76px 42px 48px 32px 48px';

  const COLUMNS = [{
      label: '',
      className: 'col-cover'
    },
    {
      label: 'Title',
      key: 'title',
      className: 'col-title'
    },
    {
      label: 'Re',
      key: 'read',
      className: 'col-read'
    },
    {
      label: 'Up',
      key: 'updated',
      className: 'col-updated'
    },
    {
      label: 'Pr',
      key: 'progress',
      className: 'col-progress'
    },
    {
      label: '★',
      key: 'rating',
      className: 'col-rating'
    },
    {
      label: 'Av',
      key: 'available',
      className: 'col-available'
    },
    {
      label: '',
      className: 'col-continue'
    },
    {
      label: '',
      className: 'col-status'
    }
  ];

  const DEFAULT_DIRECTIONS = {
    title: true,
    read: true,
    updated: true,
    progress: false,
    rating: false,
    available: false
  };

  const TIME_UNITS = {
    s: 1,
    m: 60,
    h: 3600,
    d: 86400,
    w: 604800,
    mo: 2592000,
    y: 31536000
  };

  let activeSort = 'available';
  let sortAscending = false;
  let progressPart = 1;
  let frameId = null;
  let reconciling = false;

  function injectStyles() {
    let style = document.getElementById('sheet-compact-styles');

    if (!style) {
      style = document.createElement('style');
      style.id = 'sheet-compact-styles';
      (document.head || document.documentElement).appendChild(style);
    }

    style.textContent = `
      ${LIST_SELECTOR} {
        display: flex !important;
        flex-direction: column !important;
        gap: 0 !important;
      }

      ${LIST_SELECTOR} > .load-more {
        order: 9999;
        margin-top: 8px;
      }

      .${HEADER_CLASS} {
        display: grid !important;
        grid-template-columns: ${GRID_TEMPLATE} !important;
        align-items: center !important;
        gap: 6px !important;
        position: sticky;
        top: 0;
        z-index: 10;
        padding: 6px 8px;
        font-size: 12px;
        font-weight: 600;
        border-bottom: 1px solid rgba(128, 128, 128, .35);
        background: var(--card, var(--background, #18181b));
      }

      .${HEADER_CLASS} .sheet-col {
        width: 100%;
        text-align: center;
      }

      .${HEADER_CLASS} .col-title {
        text-align: left;
      }

      .${HEADER_CLASS} .col-available {
        text-align: right;
      }

      .sheet-sortable {
        cursor: pointer;
        user-select: none;
        white-space: nowrap;
      }

      .sheet-sortable:hover {
        opacity: .75;
      }

      .${ROW_CLASS} {
        display: grid !important;
        grid-template-columns: ${GRID_TEMPLATE} !important;
        align-items: center !important;
        gap: 6px !important;
        width: 100% !important;
        height: 40px !important;
        min-height: 40px !important;
        max-height: 40px !important;
        padding: 2px 8px !important;
        border-radius: 0 !important;
        border-left: 0 !important;
        border-right: 0 !important;
        border-top: 0 !important;
        border-bottom: 1px solid rgba(128, 128, 128, .16) !important;
        overflow: hidden !important;
      }

      .${ROW_CLASS} > .serie-item,
      .${ROW_CLASS} .detail-wrap,
      .${ROW_CLASS} .details,
      .${ROW_CLASS} .info-line,
      .${ROW_CLASS} .last_update,
      .${ROW_CLASS} > .sheet-actions {
        display: contents !important;
      }

      .sheet-cover {
        width: 26px !important;
        height: 34px !important;
        overflow: hidden !important;
        border-radius: 3px !important;
        flex: none !important;
      }

      .sheet-cover > a,
      .sheet-cover .image-wrap {
        display: block !important;
        width: 100% !important;
        height: 100% !important;
        border-radius: 0 !important;
      }

      .sheet-cover img {
        display: block !important;
        width: 100% !important;
        height: 100% !important;
        object-fit: cover !important;
      }

      .sheet-cover .status,
      .${ROW_CLASS} [role="progressbar"],
      .sheet-hidden-label {
        display: none !important;
      }

      .sheet-title {
        display: flex !important;
        align-items: center !important;
        width: 100% !important;
        height: 100% !important;
        min-height: 0 !important;
        overflow: hidden !important;
        text-align: left !important;
        white-space: nowrap !important;
        text-overflow: ellipsis !important;
        font-size: 14px !important;
        font-weight: 500;
        line-height: 1 !important;
      }

      .sheet-read-cell,
      .sheet-updated-cell,
      .sheet-progress-cell {
        overflow: hidden !important;
        font-size: 0 !important;
        line-height: 1 !important;
        white-space: nowrap !important;
      }

      .sheet-val-read,
      .sheet-val-updated,
      .sheet-val-progress,
      .sheet-val-rating,
      .sheet-val-available {
        font-size: 14px !important;
        line-height: 1 !important;
        white-space: nowrap !important;
        font-variant-numeric: tabular-nums;
      }

      .sheet-val-rating {
        display: inline-block;
        width: 100%;
        text-align: center;
      }

      .sheet-val-available {
        font-weight: 600;
        text-align: right;
      }

      .sheet-action-continue,
      .sheet-action-status {
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        width: auto !important;
        height: 28px !important;
        border: 0 !important;
      }

      .sheet-action-continue a,
      .sheet-action-status button {
        width: auto !important;
        height: 28px !important;
        min-height: 28px !important;
        padding: 0 5px !important;
        border-radius: 4px !important;
      }

      .sheet-action-status svg {
        width: 14px !important;
        height: 14px !important;
      }

      .sheet-action-status .ms-2 {
        margin-inline-start: 2px !important;
      }

      .sheet-continue-icon {
        display: inline-block;
        flex-shrink: 0;
        width: 14px !important;
        height: 14px !important;
      }

      .sheet-status-count {
        font-size: 14px !important;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
      }
    `;
  }

  function cleanTimeText(text) {
    return (text || '')
      .replace(/last\s*read\s*at\s*:?/gi, '')
      .replace(/novel\s*updated\s*:?/gi, '')
      .replace(/\s+ago\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function abbreviateTime(text) {
    let value = cleanTimeText(text).toLowerCase();
    if (!value) return '';
    if (/^(?:just now|now)$/.test(value)) return 'now';
    if (/^yesterday$/.test(value)) return '1d';

    return value
      .replace(/\ban?\s+(second|minute|hour|day|week|month|year)s?\b/gi, '1 $1')
      .replace(/\bseconds?\b/gi, 's')
      .replace(/\bminutes?\b/gi, 'm')
      .replace(/\bhours?\b/gi, 'h')
      .replace(/\bdays?\b/gi, 'd')
      .replace(/\bweeks?\b/gi, 'w')
      .replace(/\bmonths?\b/gi, 'mo')
      .replace(/\byears?\b/gi, 'y')
      .replace(/\s+/g, '');
  }

  function extractTime(source) {
    if (!source) return '';

    const spans = Array.from(source.querySelectorAll('span')).filter(
      element => !element.matches(GENERATED_SELECTOR) && !element.querySelector('span')
    );

    for (let index = spans.length - 1; index >= 0; index--) {
      const value = cleanTimeText(spans[index].textContent);
      if (value && !/last\s*read\s*at|novel\s*updated/i.test(value)) {
        return value;
      }
    }

    const clone = source.cloneNode(true);
    clone.querySelectorAll(GENERATED_SELECTOR).forEach(element => element.remove());
    return cleanTimeText(clone.textContent);
  }

  function getProgress(element) {
    if (!element) return null;

    const clone = element.cloneNode(true);
    clone.querySelectorAll(GENERATED_SELECTOR).forEach(child => child.remove());

    const match = (clone.textContent || '').match(/(\d[\d,]*)\s*\/\s*(\d[\d,]*)/);
    if (!match) return null;

    const completed = Number(match[1].replace(/,/g, ''));
    const total = Number(match[2].replace(/,/g, ''));

    if (!Number.isFinite(completed) || !Number.isFinite(total)) return null;

    return {
      completed,
      total,
      available: Math.max(0, total - completed)
    };
  }

  function getRating(serieItem) {
    const text = serieItem
      ?.querySelector('.status.top-right > span:first-child')
      ?.textContent.trim();

    if (!text) return null;

    const score = Number(text);
    return Number.isFinite(score) ? {
      score,
      display: score.toFixed(1)
    } : null;
  }

  function syncValue(parent, className, value) {
    if (!parent) return;

    let target = Array.from(parent.children).find(element =>
      element.classList.contains(className)
    );

    if (value === '' || value === null || value === undefined) {
      target?.remove();
      return;
    }

    if (!target) {
      target = document.createElement('span');
      target.className = className;
      parent.appendChild(target);
    }

    const text = String(value);
    if (target.textContent !== text) target.textContent = text;
  }

  function createContinueIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('sheet-continue-icon');

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('fill', 'currentColor');
    path.setAttribute('d', 'M8 5v14l11-7z');
    svg.appendChild(path);
    return svg;
  }

  function formatStatusButton(button) {
    if (!button) return;

    button.querySelectorAll('span').forEach(span => {
      const text = span.textContent.trim();

      if (/^\+?\d+$/.test(text)) {
        span.classList.add('sheet-status-count');
      } else if (!span.querySelector('svg') && !span.classList.contains('sheet-status-count')) {
        span.classList.add('sheet-hidden-label');
      }
    });
  }

  function formatActions(actions) {
    if (!actions) return;
    actions.classList.add('sheet-actions');

    const continueLink = actions.querySelector('a[href*="/chapter-"]');
    const continueCell = continueLink?.parentElement;
    continueCell?.classList.add('sheet-action-continue');

    if (continueLink) {
      continueLink.setAttribute('aria-label', 'Continue');
      continueLink.setAttribute('title', 'Continue');

      continueLink.querySelectorAll('span').forEach(span => {
        if (!span.querySelector('svg')) span.classList.add('sheet-hidden-label');
      });

      if (!continueLink.querySelector('.sheet-continue-icon')) {
        continueLink.prepend(createContinueIcon());
      }
    }

    const statusButton = actions.querySelector('button[data-slot="dropdown-menu-trigger"]');
    statusButton?.parentElement?.classList.add('sheet-action-status');
    formatStatusButton(statusButton);
  }

  function formatRow(row) {
    const serieItem = row.querySelector(':scope > .serie-item');
    if (!serieItem) return;

    row.classList.add(ROW_CLASS);

    const cover = serieItem.querySelector('.image-wrap');
    cover?.classList.add('sheet-cover');

    const title = serieItem.querySelector('a.title');
    title?.classList.add('sheet-title');

    const lastUpdate = serieItem.querySelector('.last_update');
    if (lastUpdate) {
      const spans = Array.from(lastUpdate.children).filter(
        element => element.tagName === 'SPAN'
      );

      if (spans[0]) {
        spans[0].classList.add('sheet-read-cell');
        syncValue(spans[0], 'sheet-val-read', abbreviateTime(extractTime(spans[0])));
      }

      if (spans[1]) {
        spans[1].classList.add('sheet-updated-cell');
        syncValue(spans[1], 'sheet-val-updated', abbreviateTime(extractTime(spans[1])));
      }
    }

    const infoLine = serieItem.querySelector('.info-line');
    if (infoLine) {
      const progressElement = Array.from(infoLine.children).find(element =>
        element !== lastUpdate &&
        element.matches('span') &&
        /\d[\d,]*\s*\/\s*\d[\d,]*/.test(element.textContent || '')
      );

      if (progressElement) {
        progressElement.classList.add('sheet-progress-cell');
        const progress = getProgress(progressElement);
        const rating = getRating(serieItem);

        syncValue(
          progressElement,
          'sheet-val-progress',
          progress ? `${progress.completed}/${progress.total}` : ''
        );
        syncValue(infoLine, 'sheet-val-rating', rating ? rating.display : '—');
        syncValue(infoLine, 'sheet-val-available', progress ? progress.available : '');
      }
    }

    const actions = Array.from(row.children).find(element =>
      element.querySelector('a[href*="/chapter-"], button[data-slot="dropdown-menu-trigger"]')
    );
    formatActions(actions);
  }

  function updateSortHeaders() {
    document.querySelectorAll(`.${HEADER_CLASS} .sheet-sortable`).forEach(cell => {
      const key = cell.dataset.sort;
      const label = cell.dataset.label;
      const active = key === activeSort;
      const arrow = active ? (sortAscending ? '↑' : '↓') : '↕';

      cell.textContent = key === 'progress' ?
        (active ? `${label}:${progressPart} ${arrow}` : `${label} ↕`) :
        `${label} ${arrow}`;

      cell.title = key === 'progress' ?
        'Click to sort by completed chapters or total chapters' :
        `Sort by ${label}`;

      cell.setAttribute(
        'aria-sort',
        active ? (sortAscending ? 'ascending' : 'descending') : 'none'
      );
    });
  }

  function changeSort(key) {
    if (key === 'progress') {
      if (activeSort !== key) {
        activeSort = key;
        progressPart = 1;
        sortAscending = false;
      } else if (!sortAscending) {
        sortAscending = true;
      } else if (progressPart === 1) {
        progressPart = 2;
        sortAscending = false;
      } else {
        progressPart = 1;
        sortAscending = false;
      }
    } else if (activeSort === key) {
      sortAscending = !sortAscending;
    } else {
      activeSort = key;
      sortAscending = DEFAULT_DIRECTIONS[key];
    }

    updateSortHeaders();
    document.querySelectorAll(LIST_SELECTOR).forEach(sortList);
  }

  function buildHeader() {
    const header = document.createElement('div');
    header.className = HEADER_CLASS;
    header.setAttribute('role', 'row');

    COLUMNS.forEach(column => {
      const cell = document.createElement('div');
      cell.className = `sheet-col ${column.className}`;
      cell.setAttribute('role', 'columnheader');

      if (column.key) {
        cell.classList.add('sheet-sortable');
        cell.dataset.sort = column.key;
        cell.dataset.label = column.label;
        cell.tabIndex = 0;
        cell.setAttribute('aria-sort', 'none');
        cell.addEventListener('click', () => changeSort(column.key));
        cell.addEventListener('keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            cell.click();
          }
        });
      }

      cell.textContent = column.label;
      header.appendChild(cell);
    });

    return header;
  }

  function getTimeSortValue(text) {
    const value = abbreviateTime(text);
    if (!value) return null;
    if (value === 'now') return 0;

    const match = value.match(/^(\d+)(mo|s|m|h|d|w|y)$/);
    return match ? Number(match[1]) * TIME_UNITS[match[2]] : null;
  }

  function getSortValue(row, key) {
    if (key === 'title') {
      return row.querySelector('.sheet-title')?.textContent.trim().toLowerCase() || '';
    }

    if (key === 'read' || key === 'updated') {
      const selector = key === 'read' ? '.sheet-read-cell' : '.sheet-updated-cell';
      return getTimeSortValue(extractTime(row.querySelector(selector)));
    }

    if (key === 'progress' || key === 'available') {
      const progress = getProgress(row.querySelector('.sheet-progress-cell'));
      if (!progress) return null;
      return key === 'available' ?
        progress.available :
        (progressPart === 2 ? progress.total : progress.completed);
    }

    if (key === 'rating') {
      const text = row.querySelector('.sheet-val-rating')?.textContent.trim();
      if (!text || text === '—') return null;
      const value = Number(text);
      return Number.isFinite(value) ? value : null;
    }

    return null;
  }

  function sortList(list) {
    if (!list || !activeSort) return;

    const rows = Array.from(list.children).filter(row =>
      row.matches(`.${ROW_CLASS}`) || row.querySelector(':scope > .serie-item')
    );
    if (rows.length < 2) return;

    const sorted = rows
      .map((row, index) => ({
        row,
        index,
        value: getSortValue(row, activeSort)
      }))
      .sort((a, b) => {
        if (a.value === null && b.value !== null) return 1;
        if (b.value === null && a.value !== null) return -1;

        let comparison = 0;
        if (typeof a.value === 'string' && typeof b.value === 'string') {
          comparison = a.value.localeCompare(b.value);
        } else if (a.value !== b.value) {
          comparison = a.value < b.value ? -1 : 1;
        }

        if (comparison === 0) return a.index - b.index;
        return sortAscending ? comparison : -comparison;
      });

    const fragment = document.createDocumentFragment();
    sorted.forEach(item => fragment.appendChild(item.row));
    list.appendChild(fragment);
  }

  function reconcileAll() {
    frameId = null;
    if (reconciling || !document.body) return;

    reconciling = true;

    try {
      injectStyles();

      const ownedHeaders = new Set();

      document.querySelectorAll(LIST_SELECTOR).forEach(list => {
        if (!list.parentElement) return;

        Array.from(list.children).forEach(formatRow);

        let header = list.previousElementSibling;
        if (!header?.classList.contains(HEADER_CLASS)) {
          header = buildHeader();
          list.parentElement.insertBefore(header, list);
        }

        ownedHeaders.add(header);
        sortList(list);
      });

      document.querySelectorAll(`.layout-body .${HEADER_CLASS}`).forEach(header => {
        if (!ownedHeaders.has(header)) header.remove();
      });

      updateSortHeaders();
    } finally {
      reconciling = false;
    }
  }

  function scheduleReconcile() {
    if (frameId !== null || reconciling) return;
    frameId = requestAnimationFrame(reconcileAll);
  }

  function isInternalMutation(mutation) {
    const target = mutation.target instanceof Element ?
      mutation.target :
      mutation.target.parentElement;

    if (target?.closest(GENERATED_SELECTOR)) return true;

    if (mutation.type !== 'childList') return false;

    const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes];
    if (!changedNodes.length) return false;

    if (changedNodes.every(node => {
        const element = node instanceof Element ? node : null;
        return Boolean(element?.matches(GENERATED_SELECTOR) || element?.closest(GENERATED_SELECTOR));
      })) {
      return true;
    }

    // Sorting moves existing rows within the list. Ignore those moves to
    // prevent the observer from triggering another sort indefinitely.
    return Boolean(
      mutation.target instanceof Element &&
      mutation.target.matches(LIST_SELECTOR) &&
      changedNodes.every(node =>
        node instanceof Element && node.matches(`.${ROW_CLASS}`)
      )
    );
  }

  function initObserver() {
    const observer = new MutationObserver(mutations => {
      if (reconciling) return;
      if (mutations.some(mutation => !isInternalMutation(mutation))) {
        scheduleReconcile();
      }
    });

    observer.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true
    });
  }

  function init() {
    reconcileAll();
    initObserver();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, {
      once: true
    });
  } else {
    init();
  }
})();