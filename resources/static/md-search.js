// ========== Ctrl+F 本地搜索 ==========
let searchResults = [];
let currentSearchIndex = -1;
let searchHighlightElements = [];
let localSearchInitialized = false;

function initLocalSearch() {
    if (!localSearchInitialized) {
        createLocalSearchUi();
        bindLocalSearchEvents();
        localSearchInitialized = true;
    }

    updateLocalSearchPosition();
    refreshLocalSearchAfterContentChange();
}

function createLocalSearchUi() {
    if (document.querySelector('.local-search-wrapper')) return;

    const searchBoxWrapper = document.createElement('div');
    searchBoxWrapper.className = 'local-search-wrapper';
    searchBoxWrapper.style.display = 'none';

    const searchBox = document.createElement('div');
    searchBox.className = 'local-search-box';
    searchBox.innerHTML = `
        <div class="local-search-row">
            <input type="text" id="localSearchInput" placeholder="在当前预览中搜索..." autocomplete="off" />
            <span class="search-count" id="searchCount">0/0</span>
            <button type="button" class="search-nav-btn" id="prevMatch" title="上一个匹配 (Shift+Enter)">▲</button>
            <button type="button" class="search-nav-btn" id="nextMatch" title="下一个匹配 (Enter)">▼</button>
            <button type="button" class="search-close-btn" id="closeSearch" title="关闭 (Esc)">×</button>
        </div>
        <div class="local-search-options">
            <label class="search-option">
                <input type="checkbox" id="localSearchCaseSensitive" />
                <span>区分大小写</span>
            </label>
            <label class="search-option">
                <input type="checkbox" id="localSearchWholeWord" />
                <span>全字匹配</span>
            </label>
        </div>
    `;
    searchBoxWrapper.appendChild(searchBox);
    document.body.appendChild(searchBoxWrapper);
}

function bindLocalSearchEvents() {
    const input = document.getElementById('localSearchInput');
    const caseSensitive = document.getElementById('localSearchCaseSensitive');
    const wholeWord = document.getElementById('localSearchWholeWord');

    input.addEventListener('input', performLocalSearch);
    caseSensitive.addEventListener('change', performLocalSearch);
    wholeWord.addEventListener('change', performLocalSearch);
    document.getElementById('prevMatch').addEventListener('click', prevSearchResult);
    document.getElementById('nextMatch').addEventListener('click', nextSearchResult);
    document.getElementById('closeSearch').addEventListener('click', closeLocalSearch);

    input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            if (e.shiftKey) prevSearchResult();
            else nextSearchResult();
        } else if (e.key === 'Escape') {
            e.preventDefault();
            closeLocalSearch();
        }
    });

    window.addEventListener('resize', updateLocalSearchPosition);

    document.addEventListener('keydown', function(e) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
            e.preventDefault();
            openLocalSearch();
            return;
        }

        if (e.key === 'Escape' && isLocalSearchOpen()) {
            e.preventDefault();
            closeLocalSearch();
            return;
        }

        if (e.key === 'Enter' && isLocalSearchOpen() && document.activeElement !== input) {
            e.preventDefault();
            if (e.shiftKey) prevSearchResult();
            else nextSearchResult();
        }
    });
}

function openLocalSearch({ query, caseSensitive, wholeWord, focus = true } = {}) {
    const wrapper = document.querySelector('.local-search-wrapper');
    if (!wrapper) return;

    wrapper.style.display = 'block';
    updateLocalSearchPosition();

    const input = document.getElementById('localSearchInput');
    if (query !== undefined) input.value = query;
    if (caseSensitive !== undefined) document.getElementById('localSearchCaseSensitive').checked = caseSensitive;
    if (wholeWord !== undefined) document.getElementById('localSearchWholeWord').checked = wholeWord;
    if (focus) {
        input.focus();
        input.select();
    }

    if (input.value.trim()) {
        performLocalSearch();
    } else {
        clearSearchHighlights();
        updateSearchCount();
    }
}

function isLocalSearchOpen() {
    const wrapper = document.querySelector('.local-search-wrapper');
    return !!wrapper && wrapper.style.display !== 'none';
}

function updateLocalSearchPosition() {
    const wrapper = document.querySelector('.local-search-wrapper');
    if (!wrapper) return;

    const toolbar = document.querySelector('.toolbar');
    const tabsBar = document.querySelector('.tabs-bar');
    const top = toolbar
        ? Math.round(toolbar.getBoundingClientRect().bottom + 12)
        : ((tabsBar ? tabsBar.getBoundingClientRect().bottom : 0) + 12);

    wrapper.style.top = `${Math.max(top, 16)}px`;
}

function refreshLocalSearchAfterContentChange() {
    clearSearchHighlights();
    if (isLocalSearchOpen() && document.getElementById('localSearchInput').value.trim()) {
        performLocalSearch();
    } else {
        updateSearchCount();
    }
}

function performLocalSearch() {
    clearSearchHighlights();

    const searchText = document.getElementById('localSearchInput').value.trim();
    if (!searchText) {
        updateSearchCount();
        return;
    }

    const contentArea = getLocalSearchContentArea();
    if (!contentArea) {
        updateSearchCount();
        return;
    }

    const matcher = buildLocalSearchMatcher(searchText);
    const matchGroups = collectSearchMatches(contentArea, matcher);
    searchResults = matchGroups;

    if (!matchGroups.length) {
        updateSearchCount();
        return;
    }

    searchHighlightElements = wrapSearchMatches(matchGroups);
    currentSearchIndex = searchHighlightElements.length > 0 ? 0 : -1;
    updateSearchCount();

    if (currentSearchIndex >= 0) {
        scrollToSearchResult(currentSearchIndex);
    }
}

function getLocalSearchContentArea() {
    const previewArea = document.getElementById('markdown-body');
    if (!previewArea || previewArea.style.display === 'none') return null;
    return previewArea;
}

function buildLocalSearchMatcher(searchText) {
    const caseSensitive = document.getElementById('localSearchCaseSensitive').checked;
    const wholeWord = document.getElementById('localSearchWholeWord').checked;
    const normalizedSearchText = caseSensitive ? searchText : searchText.toLocaleLowerCase();

    return function matcher(text) {
        const sourceText = caseSensitive ? text : text.toLocaleLowerCase();
        const matches = [];
        let startIndex = 0;

        while (startIndex <= sourceText.length) {
            const foundIndex = sourceText.indexOf(normalizedSearchText, startIndex);
            if (foundIndex === -1) break;

            const endIndex = foundIndex + searchText.length;
            if (!wholeWord || isWholeWordBoundary(text, foundIndex, endIndex)) {
                matches.push({ index: foundIndex, length: searchText.length });
            }

            startIndex = foundIndex + Math.max(searchText.length, 1);
        }

        return matches;
    };
}

function collectSearchMatches(contentArea, matcher) {
    const walker = document.createTreeWalker(contentArea, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            if (!node.textContent || !node.textContent.trim()) {
                return NodeFilter.FILTER_REJECT;
            }

            const parent = node.parentElement;
            if (!parent) return NodeFilter.FILTER_REJECT;
            if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA'].includes(parent.tagName)) {
                return NodeFilter.FILTER_REJECT;
            }
            if (parent.closest('.search-highlight')) {
                return NodeFilter.FILTER_REJECT;
            }

            return NodeFilter.FILTER_ACCEPT;
        }
    });

    const groups = [];
    while (walker.nextNode()) {
        const node = walker.currentNode;
        const matches = matcher(node.textContent);
        if (matches.length) {
            groups.push({ node, matches });
        }
    }

    return groups;
}

function wrapSearchMatches(matchGroups) {
    const highlights = [];

    matchGroups.forEach(({ node, matches }) => {
        const fragment = document.createDocumentFragment();
        const text = node.textContent;
        let cursor = 0;

        matches.forEach(match => {
            if (match.index > cursor) {
                fragment.appendChild(document.createTextNode(text.slice(cursor, match.index)));
            }

            const highlight = document.createElement('mark');
            highlight.className = 'search-highlight';
            highlight.textContent = text.slice(match.index, match.index + match.length);
            fragment.appendChild(highlight);
            highlights.push(highlight);
            cursor = match.index + match.length;
        });

        if (cursor < text.length) {
            fragment.appendChild(document.createTextNode(text.slice(cursor)));
        }

        node.parentNode.replaceChild(fragment, node);
    });

    return highlights;
}

function clearSearchHighlights() {
    const highlights = document.querySelectorAll('.search-highlight');
    highlights.forEach(el => {
        const parent = el.parentNode;
        if (!parent) return;

        parent.replaceChild(document.createTextNode(el.textContent), el);
        parent.normalize();
    });

    searchHighlightElements = [];
    searchResults = [];
    currentSearchIndex = -1;
}

function updateSearchCount() {
    const countEl = document.getElementById('searchCount');
    if (!countEl) return;

    const total = searchHighlightElements.length;
    countEl.textContent = total > 0 ? `${currentSearchIndex + 1}/${total}` : '0/0';
}

function scrollToSearchResult(index) {
    if (index < 0 || index >= searchHighlightElements.length) return;

    searchHighlightElements.forEach(el => el.classList.remove('current'));

    const currentEl = searchHighlightElements[index];
    currentEl.classList.add('current');
    currentEl.scrollIntoView({
        block: 'center',
        inline: 'nearest',
        behavior: 'smooth'
    });
}

function nextSearchResult() {
    if (searchHighlightElements.length === 0) return;
    currentSearchIndex = (currentSearchIndex + 1) % searchHighlightElements.length;
    updateSearchCount();
    scrollToSearchResult(currentSearchIndex);
}

function prevSearchResult() {
    if (searchHighlightElements.length === 0) return;
    currentSearchIndex = (currentSearchIndex - 1 + searchHighlightElements.length) % searchHighlightElements.length;
    updateSearchCount();
    scrollToSearchResult(currentSearchIndex);
}

function closeLocalSearch() {
    clearSearchHighlights();

    const input = document.getElementById('localSearchInput');
    const count = document.getElementById('searchCount');
    const wrapper = document.querySelector('.local-search-wrapper');

    if (input) input.value = '';
    if (count) count.textContent = '0/0';
    if (wrapper) wrapper.style.display = 'none';
}

function isWholeWordBoundary(text, start, end) {
    const previousChar = start > 0 ? text[start - 1] : '';
    const nextChar = end < text.length ? text[end] : '';
    return !isWordCharacter(previousChar) && !isWordCharacter(nextChar);
}

function isWordCharacter(char) {
    return !!char && /[\p{L}\p{N}_]/u.test(char);
}

function escapeRegExp(string) {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ========== 双击 Shift 全局搜索 ==========
let shiftPressCount = 0;
let shiftPressTimer = null;
let globalSearchResults = [];
let globalSearchController = null;
let globalSearchTimer = null;
let globalSearchInitialized = false;

function initGlobalSearch() {
    if (globalSearchInitialized) return;

    const searchModal = document.createElement('div');
    searchModal.id = 'globalSearchModal';
    searchModal.className = 'global-search-modal';
    searchModal.innerHTML = `
        <div class="global-search-container">
            <div class="global-search-header">
                <input type="text" id="globalSearchInput" placeholder="全局搜索..." />
                <button class="global-search-close" id="globalSearchClose">×</button>
            </div>
            <div class="global-search-count" id="globalSearchCount"></div>
            <div class="global-search-results" id="globalSearchResults"></div>
        </div>
    `;
    document.body.appendChild(searchModal);

    document.getElementById('globalSearchClose').addEventListener('click', closeGlobalSearch);
    searchModal.addEventListener('click', function(e) {
        if (e.target === searchModal) closeGlobalSearch();
    });

    document.addEventListener('keydown', function(e) {
        if (e.key !== 'Shift') return;

        shiftPressCount += 1;
        if (shiftPressCount === 1) {
            shiftPressTimer = setTimeout(() => {
                shiftPressCount = 0;
            }, 500);
        } else if (shiftPressCount === 2) {
            clearTimeout(shiftPressTimer);
            shiftPressCount = 0;
            openGlobalSearch();
        }
    });

    document.getElementById('globalSearchInput').addEventListener('input', () => {
        cancelGlobalSearch();
        globalSearchTimer = setTimeout(() => performGlobalSearch().catch(showSearchFailure), 120);
    });
    searchModal.addEventListener('keydown', event => {
        if (event.key === 'Escape') closeGlobalSearch();
    });
    globalSearchInitialized = true;
}

function openGlobalSearch({ query, focus = true } = {}) {
    initGlobalSearch();
    document.getElementById('globalSearchModal').style.display = 'flex';
    const input = document.getElementById('globalSearchInput');
    if (query !== undefined) input.value = query;
    if (focus) input.focus();
    const search = performGlobalSearch();
    // Keyboard launches have no caller waiting to receive the error.
    if (focus) search.catch(showSearchFailure);
    return search;
}

function cancelGlobalSearch() {
    clearTimeout(globalSearchTimer);
    globalSearchController?.abort();
    globalSearchController = null;
}

function closeGlobalSearch() {
    cancelGlobalSearch();
    globalSearchResults = [];
    const modal = document.getElementById('globalSearchModal');
    if (!modal) return;
    modal.style.display = 'none';
    document.getElementById('globalSearchInput').value = '';
    document.getElementById('globalSearchCount').textContent = '';
    document.getElementById('globalSearchResults').replaceChildren();
}

function showSearchFailure(error) {
    if (error.name === 'AbortError') return;
    document.getElementById('globalSearchCount').textContent = '未能完成搜索，请刷新后重试';
}

// Only retain the matching lines. Avoid the previous all-project Promise.all,
// which kept the full contents of every matching document in memory.
async function searchDesktop(query, limit, signal) {
    const { id } = await window.nativeCall('task.search', { query, limit });
    let resolve;
    const done = new Promise(wake => { resolve = wake; });
    const observe = e => {
        if (e.detail.type === 'task.finished' && e.detail.data.id === id) resolve();
    };
    const cancel = () => {
        window.nativeCall('task.cancel', { id }).catch(() => {});
        resolve();
    };
    window.addEventListener('native-event', observe);
    signal.addEventListener('abort', cancel, { once: true });
    try {
        if (signal.aborted) cancel();
        signal.throwIfAborted();
        let job = await window.nativeCall('task.status', { id });
        if (job.status === 'running') {
            await done;
            signal.throwIfAborted();
            job = await window.nativeCall('task.status', { id });
        }
        if (job.status !== 'completed') throw new Error(job.error?.message || '搜索已结束');
        return job.result;
    } finally {
        window.removeEventListener('native-event', observe);
        signal.removeEventListener('abort', cancel);
    }
}

async function performGlobalSearch() {
    cancelGlobalSearch();
    const query = document.getElementById('globalSearchInput').value.trim();
    const results = document.getElementById('globalSearchResults');
    const count = document.getElementById('globalSearchCount');
    results.replaceChildren();
    globalSearchResults = [];
    count.textContent = query ? '正在搜索…' : '';
    if (!query) return { files: [], total: 0, truncated: false, skipped: 0 };

    const controller = new AbortController();
    globalSearchController = controller;
    const signal = controller.signal;
    const needle = query.toLocaleLowerCase();
    const base = currentWorkspaceConfig?.effectivePath;
    const maxMatches = 500;
    const rows = [];
    let cursor = 0;
    let total = 0;
    let skipped = 0;
    let truncated = false;

    function checkActive() {
        if (base !== currentWorkspaceConfig?.effectivePath || signal.aborted) {
            controller.abort();
            throw new DOMException('搜索已取消', 'AbortError');
        }
    }
    try {
        function snippet(line, lineNumber) {
            const offset = line.toLowerCase().indexOf(needle);
            if (offset < 0) return null;
            const start = Math.max(offset - 90, 0);
            const end = offset + query.length + 90;
            return {
                lineNumber,
                before: (start ? '…' : '') + line.slice(start, offset),
                match: line.slice(offset, offset + query.length),
                after: line.slice(offset + query.length, end) + (line.length > end ? '…' : '')
            };
        }
        if (window.nativeCall) {
            const result = await searchDesktop(query, maxMatches, signal);
            checkActive();
            const groups = new Map();
            for (const hit of result.matches) {
                const part = snippet(hit.text, hit.line);
                if (!part) continue;
                if (!groups.has(hit.path)) groups.set(hit.path, { file: hit.path, matches: [] });
                groups.get(hit.path).matches.push(part);
                total++;
            }
            truncated = result.truncated;
            rows.push(...groups.values());
        } else {
            const index = await fetch('/md-list', { signal });
            if (!index.ok) throw new Error('目录读取失败');
            const files = await index.json();
            checkActive();
            async function worker() {
                while (cursor < files.length && !truncated) {
                    checkActive();
                    const i = cursor++;
                    const file = files[i];
                    const response = await fetch('/md-content?path=' + encodeURIComponent(file), { signal });
                    if (!response.ok) { skipped++; continue; }
                    const text = await response.text();
                    checkActive();
                    const matches = [];
                    let number = 0;
                    for (const line of text.split('\n')) {
                        const part = snippet(line, ++number);
                        if (!part) continue;
                        if (total >= maxMatches) { truncated = true; break; }
                        matches.push(part);
                        total++;
                    }
                    if (matches.length) rows[i] = { file, matches };
                }
            }
            await Promise.all(Array.from({ length: Math.min(files.length, 4) }, worker));
        }
        checkActive();
        globalSearchResults = rows.filter(Boolean);
        count.textContent = (truncated ? '仅显示前 ' : '') + total + ' 个匹配'
            + (skipped ? ' · ' + skipped + ' 个文件不可用' : '');
        const fragment = document.createDocumentFragment();
        for (const result of globalSearchResults) {
            const item = document.createElement('div');
            item.className = 'global-result-item';
            item.innerHTML = '<div class="global-result-header" tabindex="0" role="button" aria-expanded="false">'
                + '<span class="global-result-name">' + escapeHtml(result.file) + '</span>'
                + '<span class="global-result-count">' + result.matches.length + ' 个匹配</span></div>'
                + '<div class="global-result-content" style="display:none;">'
                + result.matches.map(m => '<div class="global-match-line"><div class="line-number">' + m.lineNumber
                    + '</div><div class="line-content"><pre>' + escapeHtml(m.before)
                    + '<span class="global-highlight">' + escapeHtml(m.match) + '</span>'
                    + escapeHtml(m.after) + '</pre></div></div>').join('') + '</div>';
            const header = item.firstElementChild;
            header.addEventListener('click', () => toggleGlobalResult(header));
            header.addEventListener('keydown', event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    toggleGlobalResult(header);
                }
            });
            result.header = header;
            fragment.appendChild(item);
        }
        results.appendChild(fragment);
        return {
            files: globalSearchResults.map(({ file, matches }) => ({ path: file, lines: matches.map(m => m.lineNumber) })),
            total, truncated, skipped
        };
    } finally {
        controller.abort();
        if (globalSearchController === controller) globalSearchController = null;
    }
}

function escapeHtml(text) {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function toggleGlobalResult(header, expanded = header.nextElementSibling.style.display === 'none') {
    const content = header.nextElementSibling;
    content.style.display = expanded ? 'block' : 'none';
    header.setAttribute('aria-expanded', String(expanded));
}

// 标题跳转对话框
function showGotoDialog() {
    let dialog = document.getElementById('gotoDialog');
    if (dialog) {
        dialog.style.display = 'flex';
        return;
    }

    dialog = document.createElement('div');
    dialog.id = 'gotoDialog';
    dialog.className = 'global-search-modal';

    const tocItems = document.querySelectorAll('.toc-item');
    let optionsHtml = '';
    tocItems.forEach(item => {
        const level = item.getAttribute('data-level') || '1';
        const text = item.textContent;
        const id = item.getAttribute('data-id');
        const paddingLeft = (level - 1) * 16;
        optionsHtml += `<div class="goto-option" style="padding-left:${paddingLeft}px" data-id="${escapeHtml(id)}">${escapeHtml(text)}</div>`;
    });

    dialog.innerHTML = `
        <div class="global-search-container" style="max-height:400px;">
            <div class="global-search-header">
                <input type="text" id="gotoSearchInput" placeholder="搜索标题..." />
                <button class="global-search-close" id="gotoDialogClose">×</button>
            </div>
            <div class="global-search-results" id="gotoResults" style="max-height:300px;">
                ${optionsHtml}
            </div>
        </div>
    `;
    document.body.appendChild(dialog);

    document.getElementById('gotoDialogClose').addEventListener('click', function() {
        dialog.style.display = 'none';
    });

    dialog.addEventListener('click', function(e) {
        if (e.target === dialog) dialog.style.display = 'none';
    });

    document.getElementById('gotoSearchInput').addEventListener('input', function(e) {
        const term = e.target.value.toLowerCase();
        const options = document.querySelectorAll('.goto-option');
        options.forEach(opt => {
            opt.style.display = opt.textContent.toLowerCase().includes(term) ? '' : 'none';
        });
    });

    document.querySelectorAll('.goto-option').forEach(opt => {
        opt.addEventListener('click', function() {
            const id = this.getAttribute('data-id');
            if (typeof window.scrollToHeading === 'function') {
                window.scrollToHeading(id);
            } else {
                const targetElement = document.getElementById(id);
                const contentArea = document.querySelector('.markdown-body');
                if (targetElement && contentArea) {
                    targetElement.scrollIntoView({ block: 'center', behavior: 'smooth' });
                    targetElement.classList.add('flash');
                    setTimeout(() => targetElement.classList.remove('flash'), 600);
                }
            }
            dialog.style.display = 'none';
        });
    });
}
