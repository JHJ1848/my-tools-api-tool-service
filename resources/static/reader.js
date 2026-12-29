const TABS_KEY = 'md-preview-open-tabs';
const TAB_HISTORY_KEY = 'md-preview-tab-history';
const MAX_OPEN_TABS = 9;
const REQUEST_PANEL_STATE_KEY = 'md-preview-request-panel-state';
const REQUEST_TABS_STORAGE_PREFIX = 'md-preview-request-tabs:';
const REQUEST_API_CONFIG_KEY = 'md-preview-request-api-config';
const REQUEST_COLLAPSE_STATE_KEY = 'md-preview-request-collapse-state';
const REQUEST_RESPONSE_VIEW_KEY = 'md-preview-response-view';
const TOC_COLLAPSE_STORAGE_PREFIX = 'md-preview-toc-collapse:';
const HEADING_COLLAPSE_STORAGE_PREFIX = 'md-preview-heading-collapse:';
const REQUEST_API_DEFAULT_HOST = location.hostname;
const REQUEST_API_DEFAULT_PORT = location.port || (location.protocol === 'https:' ? '443' : '80');
const REQUEST_EMPTY_RESPONSE_TEXT = '点击“发送请求”查看结果';
const urlParams = new URLSearchParams(window.location.search);
let currentFilePath = urlParams.get('path');
let currentWorkspaceConfig = null;
let currentDocument = null;
let visibleFiles = [];
const documentHeadingIndex = new Map();
// Keep old primary-window data available only to its original workbench.
// Browser tabs use isolated session storage, Electron persists by window.
const viewStorage = (() => {
    const id = window.electronAPI?.windowId;
    const store = id ? localStorage : sessionStorage;
    const prefix = 'md-preview-window:' + (id || 'browser') + ':';
    const scope = () => prefix + JSON.stringify(currentWorkspaceConfig?.effectivePath || '') + ':';
    const slot = key => scope() + key;
    const migration = 'md-preview-legacy-workspace';
    function getItem(key) {
        const value = store.getItem(slot(key));
        if (value !== null || !currentWorkspaceConfig?.effectivePath || (id && id !== 1)) return value;
        if (!localStorage.getItem(migration)) localStorage.setItem(migration, scope());
        if (localStorage.getItem(migration) !== scope()) return null;
        const legacy = localStorage.getItem(key);
        if (legacy !== null) store.setItem(slot(key), legacy);
        return legacy;
    }
    function setItem(key, value) {
        store.setItem(slot(key), value);
    }
    function clearHistory() {
        for (const key of [TAB_HISTORY_KEY, 'md_preview_socket_history']) {
            for (const stored of Object.keys(store)) {
                if (stored.startsWith(prefix) && stored.endsWith(':' + key)) store.removeItem(stored);
            }
            if (!id || id === 1) localStorage.removeItem(key);
        }
    }
    return { getItem, setItem, clearHistory, scope };
})();
window.clearViewHistory = viewStorage.clearHistory;
// A revision is valid only in this renderer, in this project and on this request tab.
const requestEpoch = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
let requestRevision = 0;

function getRequestRevision() {
    return requestEpoch + ':' + previewLoadSeq + ':' + requestRevision;
}
const TOOLTIP_DELAY_MS = 600;
let tooltipTimer = null;
let tooltipTarget = null;
let tooltipVisibleTarget = null;
let lastPreviewScrollSnapshot = null;
let lastRawScrollSnapshot = null;
let lastSidebarScrollSnapshot = null;
let currentSidebarScope = String(document.getElementById('directory-switcher')?.dataset.scope || '').trim();
let suspendHeadingHashSync = false;
let shellInitialized = false;
let sidebarLoadSeq = 0;
let previewLoadSeq = 0;
let rawLoadSeq = 0;
let sidebarFetchAbortController = null;
let previewFetchAbortController = null;
let rawFetchAbortController = null;

function escapeHtmlText(text) {
    return String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function highlightSearchText(text, term) {
    const source = String(text || '');
    const keyword = String(term || '').trim();
    if (!keyword) return escapeHtmlText(source);
    const escapedKeyword = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return escapeHtmlText(source).replace(new RegExp(escapedKeyword, 'ig'), match => `<mark>${match}</mark>`);
}

function ensureDelayedTooltip() {
    let tooltipEl = document.getElementById('delayed-tooltip');
    if (!tooltipEl) {
        tooltipEl = document.createElement('div');
        tooltipEl.id = 'delayed-tooltip';
        tooltipEl.className = 'delayed-tooltip';
        document.body.appendChild(tooltipEl);
    }
    return tooltipEl;
}

function clearTooltipTimer() {
    if (tooltipTimer) {
        window.clearTimeout(tooltipTimer);
        tooltipTimer = null;
    }
}

function hideDelayedTooltip() {
    clearTooltipTimer();
    const tooltipEl = document.getElementById('delayed-tooltip');
    if (tooltipEl) {
        tooltipEl.classList.remove('visible');
        tooltipEl.textContent = '';
    }
    tooltipTarget = null;
    tooltipVisibleTarget = null;
}

function positionDelayedTooltip(target) {
    const tooltipEl = document.getElementById('delayed-tooltip');
    if (!tooltipEl || !target) return;
    const targetRect = target.getBoundingClientRect();
    const tooltipRect = tooltipEl.getBoundingClientRect();
    const margin = 12;
    let left = targetRect.left;
    let top = targetRect.bottom + 10;
    if (left + tooltipRect.width > window.innerWidth - margin) {
        left = window.innerWidth - tooltipRect.width - margin;
    }
    if (left < margin) {
        left = margin;
    }
    if (top + tooltipRect.height > window.innerHeight - margin) {
        top = targetRect.top - tooltipRect.height - 10;
    }
    if (top < margin) {
        top = margin;
    }
    tooltipEl.style.left = `${left}px`;
    tooltipEl.style.top = `${top}px`;
}

function showDelayedTooltip(target) {
    const text = String(target?.dataset?.tooltip || '').trim();
    if (!text) return;
    const tooltipEl = ensureDelayedTooltip();
    tooltipEl.textContent = text;
    tooltipEl.classList.add('visible');
    tooltipVisibleTarget = target;
    positionDelayedTooltip(target);
}

function scheduleDelayedTooltip(target) {
    const text = String(target?.dataset?.tooltip || '').trim();
    if (!text) return;
    if (tooltipVisibleTarget === target) {
        positionDelayedTooltip(target);
        return;
    }
    clearTooltipTimer();
    tooltipTarget = target;
    tooltipTimer = window.setTimeout(() => {
        if (tooltipTarget === target) {
            showDelayedTooltip(target);
        }
    }, TOOLTIP_DELAY_MS);
}

function initTooltipSystem() {
    if (document.body.dataset.tooltipBound === 'true') return;
    document.body.dataset.tooltipBound = 'true';

    document.addEventListener('mouseover', (event) => {
        const target = event.target.closest('[data-tooltip]');
        if (!target) {
            hideDelayedTooltip();
            return;
        }
        if (target === tooltipVisibleTarget) {
            positionDelayedTooltip(target);
            return;
        }
        scheduleDelayedTooltip(target);
    });

    document.addEventListener('mouseout', (event) => {
        const currentTarget = event.target.closest('[data-tooltip]');
        if (!currentTarget) return;
        const nextTarget = event.relatedTarget?.closest?.('[data-tooltip]') || null;
        if (currentTarget === nextTarget) return;
        hideDelayedTooltip();
    });

    window.addEventListener('scroll', hideDelayedTooltip, true);
    window.addEventListener('resize', hideDelayedTooltip);
    document.addEventListener('click', hideDelayedTooltip);
}

function applyOverflowTooltips(root = document) {
    const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    scope.querySelectorAll('.tree-file').forEach(fileLink => {
        const rawPath = String(fileLink.getAttribute('data-path') || '').trim();
        const fileName = String(fileLink.getAttribute('data-name') || '').trim();
        const tooltipText = rawPath || fileName;
        if (!tooltipText) return;
        fileLink.dataset.tooltip = tooltipText;
        const fileNameEl = fileLink.querySelector('.tree-file-name');
        if (fileNameEl) {
            fileNameEl.dataset.tooltip = tooltipText;
        }
    });
}

function initShellOnce() {
    if (shellInitialized) return;
    initTooltipSystem();
    initRequestPanel();
    shellInitialized = true;
}

function getCodeBlockText(index) {
    const block = document.getElementById('markdown-body')?.querySelectorAll('pre')[index];
    if (!block) return undefined;
    return block.querySelector('code')?.textContent ?? block.firstChild?.textContent ?? '';
}

let codeBlockObserver = null;
function highlightMarkdownCodeBlocks() {
    const markdownBody = document.getElementById('markdown-body');
    if (!markdownBody) return;
    codeBlockObserver?.disconnect();
    codeBlockObserver = null;

    markdownBody.querySelectorAll('pre').forEach((pre, index) => {
        if (!pre.querySelector('.copy-code-btn')) {
            pre.classList.add('code-block-wrapper');
            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.className = 'copy-code-btn';
            copyBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right:2px;"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>复制';
            copyBtn.title = '复制代码内容';
            copyBtn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const textToCopy = getCodeBlockText(index);
                try {
                    if (navigator.clipboard && navigator.clipboard.writeText) {
                        await navigator.clipboard.writeText(textToCopy);
                    } else {
                        const ta = document.createElement('textarea');
                        ta.value = textToCopy;
                        document.body.appendChild(ta);
                        ta.select();
                        document.execCommand('copy');
                        document.body.removeChild(ta);
                    }
                    copyBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#7ee787" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin-right:2px;"><polyline points="20 6 9 17 4 12"/></svg>已复制';
                    copyBtn.classList.add('copied');
                    pushRequestMessage('代码已复制到剪贴板', 'success');
                    setTimeout(() => {
                        copyBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right:2px;"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>复制';
                        copyBtn.classList.remove('copied');
                    }, 2000);
                } catch (err) {
                    pushRequestMessage('复制失败: ' + err, 'error');
                }
            });
            pre.appendChild(copyBtn);
        }
    });

    if (!window.hljs) return;
    const blocks = markdownBody.querySelectorAll('pre code:not([data-highlighted])');
    if (blocks.length <= 12 || !window.IntersectionObserver) {
        blocks.forEach(block => window.hljs.highlightElement(block));
        return;
    }
    // Keep distant code plain until it approaches the visible reading area.
    codeBlockObserver = new IntersectionObserver((entries, observer) => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            observer.unobserve(entry.target);
            if (entry.target.isConnected) window.hljs.highlightElement(entry.target);
        }
    }, { root: markdownBody, rootMargin: '360px 0px' });
    blocks.forEach(block => codeBlockObserver.observe(block));
}

function ensureSidebarAndTocHeaderIcons() {
    // 纯净排版，不额外注入 emoji 前缀
}

function createBreadcrumbSegment(text, className, options = {}) {
    const segment = document.createElement('span');
    segment.className = `breadcrumb-segment ${className}`.trim();
    segment.textContent = text;
    segment.dataset.tooltip = text;
    if (typeof options.onClick === 'function') {
        segment.classList.add('breadcrumb-segment-clickable');
        segment.addEventListener('click', options.onClick);
    }
    return segment;
}

function getScrollProgress(element) {
    if (!element) return 0;
    const maxScroll = Math.max(element.scrollHeight - element.clientHeight, 0);
    if (maxScroll <= 0) return 0;
    return element.scrollTop / maxScroll;
}

function readPresentation() {
    const raw = document.getElementById('btn-raw').classList.contains('active');
    const scrollBox = document.getElementById(raw ? 'raw-body' : 'markdown-body');
    return {
        mode: raw ? 'raw' : 'preview',
        progress: getScrollProgress(scrollBox),
        headingId: parseHeadingLocation().headingId || '',
        layout: {
            sidebar: document.getElementById('sidebar-container').style.display !== 'none',
            outline: document.getElementById('toc-container').style.display !== 'none',
            api: document.getElementById('request-panel').classList.contains('expanded'),
            immersive: Boolean(window.isImmersiveReading?.())
        }
    };
}

function setReadingPosition(progress) {
    const raw = document.getElementById('btn-raw').classList.contains('active');
    const scrollBox = document.getElementById(raw ? 'raw-body' : 'markdown-body');
    scrollBox.scrollTop = Math.max(0, scrollBox.scrollHeight - scrollBox.clientHeight) * progress;
    return getScrollProgress(scrollBox);
}

function getRawLineHeight(rawBody) {
    if (!rawBody) return 20.8;
    const computed = window.getComputedStyle(rawBody);
    const lineHeight = parseFloat(computed.lineHeight);
    if (Number.isFinite(lineHeight)) return lineHeight;
    const fontSize = parseFloat(computed.fontSize);
    return Number.isFinite(fontSize) ? fontSize * 1.6 : 20.8;
}

function normalizeCompareText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
}

function capturePreviewScrollSnapshot() {
    const markdownBody = document.getElementById('markdown-body');
    const activeItem = document.querySelector('.toc-item.active') || document.querySelector('.toc-item.toc-active-l3');
    return {
        progress: getScrollProgress(markdownBody),
        headingId: String(activeItem?.getAttribute('data-id') || '').trim(),
        headingLevel: activeItem ? getTocLevel(activeItem) : 0,
        headingText: normalizeCompareText(activeItem?.querySelector('.toc-label')?.textContent || activeItem?.textContent || '')
    };
}

function captureRawScrollSnapshot() {
    const rawBody = document.getElementById('raw-body');
    const lineHeight = getRawLineHeight(rawBody);
    return {
        progress: getScrollProgress(rawBody),
        topLine: Math.max(Math.round((rawBody?.scrollTop || 0) / lineHeight), 0)
    };
}

function findRawHeadingLine(rawText, level, headingText) {
    if (!rawText || !level || !headingText) return -1;
    const targetText = normalizeCompareText(headingText);
    const lines = String(rawText || '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const match = lines[i].match(/^\s*(#{1,6})\s+(.+?)\s*$/);
        if (!match) continue;
        if (match[1].length !== level) continue;
        if (normalizeCompareText(match[2]) === targetText) {
            return i;
        }
    }
    return -1;
}

function syncRawScrollFromPreview(snapshot) {
    const rawBody = document.getElementById('raw-body');
    if (!rawBody || !snapshot) return;
    const maxScroll = Math.max(rawBody.scrollHeight - rawBody.clientHeight, 0);
    rawBody.scrollTop = maxScroll * Math.max(Math.min(snapshot.progress || 0, 1), 0);
    if (rawBody.scrollTop > 0) return;
    const lineHeight = getRawLineHeight(rawBody);
    const headingLineIndex = findRawHeadingLine(rawBody.textContent || '', snapshot.headingLevel, snapshot.headingText);
    if (headingLineIndex >= 0) {
        rawBody.scrollTop = Math.max(headingLineIndex * lineHeight, 0);
    }
}

function syncPreviewScrollFromRaw(snapshot) {
    const markdownBody = document.getElementById('markdown-body');
    if (!markdownBody || !snapshot) return;
    requestAnimationFrame(() => {
        const maxScroll = Math.max(markdownBody.scrollHeight - markdownBody.clientHeight, 0);
        markdownBody.scrollTop = maxScroll * Math.max(Math.min(snapshot.progress || 0, 1), 0);
    });
}

function buildHeadingChain(levelData = {}, targetId = '') {
    return [1, 2, 3]
        .map(level => {
            const item = levelData[level];
            if (!item || !item.text || !item.id) return null;
            return { level, text: String(item.text).trim(), id: String(item.id).trim(), active: String(item.id).trim() === String(targetId || '').trim() };
        })
        .filter(Boolean);
}

function renderBreadcrumb(levelData = {}) {
    const breadcrumbEl = document.getElementById('breadcrumb-path');
    if (!breadcrumbEl) return;
    const fullPath = String(breadcrumbEl.dataset.fullPath || currentFilePath || '').trim();
    breadcrumbEl.innerHTML = '';
    if (fullPath) {
        breadcrumbEl.appendChild(createBreadcrumbSegment(fullPath, 'breadcrumb-segment-path'));
    }
    buildHeadingChain(levelData).forEach((item) => {
        const separator = document.createElement('span');
        separator.className = 'breadcrumb-separator';
        separator.textContent = '>';
        breadcrumbEl.appendChild(separator);
        breadcrumbEl.appendChild(createBreadcrumbSegment(
            `${'#'.repeat(item.level)}${item.text}`,
            `breadcrumb-segment-level${item.level}`,
            { onClick: () => scrollToHeading(item.id) }
        ));
    });
}

function encodeHeadingLocation(headingId, levelData = {}) {
    const chain = buildHeadingChain(levelData, headingId);
    if (!headingId && chain.length === 0) return '';
    const params = new URLSearchParams();
    if (headingId) params.set('h', headingId);
    chain.forEach(item => params.set(`l${item.level}`, item.text));
    return params.toString();
}

function parseHeadingLocation() {
    const rawHash = String(window.location.hash || '').replace(/^#/, '').trim();
    if (!rawHash) return { legacyId: '', headingId: '', levels: { 1: '', 2: '', 3: '' } };
    if (!rawHash.includes('=')) {
        return { legacyId: decodeURIComponent(rawHash), headingId: '', levels: { 1: '', 2: '', 3: '' } };
    }
    const params = new URLSearchParams(rawHash);
    return {
        legacyId: '',
        headingId: String(params.get('h') || '').trim(),
        levels: {
            1: String(params.get('l1') || '').trim(),
            2: String(params.get('l2') || '').trim(),
            3: String(params.get('l3') || '').trim()
        }
    };
}

function findHeadingByChain(parsedLocation) {
    const normalizedLevels = {
        1: normalizeCompareText(parsedLocation?.levels?.[1] || ''),
        2: normalizeCompareText(parsedLocation?.levels?.[2] || ''),
        3: normalizeCompareText(parsedLocation?.levels?.[3] || '')
    };
    const tocItems = Array.from(document.querySelectorAll('.toc-item'));
    if (!tocItems.length) return '';
    let currentLevels = { 1: '', 2: '', 3: '' };
    const candidates = [];
    tocItems.forEach(item => {
        const level = getTocLevel(item);
        if (level < 1 || level > 3) return;
        currentLevels = {
            ...currentLevels,
            [level]: normalizeCompareText(item.querySelector('.toc-label')?.textContent || item.textContent || '')
        };
        for (let i = level + 1; i <= 3; i++) {
            currentLevels[i] = '';
        }
        candidates.push({
            id: String(item.getAttribute('data-id') || '').trim(),
            levels: { ...currentLevels }
        });
    });
    const exact = candidates.find(candidate => {
        if (normalizedLevels[3] && candidate.levels[3] !== normalizedLevels[3]) return false;
        if (normalizedLevels[2] && candidate.levels[2] !== normalizedLevels[2]) return false;
        if (normalizedLevels[1] && candidate.levels[1] !== normalizedLevels[1]) return false;
        return Boolean(candidate.id);
    });
    if (exact) return exact.id;
    if (normalizedLevels[3]) {
        const level3 = candidates.find(candidate => candidate.levels[3] === normalizedLevels[3] && candidate.id);
        if (level3) return level3.id;
    }
    if (normalizedLevels[2]) {
        const level2 = candidates.find(candidate => candidate.levels[2] === normalizedLevels[2] && candidate.id);
        if (level2) return level2.id;
    }
    if (normalizedLevels[1]) {
        const level1 = candidates.find(candidate => candidate.levels[1] === normalizedLevels[1] && candidate.id);
        if (level1) return level1.id;
    }
    return '';
}

function normalizeHeadingTextToAnchorId(text) {
    if (!text) return '';
    return String(text)
        .toLowerCase()
        .replace(/[^\u4e00-\u9fa5a-z0-9\s-]/g, '')
        .replace(/[\s-]+/g, '-')
        .trim();
}

function stripPunctuation(str) {
    return String(str || '').toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]/g, '');
}

function resolveHeadingLocationTarget(parsedLocation) {
    if (!parsedLocation) return '';
    const headingId = String(parsedLocation?.headingId || '').trim();
    const legacyId = String(parsedLocation?.legacyId || '').trim();
    const l1 = String(parsedLocation?.levels?.[1] || '').trim();
    const l2 = String(parsedLocation?.levels?.[2] || '').trim();
    const l3 = String(parsedLocation?.levels?.[3] || '').trim();

    const hasTarget = Boolean(headingId || legacyId || l1 || l2 || l3);
    if (!hasTarget) return '';

    // 1. 直接 ID 匹配
    if (headingId) {
        if (document.getElementById(headingId)) return headingId;
        const slugId = normalizeHeadingTextToAnchorId(headingId);
        if (slugId && document.getElementById(slugId)) return slugId;
    }
    if (legacyId) {
        if (document.getElementById(legacyId)) return legacyId;
        const slugLegacy = normalizeHeadingTextToAnchorId(legacyId);
        if (slugLegacy && document.getElementById(slugLegacy)) return slugLegacy;
    }

    // 2. 通过 TOC 层级链查找
    const chainTarget = findHeadingByChain(parsedLocation);
    if (chainTarget && document.getElementById(chainTarget)) return chainTarget;

    // 3. 在 TOC 节点中查找（支持中英符号、空格容错）
    const targetPunc = stripPunctuation(headingId || legacyId || l3 || l2 || l1);
    if (targetPunc) {
        const tocItems = Array.from(document.querySelectorAll('.toc-item'));
        for (const item of tocItems) {
            const itemText = (item.querySelector('.toc-label')?.textContent || item.textContent || '').trim();
            const itemId = item.getAttribute('data-id') || '';
            if (itemId && stripPunctuation(itemId) === targetPunc) {
                if (document.getElementById(itemId)) return itemId;
            }
            if (itemText && stripPunctuation(itemText) === targetPunc) {
                if (itemId && document.getElementById(itemId)) return itemId;
            }
        }

        // 4. 在正文所有标题元素中查找
        const headings = Array.from(document.querySelectorAll('.markdown-body h1, .markdown-body h2, .markdown-body h3, .markdown-body h4, .markdown-body h5, .markdown-body h6'));
        for (const h of headings) {
            if (h.id && stripPunctuation(h.id) === targetPunc) return h.id;
            if (stripPunctuation(h.textContent) === targetPunc && h.id) return h.id;
        }
    }

    return '';
}

function applyHeadingLocationFromUrl() {
    if (!currentFilePath) return;
    const parsed = parseHeadingLocation();
    const hasTarget = Boolean(parsed.headingId || parsed.legacyId || parsed.levels[1] || parsed.levels[2] || parsed.levels[3]);

    if (!hasTarget) {
        // URL 中无标题 -> 定位到首行
        const contentArea = document.querySelector('.markdown-body');
        if (contentArea) contentArea.scrollTop = 0;
        const tocList = document.querySelector('.toc-list');
        if (tocList) tocList.scrollTop = 0;
        document.querySelectorAll('.toc-item.active, .toc-item.toc-active-l3').forEach(el => el.classList.remove('active', 'toc-active-l3'));
        renderBreadcrumb();
        return;
    }

    const targetId = resolveHeadingLocationTarget(parsed);
    if (!targetId) {
        // 未能匹配到对应标题 -> 安全定位到首行
        const contentArea = document.querySelector('.markdown-body');
        if (contentArea) contentArea.scrollTop = 0;
        return;
    }

    const navigation = previewLoadSeq;
    const anchor = window.location.hash;
    const doLocate = () => {
        if (navigation !== previewLoadSeq || window.location.hash !== anchor) return;
        suspendHeadingHashSync = true;
        scrollToHeading(targetId, { skipUrlSync: true });
        window.setTimeout(() => {
            suspendHeadingHashSync = false;
        }, 220);
    };

    doLocate();
    window.setTimeout(doLocate, 100);
    window.setTimeout(doLocate, 320);
}

async function loadRawContent(force = false) {
    const rawBody = document.getElementById('raw-body');
    if (!rawBody || !currentFilePath) return;
    if (!force && rawBody.dataset.loadedPath === currentFilePath && rawBody.textContent) {
        return;
    }
    if (rawFetchAbortController) {
        rawFetchAbortController.abort();
    }
    const requestSeq = ++rawLoadSeq;
    const controller = new AbortController();
    rawFetchAbortController = controller;
    rawBody.dataset.loadedPath = '';
    rawBody.textContent = '正在加载原文本...';
    try {
        const response = window.nativeCall ? null :
            await fetch(`/md-content?path=${encodeURIComponent(currentFilePath)}`, { signal: controller.signal });
        const text = response === null ? (await window.nativeCall('document.read', { path: currentFilePath })).content :
            response.ok ? await response.text() : '无法加载内容';
        if (requestSeq !== rawLoadSeq || controller.signal.aborted) return;
        rawBody.textContent = text;
        if (!response || response.ok) {
            rawBody.dataset.loadedPath = currentFilePath;
        }
    } catch (error) {
        if (error && error.name === 'AbortError') return;
        rawBody.textContent = '无法加载内容';
    } finally {
        if (rawFetchAbortController === controller) {
            rawFetchAbortController = null;
        }
    }
}

function getHeadingCollapseStorageKey() {
    return `${HEADING_COLLAPSE_STORAGE_PREFIX}${currentFilePath || '__global__'}`;
}

function readHeadingCollapseState() {
    try {
        const raw = viewStorage.getItem(getHeadingCollapseStorageKey());
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (error) {
        return {};
    }
}

function writeHeadingCollapseState(state) {
    viewStorage.setItem(getHeadingCollapseStorageKey(), JSON.stringify(state || {}));
}

function getHeadingLevel(node) {
    const match = String(node?.tagName || '').match(/^H([1-4])$/i);
    return match ? Number(match[1]) : 0;
}

function getHeadingCollapseId(heading, index = 0) {
    if (!heading) return '';
    if (heading.id) return heading.id;
    const text = String(heading.textContent || '').trim().toLowerCase().replace(/\s+/g, '-');
    return text ? `heading-${text}-${index}` : `heading-${index}`;
}

function getSectionNodesForHeading(heading) {
    const nodes = [];
    const level = getHeadingLevel(heading);
    let next = heading ? heading.nextElementSibling : null;
    while (next) {
        const nextLevel = getHeadingLevel(next);
        if (nextLevel > 0 && nextLevel <= level) break;
        nodes.push(next);
        next = next.nextElementSibling;
    }
    return nodes;
}

function animateSectionNode(node, collapse, immediate = false) {
    if (!node) return;
    if (node.__mdCollapseTimer) {
        clearTimeout(node.__mdCollapseTimer);
        node.__mdCollapseTimer = null;
    }
    if (immediate) {
        node.classList.remove('md-section-collapsing');
        node.classList.remove('md-section-revealing');
        if (collapse) {
            node.classList.add('md-section-hidden');
            node.classList.add('md-collapsed-content');
        } else {
            node.classList.remove('md-section-hidden');
            node.classList.remove('md-collapsed-content');
        }
        return;
    }
    node.classList.add('md-collapsible-anim');
    if (collapse) {
        if (node.classList.contains('md-section-hidden')) return;
        node.classList.remove('md-section-revealing');
        node.classList.add('md-section-collapsing');
        node.__mdCollapseTimer = setTimeout(() => {
            node.classList.add('md-section-hidden');
            node.classList.add('md-collapsed-content');
            node.classList.remove('md-section-collapsing');
            node.__mdCollapseTimer = null;
        }, 170);
        return;
    }
    const wasHidden = node.classList.contains('md-section-hidden') || node.classList.contains('md-collapsed-content');
    node.classList.remove('md-section-hidden');
    node.classList.remove('md-collapsed-content');
    if (!wasHidden) return;
    node.classList.add('md-section-revealing');
    requestAnimationFrame(() => {
        node.classList.remove('md-section-revealing');
    });
}

function setHeadingCollapsed(heading, collapsed, options = {}) {
    const shouldCollapse = Boolean(collapsed);
    const immediate = Boolean(options.immediate);
    heading.classList.toggle('md-collapsed', shouldCollapse);
    heading.classList.toggle('is-collapsed', shouldCollapse);
    heading.setAttribute('aria-expanded', shouldCollapse ? 'false' : 'true');
    getSectionNodesForHeading(heading).forEach(node => {
        animateSectionNode(node, shouldCollapse, immediate);
    });
}

function expandCollapsedAncestorsForHeading(targetHeading) {
    const contentArea = document.querySelector('.markdown-body');
    if (!contentArea || !targetHeading) return;
    const headings = Array.from(contentArea.querySelectorAll('h1, h2, h3, h4'));
    const targetIndex = headings.indexOf(targetHeading);
    if (targetIndex < 0) return;
    const collapseState = readHeadingCollapseState();
    const stack = [];
    for (let i = 0; i <= targetIndex; i++) {
        const heading = headings[i];
        const level = getHeadingLevel(heading);
        while (stack.length && stack[stack.length - 1].level >= level) {
            stack.pop();
        }
        if (i < targetIndex) {
            stack.push({ heading, level, id: getHeadingCollapseId(heading, i) });
        }
    }
    let changed = false;
    stack.forEach(item => {
        if (!item.heading.classList.contains('md-collapsed') && !item.heading.classList.contains('is-collapsed')) return;
        setHeadingCollapsed(item.heading, false, { immediate: true });
        if (collapseState[item.id]) {
            delete collapseState[item.id];
            changed = true;
        }
    });
    if (changed) writeHeadingCollapseState(collapseState);
}

function setDocumentSectionCollapsed(heading, collapsed, immediate = false) {
    setHeadingCollapsed(heading, collapsed, { immediate });
    const state = readHeadingCollapseState();
    if (collapsed) state[heading.dataset.collapseId] = true;
    else delete state[heading.dataset.collapseId];
    writeHeadingCollapseState(state);
}

function initHeadingCollapse() {
    const contentArea = document.querySelector('.markdown-body');
    if (!contentArea) return;
    const headings = Array.from(contentArea.querySelectorAll('h1, h2, h3, h4'));
    if (!headings.length) return;
    const collapseState = readHeadingCollapseState();
    headings.forEach((heading, index) => {
        heading.classList.add('md-collapsible-heading');
        const collapseId = getHeadingCollapseId(heading, index);
        heading.dataset.collapseId = collapseId;
        heading.setAttribute('role', 'button');
        heading.setAttribute('tabindex', '0');
        if (collapseState[collapseId]) setHeadingCollapsed(heading, true, { immediate: true });
        else heading.setAttribute('aria-expanded', 'true');
        if (heading.dataset.collapseBound === 'true') return;
        heading.dataset.collapseBound = 'true';
        heading.addEventListener('click', (event) => {
            if (event.target.closest('.invoke-request-btn-wrap,button,a,input,textarea,select,label')) return;
            const nextCollapsed = !heading.classList.contains('md-collapsed') && !heading.classList.contains('is-collapsed');
            setDocumentSectionCollapsed(heading, nextCollapsed);
        });
        heading.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            const nextCollapsed = !heading.classList.contains('md-collapsed') && !heading.classList.contains('is-collapsed');
            setDocumentSectionCollapsed(heading, nextCollapsed);
        });
    });
}

function readRequestApiConfig() {
    try {
        const raw = viewStorage.getItem(REQUEST_API_CONFIG_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        const host = String(parsed?.host || REQUEST_API_DEFAULT_HOST).trim() || REQUEST_API_DEFAULT_HOST;
        const port = String(parsed?.port || REQUEST_API_DEFAULT_PORT).trim() || REQUEST_API_DEFAULT_PORT;
        return { host, port };
    } catch (error) {
        return { host: REQUEST_API_DEFAULT_HOST, port: REQUEST_API_DEFAULT_PORT };
    }
}

function writeRequestApiConfig(config) {
    const host = String(config?.host || '').trim() || REQUEST_API_DEFAULT_HOST;
    const port = String(config?.port || '').trim() || REQUEST_API_DEFAULT_PORT;
    viewStorage.setItem(REQUEST_API_CONFIG_KEY, JSON.stringify({ host, port }));
    ++requestRevision;
    return { host, port };
}

function readCollapseState() {
    try {
        return JSON.parse(viewStorage.getItem(REQUEST_COLLAPSE_STATE_KEY) || '{}') || {};
    } catch (error) {
        return {};
    }
}

function writeCollapseState(state) {
    viewStorage.setItem(REQUEST_COLLAPSE_STATE_KEY, JSON.stringify(state || {}));
}

function getResponseViewMode() {
    const mode = viewStorage.getItem(REQUEST_RESPONSE_VIEW_KEY) || 'raw';
    return mode === 'preview' ? 'preview' : 'raw';
}

function setResponseViewMode(mode) {
    const nextMode = mode === 'preview' ? 'preview' : 'raw';
    viewStorage.setItem(REQUEST_RESPONSE_VIEW_KEY, nextMode);
    return nextMode;
}

function getRequestApiPrefix() {
    const { host, port } = readRequestApiConfig();
    return `http://${host}:${port}/api`;
}

function syncRequestApiConfigUI() {
    const { host, port } = readRequestApiConfig();
    const hostEl = document.getElementById('req-api-host');
    const portEl = document.getElementById('req-api-port');
    if (hostEl) hostEl.value = host;
    if (portEl) portEl.value = port;
    const prefixEl = document.getElementById('req-prefix');
    if (prefixEl) prefixEl.textContent = getRequestApiPrefix();
}

function captureSidebarScrollSnapshot() {
    const fileList = document.querySelector('.file-list');
    return { fileListTop: fileList ? fileList.scrollTop : 0 };
}

function restoreSidebarScrollSnapshot(snapshot) {
    if (!snapshot) return;
    const fileList = document.querySelector('.file-list');
    if (fileList) {
        fileList.scrollTop = snapshot.fileListTop || 0;
    }
}

function renderEmptyPreviewState(message = '从工作区选择一份 Markdown 文件。') {
    document.title = 'MDPreviewTool';
    const markdownBody = document.getElementById('markdown-body');
    const rawBody = document.getElementById('raw-body');
    const effectivePath = currentWorkspaceConfig?.effectivePath;
    const canPick = Boolean(window.electronAPI && currentWorkspaceConfig?.supportsDirectoryPicker);
    if (markdownBody) {
        markdownBody.innerHTML = `
            <section class="workbench-empty">
                <div class="workbench-empty-icon" aria-hidden="true">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3h10l4 4v14H5zM14 3v5h5M8 12h8m-8 4h6"/></svg>
                </div>
                <h1>打开文档</h1>
                <p>${escapeHtmlText(message)}</p>
                ${effectivePath ? `<p class="workbench-empty-path"><samp>${escapeHtmlText(effectivePath)}</samp></p>` : ''}
                ${canPick
                    ? '<button type="button" data-ui="openWorkspaceDirPicker">切换工作区</button>'
                    : '<button type="button" data-ui="openGlobalSearch">搜索工作区</button>'}
            </section>
        `;
        markdownBody.style.display = 'block';
    }
    if (rawBody) {
        rawBody.textContent = '';
        rawBody.dataset.loadedPath = '';
        rawBody.style.display = 'none';
    }
    const previewBtn = document.getElementById('btn-preview');
    const rawBtn = document.getElementById('btn-raw');
    if (previewBtn) previewBtn.classList.add('active');
    if (rawBtn) rawBtn.classList.remove('active');
    for (const id of ['btn-raw', 'btn-find', 'btn-download']) document.getElementById(id).disabled = true;
    const breadcrumbEl = document.getElementById('breadcrumb-path');
    if (breadcrumbEl) {
        breadcrumbEl.dataset.fullPath = '';
        breadcrumbEl.innerHTML = '';
    }
    document.getElementById('toc-container').innerHTML = '<div class="toc-header">文档大纲</div><div class="toc-empty">打开文档后查看大纲</div>';
}

async function fetchWorkspaceConfig() {
    if (window.nativeCall) {
        currentWorkspaceConfig = await window.nativeCall('workspace.get');
        return currentWorkspaceConfig;
    }
    const response = await fetch('/api/md/workspace-config');
    if (!response.ok) throw new Error('加载工作目录配置失败');
    currentWorkspaceConfig = await response.json();
    return currentWorkspaceConfig;
}

async function persistWorkspacePath(path) {
    if (!window.electronAPI) throw new Error('请在桌面应用中切换工作区');
    return window.nativeCall('workspace.set', { path, revision: currentWorkspaceConfig?.revision });
}

async function pickWorkspacePath() {
    if (!window.electronAPI) throw new Error('请在桌面应用中切换工作区');
    const config = await window.nativeCall('workspace.pick', { revision: currentWorkspaceConfig?.revision });
    if (config.cancelled) return currentWorkspaceConfig;
    return finalizeWorkspaceChange(config);
}

async function finalizeWorkspaceChange(config = null) {
    previewFetchAbortController?.abort();
    rawFetchAbortController?.abort();
    ++previewLoadSeq;
    ++rawLoadSeq;
    closeGlobalSearch();
    closeLocalSearch();
    window.abortViewRequests?.();
    if (config) {
        currentWorkspaceConfig = config;
    }
    currentFilePath = null;
    visibleFiles = [];
    currentDocument = null;
    currentApiSections = [];
    renderEmptyPreviewState();
    const raw = document.getElementById('raw-body');
    raw.textContent = '';
    raw.dataset.loadedPath = '';
    document.getElementById('toc-container').replaceChildren();
    loadRequestFormState();
    lastSidebarScrollSnapshot = { fileListTop: 0 };
    updatePathUrl('', true);
    await loadShellData({ preserveSidebar: false, forceSidebarRefresh: true });
    pushRequestMessage('工作目录已更新', 'success');
    return currentWorkspaceConfig;
}

async function applyWorkspacePath(path) {
    const nextPath = String(path || '').trim();
    if (!nextPath) {
        throw new Error('请输入有效的工作目录');
    }
    const currentEffectivePath = String(currentWorkspaceConfig?.effectivePath || '').trim();
    if (nextPath === currentEffectivePath) {
        return currentWorkspaceConfig;
    }
    const config = await persistWorkspacePath(nextPath);
    return finalizeWorkspaceChange(config);
}

function renderWorkspaceControls() {
    const container = document.getElementById('directory-switcher');
    if (!container) return;
    const effectivePath = String(currentWorkspaceConfig?.effectivePath || '').trim();
    const projectLabel = effectivePath.split(/[\\/]/).filter(Boolean).at(-1) || '工作区';
    const canEdit = Boolean(window.electronAPI);
    const supportsDirectoryPicker = canEdit && Boolean(currentWorkspaceConfig?.supportsDirectoryPicker);
    container.innerHTML = `
        <div class="workspace-row">
            <div class="workspace-path-field" title="${escapeHtmlText(effectivePath)}">
                <input type="text" id="workspace-path-input" class="workspace-input" value="${escapeHtmlText(effectivePath)}" placeholder="工作区路径" aria-label="工作区路径"${canEdit ? '' : ' readonly'}>
                <div class="workspace-project-name" aria-hidden="true">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M4 9h16"/></svg>
                    <span>${escapeHtmlText(projectLabel)}</span>
                </div>
            </div>
            <button type="button" id="workspace-pick-btn" class="workspace-btn" title="选择工作区文件夹" aria-label="选择工作区文件夹"${supportsDirectoryPicker ? '' : ' hidden'}>
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4.5h4l1.2 1.5H14v5.8A1.2 1.2 0 0 1 12.8 13H3.2A1.2 1.2 0 0 1 2 11.8z"></path><path d="M2 6h12"></path></svg>
            </button>
        </div>
    `;
    const workspaceInput = document.getElementById('workspace-path-input');
    const submitWorkspaceInput = async () => {
        try {
            await applyWorkspacePath(workspaceInput?.value || '');
        } catch (error) {
            if (workspaceInput && currentWorkspaceConfig?.effectivePath) {
                workspaceInput.value = String(currentWorkspaceConfig.effectivePath);
            }
            pushRequestMessage(error instanceof Error ? error.message : String(error), 'error');
        }
    };
    workspaceInput?.addEventListener('keydown', async event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        await submitWorkspaceInput();
        workspaceInput.blur();
    });
    workspaceInput?.addEventListener('blur', async () => {
        const currentValue = String(workspaceInput?.value || '').trim();
        const currentEffectivePath = String(currentWorkspaceConfig?.effectivePath || '').trim();
        if (!currentValue || currentValue === currentEffectivePath) {
            if (workspaceInput) workspaceInput.value = currentEffectivePath;
            return;
        }
        await submitWorkspaceInput();
    });
    document.getElementById('workspace-pick-btn')?.addEventListener('click', async () => {
        try {
            await pickWorkspacePath();
        } catch (error) {
            pushRequestMessage(error instanceof Error ? error.message : String(error), 'error');
        }
    });
}

function updatePathUrl(path, replace = false) {
    const nextUrl = path ? `/md-view?path=${encodeURIComponent(path)}` : '/md-view';
    if (replace) {
        window.history.replaceState({ path }, '', nextUrl);
    } else {
        window.history.pushState({ path }, '', nextUrl);
    }
    if (typeof syncDesktopUrlBar === 'function') {
        syncDesktopUrlBar();
    }
}

function updateHeadingHash(headingId, levelData = {}) {
    if (suspendHeadingHashSync) return;
    const baseUrl = currentFilePath ? `/md-view?path=${encodeURIComponent(currentFilePath)}` : '/md-view';
    const hashValue = encodeHeadingLocation(headingId, levelData);
    const hash = hashValue ? `#${hashValue}` : '';
    window.history.replaceState({ path: currentFilePath, headingId: headingId || '' }, '', `${baseUrl}${hash}`);
    if (typeof syncDesktopUrlBar === 'function') {
        syncDesktopUrlBar();
    }
}

async function openFile(path, options = {}) {
    const nextPath = String(path || '').trim();
    const forceReload = Boolean(options.forceReload);
    if (!nextPath) return;
    if (!forceReload && nextPath === currentFilePath) return;
    const replace = Boolean(options.replaceHistory);
    lastSidebarScrollSnapshot = captureSidebarScrollSnapshot();
    currentFilePath = nextPath;
    hideDelayedTooltip();
    updatePathUrl(nextPath, replace);
    await loadDocumentData(nextPath, { skipHeadingLocation: false });
}
let currentApiSections = [];

function syncActiveTreeFile(path) {
    const normalizedPath = String(path || '').trim();
    document.querySelectorAll('.tree-file.active').forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.tree-file-row.active').forEach(el => el.classList.remove('active'));
    if (!normalizedPath) return;
    const fileLink = findTreeFileLinkByPath(normalizedPath);
    if (!fileLink) return;
    fileLink.classList.add('active');
    const row = fileLink.closest('.tree-file-row');
    if (row) row.classList.add('active');
}

function captureTreeSearchState() {
    const searchInput = document.getElementById('search-input');
    const fileList = document.querySelector('.file-list');
    return {
        searchTerm: String(searchInput?.value || ''),
        fileListTop: fileList ? fileList.scrollTop : 0
    };
}

function restoreTreeSearchState(state) {
    const searchInput = document.getElementById('search-input');
    const fileList = document.querySelector('.file-list');
    const emptyState = document.getElementById('file-search-empty');
    if (searchInput) {
        searchInput.value = String(state?.searchTerm || '');
        applyTreeSearch(searchInput.value, fileList, emptyState);
    }
    if (fileList) {
        fileList.scrollTop = state?.fileListTop || 0;
    }
}

function shouldReuseSidebar(data, options = {}) {
    if (options.forceSidebarRefresh) return false;
    const nextScope = String(data?.scope || '').trim();
    return Boolean(
        options.preserveSidebar !== false &&
        document.querySelector('.file-list') &&
        document.getElementById('directory-switcher') &&
        currentSidebarScope === nextScope
    );
}

async function fetchSidebarData(signal) {
    if (window.nativeCall) {
        const data = await window.nativeCall('workspace.tree', { scope: currentSidebarScope, currentPath: currentFilePath || '' });
        signal.throwIfAborted();
        return data;
    }
    const params = new URLSearchParams();
    if (currentSidebarScope) params.set('scope', currentSidebarScope);
    if (currentFilePath) params.set('currentPath', currentFilePath);
    const scopeQuery = params.toString() ? `?${params.toString()}` : '';
    try {
        const response = await fetch(`/api/md/sidebar-data${scopeQuery}`, { signal });
        if (!response.ok) throw new Error('加载侧边栏数据失败');
        const data = await response.json();
        if (!data || typeof data !== 'object' || typeof data.sidebar !== 'string') {
            throw new Error('侧边栏数据格式异常');
        }
        return data;
    } catch (error) {
        if (error && error.name === 'AbortError') throw error;
        const params = new URLSearchParams();
        if (currentFilePath) params.set('path', currentFilePath);
        if (currentSidebarScope) params.set('scope', currentSidebarScope);
        const query = params.toString() ? `?${params.toString()}` : '';
        const response = await fetch(`/api/md/preview-data${query}`, { signal });
        if (!response.ok) throw new Error('加载侧边栏数据失败');
        return response.json();
    }
}

async function fetchDocumentData(path, signal) {
    const targetPath = String(path || '').trim();
    if (!targetPath) {
        return {
            title: 'Markdown 预览',
            content: '',
            toc: '<div class="toc-header">目录</div><div class="toc-empty">当前未打开 Markdown 文件</div>',
            path: '',
            apiSections: []
        };
    }
    if (window.nativeCall) {
        const data = await window.nativeCall('document.preview', { path: targetPath });
        signal.throwIfAborted();
        return data;
    }
    try {
        const response = await fetch(`/api/md/document-data?path=${encodeURIComponent(targetPath)}`, { signal });
        if (!response.ok) throw new Error('加载文档数据失败');
        const data = await response.json();
        if (!data || typeof data !== 'object') throw new Error('文档数据格式异常');
        return data;
    } catch (error) {
        if (error && error.name === 'AbortError') throw error;
        const response = await fetch(`/api/md/preview-data?path=${encodeURIComponent(targetPath)}`, { signal });
        if (!response.ok) throw new Error('加载文档数据失败');
        return response.json();
    }
}

function initGlobalUiOnce() {
    if (shellInitialized) return;
    initGlobalSearch();
    if (typeof initLocalSearch === 'function') {
        initLocalSearch();
    }
    initShellOnce();
}

async function loadShellData(options = {}) {
    const shouldReloadSidebar = Boolean(options.forceSidebarRefresh || options.reloadListing)
        || !document.querySelector('.file-list')
        || !document.getElementById('directory-switcher');
    if (!shouldReloadSidebar) {
        syncActiveTreeFile(currentFilePath);
        initGlobalUiOnce();
        return;
    }
    const requestSeq = ++sidebarLoadSeq;
    if (sidebarFetchAbortController) {
        sidebarFetchAbortController.abort();
    }
    const controller = new AbortController();
    sidebarFetchAbortController = controller;
    try {
        lastSidebarScrollSnapshot = options.forceSidebarRefresh
            ? { fileListTop: 0 }
            : (lastSidebarScrollSnapshot || captureSidebarScrollSnapshot());
        const preservedTreeState = options.forceSidebarRefresh
            ? { searchTerm: '', fileListTop: 0 }
            : captureTreeSearchState();

        const data = await fetchSidebarData(controller.signal);
        if (requestSeq !== sidebarLoadSeq) return;
        currentWorkspaceConfig = data.workspaceConfig || currentWorkspaceConfig;
        visibleFiles = Array.isArray(data.files) ? data.files : [];
        document.getElementById('sidebar-container').innerHTML = data.sidebar || '';
        const fileHeading = document.querySelector('.sidebar-title');
        const headingText = Array.from(fileHeading?.childNodes || []).find(node => node.nodeType === Node.TEXT_NODE);
        if (headingText) headingText.textContent = '文件';
        const searchInput = document.getElementById('search-input');
        if (searchInput) {
            searchInput.placeholder = '搜索文件';
            searchInput.setAttribute('aria-label', '搜索文件');
        }
        currentSidebarScope = String(data.scope || '').trim();
        initTreeInteraction();
        restoreTreeSearchState(preservedTreeState);
        applyOverflowTooltips(document.getElementById('sidebar-container'));
        renderWorkspaceControls();
        ensureSidebarAndTocHeaderIcons();
        const sidebarLanAddr = document.getElementById('sidebar-lan-address');
        if (sidebarLanAddr) {
            sidebarLanAddr.textContent = `${currentLanIp}:${currentLanPort}`;
        }
        restoreSidebarScrollSnapshot(lastSidebarScrollSnapshot);
        lastSidebarScrollSnapshot = null;
        initGlobalUiOnce();

        // 核心增强：初次进入或切换目录若当前未打开文件，自动定位并打开首个 Markdown 文档
        if (!currentFilePath && !options.reloadListing) {
            const firstItem = document.querySelector('.file-item');
            const firstPath = firstItem?.getAttribute('data-path') || (Array.isArray(data?.files) && data.files.length > 0 ? data.files[0] : null);
            if (firstPath) {
                await openFile(firstPath, { replaceHistory: true });
            } else {
                renderEmptyPreviewState('此工作区没有 Markdown 文件。');
            }
        }
    } finally {
        if (sidebarFetchAbortController === controller) {
            sidebarFetchAbortController = null;
        }
    }
}

async function loadDocumentData(path, options = {}) {
    const targetPath = String(path ?? currentFilePath ?? '').trim();
    suspendHeadingHashSync = false;
    if (rawFetchAbortController) {
        rawFetchAbortController.abort();
        ++rawLoadSeq;
    }
    currentFilePath = targetPath || null;
    const requestSeq = ++previewLoadSeq;
    if (previewFetchAbortController) {
        previewFetchAbortController.abort();
    }
    const controller = new AbortController();
    previewFetchAbortController = controller;
    try {
        const rawBody = document.getElementById('raw-body');
        if (rawBody && rawBody.dataset.loadedPath && rawBody.dataset.loadedPath !== currentFilePath) {
            rawBody.textContent = '';
            rawBody.dataset.loadedPath = '';
        }
        const data = await fetchDocumentData(currentFilePath, controller.signal);
        if (requestSeq !== previewLoadSeq) return;
        currentDocument = data;
        document.title = data.title || 'Markdown 预览';
        document.getElementById('toc-container').innerHTML = data.toc || '<div class="toc-header">目录</div><div class="toc-empty">当前未打开 Markdown 文件</div>';
        if (data.path) {
            const markdownBody = document.getElementById('markdown-body');
            const content = window.safeMarkdown(data.content);
            if (content.trim()) markdownBody.innerHTML = content;
            else markdownBody.textContent = '此文档没有可预览的内容。';
            for (const id of ['btn-raw', 'btn-find', 'btn-download']) document.getElementById(id).disabled = false;
        } else {
            renderEmptyPreviewState();
        }
        const breadcrumbEl = document.getElementById('breadcrumb-path');
        if (breadcrumbEl) {
            breadcrumbEl.dataset.fullPath = data.path || currentFilePath || '';
            renderBreadcrumb();
        }
        currentApiSections = normalizeApiSections(data?.apiSections);
        loadRequestFormState();
        syncActiveTreeFile(currentFilePath);
        if (typeof initLocalSearch === 'function') {
            initLocalSearch();
        }
        initToc();
        initRequestParams();
        initHeadingCollapse();
        initTocScrollSpy();
        initTabs();
        ensureSidebarAndTocHeaderIcons();
        requestAnimationFrame(() => {
            highlightMarkdownCodeBlocks();
            applyOverflowTooltips(document.getElementById('toc-container'));
        });
        if (document.getElementById('btn-raw')?.classList.contains('active')) {
            await loadRawContent(true);
        }
        if (options.skipHeadingLocation !== true) {
            applyHeadingLocationFromUrl();
            window.preferenceCenter?.restorePosition();
        }
    } catch (error) {
        if (error && error.name === 'AbortError') return;
        currentDocument = null;
        document.getElementById('markdown-body').textContent = '错误: ' + error.message;
    } finally {
        if (previewFetchAbortController === controller) {
            previewFetchAbortController = null;
        }
    }
}

async function loadPreviewData(options = {}) {
    try {
        await loadShellData(options);
        await loadDocumentData(currentFilePath, { skipHeadingLocation: options.skipHeadingLocation });
    } catch (error) {
        if (error && error.name === 'AbortError') return;
        document.getElementById('markdown-body').textContent = '无法打开文档。' + error.message;
    }
}

function getRequestStorageKey() {
    return `${REQUEST_TABS_STORAGE_PREFIX}${currentFilePath || '__global__'}`;
}

function normalizeRequestMethod(value) {
    return String(value || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
}

function normalizeRequestPath(pathValue, fallback = '/health') {
    const value = String(pathValue || '').trim();
    if (!value) return fallback;
    if (/^https?:\/\//i.test(value)) {
        const parsed = new URL(value);
        return parsed.pathname.replace(/^\/api/, '') + parsed.search;
    }
    if (value.startsWith('/api')) {
        return value.slice(4) || '/';
    }
    return value.startsWith('/') ? value : `/${value}`;
}

function parseQueryString(queryString) {
    const params = new URLSearchParams(String(queryString || '').replace(/^\?/, ''));
    return Array.from(params.entries()).map(([key, value]) => ({ key, value }));
}

function normalizeParamRows(rows, keepEmpty = false) {
    return (Array.isArray(rows) ? rows : [])
        .map(row => ({ key: String(row?.key || '').trim(), value: String(row?.value || '') }))
        .filter(row => keepEmpty || row.key);
}

function extractPathKeys(pathTemplate) {
    return Array.from(String(pathTemplate || '').matchAll(/\{([^{}\/]+)\}/g)).map(match => match[1]);
}

function mergePathParams(pathTemplate, rows) {
    const values = new Map(normalizeParamRows(rows, true).map(row => [row.key, row.value]));
    return extractPathKeys(pathTemplate).map(key => ({ key, value: values.get(key) || '' }));
}

function serializeQueryParams(queryParams) {
    const params = new URLSearchParams();
    normalizeParamRows(queryParams).forEach(row => params.append(row.key, row.value));
    return params.toString();
}

function resolvePath(pathTemplate, pathParams) {
    const values = new Map(mergePathParams(pathTemplate, pathParams).map(row => [row.key, row.value]));
    return normalizeRequestPath(pathTemplate).replace(/\{([^{}\/]+)\}/g, (_, key) => {
        const value = values.get(key);
        return value ? encodeURIComponent(value) : `{${key}}`;
    });
}

function buildRequestState(overrides = {}) {
    const base = Object.assign({
        id: `request-tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: '请求 1',
        method: 'GET',
        pathTemplate: '/health',
        pathParams: [],
        queryParams: [],
        body: '',
        responseText: REQUEST_EMPTY_RESPONSE_TEXT,
        responseStatus: '',
        responseIsError: false
    }, overrides || {});
    const pathTemplate = normalizeRequestPath(base.pathTemplate).split('?')[0];
    const pathParams = mergePathParams(pathTemplate, base.pathParams);
    const queryParams = normalizeParamRows(base.queryParams, true);
    const queryString = serializeQueryParams(queryParams);
    return Object.assign(base, {
        method: normalizeRequestMethod(base.method),
        pathTemplate,
        pathParams,
        queryParams,
        resolvedPath: resolvePath(pathTemplate, pathParams),
        queryString,
        fullUrl: `${getRequestApiPrefix()}${resolvePath(pathTemplate, pathParams)}${queryString ? `?${queryString}` : ''}`
    });
}

function createDefaultRequestTabsState() {
    const firstTab = buildRequestState();
    return { activeTabId: firstTab.id, tabs: [firstTab] };
}

function normalizeRequestTabsState(rawState) {
    const state = rawState && typeof rawState === 'object' ? rawState : {};
    const tabs = Array.isArray(state.tabs) && state.tabs.length
        ? state.tabs.map(tab => {
            if (tab && (tab.url || tab.ip || tab.port) && !tab.pathTemplate) {
                const normalized = normalizeRequestPath(tab.url || '/api/health');
                const [pathPart, queryPart = ''] = normalized.split('?');
                return buildRequestState({
                    id: tab.id,
                    name: tab.name,
                    method: tab.method,
                    pathTemplate: pathPart,
                    queryParams: parseQueryString(queryPart),
                    body: tab.body,
                    responseText: tab.responseText || REQUEST_EMPTY_RESPONSE_TEXT,
                    responseStatus: tab.responseStatus || '',
                    responseIsError: Boolean(tab.responseIsError)
                });
            }
            return buildRequestState(tab);
        })
        : createDefaultRequestTabsState().tabs;
    const activeTabId = tabs.some(tab => tab.id === state.activeTabId) ? state.activeTabId : tabs[0].id;
    return { activeTabId, tabs };
}

function readRequestTabsState() {
    try {
        return normalizeRequestTabsState(JSON.parse(viewStorage.getItem(getRequestStorageKey()) || 'null'));
    } catch (error) {
        return createDefaultRequestTabsState();
    }
}

function writeRequestTabsState(state) {
    const normalized = normalizeRequestTabsState(state);
    const serialized = JSON.stringify(normalized);
    const key = getRequestStorageKey();
    if (viewStorage.getItem(key) !== serialized) {
        viewStorage.setItem(key, serialized);
        ++requestRevision;
    }
    return normalized;
}

function getActiveRequestTab(state = readRequestTabsState()) {
    return state.tabs.find(tab => tab.id === state.activeTabId) || state.tabs[0];
}

function buildActivePathQuery(tab) {
    return `${tab.resolvedPath}${tab.queryString ? `?${tab.queryString}` : ''}`;
}

function renderRequestTabs() {
    const host = document.getElementById('request-tabs-list');
    if (!host) return;
    const state = writeRequestTabsState(readRequestTabsState());
    host.innerHTML = state.tabs.map(tab => `
        <div class="request-tab${tab.id === state.activeTabId ? ' active' : ''}" data-tab-id="${escapeHtmlText(tab.id)}" title="${escapeHtmlText(tab.name)}">
            <span class="request-tab-name">${escapeHtmlText(tab.name)}</span>
            <button type="button" class="request-tab-close-btn" data-close-tab="${escapeHtmlText(tab.id)}">×</button>
        </div>
    `).join('');
    host.querySelectorAll('.request-tab').forEach(tabEl => {
        tabEl.addEventListener('click', (event) => {
            if (event.target.closest('[data-close-tab]')) return;
            activateRequestTab(tabEl.dataset.tabId);
        });
    });
    host.querySelectorAll('[data-close-tab]').forEach(btn => {
        btn.addEventListener('click', (event) => {
            event.stopPropagation();
            closeRequestTab(btn.dataset.closeTab);
        });
    });
}

function renderParamsTable(containerId, rows, allowDelete) {
    const body = document.getElementById(containerId);
    if (!body) return;
    if (!rows.length) {
        body.innerHTML = `<tr><td colspan="3" class="request-empty-cell">${allowDelete ? '暂无查询参数，可手动添加' : '未识别到路径参数'}</td></tr>`;
        return;
    }
    body.innerHTML = rows.map((row, index) => `
        <tr data-row-index="${index}">
            <td><input class="request-param-input" data-field="key" value="${escapeHtmlText(row.key)}"${allowDelete ? '' : ' readonly'}></td>
            <td><input class="request-param-input" data-field="value" value="${escapeHtmlText(row.value)}"></td>
            <td>${allowDelete ? `<button type="button" class="request-param-delete-btn" data-remove-index="${index}">×</button>` : ''}</td>
        </tr>
    `).join('');
}

function updateRequestUrl(state) {
    document.getElementById('req-path-query').value = buildActivePathQuery(state);
    document.getElementById('req-full-url-value').textContent = state.fullUrl;
}

function loadRequestFormState() {
    const state = buildRequestState(getActiveRequestTab(readRequestTabsState()));
    renderRequestTabs();
    syncRequestApiConfigUI();
    document.getElementById('req-method').value = state.method;
    updateRequestUrl(state);
    document.getElementById('req-prefix').textContent = getRequestApiPrefix();
    document.getElementById('req-body').value = state.body;
    document.getElementById('req-body-hint').textContent = state.method === 'POST'
        ? 'POST 时发送请求体，GET 时仅展示不发送'
        : '当前为 GET，请求体仅展示，不会随请求发送';
    document.getElementById('request-panel-subtitle').textContent = currentFilePath
        ? `当前文档: ${currentFilePath.split(/[\\/]/).pop()}`
        : '当前文档单独缓存';
    renderParamsTable('req-path-params-body', state.pathParams, false);
    renderParamsTable('req-query-params-body', state.queryParams, true);
    renderRequestResponse(state.responseText, state.responseStatus, state.responseIsError);
    window.syncRequestProgress?.();
}

function collectParamRows(containerId, keepEmpty = false) {
    const host = document.getElementById(containerId);
    if (!host) return [];
    return normalizeParamRows(Array.from(host.querySelectorAll('tr[data-row-index]')).map(row => ({
        key: row.querySelector('[data-field="key"]')?.value || '',
        value: row.querySelector('[data-field="value"]')?.value || ''
    })), keepEmpty);
}

function patchActiveRequestTab(partial) {
    const state = readRequestTabsState();
    state.tabs = state.tabs.map(tab => tab.id === state.activeTabId ? buildRequestState(Object.assign({}, tab, partial || {})) : tab);
    writeRequestTabsState(state);
    return buildRequestState(getActiveRequestTab(state));
}

function patchRequestTabById(tabId, partial) {
    const state = readRequestTabsState();
    state.tabs = state.tabs.map(tab => tab.id === tabId ? buildRequestState(Object.assign({}, tab, partial || {})) : tab);
    writeRequestTabsState(state);
    return buildRequestState(getActiveRequestTab(state));
}

function activateRequestTab(tabId) {
    const state = readRequestTabsState();
    if (tabId) {
        state.activeTabId = tabId;
    } else {
        const tab = buildRequestState({ name: '请求 ' + (state.tabs.length + 1) });
        state.tabs.push(tab);
        state.activeTabId = tab.id;
    }
    writeRequestTabsState(state);
    loadRequestFormState();
}

function setRequestSectionCollapsed(key, collapsed) {
    const state = readCollapseState();
    const section = Array.from(document.querySelectorAll('#request-panel .request-collapsible'))
        .find(item => item.dataset.collapseKey === key);
    if (!section) return false;
    section.classList.toggle('collapsed', collapsed);
    state[key] = collapsed;
    writeCollapseState(state);
    return true;
}

function initRequestPanel() {
    syncRequestApiConfigUI();

    const saveApiConfig = () => {
        const hostEl = document.getElementById('req-api-host');
        const portEl = document.getElementById('req-api-port');
        const config = writeRequestApiConfig({
            host: hostEl ? hostEl.value : '',
            port: portEl ? portEl.value : ''
        });
        if (hostEl) hostEl.value = config.host;
        if (portEl) portEl.value = config.port;
        loadRequestFormState();
    };

    const apiHostEl = document.getElementById('req-api-host');
    if (apiHostEl && apiHostEl.dataset.bound !== 'true') {
        apiHostEl.dataset.bound = 'true';
        apiHostEl.addEventListener('change', saveApiConfig);
        apiHostEl.addEventListener('blur', saveApiConfig);
    }

    const apiPortEl = document.getElementById('req-api-port');
    if (apiPortEl && apiPortEl.dataset.bound !== 'true') {
        apiPortEl.dataset.bound = 'true';
        apiPortEl.addEventListener('change', saveApiConfig);
        apiPortEl.addEventListener('blur', saveApiConfig);
    }

    const saveBtn = document.getElementById('req-api-save-btn');
    if (saveBtn && saveBtn.dataset.bound !== 'true') {
        saveBtn.dataset.bound = 'true';
        saveBtn.addEventListener('click', saveApiConfig);
    }

    document.querySelectorAll('.request-collapsible').forEach(section => {
        const header = section.querySelector('.request-collapsible-header');
        const collapseKey = section.getAttribute('data-collapse-key');
        if (!header || !collapseKey) return;
        const state = readCollapseState();
        section.classList.toggle('collapsed', Boolean(state[collapseKey]));
        if (header.dataset.bound !== 'true') {
            header.dataset.bound = 'true';
            header.addEventListener('click', (event) => {
                if (event.target.closest('button, input, textarea, select, label')) return;
                setRequestSectionCollapsed(collapseKey, !section.classList.contains('collapsed'));
            });
        }
    });

    const rawViewBtn = document.getElementById('response-view-raw');
    if (rawViewBtn && rawViewBtn.dataset.bound !== 'true') {
        rawViewBtn.dataset.bound = 'true';
        rawViewBtn.addEventListener('click', () => {
            setResponseViewMode('raw');
            applyResponseViewMode(Boolean(document.getElementById('res-json-preview')?.childElementCount));
        });
    }

    const previewViewBtn = document.getElementById('response-view-preview');
    if (previewViewBtn && previewViewBtn.dataset.bound !== 'true') {
        previewViewBtn.dataset.bound = 'true';
        previewViewBtn.addEventListener('click', () => {
            setResponseViewMode('preview');
            applyResponseViewMode(Boolean(document.getElementById('res-json-preview')?.childElementCount));
        });
    }

    const addBtn = document.getElementById('request-tab-add-btn');
    if (addBtn && addBtn.dataset.bound !== 'true') {
        addBtn.dataset.bound = 'true';
        addBtn.addEventListener('click', () => activateRequestTab());
    }

    const methodEl = document.getElementById('req-method');
    if (methodEl && methodEl.dataset.bound !== 'true') {
        methodEl.dataset.bound = 'true';
        methodEl.addEventListener('change', () => {
            patchActiveRequestTab({ method: methodEl.value });
            loadRequestFormState();
        });
    }

    const pathQueryEl = document.getElementById('req-path-query');
    if (pathQueryEl && pathQueryEl.dataset.bound !== 'true') {
        pathQueryEl.dataset.bound = 'true';
        const syncPathQuery = () => {
            const raw = normalizeRequestPath(pathQueryEl.value);
            const [pathPart, queryPart = ''] = raw.split('?');
            patchActiveRequestTab({
                pathTemplate: pathPart || '/health',
                pathParams: mergePathParams(pathPart || '/health', collectParamRows('req-path-params-body', true)),
                queryParams: parseQueryString(queryPart)
            });
            loadRequestFormState();
        };
        pathQueryEl.addEventListener('change', syncPathQuery);
        pathQueryEl.addEventListener('blur', syncPathQuery);
    }

    const bodyEl = document.getElementById('req-body');
    if (bodyEl && bodyEl.dataset.bound !== 'true') {
        bodyEl.dataset.bound = 'true';
        bodyEl.addEventListener('input', () => {
            patchActiveRequestTab({ body: bodyEl.value });
        });
    }

    const pathBody = document.getElementById('req-path-params-body');
    if (pathBody && pathBody.dataset.bound !== 'true') {
        pathBody.dataset.bound = 'true';
        pathBody.addEventListener('input', () => {
            updateRequestUrl(patchActiveRequestTab({ pathParams: collectParamRows('req-path-params-body', true) }));
        });
    }

    const queryBody = document.getElementById('req-query-params-body');
    if (queryBody && queryBody.dataset.bound !== 'true') {
        queryBody.dataset.bound = 'true';
        queryBody.addEventListener('input', () => {
            updateRequestUrl(patchActiveRequestTab({ queryParams: collectParamRows('req-query-params-body', true) }));
        });
        queryBody.addEventListener('click', (event) => {
            const btn = event.target.closest('[data-remove-index]');
            if (!btn) return;
            const rows = collectParamRows('req-query-params-body', true);
            rows.splice(Number(btn.dataset.removeIndex), 1);
            patchActiveRequestTab({ queryParams: rows });
            loadRequestFormState();
        });
    }

    const addQueryBtn = document.getElementById('req-query-param-add-btn');
    if (addQueryBtn && addQueryBtn.dataset.bound !== 'true') {
        addQueryBtn.dataset.bound = 'true';
        addQueryBtn.addEventListener('click', () => {
            const rows = collectParamRows('req-query-params-body', true);
            rows.push({ key: '', value: '' });
            patchActiveRequestTab({ queryParams: rows });
            loadRequestFormState();
        });
    }

    document.getElementById('request-panel').classList.toggle('expanded', (viewStorage.getItem(REQUEST_PANEL_STATE_KEY) || 'collapsed') === 'expanded');
    loadRequestFormState();
}

function renderRequestResponse(text, statusText = '', isError = false) {
    const statusEl = document.getElementById('res-status');
    if (statusEl) {
        statusEl.textContent = statusText || '';
        statusEl.classList.toggle('error', Boolean(isError));
    }
    const contentEl = document.getElementById('res-content');
    if (contentEl) {
        contentEl.textContent = text == null ? '' : String(text);
    }
    const previewEl = document.getElementById('res-json-preview');
    const rawEl = document.getElementById('res-content');
    const switchEl = document.getElementById('response-view-switch');
    let parsedJson = null;
    try {
        parsedJson = JSON.parse(String(text || ''));
    } catch (error) {
        parsedJson = null;
    }
    if (switchEl) {
        switchEl.style.display = parsedJson && typeof parsedJson === 'object' ? 'inline-flex' : 'none';
    }
    if (previewEl) {
        previewEl.innerHTML = '';
        previewEl.classList.remove('visible');
        if (parsedJson && typeof parsedJson === 'object') {
            previewEl.appendChild(buildJsonPreviewNode(parsedJson, '$'));
        }
    }
    applyResponseViewMode(parsedJson && typeof parsedJson === 'object');
    const contentWrap = document.querySelector('.response-body-content');
    if (contentWrap) {
        contentWrap.scrollTop = 0;
    }
}

function buildJsonValueSpan(value) {
    const span = document.createElement('span');
    if (value === null) {
        span.className = 'json-null';
        span.textContent = 'null';
    } else if (typeof value === 'string') {
        span.className = 'json-string';
        span.textContent = `"${value}"`;
    } else if (typeof value === 'number') {
        span.className = 'json-number';
        span.textContent = String(value);
    } else if (typeof value === 'boolean') {
        span.className = 'json-boolean';
        span.textContent = String(value);
    } else {
        span.className = 'json-brace';
        span.textContent = Array.isArray(value) ? '[ ]' : '{ }';
    }
    return span;
}

function setResponsePresentation(mode, pointer, collapsed) {
    const preview = document.getElementById('res-json-preview');
    const hasJson = Boolean(preview?.childElementCount);
    if (mode === 'preview' && !hasJson) return false;
    if (pointer !== undefined) {
        const node = Array.from(preview.querySelectorAll('.json-node')).find(item => item.dataset.pointer === pointer);
        if (!node) return false;
        node.classList.toggle('collapsed', collapsed);
    }
    setResponseViewMode(mode);
    applyResponseViewMode(hasJson);
    return true;
}

function buildJsonPreviewNode(value, label = '', pointer = '') {
    const isComplex = value && typeof value === 'object';
    if (!isComplex) {
        const row = document.createElement('div');
        row.className = 'json-line';
        if (label) {
            const key = document.createElement('span');
            key.className = 'json-key';
            key.textContent = `${label}:`;
            row.appendChild(key);
        }
        row.appendChild(buildJsonValueSpan(value));
        return row;
    }

    const node = document.createElement('div');
    node.className = 'json-node';
    node.dataset.pointer = pointer;
    const line = document.createElement('div');
    line.className = 'json-line';

    const toggle = document.createElement('span');
    toggle.className = 'json-toggle';
    line.appendChild(toggle);

    if (label) {
        const key = document.createElement('span');
        key.className = 'json-key';
        key.textContent = `${label}:`;
        line.appendChild(key);
    }

    const brace = document.createElement('span');
    brace.className = 'json-brace';
    brace.textContent = Array.isArray(value) ? `[${value.length}]` : '{...}';
    line.appendChild(brace);
    node.appendChild(line);

    const children = document.createElement('div');
    children.className = 'json-children';
    const entries = Array.isArray(value) ? value.map((item, index) => [index, item]) : Object.entries(value);
    entries.forEach(([key, childValue]) => {
        const segment = String(key).replace(/~/g, '~0').replace(/\//g, '~1');
        children.appendChild(buildJsonPreviewNode(childValue, String(key), pointer + '/' + segment));
    });
    node.appendChild(children);

    line.addEventListener('click', () => {
        node.classList.toggle('collapsed');
    });
    return node;
}

function applyResponseViewMode(hasJsonPreview) {
    const rawBtn = document.getElementById('response-view-raw');
    const previewBtn = document.getElementById('response-view-preview');
    const rawEl = document.getElementById('res-content');
    const previewEl = document.getElementById('res-json-preview');
    const mode = hasJsonPreview ? getResponseViewMode() : 'raw';
    if (rawBtn) rawBtn.classList.toggle('active', mode === 'raw');
    if (previewBtn) previewBtn.classList.toggle('active', mode === 'preview');
    if (rawEl) rawEl.style.display = mode === 'preview' ? 'none' : 'block';
    if (previewEl) previewEl.classList.toggle('visible', mode === 'preview' && hasJsonPreview);
}

function pushRequestMessage(message, type = 'info') {
    const listEl = document.getElementById('global-message-stack');
    if (!listEl) return;
    const searchWrapper = document.querySelector('.local-search-wrapper');
    if (searchWrapper && searchWrapper.offsetParent !== null) {
        const rect = searchWrapper.getBoundingClientRect();
        listEl.style.top = `${Math.max(20, Math.ceil(rect.bottom + 12))}px`;
    } else {
        listEl.style.top = '20px';
    }
    const item = document.createElement('div');
    item.className = `global-message-item${type === 'success' ? ' success' : (type === 'error' ? ' error' : '')}`;
    item.title = message;
    item.textContent = message;
    listEl.prepend(item);
    while (listEl.children.length > 8) {
        listEl.removeChild(listEl.lastChild);
    }
    listEl.scrollTop = 0;
    window.setTimeout(() => {
        if (item.parentNode === listEl) {
            item.remove();
        }
    }, 5000);
}

function setRequestButtonLoading(buttonEl, isLoading, baseText = '发送请求') {
    if (!buttonEl) return;
    if (isLoading) {
        buttonEl.disabled = false;
        buttonEl.classList.add('is-loading');
        buttonEl.innerHTML = '<span class="request-btn-spinner" aria-hidden="true"></span><span>取消请求</span>';
        return;
    }
    buttonEl.disabled = false;
    buttonEl.classList.remove('is-loading');
    buttonEl.textContent = baseText;
}

function showRequestProgress(busy) {
    setRequestButtonLoading(document.querySelector('.request-btn-primary'), busy);
    if (busy) renderRequestResponse('请求发送中…', 'Pending', false);
}

function hasPendingRequestDraft() {
    const control = document.activeElement;
    const config = readRequestApiConfig();
    if (control?.id === 'req-api-host') return control.value.trim() !== config.host;
    if (control?.id === 'req-api-port') return control.value.trim() !== config.port;
    if (control?.id === 'req-path-query') return control.value !== buildActivePathQuery(getActiveRequestTab());
    return false;
}

function toggleRequestPanel() {
    const panel = document.getElementById('request-panel');
    panel.classList.toggle('expanded');
    viewStorage.setItem(REQUEST_PANEL_STATE_KEY, panel.classList.contains('expanded') ? 'expanded' : 'collapsed');
}

async function sendRequest() {
    try {
        await window.runWorkbenchRequest();
    } catch (error) {
        pushRequestMessage(error.message || '发送失败', 'error');
    }
}

function clearRequest() {
    const state = readRequestTabsState();
    const active = getActiveRequestTab(state);
    state.tabs = state.tabs.map(tab => tab.id === active.id ? buildRequestState({ id: active.id, name: active.name }) : tab);
    writeRequestTabsState(state);
    loadRequestFormState();
}

function closeRequestTab(tabId) {
    const state = readRequestTabsState();
    if (state.tabs.length === 1) {
        writeRequestTabsState(createDefaultRequestTabsState());
        loadRequestFormState();
        return;
    }
    state.tabs = state.tabs.filter(tab => tab.id !== tabId);
    if (!state.tabs.some(tab => tab.id === state.activeTabId)) {
        state.activeTabId = state.tabs[0].id;
    }
    writeRequestTabsState(state);
    loadRequestFormState();
}

function getHeadingText(heading) {
    const clone = heading.cloneNode(true);
    clone.querySelectorAll('.invoke-request-btn-wrap').forEach(node => node.remove());
    return String(clone.textContent || '').trim();
}

function pickFirstString(source, keys) {
    if (!source || typeof source !== 'object') return '';
    for (const key of keys) {
        const value = source[key];
        if (value === undefined || value === null) continue;
        const text = String(value).trim();
        if (text) return text;
    }
    return '';
}

function normalizeMetadataParamRows(rawRows) {
    if (!Array.isArray(rawRows)) return [];
    return rawRows.map(row => {
        if (!row) return { key: '', value: '' };
        if (typeof row === 'string') return { key: row.trim(), value: '' };
        if (Array.isArray(row)) return { key: String(row[0] || '').trim(), value: '' };
        return {
            key: String(row.key || row.name || row.paramName || row.field || '').trim(),
            value: String(row.value || row.defaultValue || '').trim()
        };
    }).filter(row => row.key);
}

function normalizeApiSection(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const method = normalizeRequestMethod(pickFirstString(raw, ['method', 'requestMethod', 'httpMethod']));
    const pathTemplate = normalizeRequestPath(
        pickFirstString(raw, ['pathTemplate', 'interfacePath', 'path', 'url']),
        ''
    );
    return {
        sectionHeadingId: pickFirstString(raw, ['sectionHeadingId', 'headingId', 'requestHeadingId']),
        sectionHeadingText: pickFirstString(raw, ['sectionHeadingText', 'headingText', 'requestHeadingText']),
        interfaceHeadingId: pickFirstString(raw, ['interfaceHeadingId', 'apiHeadingId', 'parentHeadingId']),
        interfaceTitle: pickFirstString(raw, ['interfaceTitle', 'apiTitle', 'interfaceName', 'name', 'title']),
        method,
        pathTemplate,
        pathParams: normalizeMetadataParamRows(raw.pathParams || raw.requestPathParams || raw.pathParameters),
        queryParams: normalizeMetadataParamRows(raw.queryParams || raw.requestParams || raw.parameters || raw.params),
        body: pickFirstString(raw, ['requestBodyJson', 'bodyJson', 'requestBodyExample', 'bodyExample', 'requestBody', 'body'])
    };
}

function normalizeApiSections(rawSections) {
    if (!Array.isArray(rawSections)) return [];
    return rawSections
        .map(section => normalizeApiSection(section))
        .filter(section => section && (section.pathTemplate || section.sectionHeadingId || section.sectionHeadingText));
}

function parseTableRows(table) {
    const rows = Array.from(table?.querySelectorAll('tr') || []);
    if (rows.length <= 1) return [];
    return rows.slice(1).map(row => Array.from(row.querySelectorAll('th,td')).map(cell => String(cell.textContent || '').trim())).filter(row => row.some(Boolean));
}

function findSectionNodes(startHeading) {
    if (!startHeading) return [];
    const nodes = [];
    let next = startHeading.nextElementSibling;
    while (next && !/^H[1-4]$/i.test(next.tagName)) {
        nodes.push(next);
        next = next.nextElementSibling;
    }
    return nodes;
}

function findSectionHeading(blockStart, label) {
    let node = blockStart;
    while (node) {
        if (node.tagName === 'H4' && getHeadingText(node) === label) return node;
        node = node.nextElementSibling;
        if (node && node.tagName === 'H3') break;
    }
    return null;
}

function collectInterfaceBlock(sectionHeading) {
    let h3 = sectionHeading;
    while (h3 && h3.tagName !== 'H3') h3 = h3.previousElementSibling;
    return h3 || sectionHeading;
}

function getStructuredMetadata(sectionHeading) {
    if (!currentApiSections.length) return null;
    const headingId = String(sectionHeading?.id || '').trim();
    const headingText = getHeadingText(sectionHeading);
    const interfaceHeading = collectInterfaceBlock(sectionHeading);
    const interfaceHeadingId = String(interfaceHeading?.id || '').trim();
    const interfaceTitle = getHeadingText(interfaceHeading);

    let match = null;
    if (headingId) {
        match = currentApiSections.find(section => section.sectionHeadingId === headingId) || null;
    }
    if (!match) {
        match = currentApiSections.find(section =>
            section.sectionHeadingText === headingText &&
            section.interfaceHeadingId &&
            section.interfaceHeadingId === interfaceHeadingId
        ) || null;
    }
    if (!match) {
        match = currentApiSections.find(section =>
            section.sectionHeadingText === headingText &&
            section.interfaceTitle &&
            section.interfaceTitle === interfaceTitle
        ) || null;
    }
    if (!match) {
        match = currentApiSections.find(section => section.sectionHeadingText === headingText) || null;
    }
    if (!match) return null;

    return {
        name: match.interfaceTitle || interfaceTitle || headingText,
        method: match.method,
        pathTemplate: match.pathTemplate,
        pathParams: mergePathParams(match.pathTemplate, match.pathParams || []),
        queryParams: normalizeParamRows(match.queryParams || [], true),
        body: String(match.body || '')
    };
}

function parseInterfaceMetadata(sectionHeading) {
    const structured = getStructuredMetadata(sectionHeading);
    if (structured && structured.pathTemplate && structured.method) {
        return structured;
    }
    const blockStart = collectInterfaceBlock(sectionHeading);
    const blockNodes = [];
    let node = blockStart;
    while (node) {
        if (node !== blockStart && node.tagName === 'H3') break;
        blockNodes.push(node);
        node = node.nextElementSibling;
    }

    let pathTemplate = '';
    let method = '';
    blockNodes.forEach(item => {
        const text = String(item.textContent || '').trim();
        if (!pathTemplate && (text.includes('接口路径') || text.includes('接口地址') || text.includes('请求路径') || /^\s*(?:URL|Url|url)\s*[:：]/.test(text))) {
            const code = item.querySelector('code');
            let rawPath = code ? code.textContent.trim() : text.replace(/^.*?[：:]\s*/, '').trim();
            rawPath = rawPath.replace(/^[`"']+|[`"']+$/g, '').replace(/<[^>]+>/g, '').replace(/\\_/g, '_').replace(/&#95;/g, '_');
            pathTemplate = normalizeRequestPath(rawPath, '');
        }
        if (!method && (text.includes('请求方式') || text.includes('请求方法') || /^\s*(?:Method|method)\s*[:：]/.test(text))) {
            const match = text.match(/\b(GET|POST|PUT|DELETE|PATCH)\b/i);
            if (match) method = match[1].toUpperCase();
        }
    });

    const pathHeading = findSectionHeading(blockStart, '路径参数');
    const paramsHeading = findSectionHeading(blockStart, '请求参数');
    const bodyHeading = findSectionHeading(blockStart, '请求体');
    const pathTable = findSectionNodes(pathHeading).find(node => node.tagName === 'TABLE');
    const paramsTable = findSectionNodes(paramsHeading).find(node => node.tagName === 'TABLE');
    const bodyNodes = findSectionNodes(bodyHeading);
    const bodyTable = bodyNodes.find(node => node.tagName === 'TABLE');
    const bodyCode = bodyNodes.map(node => node.querySelector('pre code')).find(Boolean);

    const pathParamRows = parseTableRows(pathTable).map(row => ({ key: row[0] || '', value: '' }));
    const queryParamRows = parseTableRows(paramsTable).map(row => ({ key: row[0] || '', value: '' }));
    let body = '';
    if (bodyCode) {
        body = bodyCode.textContent.trim();
    } else if (bodyTable) {
        const payload = {};
        parseTableRows(bodyTable).forEach(row => {
            if (!row[0]) return;
            const type = String(row[1] || '').toLowerCase();
            payload[row[0]] = type.includes('number') ? 0 : type.includes('bool') ? false : type.includes('string') ? '' : null;
        });
        body = Object.keys(payload).length ? JSON.stringify(payload, null, 2) : '';
    }

    return {
        name: getHeadingText(blockStart),
        method,
        pathTemplate,
        pathParams: mergePathParams(pathTemplate, pathParamRows),
        queryParams: queryParamRows,
        body
    };
}

function loadRequestFromHeading(heading) {
    const metadata = parseInterfaceMetadata(heading);
    if (!metadata.pathTemplate || !metadata.method) throw new Error('未识别接口路径或请求方式');
    const nextName = metadata.name || metadata.pathTemplate.split('/').filter(Boolean).pop() || '请求';
    patchActiveRequestTab({
        name: nextName,
        method: metadata.method,
        pathTemplate: metadata.pathTemplate,
        pathParams: metadata.pathParams,
        queryParams: metadata.queryParams,
        body: metadata.body || '',
        responseText: REQUEST_EMPTY_RESPONSE_TEXT,
        responseStatus: '',
        responseIsError: false
    });
    if (!document.getElementById('request-panel').classList.contains('expanded')) toggleRequestPanel();
    loadRequestFormState();
}

function initRequestParams() {
    document.querySelectorAll('.invoke-request-btn-wrap').forEach(node => node.remove());
    document.querySelectorAll('#markdown-body h4').forEach(heading => {
        const label = getHeadingText(heading);
        if (label !== '请求参数' && label !== '请求体') return;
        const entry = documentHeadingIndex.get(heading.id);
        if (entry) entry.api = true;
        const wrap = document.createElement('span');
        wrap.className = 'invoke-request-btn-wrap';
        wrap.style.marginLeft = '10px';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'invoke-params-btn';
        button.textContent = '调用';
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            try {
                loadRequestFromHeading(heading);
            } catch (error) {
                pushRequestMessage(error.message, 'error');
            }
        });
        wrap.appendChild(button);
        heading.appendChild(wrap);
    });
}

function getTocCollapseStorageKey() {
    return `${TOC_COLLAPSE_STORAGE_PREFIX}${currentFilePath || '__global__'}`;
}

function readTocCollapseState() {
    try {
        const raw = viewStorage.getItem(getTocCollapseStorageKey());
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (error) {
        return {};
    }
}

function writeTocCollapseState(state) {
    viewStorage.setItem(getTocCollapseStorageKey(), JSON.stringify(state || {}));
}

function getTocLevel(item) {
    const match = String(item?.className || '').match(/toc-level-(\d+)/);
    return match ? Number(match[1]) : 1;
}

function getDefaultTocCollapsed(item) {
    return item.dataset.hasChildren === 'true' && getTocLevel(item) >= 3;
}

function resolveTocCollapseState(tocItems, savedState) {
    const resolved = {};
    tocItems.forEach(item => {
        const id = String(item.getAttribute('data-id') || '').trim();
        if (!id || item.dataset.hasChildren !== 'true') return;
        if (Object.prototype.hasOwnProperty.call(savedState, id)) {
            resolved[id] = Boolean(savedState[id]);
        } else {
            resolved[id] = getDefaultTocCollapsed(item);
        }
    });
    return resolved;
}

function withCollapsedAnimationState(element, immediate) {
    if (!element || !immediate) return () => {};
    const previousTransition = element.style.transition;
    element.style.transition = 'none';
    return () => {
        void element.offsetHeight;
        element.style.transition = previousTransition;
    };
}

function setTocItemVisibility(item, visible) {
    item.classList.toggle('toc-collapsed-hidden', !visible);
    item.inert = !visible;
}

function applyTocCollapseState(tocItems, resolvedState, options = {}) {
    const immediate = options.immediate === true;
    const list = tocItems[0]?.parentElement;
    if (immediate && list) list.classList.add('toc-instant');
    const collapsedLevels = [];
    tocItems.forEach(item => {
        const level = getTocLevel(item);
        while (collapsedLevels.length && level <= collapsedLevels[collapsedLevels.length - 1]) {
            collapsedLevels.pop();
        }
        const hidden = collapsedLevels.length > 0;
        setTocItemVisibility(item, !hidden);
        const id = String(item.getAttribute('data-id') || '').trim();
        const hasChildren = item.dataset.hasChildren === 'true';
        const collapsed = hasChildren && Boolean(resolvedState[id]);
        item.classList.toggle('toc-collapsed', collapsed);
        const toggleBtn = item.querySelector('.toc-toggle-btn');
        if (toggleBtn) {
            toggleBtn.classList.toggle('is-leaf', !hasChildren);
            toggleBtn.setAttribute('aria-expanded', hasChildren ? String(!collapsed) : 'true');
            toggleBtn.setAttribute('aria-disabled', hasChildren ? 'false' : 'true');
        }
        if (collapsed) collapsedLevels.push(level);
    });
    if (immediate && list) {
        // Apply the whole outline state before re-enabling interactive transitions.
        void list.offsetHeight;
        list.classList.remove('toc-instant');
    }
}

function expandTocAncestorsForItem(targetItem) {
    if (!targetItem) return;
    const tocList = document.querySelector('.toc-list');
    if (!tocList) return;
    const tocItems = Array.from(tocList.querySelectorAll('.toc-item'));
    const targetIndex = tocItems.indexOf(targetItem);
    if (targetIndex < 0) return;
    const targetLevel = getTocLevel(targetItem);
    if (targetLevel <= 1) return;

    const savedState = readTocCollapseState();
    let changed = false;
    let needLevel = targetLevel - 1;
    for (let i = targetIndex - 1; i >= 0 && needLevel >= 1; i--) {
        const item = tocItems[i];
        const level = getTocLevel(item);
        if (level !== needLevel) continue;
        if (item.dataset.hasChildren === 'true') {
            const id = String(item.getAttribute('data-id') || '').trim();
            if (id && savedState[id]) {
                delete savedState[id];
                changed = true;
            }
        }
        needLevel -= 1;
    }
    if (!changed) return;
    writeTocCollapseState(savedState);
    const resolvedState = resolveTocCollapseState(tocItems, savedState);
    applyTocCollapseState(tocItems, resolvedState);
}

function revealTocItemFeedback(item, options = {}) {
    if (!item) return;
    const flash = options.flash !== false;
    item.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    if (!flash) return;
    const itemId = String(item.getAttribute('data-id') || '');
    const now = Date.now();
    if (options.force !== true && window.lastTocFeedbackId === itemId && (now - (window.lastTocFeedbackAt || 0)) < 420) {
        return;
    }
    window.lastTocFeedbackId = itemId;
    window.lastTocFeedbackAt = now;
    document.querySelectorAll('.toc-item.toc-locate-flash').forEach(el => el.classList.remove('toc-locate-flash'));
    item.classList.remove('toc-locate-flash');
    void item.offsetWidth;
    item.classList.add('toc-locate-flash');
    window.setTimeout(() => item.classList.remove('toc-locate-flash'), 900);
}

function resolveScrollSpyActiveTocItem(headings, currentHeadingIndex) {
    const current = headings[currentHeadingIndex];
    if (!current || !current.item) return null;
    const currentLevel = getTocLevel(current.item);
    if (currentLevel === 3) return current.item;
    if (currentLevel >= 4) {
        for (let i = currentHeadingIndex - 1; i >= 0; i--) {
            const candidate = headings[i]?.item;
            if (candidate && getTocLevel(candidate) === 3) {
                return candidate;
            }
        }
    }
    return current.item;
}

function toggleOnlyLevel4UnderCurrentLevel3(clickedLevel3Item, tocItems) {
    if (!clickedLevel3Item || getTocLevel(clickedLevel3Item) !== 3) return;
    const clickedId = String(clickedLevel3Item.getAttribute('data-id') || '').trim();
    if (!clickedId) return;
    const nextSaved = readTocCollapseState();
    let changed = false;
    tocItems.forEach(item => {
        if (getTocLevel(item) !== 3 || item.dataset.hasChildren !== 'true') return;
        const id = String(item.getAttribute('data-id') || '').trim();
        if (!id) return;
        if (id === clickedId) {
            if (nextSaved[id] !== false) {
                nextSaved[id] = false;
                changed = true;
            }
        } else {
            const nextCollapsed = true;
            const isDefault = getDefaultTocCollapsed(item) === nextCollapsed;
            if (isDefault) {
                if (Object.prototype.hasOwnProperty.call(nextSaved, id)) {
                    delete nextSaved[id];
                    changed = true;
                }
            } else if (nextSaved[id] !== nextCollapsed) {
                nextSaved[id] = nextCollapsed;
                changed = true;
            }
        }
    });
    if (!changed) return;
    writeTocCollapseState(nextSaved);
    const resolvedState = resolveTocCollapseState(tocItems, nextSaved);
    applyTocCollapseState(tocItems, resolvedState);
}

function setOutlineSectionCollapsed(item, collapsed, immediate = false) {
    const state = readTocCollapseState();
    if (getDefaultTocCollapsed(item) === collapsed) delete state[item.dataset.id];
    else state[item.dataset.id] = collapsed;
    writeTocCollapseState(state);
    const items = Array.from(document.querySelectorAll('#toc-container .toc-item'));
    applyTocCollapseState(items, resolveTocCollapseState(items, state), { immediate });
}

function getDocumentHeading(id) {
    return documentHeadingIndex.get(id);
}

function listDocumentHeadings(query) {
    const needle = query.trim().toLocaleLowerCase();
    const result = [];
    for (const { heading, outline, canFold, hasChildren, api } of documentHeadingIndex.values()) {
        const text = outline.querySelector('.toc-label').textContent;
        if (needle && !text.toLocaleLowerCase().includes(needle)) continue;
        result.push({
            id: heading.id, text, level: getTocLevel(outline), canFold, hasChildren,
            api: Boolean(api),
            documentCollapsed: heading.classList.contains('md-collapsed'),
            outlineCollapsed: outline.classList.contains('toc-collapsed')
        });
    }
    return result;
}

function revealDocumentHeading(id) {
    const { outline } = getDocumentHeading(id);
    if (getTocLevel(outline) === 3) {
        toggleOnlyLevel4UnderCurrentLevel3(outline, Array.from(documentHeadingIndex.values(), entry => entry.outline));
    }
    suspendHeadingHashSync = false;
    scrollToHeading(id);
}

function initToc() {
    documentHeadingIndex.clear();
    const tocList = document.querySelector('.toc-list');
    if (!tocList) return;
    const tocItems = Array.from(tocList.querySelectorAll('.toc-item'), source => {
        if (source.tagName !== 'A') return source;
        const item = document.createElement('div');
        item.className = source.className;
        item.dataset.id = source.dataset.id;

        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'toc-toggle-btn';
        toggle.setAttribute('aria-label', '展开或折叠大纲');

        const link = document.createElement('a');
        link.className = 'toc-label';
        link.href = source.getAttribute('href');
        link.textContent = source.textContent.trim();
        link.dataset.tooltip = link.textContent;
        item.append(toggle, link);
        source.replaceWith(item);
        return item;
    });
    if (!tocItems.length) return;

    const levels = tocItems.map(item => getTocLevel(item));
    const byId = new Map(Array.from(document.querySelectorAll('#markdown-body :is(h1,h2,h3,h4,h5,h6)[id]'),
        heading => [heading.id, heading]));
    tocItems.forEach((item, index) => {
        const hasChildren = index < tocItems.length - 1 && levels[index + 1] > levels[index];
        const heading = byId.get(item.dataset.id);
        if (heading) documentHeadingIndex.set(heading.id, {
            heading, outline: item, hasChildren, canFold: getHeadingLevel(heading) > 0
        });
        item.dataset.hasChildren = hasChildren ? 'true' : 'false';
        item.querySelector('.toc-toggle-btn').disabled = !hasChildren;
    });

    const savedState = readTocCollapseState();
    const resolvedState = resolveTocCollapseState(tocItems, savedState);
    applyTocCollapseState(tocItems, resolvedState, { immediate: true });

    if (tocList.dataset.bound !== 'true') {
        tocList.dataset.bound = 'true';
        tocList.addEventListener('click', (event) => {
            const toggleBtn = event.target.closest('.toc-toggle-btn');
            const tocItem = event.target.closest('.toc-item');
            if (!tocItem) return;
            if (toggleBtn) {
                event.preventDefault();
                event.stopPropagation();
                if (tocItem.dataset.hasChildren !== 'true') return;
                const id = String(tocItem.getAttribute('data-id') || '').trim();
                if (!id) return;
                setOutlineSectionCollapsed(tocItem, !tocItem.classList.contains('toc-collapsed'));
                return;
            }
            if (event.target !== tocItem && !event.target.closest('.toc-label')) return;
            event.preventDefault();
            const targetId = tocItem.dataset.id;
            if (getDocumentHeading(targetId)) revealDocumentHeading(targetId);
            document.querySelectorAll('.toc-item.active').forEach(el => el.classList.remove('active'));
            tocItem.classList.add('active');
        });
    }
}

function initTocScrollSpy() {
    const contentArea = document.querySelector('.markdown-body');
    if (!contentArea) return;
    contentArea._removeHeadingSpy?.();
    const tocItems = document.querySelectorAll('#toc-container .toc-item');
    const headings = [];
    tocItems.forEach(item => {
        const id = item.getAttribute('data-id');
        const heading = document.getElementById(id);
        if (heading) headings.push({ element: heading, item: item });
    });
    if (headings.length === 0) return;
    let lastActiveId = '';
    function updateActiveHeading() {
        const contentRect = contentArea.getBoundingClientRect();
        const threshold = 60;
        let currentHeadingIndex = -1;
        for (let i = 0; i < headings.length; i++) {
            const headingRect = headings[i].element.getBoundingClientRect();
            const relativeTop = headingRect.top - contentRect.top;
            if (relativeTop <= threshold) currentHeadingIndex = i;
            else break;
        }
        const breadcrumbEl = document.getElementById('breadcrumb-path');
        if (currentHeadingIndex === -1) {
            document.querySelectorAll('.toc-item.active').forEach(el => el.classList.remove('active'));
            document.querySelectorAll('.toc-item.toc-active-l3').forEach(el => el.classList.remove('toc-active-l3'));
            lastActiveId = '';
            renderBreadcrumb();
            updateHeadingHash('', {});
            return;
        }
        const currentHeading = headings[currentHeadingIndex];
        if (currentHeading && currentHeading.item) {
            const activeTocItem = resolveScrollSpyActiveTocItem(headings, currentHeadingIndex) || currentHeading.item;
            expandTocAncestorsForItem(activeTocItem);
            const currentId = String(activeTocItem.getAttribute('data-id') || '');
            const changedActive = currentId !== lastActiveId;
            if (changedActive) {
                document.querySelectorAll('.toc-item.active').forEach(el => el.classList.remove('active'));
                document.querySelectorAll('.toc-item.toc-active-l3').forEach(el => el.classList.remove('toc-active-l3'));
            }
            activeTocItem.classList.add('active');
            if (getTocLevel(activeTocItem) === 3) {
                activeTocItem.classList.add('toc-active-l3');
            }
            if (currentId && changedActive) {
                revealTocItemFeedback(activeTocItem, { flash: true });
            }
            lastActiveId = currentId;
            const targetLevels = [1, 2, 3];
            const levelData = { 1: null, 2: null, 3: null };
            for (let i = currentHeadingIndex; i >= 0; i--) {
                const h = headings[i];
                const levelMatch = h.item.className.match(/toc-level-(\d+)/);
                if (!levelMatch) continue;
                const level = parseInt(levelMatch[1]);
                if (targetLevels.includes(level) && !levelData[level]) {
                    const labelText = String(h.item.querySelector('.toc-label')?.textContent || h.item.textContent || '').trim();
                    levelData[level] = { text: labelText, id: h.element.id };
                }
            }
            renderBreadcrumb(levelData);
            updateHeadingHash(currentHeading.element.id, levelData);
        }
    }
    function onScroll() {
        clearTimeout(window.tocScrollTimeout);
        window.tocScrollTimeout = setTimeout(updateActiveHeading, 100);
    }
    contentArea.addEventListener('scroll', onScroll, { passive: true });
    contentArea._removeHeadingSpy = () => {
        clearTimeout(window.tocScrollTimeout);
        contentArea.removeEventListener('scroll', onScroll);
    };
    const alreadySuspended = suspendHeadingHashSync;
    suspendHeadingHashSync = true;
    try {
        updateActiveHeading();
    } finally {
        suspendHeadingHashSync = alreadySuspended;
    }
}

window.scrollToHeading = function(id, options = {}) {
    const target = getDocumentHeading(id)?.heading;
    const contentArea = document.querySelector('.markdown-body');
    const tocItem = document.querySelector(`.toc-item[data-id="${escapeSelectorValue(id)}"]`);
    if (tocItem) {
        expandTocAncestorsForItem(tocItem);
        document.querySelectorAll('.toc-item.active').forEach(el => el.classList.remove('active'));
        document.querySelectorAll('.toc-item.toc-active-l3').forEach(el => el.classList.remove('toc-active-l3'));
        tocItem.classList.add('active');
        if (getTocLevel(tocItem) === 3) {
            tocItem.classList.add('toc-active-l3');
        }
        revealTocItemFeedback(tocItem, { flash: true, force: true });
        try {
            tocItem.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        } catch (e) {}
    }
    if (target && contentArea) {
        expandCollapsedAncestorsForHeading(target);
        const mainRect = document.querySelector('main').getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const tabsHeight = document.querySelector('.tabs-bar')?.offsetHeight || 0;
        const toolbarHeight = document.querySelector('.toolbar')?.offsetHeight || 0;
        const offset = tabsHeight + toolbarHeight + 20;
        const deltaY = targetRect.top - mainRect.top - offset;
        contentArea.scrollTop = contentArea.scrollTop + deltaY;

        const level = tocItem ? getTocLevel(tocItem) : 0;
        const levelData = { 1: null, 2: null, 3: null };
        if (level >= 1 && level <= 3 && tocItem) {
            levelData[level] = {
                text: String(tocItem.querySelector('.toc-label')?.textContent || tocItem.textContent || '').trim(),
                id
            };
        }
        renderBreadcrumb(levelData);

        if (!options.skipUrlSync) {
            updateHeadingHash(id, levelData);
        }
        setTimeout(() => {
            target.classList.add('heading-flash');
            setTimeout(() => target.classList.remove('heading-flash'), 600);
        }, 100);
    }
};

function getTabs() {
    try {
        const tabs = JSON.parse(viewStorage.getItem(TABS_KEY) || '[]');
        return Array.isArray(tabs) ? tabs : [];
    } catch (error) {
        return [];
    }
}

function saveTabs(tabs) {
    viewStorage.setItem(TABS_KEY, JSON.stringify(Array.from(new Set((tabs || []).filter(Boolean)))));
}

function getTabHistory() {
    try {
        const history = JSON.parse(viewStorage.getItem(TAB_HISTORY_KEY) || '[]');
        return Array.isArray(history) ? history : [];
    } catch (error) {
        return [];
    }
}

function saveTabHistory(history) {
    viewStorage.setItem(TAB_HISTORY_KEY, JSON.stringify(Array.from(new Set((history || []).filter(Boolean)))));
}

function touchTabHistory(path) {
    const target = String(path || '').trim();
    if (!target) return;
    const history = getTabHistory().filter(item => item !== target);
    history.push(target);
    saveTabHistory(history);
}

function syncTabHistoryWithTabs(tabs) {
    const validTabs = Array.from(new Set((tabs || []).filter(Boolean)));
    const validSet = new Set(validTabs);
    const history = getTabHistory().filter(item => validSet.has(item));
    validTabs.forEach(item => {
        if (!history.includes(item)) history.push(item);
    });
    saveTabHistory(history);
    return history;
}

function enforceTabLimit(preferredPath = currentFilePath) {
    let tabs = getTabs();
    let history = syncTabHistoryWithTabs(tabs);
    while (tabs.length > MAX_OPEN_TABS) {
        const candidate = history.find(path => path !== preferredPath && tabs.includes(path));
        const victim = candidate || history.find(path => tabs.includes(path));
        if (!victim) break;
        tabs = tabs.filter(path => path !== victim);
        history = history.filter(path => path !== victim);
    }
    saveTabs(tabs);
    saveTabHistory(history);
    return tabs;
}

function registerTab(path) {
    const target = String(path || '').trim();
    if (!target) return;
    const tabs = getTabs();
    if (!tabs.includes(target)) {
        tabs.push(target);
        saveTabs(tabs);
    }
    touchTabHistory(target);
    enforceTabLimit(target);
}

async function closeOtherTabs(path) {
    const keepPath = String(path || currentFilePath || '').trim();
    if (!keepPath) return;
    saveTabs([keepPath]);
    saveTabHistory([keepPath]);
    if (keepPath === currentFilePath) {
        renderTabs();
        return;
    }
    await openFile(keepPath, { replaceHistory: true, preserveSidebar: true });
}

function initTabs() {
    if (currentFilePath) {
        registerTab(currentFilePath);
    }
    renderTabs();
}

let targetTabPath = null;
function renderTabs() {
    const tabs = getTabs();
    let container = document.getElementById('tabs-list');
    if (!container) {
        const tabsBar = document.querySelector('.tabs-bar');
        if (tabsBar) {
            let list = tabsBar.querySelector('#tabs-list');
            if (!list) {
                tabsBar.innerHTML = `
                    <div class="tabs-list" id="tabs-list"></div>
                    <div class="tabs-drag-spacer" id="tabs-drag-spacer"></div>
                    <div class="app-window-controls" id="app-window-controls">
                        <button type="button" class="win-btn win-min" id="win-btn-min" title="最小化" aria-label="最小化">
                            <svg width="10" height="1" viewBox="0 0 10 1"><rect width="10" height="1" fill="currentColor"/></svg>
                        </button>
                        <button type="button" class="win-btn win-max" id="win-btn-max" title="最大化" aria-label="最大化">
                            <svg class="icon-max" width="10" height="10" viewBox="0 0 10 10"><rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor"/></svg>
                            <svg class="icon-restore" style="display:none;" width="10" height="10" viewBox="0 0 10 10"><path d="M2.5 0.5h7v7h-2v2h-7v-7h2v-2z" fill="none" stroke="currentColor"/><path d="M0.5 2.5h7v7h-7z" fill="#252526" stroke="currentColor"/></svg>
                        </button>
                        <button type="button" class="win-btn win-close" id="win-btn-close" title="关闭" aria-label="关闭">
                            <svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 1l8 8m0-8L1 9" stroke="currentColor" stroke-width="1.2"/></svg>
                        </button>
                    </div>
                `;
                initElectronWindowControls();
            }
            container = document.getElementById('tabs-list');
        }
    }
    if (!container) return;
    container.innerHTML = '';
    tabs.forEach(path => {
        const name = path.split(/[\\/]/).pop();
        const div = document.createElement('div');
        div.className = 'tab' + (path === currentFilePath ? ' active' : '');
        div.onclick = async () => {
            touchTabHistory(path);
            if (path !== currentFilePath) {
                await openFile(path);
            } else {
                renderTabs();
            }
        };
        div.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            showTabMenu(path, e.pageX, e.pageY);
        });
        const span = document.createElement('button');
        span.type = 'button';
        span.className = 'tab-title';
        span.textContent = name;
        span.title = path;
        if (path === currentFilePath) span.setAttribute('aria-current', 'true');
        div.appendChild(span);
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'tab-close';
        close.textContent = '×';
        close.setAttribute('aria-label', '关闭 ' + name);
        close.onclick = (e) => { e.stopPropagation(); closeTab(path); };
        div.appendChild(close);
        container.appendChild(div);
    });
}

function showTabMenu(path, x = 30, y = 88) {
    targetTabPath = path;
    const menu = document.getElementById('tab-context-menu');
    menu.style.display = 'block';
    menu.style.left = Math.max(0, Math.min(x, innerWidth - menu.offsetWidth)) + 'px';
    menu.style.top = Math.max(0, Math.min(y, innerHeight - menu.offsetHeight)) + 'px';
}

async function closeTab(path) {
    let tabs = getTabs();
    const index = tabs.indexOf(path);
    if (index > -1) {
        tabs.splice(index, 1);
        saveTabs(tabs);
        saveTabHistory(getTabHistory().filter(item => item !== path));
        if (path === currentFilePath) {
            if (tabs.length > 0) {
                const nextPath = tabs[Math.min(index, tabs.length - 1)];
                await openFile(nextPath, { replaceHistory: true, preserveSidebar: true });
            } else {
                currentFilePath = null;
                updatePathUrl('', true);
                await loadDocumentData('', { skipHeadingLocation: false });
            }
        } else {
            renderTabs();
        }
    }
}

function escapeSelectorValue(value) {
    const source = String(value || '');
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(source);
    return source.replace(/["\\]/g, '\\$&');
}

function normalizeTreePath(path) {
    return String(path || '').replace(/\\/g, '/').toLowerCase();
}

function findTreeFileLinkByPath(path) {
    const rawPath = String(path || '').trim();
    if (!rawPath) return null;
    const bySelector = document.querySelector(`.tree-file[data-path="${escapeSelectorValue(rawPath)}"]`);
    if (bySelector) return bySelector;
    const target = normalizeTreePath(rawPath);
    const allLinks = document.querySelectorAll('.tree-file[data-path]');
    for (const link of allLinks) {
        if (normalizeTreePath(link.getAttribute('data-path')) === target) return link;
    }
    return null;
}

function setTreeChildrenExpanded(children, expanded, options = {}) {
    if (!children) return;
    children.inert = !expanded;
    const parentFolder = children.previousElementSibling;
    if (parentFolder?.classList.contains('tree-folder')) {
        parentFolder.setAttribute('aria-expanded', String(expanded));
    }
    const immediate = options.immediate === true;
    const restoreTransition = withCollapsedAnimationState(children, immediate);
    if (expanded) {
        children.classList.add('expanded');
        children.style.removeProperty('visibility');
        children.style.removeProperty('pointer-events');
        children.style.maxHeight = immediate ? 'none' : '0px';
        children.style.opacity = '1';
        children.style.transform = 'scaleY(1)';
        restoreTransition();
        if (immediate) return;
        requestAnimationFrame(() => {
            children.style.maxHeight = `${children.scrollHeight}px`;
        });
        window.setTimeout(() => {
            if (children.classList.contains('expanded')) {
                children.style.maxHeight = 'none';
            }
        }, 220);
        return;
    }
    children.style.maxHeight = children.scrollHeight > 0 ? `${children.scrollHeight}px` : '0px';
    children.style.opacity = '1';
    children.style.transform = 'scaleY(1)';
    restoreTransition();
    if (immediate) {
        children.classList.remove('expanded');
        children.style.maxHeight = '0px';
        children.style.opacity = '0';
        children.style.transform = 'scaleY(0.98)';
        return;
    }
    requestAnimationFrame(() => {
        children.classList.remove('expanded');
        children.style.maxHeight = '0px';
        children.style.opacity = '0';
        children.style.transform = 'scaleY(0.98)';
    });
}

function revealTreeFile(fileLink, options = {}) {
    if (!fileLink) return false;
    const flash = options.flash !== false;
    const shouldScroll = options.scroll === true;
    const nextExpandedPaths = new Set(JSON.parse(viewStorage.getItem('md-preview-expanded-paths') || '[]'));
    let parent = fileLink.parentElement;
    while (parent) {
        if (parent.classList && parent.classList.contains('tree-children')) {
            parent.style.display = '';
            setTreeChildrenExpanded(parent, true, { immediate: true });
            const path = parent.getAttribute('data-path');
            if (path) nextExpandedPaths.add(path);
            const folder = parent.previousElementSibling;
            if (folder && folder.classList && folder.classList.contains('tree-folder')) {
                folder.style.display = '';
                const toggle = folder.querySelector('.tree-toggle');
                if (toggle) toggle.classList.add('expanded');
            }
        }
        parent = parent.parentElement;
    }
    viewStorage.setItem('md-preview-expanded-paths', JSON.stringify(Array.from(nextExpandedPaths)));
    fileLink.classList.add('active');
    if (shouldScroll) {
        fileLink.scrollIntoView({ block: 'center', behavior: 'auto' });
    }
    if (!flash) return true;
    const row = fileLink.closest('.tree-file-row');
    document.querySelectorAll('.tree-file.locate-flash').forEach(el => el.classList.remove('locate-flash'));
    document.querySelectorAll('.tree-file-row.locate-flash').forEach(el => el.classList.remove('locate-flash'));
    fileLink.classList.remove('locate-flash');
    if (row) row.classList.remove('locate-flash');
    void fileLink.offsetWidth;
    fileLink.classList.add('locate-flash');
    if (row) row.classList.add('locate-flash');
    window.setTimeout(() => {
        fileLink.classList.remove('locate-flash');
        if (row) row.classList.remove('locate-flash');
    }, 1200);
    return true;
}

function resetTreeSearchState(fileList, emptyState) {
    const expandedPaths = JSON.parse(viewStorage.getItem('md-preview-expanded-paths') || '[]');
    const expandedSet = new Set(expandedPaths);
    document.querySelectorAll('.tree-file-row').forEach(row => row.style.removeProperty('display'));
    document.querySelectorAll('.tree-file').forEach(file => file.style.removeProperty('display'));
    document.querySelectorAll('.tree-folder').forEach(folder => folder.style.removeProperty('display'));
    document.querySelectorAll('.tree-children').forEach(children => {
        children.style.removeProperty('display');
        const path = children.getAttribute('data-path');
        const shouldExpand = Boolean(path && expandedSet.has(path));
        setTreeChildrenExpanded(children, shouldExpand, { immediate: true });
        const toggle = children.previousElementSibling?.querySelector('.tree-toggle');
        if (toggle) toggle.classList.toggle('expanded', shouldExpand);
    });
    if (fileList) {
        fileList.querySelectorAll('.tree-file-name').forEach(nameEl => {
            nameEl.innerHTML = highlightSearchText(nameEl.dataset.originalText || nameEl.textContent || '', '');
        });
    }
    if (emptyState) emptyState.classList.remove('visible');
}

function applyTreeSearch(term, fileList, emptyState) {
    const keyword = String(term || '').trim();
    if (!keyword) {
        resetTreeSearchState(fileList, emptyState);
        return;
    }
    const lowerKeyword = keyword.toLowerCase();
    const matchedRows = [];
    document.querySelectorAll('.tree-file-row').forEach(row => row.style.display = 'none');
    document.querySelectorAll('.tree-folder').forEach(folder => folder.style.display = 'none');
    document.querySelectorAll('.tree-children').forEach(children => {
        children.style.display = 'none';
        setTreeChildrenExpanded(children, false, { immediate: true });
    });
    document.querySelectorAll('.tree-file').forEach(fileLink => {
        const nameEl = fileLink.querySelector('.tree-file-name');
        if (!nameEl) return;
        const originalText = nameEl.dataset.originalText || nameEl.textContent || '';
        nameEl.innerHTML = highlightSearchText(originalText, keyword);
        const fileName = String(fileLink.getAttribute('data-name') || originalText).toLowerCase();
        const filePath = String(fileLink.getAttribute('data-path') || '').toLowerCase();
        if (fileName.includes(lowerKeyword) || filePath.includes(lowerKeyword)) {
            matchedRows.push(fileLink.closest('.tree-file-row'));
        }
    });
    matchedRows.filter(Boolean).forEach(row => {
        row.style.display = 'flex';
        let parent = row.parentElement;
        while (parent && !parent.classList.contains('file-list')) {
            if (parent.classList.contains('tree-children')) {
                parent.style.display = 'block';
                setTreeChildrenExpanded(parent, true, { immediate: true });
                const folder = parent.previousElementSibling;
                if (folder?.classList.contains('tree-folder')) {
                    folder.style.display = 'flex';
                    const toggle = folder.querySelector('.tree-toggle');
                    if (toggle) toggle.classList.add('expanded');
                }
            }
            parent = parent.parentElement;
        }
    });
    if (emptyState) emptyState.classList.toggle('visible', matchedRows.length === 0);
}

async function copyTextToClipboard(text) {
    const value = String(text || '');
    const fallbackCopy = () => {
        const helper = document.createElement('textarea');
        helper.value = value;
        helper.setAttribute('readonly', 'readonly');
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        helper.style.pointerEvents = 'none';
        document.body.appendChild(helper);
        helper.focus();
        helper.select();
        const copied = document.execCommand('copy');
        helper.remove();
        if (!copied) {
            throw new Error('浏览器不支持复制');
        }
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(value);
            return;
        } catch (error) {
            fallbackCopy();
            return;
        }
    }
    fallbackCopy();
}

function setTreeFolderByPath(path, expanded) {
    const folder = Array.from(document.querySelectorAll('#sidebar-container .tree-folder'))
        .find(item => item.dataset.path === path);
    if (!folder) return false;
    setFolderExpanded(folder, expanded);
    return true;
}

function setFolderExpanded(folder, expanded) {
    setTreeChildrenExpanded(folder.nextElementSibling, expanded);
    folder.querySelector('.tree-toggle')?.classList.toggle('expanded', expanded);
    const paths = new Set(JSON.parse(viewStorage.getItem('md-preview-expanded-paths') || '[]'));
    if (expanded) paths.add(folder.dataset.path);
    else paths.delete(folder.dataset.path);
    viewStorage.setItem('md-preview-expanded-paths', JSON.stringify(Array.from(paths)));
}

function filterTree(term) {
    const input = document.getElementById('search-input');
    if (input) input.value = term;
    applyTreeSearch(term, document.querySelector('.file-list'), document.getElementById('file-search-empty'));
    const needle = term.trim().toLowerCase();
    return visibleFiles.filter(path => path.toLowerCase().includes(needle));
}

function revealCurrentDocument() {
    filterTree('');
    return revealTreeFile(findTreeFileLinkByPath(currentFilePath), { flash: true, scroll: true });
}

function initTreeInteraction() {
    const expandedPaths = JSON.parse(viewStorage.getItem('md-preview-expanded-paths') || '[]');
    expandedPaths.forEach(path => {
        const folder = document.querySelector(`.tree-folder[data-path="${escapeSelectorValue(path)}"]`);
        const children = document.querySelector(`.tree-children[data-path="${escapeSelectorValue(path)}"]`);
        if (folder && children) {
            setTreeChildrenExpanded(children, true, { immediate: true });
            const toggle = folder.querySelector('.tree-toggle');
            if (toggle) toggle.classList.add('expanded');
        }
    });

    document.querySelectorAll('.tree-folder').forEach(folder => {
        folder.tabIndex = 0;
        folder.setAttribute('role', 'button');
        const items = folder.nextElementSibling;
        if (items?.classList.contains('tree-children')) {
            const expanded = items.classList.contains('expanded');
            items.inert = !expanded;
            folder.setAttribute('aria-expanded', String(expanded));
        }
        folder.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            folder.click();
        });
        folder.addEventListener('click', function(e) {
            e.preventDefault();
            const children = this.nextElementSibling;
            if (children && children.classList.contains('tree-children')) {
                setFolderExpanded(this, !children.classList.contains('expanded'));
            }
        });
    });

    document.querySelectorAll('.tree-file').forEach(fileLink => {
        fileLink.addEventListener('click', async (e) => {
            const path = fileLink.getAttribute('data-path');
            if (!path) return;
            e.preventDefault();
            await openFile(path, { preserveSidebar: true, forceReload: path === currentFilePath });
        });
    });

    document.querySelectorAll('.tree-copy-name').forEach(copyBtn => {
        copyBtn.addEventListener('click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            const fileName = String(copyBtn.getAttribute('data-name') || '').trim();
            try {
                await copyTextToClipboard(fileName);
                pushRequestMessage('已复制文件名', 'success');
            } catch (error) {
                pushRequestMessage(`复制失败: ${error instanceof Error ? error.message : String(error)}`, 'error');
            }
        });
    });

    document.querySelectorAll('.tree-copy-url').forEach(copyBtn => {
        copyBtn.addEventListener('click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            const filePath = String(copyBtn.getAttribute('data-path') || '').trim();
            const url = `${window.location.origin}/md-view?path=${encodeURIComponent(filePath)}`;
            try {
                await copyTextToClipboard(url);
                pushRequestMessage('已复制链接', 'success');
            } catch (error) {
                pushRequestMessage(`复制失败: ${error instanceof Error ? error.message : String(error)}`, 'error');
            }
        });
    });

    const locateBtn = document.getElementById('locate-btn');
    if (locateBtn && locateBtn.dataset.bound !== 'true') {
        locateBtn.dataset.bound = 'true';
        locateBtn.addEventListener('click', revealCurrentDocument);
    }

    const fileList = document.querySelector('.file-list');
    if (fileList && fileList.dataset.copyBound !== 'true') {
        fileList.dataset.copyBound = 'true';
        fileList.addEventListener('click', async (event) => {
            const copyNameBtn = event.target.closest('.tree-copy-name');
            const copyUrlBtn = event.target.closest('.tree-copy-url');
            const trigger = copyNameBtn || copyUrlBtn;
            if (!trigger) return;
            event.preventDefault();
            event.stopPropagation();
            const rawPath = String(trigger.getAttribute('data-path') || '').trim();
            const fileName = String(trigger.getAttribute('data-name') || '').trim() || rawPath.split(/[\\/]/).pop() || '文件';
            if (!rawPath) {
                pushRequestMessage('复制失败：未找到文件路径', 'error');
                return;
            }
            try {
                const text = copyNameBtn
                    ? fileName
                    : `${window.location.origin}/md-view?path=${encodeURIComponent(rawPath)}`;
                await copyTextToClipboard(text);
                pushRequestMessage(copyNameBtn ? `已复制文件名：${fileName}` : `已复制链接：${fileName}`, 'success');
            } catch (error) {
                pushRequestMessage(`复制失败：${error instanceof Error ? error.message : String(error)}`, 'error');
            }
        });
    }
    syncActiveTreeFile(currentFilePath);

    const searchInput = document.getElementById('search-input');
    if (searchInput) {
        let emptyState = document.getElementById('file-search-empty');
        if (!emptyState && fileList) {
            emptyState = document.createElement('div');
            emptyState.id = 'file-search-empty';
            emptyState.className = 'file-search-empty';
            emptyState.textContent = '未找到匹配的 Markdown 文件';
            fileList.insertAdjacentElement('afterend', emptyState);
        }
        document.querySelectorAll('.tree-file-name').forEach(nameEl => {
            if (!nameEl.dataset.originalText) {
                nameEl.dataset.originalText = nameEl.textContent || '';
            }
        });
        searchInput.addEventListener('input', (e) => {
            filterTree(e.target.value);
        });
        applyTreeSearch(searchInput.value, fileList, emptyState);
    }
}

async function toggleView(mode) {
    const previewBtn = document.getElementById('btn-preview');
    const rawBtn = document.getElementById('btn-raw');
    const markdownBody = document.getElementById('markdown-body');
    const rawBody = document.getElementById('raw-body');
    if (mode === 'preview') {
        if (rawBtn.classList.contains('active')) {
            lastRawScrollSnapshot = captureRawScrollSnapshot();
        }
        previewBtn.classList.add('active'); rawBtn.classList.remove('active');
        markdownBody.style.display = 'block'; rawBody.style.display = 'none';
        syncPreviewScrollFromRaw(lastRawScrollSnapshot);
    } else {
        lastPreviewScrollSnapshot = capturePreviewScrollSnapshot();
        previewBtn.classList.remove('active'); rawBtn.classList.add('active');
        markdownBody.style.display = 'none'; rawBody.style.display = 'block';
        await loadRawContent();
        syncRawScrollFromPreview(lastPreviewScrollSnapshot);
    }
}

function downloadFile() { if (currentFilePath) window.location.href = `/md-download?path=${encodeURIComponent(currentFilePath)}`; }

let isLanServerRunning = false;
let currentLanIp = window.location.hostname || '127.0.0.1';
let currentLanPort = Number(window.location.port) || (window.location.protocol === 'https:' ? 443 : 80);
let targetLanIp = '';
let targetLanPort = '';

function isLanVisitor() {
    return !window.electronAPI;
}

function updateLanServerUI(running, lanIp, port) {
    isLanServerRunning = Boolean(running);
    if (lanIp) currentLanIp = lanIp;
    if (port) currentLanPort = port;

    const toggle = document.getElementById('lan-server-toggle');
    const dot = document.getElementById('lan-status-dot');
    const text = document.getElementById('lan-status-text');
    const lanBtn = document.getElementById('btn-lan-share');
    const sidebarLanAddr = document.getElementById('sidebar-lan-address');
    const lanControl = document.getElementById('lan-server-control');

    const isVisitor = isLanVisitor();
    if (toggle) {
        toggle.checked = isLanServerRunning;
        if (isVisitor) {
            toggle.disabled = true;
            toggle.title = '局域网访客模式 (仅主机管理员可启停内网共享)';
        } else {
            toggle.disabled = false;
            toggle.title = isLanServerRunning ? '点击暂停内网共享' : '点击开启内网共享';
        }
    }

    if (lanControl && isVisitor) {
        lanControl.title = '内网 HTTP 共享服务 (局域网访客模式)';
    }

    if (dot) {
        dot.className = isLanServerRunning ? 'lan-status-dot running' : 'lan-status-dot stopped';
    }
    if (text) {
        text.textContent = isLanServerRunning ? '局域网共享已开启' : '仅本机';
    }
    if (sidebarLanAddr) {
        sidebarLanAddr.textContent = `${currentLanIp}:${currentLanPort}`;
    }
    if (lanBtn) {
        if (isLanServerRunning) {
            lanBtn.classList.remove('disabled');
            lanBtn.title = `局域网地址: http://${currentLanIp}:${currentLanPort}/md-view (点击复制分享链接)`;
        } else {
            lanBtn.classList.add('disabled');
            lanBtn.title = '内网服务已暂停 (仅限本机 127.0.0.1 访问)，请开启服务后再分享';
        }
    }
}

async function initLanInfo() {
    try {
        // 1. Electron IPC Check
        if (window.electronAPI && typeof window.electronAPI.getServerStatus === 'function') {
            const status = await window.electronAPI.getServerStatus();
            if (status) {
                updateLanServerUI(status.running, status.lanIp, status.port);
                return;
            }
        }
        // 2. HTTP Server Status Check
        const res = await fetch('/api/server/status').catch(() => null);
        if (res && res.ok) {
            const data = await res.json();
            if (data) {
                updateLanServerUI(data.running, data.lanIp, data.port);
                return;
            }
        }
        // 3. HTTP Health Check Fallback
        const healthRes = await fetch('/api/health').catch(() => null);
        if (healthRes && healthRes.ok) {
            const data = await healthRes.json();
            if (data) {
                updateLanServerUI(data.lanSharing ?? data.running ?? false, data.lanIp, data.port);
                return;
            }
        }
        // Default fallback
        updateLanServerUI(false);
    } catch (e) {
        updateLanServerUI(false);
    }
}

async function handleLanServerToggle(checked) {
    const toggle = document.getElementById('lan-server-toggle');
    if (!window.electronAPI?.toggleServer) return updateLanServerUI(isLanServerRunning);
    if (toggle) toggle.disabled = true;
    try {
        const result = await window.electronAPI.toggleServer(checked);
        updateLanServerUI(result.running, result.status.lanIp, result.status.port);
        if (result.running) {
            pushRequestMessage('局域网共享已开启', 'success');
            await loadShellData({ forceSidebarRefresh: true });
            if (currentFilePath) await loadDocumentData(currentFilePath);
        } else {
            pushRequestMessage('已暂停共享，仅限本机使用', 'info');
        }
    } catch (error) {
        await initLanInfo();
        pushRequestMessage(error.message || '无法更改共享状态', 'error');
    } finally {
        if (toggle) toggle.disabled = false;
    }
}

function getLanDocumentLink(path = currentFilePath) {
    let url = `http://${currentLanIp}:${currentLanPort}/md-view`;
    if (path) url += '?path=' + encodeURIComponent(path);
    if (path === currentFilePath) url += window.location.hash;
    return url;
}

async function copyLanShareUrl() {
    if (!isLanServerRunning) {
        pushRequestMessage('内网服务已暂停，无法复制分享链接。请先开启内网服务！', 'error');
        return;
    }
    const shareUrl = getLanDocumentLink();

    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(shareUrl);
        } else {
            const ta = document.createElement('textarea');
            ta.value = shareUrl;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
        }
        pushRequestMessage(`已复制局域网分享链接: ${shareUrl}`, 'success');

        const badge = document.getElementById('sidebar-lan-badge');
        if (badge) {
            badge.classList.add('copied');
            const origContent = badge.innerHTML;
            badge.innerHTML = `<span class="lan-badge-icon">✓</span><span class="lan-label" style="color:#7ee787;">已复制</span>`;
            setTimeout(() => {
                badge.classList.remove('copied');
                badge.innerHTML = origContent;
                const sidebarLanAddr = document.getElementById('sidebar-lan-address');
                if (sidebarLanAddr) {
                    sidebarLanAddr.textContent = `${currentLanIp}:${currentLanPort}`;
                }
            }, 1400);
        }
    } catch (err) {
        pushRequestMessage(`复制失败，请手动复制: ${shareUrl}`, 'error');
    }
}

function initBackToTop() {
    const contentArea = document.querySelector('.markdown-body');
    const rocketBtn = document.getElementById('back-to-top-btn');
    if (!contentArea || !rocketBtn) return;

    contentArea.addEventListener('scroll', () => {
        if (contentArea.scrollTop > 180) {
            rocketBtn.classList.add('visible');
        } else {
            rocketBtn.classList.remove('visible');
        }
    });
}

function scrollToTop() {
    const contentArea = document.querySelector('.markdown-body');
    if (contentArea) {
        contentArea.scrollTo({ top: 0, behavior: 'smooth' });
    }
}

const closeCurrentMenuItem = document.getElementById('menu-close-current');
if (closeCurrentMenuItem && closeCurrentMenuItem.dataset.bound !== 'true') {
    closeCurrentMenuItem.dataset.bound = 'true';
    closeCurrentMenuItem.addEventListener('click', () => {
        closeTab(targetTabPath || currentFilePath);
    });
}

const closeOthersMenuItem = document.getElementById('menu-close-others');
if (closeOthersMenuItem && closeOthersMenuItem.dataset.bound !== 'true') {
    closeOthersMenuItem.dataset.bound = 'true';
    closeOthersMenuItem.addEventListener('click', async () => {
        await closeOtherTabs(targetTabPath || currentFilePath);
    });
}

const closeAllMenuItem = document.getElementById('menu-close-all');
if (closeAllMenuItem && closeAllMenuItem.dataset.bound !== 'true') {
    closeAllMenuItem.dataset.bound = 'true';
    closeAllMenuItem.addEventListener('click', closeAllTabs);
}

async function closeAllTabs() {
    saveTabs([]);
    saveTabHistory([]);
    currentFilePath = null;
    updatePathUrl('', true);
    await loadDocumentData('', { skipHeadingLocation: false });
}

document.addEventListener('click', () => {
    const contextMenu = document.getElementById('tab-context-menu');
    if (contextMenu) contextMenu.style.display = 'none';
});
document.addEventListener('keydown', async (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'w') {
        e.preventDefault();
        closeTab(currentFilePath);
        return;
    }
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    if (!/^[1-9]$/.test(e.key)) return;
    const index = Number(e.key) - 1;
    const tabs = getTabs();
    const targetPath = tabs[index];
    if (!targetPath) return;
    e.preventDefault();
    touchTabHistory(targetPath);
    if (targetPath !== currentFilePath) {
        await openFile(targetPath);
    } else {
        renderTabs();
    }
});

window.addEventListener('popstate', async () => {
    const params = new URLSearchParams(window.location.search);
    const path = params.get('path');
    if ((path || '') !== (currentFilePath || '')) {
        currentFilePath = path;
        await loadDocumentData(currentFilePath, { skipHeadingLocation: false });
        return;
    }
    applyHeadingLocationFromUrl();
});

window.addEventListener('hashchange', () => {
    if (!suspendHeadingHashSync) {
        applyHeadingLocationFromUrl();
    }
});
// ---------------- Socket & URL History Manager ----------------
function getSocketHistory() {
    try {
        const stored = viewStorage.getItem('md_preview_socket_history');
        if (stored) {
            const parsed = JSON.parse(stored);
            if (Array.isArray(parsed) && parsed.length > 0) return parsed;
        }
    } catch (e) {}
    return Array.from(new Set([
        `http://${currentLanIp}:${currentLanPort}`,
        `http://127.0.0.1:${currentLanPort}`,
        `http://localhost:${currentLanPort}`,
    ]));
}

function saveSocketHistory(socketStr) {
    if (!socketStr) return;
    const cleaned = socketStr.trim().replace(/\/+$/, '');
    let list = getSocketHistory();
    list = list.filter(item => item && item !== cleaned);
    list.unshift(cleaned);
    if (list.length > 10) list = list.slice(0, 10);
    try {
        viewStorage.setItem('md_preview_socket_history', JSON.stringify(list));
    } catch (e) {}
    refreshSocketHistoryDatalist();
}

function refreshSocketHistoryDatalist() {
    const datalist = document.getElementById('desktop-url-history-list');
    if (!datalist) return;
    const history = getSocketHistory();
    let html = '';
    const pathParam = currentFilePath ? encodeURIComponent(currentFilePath).replace(/%2F/g, '/') : '';
    const hashStr = window.location.hash || '';
    history.forEach(sock => {
        const full = pathParam ? `${sock}/md-view?path=${pathParam}${hashStr}` : `${sock}/md-view`;
        html += `<option value="${full}">${sock}</option>`;
    });
    datalist.innerHTML = html;
}

/**
 * 构建当前文档的完整 URL (根据当前配置的 IP 与端口)
 */
function getFullDocumentUrl(filePath = currentFilePath, headingHash = window.location.hash) {
    if (!filePath) return '';
    const ip = targetLanIp || currentLanIp;
    const port = targetLanPort || currentLanPort;
    const encodedPath = encodeURIComponent(filePath).replace(/%2F/g, '/');
    let hashStr = headingHash ? String(headingHash).trim() : '';
    if (hashStr && !hashStr.startsWith('#')) {
        hashStr = '#' + hashStr;
    }
    const socketPrefix = `http://${ip}:${port}`;
    saveSocketHistory(socketPrefix);
    return `${socketPrefix}/md-view?path=${encodedPath}${hashStr}`;
}

/**
 * 实时同步桌面端顶部地址栏输入框内容
 */
function syncDesktopUrlBar(customUrl) {
    const input = document.getElementById('desktop-url-input');
    if (!input) return;
    const url = customUrl !== undefined ? customUrl : getFullDocumentUrl();
    const label = document.getElementById('desktop-url-label');
    if (label) label.textContent = currentFilePath || '打开链接或相对路径';
    input.title = url;
    if (document.activeElement === input) return; // 用户聚焦输入时不强制覆盖
    input.value = url;
    refreshSocketHistoryDatalist();
}

/**
 * 复制桌面端地址栏中的完整 URL
 */
async function copyDesktopUrl() {
    const input = document.getElementById('desktop-url-input');
    const url = input?.value || getFullDocumentUrl();
    if (!url) {
        pushRequestMessage('当前暂无打开的文档链接', 'warning');
        return;
    }
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(url);
        } else {
            const ta = document.createElement('textarea');
            ta.value = url;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
        }
        pushRequestMessage(`已复制文档链接: ${url}`, 'success');
        const btn = document.getElementById('desktop-url-copy-btn');
        if (btn) {
            const origHtml = btn.innerHTML;
            btn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#7ee787" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin-right:2px;"><polyline points="20 6 9 17 4 12"/></svg> 已复制`;
            btn.style.color = '#7ee787';
            setTimeout(() => {
                btn.innerHTML = origHtml;
                btn.style.color = '';
            }, 1500);
        }
    } catch (err) {
        pushRequestMessage(`复制链接失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
}

/**
 * 智能解析任意粘贴的 URL / 相对路径，自动提取 socket 并双向绑定 IP，解析真实路径和标题锚点
 */
function parseInputUrlToTarget(rawInput) {
    let trimmed = String(rawInput || '').trim();
    if (!trimmed) return null;

    // 1. 双向自动提取 socket 前缀 (http://<host>:<port>) 并同步至 IP/端口配置
    const socketMatch = /^(https?:\/\/[^\/\?#]+)/i.exec(trimmed);
    if (socketMatch) {
        const socketPrefix = socketMatch[1];
        try {
            const urlObj = new URL(socketPrefix);
            if (urlObj.hostname && !urlObj.username && !urlObj.password) {
                const port = Number(urlObj.port) || (urlObj.protocol === 'https:' ? 443 : 80);
                targetLanIp = urlObj.hostname === currentLanIp ? '' : urlObj.hostname;
                targetLanPort = port === currentLanPort ? '' : String(port);
                // 记录历史 socket 前缀
                saveSocketHistory(socketPrefix);
            }
        } catch (e) {}
    }

    let pathParam = '';
    let hashPart = '';

    // 2. 提取 Hash 锚点
    const hashIndex = trimmed.indexOf('#');
    let mainPart = trimmed;
    if (hashIndex !== -1) {
        hashPart = trimmed.slice(hashIndex + 1).trim();
        mainPart = trimmed.slice(0, hashIndex).trim();
    }

    // 3. 识别 ?path= 参数
    const queryIndex = mainPart.indexOf('?');
    if (queryIndex !== -1) {
        const queryString = mainPart.slice(queryIndex + 1);
        const searchParams = new URLSearchParams(queryString);
        if (searchParams.has('path')) {
            pathParam = searchParams.get('path') || '';
        }
    } else if (mainPart.includes('path=')) {
        const match = /path=([^&#\s]+)/.exec(mainPart);
        if (match) {
            pathParam = match[1];
        }
    }

    // 4. 若没有提取到 path 参数，尝试作为完整 URL 路径或纯文件相对路径
    if (!pathParam) {
        let cleaned = mainPart.replace(/^https?:\/\/[^\/]+/i, '').replace(/^\/?md-view\/?/i, '');
        if (cleaned.startsWith('/')) cleaned = cleaned.slice(1);
        pathParam = cleaned;
    }

    if (pathParam) {
        try {
            pathParam = decodeURIComponent(pathParam);
        } catch (e) {}
    }

    if (!pathParam) return null;
    return { path: pathParam, hash: hashPart };
}

/**
 * 执行桌面端 URL / 路径跳转
 */
async function handleDesktopUrlGo() {
    const input = document.getElementById('desktop-url-input');
    if (!input) return;
    const target = parseInputUrlToTarget(input.value);
    if (!target || !target.path) {
        pushRequestMessage('请输入或粘贴有效的文档路径或完整 URL', 'warning');
        return;
    }
    try {
        await openFile(target.path);
        if (currentFilePath !== target.path) return;
        if (!currentDocument) throw new Error('文档不可用');
        const hash = target.hash ? '#' + target.hash : '';
        history.replaceState({ path: target.path }, '', window.location.pathname + window.location.search + hash);
        if (target.hash) applyHeadingLocationFromUrl();
        syncDesktopUrlBar();
        pushRequestMessage(`已打开: ${target.path}${target.hash ? ' (#' + target.hash + ')' : ''}`, 'success');
    } catch (err) {
        pushRequestMessage('打开文档失败: ' + (err instanceof Error ? err.message : String(err)), 'error');
    }
}

/**
 * 刷新当前文档
 */
async function refreshCurrentDocument() {
    if (currentFilePath) {
        await loadDocumentData(currentFilePath, { skipHeadingLocation: false });
        pushRequestMessage('当前文档已刷新', 'info');
    } else {
        await loadShellData({ forceSidebarRefresh: true });
    }
}

function initDesktopNavbarControls() {
    const isElectron = typeof window.electronAPI !== 'undefined';
    if (isElectron) {
        document.body.classList.add('is-electron');
    }

    const input = document.getElementById('desktop-url-input');
    if (input && input.dataset.bound !== 'true') {
        input.dataset.bound = 'true';
        input.addEventListener('keydown', async (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                await handleDesktopUrlGo();
                input.blur();
            }
        });
        input.addEventListener('change', () => {
            parseInputUrlToTarget(input.value);
        });
        input.addEventListener('paste', () => {
            setTimeout(() => {
                parseInputUrlToTarget(input.value);
            }, 50);
        });
    }

    refreshSocketHistoryDatalist();
    syncDesktopUrlBar();
}

async function handleWindowMinimize(event) {
    event?.stopPropagation();
    event?.preventDefault();
    try {
        await window.electronAPI?.minimizeWindow();
    } catch (error) {
        pushRequestMessage(error.message || '无法最小化窗口', 'error');
    }
}

async function handleWindowMaximize(event) {
    event?.stopPropagation();
    event?.preventDefault();
    try {
        await window.electronAPI?.maximizeWindow();
    } catch (error) {
        pushRequestMessage(error.message || '无法更改窗口大小', 'error');
    }
}

async function handleWindowClose(event) {
    if (event) {
        event.stopPropagation();
        event.preventDefault();
    }
    if (!window.electronAPI?.closeWindow) return;
    try {
        await window.electronAPI.closeWindow();
    } catch (error) {
        pushRequestMessage(error.message || '无法关闭窗口', 'error');
    }
}

function updateAllMaxButtons(isMax) {
    const maxButtons = document.querySelectorAll('.action-btn-max, .win-max, #win-nav-btn-max, #win-btn-max');
    maxButtons.forEach(btn => {
        btn.title = isMax ? '还原' : '最大化';
        btn.setAttribute('aria-label', isMax ? '还原' : '最大化');
        const iconMax = btn.querySelector('.icon-max');
        const iconRestore = btn.querySelector('.icon-restore');
        if (iconMax && iconRestore) {
            iconMax.style.display = isMax ? 'none' : 'block';
            iconRestore.style.display = isMax ? 'block' : 'none';
        }
    });
}

function initElectronWindowControls() {
    initDesktopNavbarControls();

    if (!window.electronAPI) return;
    window.electronAPI.isMaximized().then(updateAllMaxButtons).catch(() => {});
    window.electronAPI.onMaximizeChange?.(updateAllMaxButtons);

    window.electronAPI?.onConfirmClose?.(() => {
        showCloseModal();
    });

    // 顶部拖拽空白区域双击最大化/还原
    const dragRegions = document.querySelectorAll('.desktop-navbar, .tabs-drag-spacer, .toc-header');
    dragRegions.forEach(el => {
        el.ondblclick = async (e) => {
            if (e.target !== el) return;
            await handleWindowMaximize(e);
        };
    });
}

// ---------------- App Menubar & Settings Functions ----------------
function toggleMenuDropdown(menuItemId, event) {
    if (event) {
        event.stopPropagation();
    }
    const targetItem = document.getElementById(menuItemId);
    const isActive = targetItem?.classList.contains('active');
    closeAllMenuDropdowns();
    if (!isActive && targetItem) {
        targetItem.classList.add('active');
    }
}

function closeAllMenuDropdowns() {
    document.querySelectorAll('.menubar-item.active').forEach(el => el.classList.remove('active'));
}

document.addEventListener('click', (e) => {
    if (!e.target.closest('.menubar-item')) {
        closeAllMenuDropdowns();
    }
});

async function handleNewWindow(pathParam = currentFilePath) {
    closeAllMenuDropdowns();
    if (!window.electronAPI) return;
    try {
        await window.electronAPI.newWindow(pathParam || undefined);
    } catch (error) {
        pushRequestMessage(error.message || '无法打开新窗口', 'error');
    }
}

async function handleRestartApp() {
    closeAllMenuDropdowns();
    if (!window.electronAPI) return;
    try {
        await window.electronAPI.restartApp();
    } catch (error) {
        pushRequestMessage(error.message || '无法重启应用', 'error');
    }
}

function toggleSidebarView({ silent = false } = {}) {
    closeAllMenuDropdowns();
    const sidebar = document.getElementById('sidebar-container');
    if (!sidebar) return;
    if (sidebar.style.display === 'none') {
        sidebar.style.display = 'flex';
        if (!silent) pushRequestMessage('已显示工作区文件', 'info');
    } else {
        sidebar.style.display = 'none';
        if (!silent) pushRequestMessage('已隐藏工作区文件', 'info');
    }
}

function toggleTocView({ silent = false } = {}) {
    closeAllMenuDropdowns();
    const toc = document.getElementById('toc-container');
    if (!toc) return;
    if (toc.style.display === 'none') {
        toc.style.display = 'flex';
        if (!silent) pushRequestMessage('已显示文档大纲', 'info');
    } else {
        toc.style.display = 'none';
        if (!silent) pushRequestMessage('已隐藏文档大纲', 'info');
    }
}

function handleZoomIn() {
    closeAllMenuDropdowns();
    if (window.electronAPI?.zoomIn) {
        window.electronAPI.zoomIn();
    } else {
        const body = document.getElementById('markdown-body');
        if (body) {
            const cur = parseFloat(body.style.zoom || '1');
            body.style.zoom = String(Math.min(cur + 0.1, 2.0));
        }
    }
}

function handleZoomOut() {
    closeAllMenuDropdowns();
    if (window.electronAPI?.zoomOut) {
        window.electronAPI.zoomOut();
    } else {
        const body = document.getElementById('markdown-body');
        if (body) {
            const cur = parseFloat(body.style.zoom || '1');
            body.style.zoom = String(Math.max(cur - 0.1, 0.6));
        }
    }
}

function handleZoomReset() {
    closeAllMenuDropdowns();
    if (window.electronAPI?.zoomReset) {
        window.electronAPI.zoomReset();
    } else {
        const body = document.getElementById('markdown-body');
        if (body) body.style.zoom = '1';
    }
}


async function openWorkspaceDirPicker() {
    closeAllMenuDropdowns();
    if (!window.electronAPI) return;
    try {
        await pickWorkspacePath();
    } catch (error) {
        pushRequestMessage(error.message || '无法切换工作区', 'error');
    }
}

const FONT_FAMILY_MAP = {
    'system': '-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif',
    'yahei': '"Microsoft YaHei", "微软雅黑", -apple-system, sans-serif',
    'pingfang': '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
    'lxgw': '"LXGW WenKai", "霞鹜文楷", "Microsoft YaHei", sans-serif',
    'segoe': '"Segoe UI", Tahoma, Geneva, Verdana, sans-serif',
    'inter': 'Inter, -apple-system, BlinkMacSystemFont, sans-serif'
};

const CODE_FONT_MAP = {
    'Consolas': 'Consolas, "Courier New", monospace',
    'JetBrains Mono': '"JetBrains Mono", Consolas, monospace',
    'Fira Code': '"Fira Code", Consolas, monospace',
    'Monaco': 'Monaco, Consolas, monospace',
    'Courier New': '"Courier New", Courier, monospace'
};


document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        closeAllMenuDropdowns();
        window.hideCloseModal?.();
    }
});

fetchWorkspaceConfig()
    .catch(() => null)
    .finally(async () => {
        try {
            window.loadAppSettings?.();
            initElectronWindowControls();
            await initLanInfo();
            await loadShellData({ preserveSidebar: false, forceSidebarRefresh: true });
            if (!currentDocument && currentFilePath) {
                await loadDocumentData(currentFilePath, { skipHeadingLocation: false });
            }
            initBackToTop();
        } catch (error) {
            document.getElementById('markdown-body').textContent = '错误: ' + (error instanceof Error ? error.message : String(error));
        }
    });
