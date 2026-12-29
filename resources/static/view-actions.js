// Structured renderer operations for a single authorized window. Only named
// application commands cross the bridge. No caller can supply code or selectors.
(() => {
    'use strict';

    function fail(code, message, details) {
        throw Object.assign(new Error(message), { code, details });
    }

    function requireDocument() {
        if (!currentFilePath || currentDocument?.path !== currentFilePath) {
            fail('NOT_FOUND', '请先打开工作区中的文档');
        }
    }

    function conflict(message) {
        fail('CONFLICT', message, { path: currentFilePath, navigation: previewLoadSeq });
    }

    function documentPath(value) {
        const path = String(value || '').trim().replaceAll('\\', '/');
        if (!path || path.startsWith('/') || path.includes(':') || path.includes('\0')
            || path.split('/').some(part => !part || part === '..' || part === '.')) {
            fail('INVALID_INPUT', '请使用项目内的相对路径');
        }
        if (!visibleFiles.includes(path)) fail('NOT_FOUND', '当前工作区中没有此文档');
        return path;
    }

    function resolveTarget(value, headingId) {
        const input = value.trim();
        if (!/^(?:https?:\/\/|\/?md-view\?|[?]path=)/i.test(input)) {
            if (visibleFiles.includes(input) || !input.includes('#')) {
                return { path: documentPath(input), headingId };
            }
            const sep = input.indexOf('#');
            return resolveTarget('/md-view?path=' + encodeURIComponent(input.slice(0, sep)) + input.slice(sep), headingId);
        }
        let url;
        try { url = new URL(input, location.origin + '/md-view'); }
        catch { fail('INVALID_INPUT', '文档链接格式无效'); }
        if (url.username || url.password || url.pathname !== '/md-view') {
            fail('INVALID_INPUT', '只接受工作台文档链接');
        }
        // A pasted LAN link identifies a document, never a navigation destination.
        const hash = url.hash.slice(1);
        const levels = new URLSearchParams(hash);
        let id = headingId || levels.get('h');
        if (!id && hash && !hash.includes('=')) {
            try { id = decodeURIComponent(hash); }
            catch { fail('INVALID_INPUT', '无效的标题锚点'); }
        }
        return {
            path: documentPath(url.searchParams.get('path')),
            headingId: id,
            levels: { 1: levels.get('l1'), 2: levels.get('l2'), 3: levels.get('l3') }
        };
    }

    let changingPage = false;
    async function navigate(change, expectedDocument) {
        if (changingPage || previewFetchAbortController || rawFetchAbortController) {
            fail('BUSY', '窗口正在切换文档，请重新读取状态');
        }
        changingPage = true;
        const workspace = viewStorage.scope();
        try {
            const pending = change();
            const expectedNavigation = previewLoadSeq;
            await pending;
            if (workspace !== viewStorage.scope() || expectedNavigation !== previewLoadSeq
                || (expectedDocument && currentFilePath !== expectedDocument)) {
                conflict('当前文档已由其他操作切换');
            }
            if (currentFilePath) requireDocument();
            return readViewState();
        } finally {
            changingPage = false;
        }
    }

    async function openDocument(args) {
        const target = resolveTarget(args.path, args.headingId);
        const state = await navigate(() => openFile(target.path, {
            forceReload: Boolean(args.force) || !currentDocument
        }), target.path);
        const id = target.headingId || (target.levels && findHeadingByChain({ levels: target.levels }));
        if (id) return navigateToHeading(id);
        return state;
    }

    async function navigateToHeading(id) {
        requireDocument();
        const path = currentFilePath;
        const heading = getDocumentHeading(id);
        if (!heading) fail('NOT_FOUND', '找不到指定标题');
        if (readPresentation().mode === 'raw') {
            await navigate(() => toggleView('preview'), path);
        }
        if (currentFilePath !== path) conflict('文档已切换');
        revealDocumentHeading(id);
        return { ...readViewState(), headingId: id };
    }

    function readViewState() {
        return {
            path: currentFilePath, tabs: getTabs(), navigation: previewLoadSeq,
            loading: Boolean(previewFetchAbortController || rawFetchAbortController),
            ...readPresentation()
        };
    }

    function foldHeading({ headingId, target, collapsed }) {
        requireDocument();
        const item = getDocumentHeading(headingId);
        if (!item) fail('NOT_FOUND', '找不到指定标题');
        if (target === 'document') {
            if (!item.canFold) fail('INVALID_INPUT', '该正文标题不支持折叠');
            setDocumentSectionCollapsed(item.heading, collapsed, true);
        } else {
            if (!item.hasChildren) fail('INVALID_INPUT', '该大纲条目没有子标题');
            setOutlineSectionCollapsed(item.outline, collapsed, true);
        }
        return { headingId, target, collapsed };
    }

    function setLayout({ sidebar, outline, api, immersive }) {
        if (immersive !== undefined) window.setImmersiveReading(immersive);
        const layout = readPresentation().layout;
        if (sidebar !== undefined && sidebar !== layout.sidebar) toggleSidebarView();
        if (outline !== undefined && outline !== layout.outline) toggleTocView();
        if (api !== undefined && api !== layout.api) toggleRequestPanel();
        return readPresentation().layout;
    }

    function closeTabs({ strategy, path }) {
        if (strategy === 'all') return navigate(closeAllTabs);
        if (!path) fail('INVALID_INPUT', '请指定文档标签 path');
        if (!getTabs().includes(path)) fail('NOT_FOUND', '文档标签不存在');
        return navigate(() => strategy === 'one' ? closeTab(path) : closeOtherTabs(path));
    }

    function findInDocument({ action, query, caseSensitive = false, wholeWord = false }) {
        if (action === 'close') closeLocalSearch();
        else {
            requireDocument();
            if (readPresentation().mode !== 'preview') fail('INVALID_STATE', '请切回预览后再搜索');
            if (action === 'search') {
                if (query === undefined) fail('INVALID_INPUT', '请提供要查找的文字');
                openLocalSearch({ query, caseSensitive, wholeWord, focus: false });
            } else if (action === 'next') nextSearchResult();
            else prevSearchResult();
        }
        return { open: isLocalSearchOpen(), count: searchHighlightElements.length, index: currentSearchIndex };
    }

    async function searchWorkspace({ action, path, query }) {
        if (action === 'close') {
            closeGlobalSearch();
            return { open: false };
        }
        if (action === 'search') {
            if (query === undefined) fail('INVALID_INPUT', '请提供要查找的文字');
            try { return await openGlobalSearch({ query, focus: false }); }
            catch (error) {
                if (error.name === 'AbortError') fail('CANCELLED', '搜索已取消或被后续搜索替代');
                showSearchFailure(error);
                fail('SEARCH_FAILED', '检索中断，请刷新后重试');
            }
        }
        const row = globalSearchResults.find(item => item.file === path);
        if (!row) fail('NOT_FOUND', '搜索结果中没有该文档');
        const expanded = action === 'expand';
        toggleGlobalResult(row.header, expanded);
        return { path, expanded };
    }

    async function copy({ kind, path, codeIndex }) {
        const file = path ? documentPath(path) : currentFilePath;
        if (!file && kind !== 'lan') fail('INVALID_INPUT', '请选择文件');
        let value;
        switch (kind) {
            case 'name': value = file.split(/[\\/]/).pop(); break;
            case 'localUrl': value = location.origin + '/md-view?path=' + encodeURIComponent(file); break;
            case 'documentUrl': value = getFullDocumentUrl(file, file === currentFilePath ? location.hash : ''); break;
            case 'lan':
                if (!isLanServerRunning) fail('INVALID_STATE', '局域网共享未开启');
                value = getLanDocumentLink(file);
                break;
            case 'code':
                requireDocument();
                if (path && path !== currentFilePath) conflict('请先打开指定文档');
                value = getCodeBlockText(codeIndex);
                if (value === undefined) fail('NOT_FOUND', '代码段不存在，索引从 0 开始');
                break;
            default: fail('INVALID_INPUT', '不支持的复制类型');
        }
        await copyTextToClipboard(value);
        return { copied: true, kind };
    }

    const actions = {
        'view.menu': ({ menu, path }) => {
            closeAllMenuDropdowns();
            document.getElementById('tab-context-menu').style.display = 'none';
            if (menu === 'tab') {
                const file = path || currentFilePath;
                const index = getTabs().indexOf(file);
                if (index < 0) fail('NOT_FOUND', '标签未打开');
                const anchor = document.querySelectorAll('.tab-title')[index]?.getBoundingClientRect();
                showTabMenu(file, anchor?.left, anchor?.bottom);
            } else if (menu !== 'close') {
                toggleMenuDropdown('menu-item-' + menu);
            }
            return { menu };
        },
        'view.state': readViewState,
        'view.open': openDocument,
        'view.refresh': () => navigate(refreshCurrentDocument),
        'view.mode': ({ mode }) => {
            requireDocument();
            return navigate(() => toggleView(mode), currentFilePath);
        },
        'view.position': ({ progress }) => {
            requireDocument();
            return { progress: setReadingPosition(progress) };
        },
        'view.outline': ({ query = '' }) => {
            requireDocument();
            return { path: currentFilePath, headings: listDocumentHeadings(query) };
        },
        'view.heading': ({ headingId }) => navigateToHeading(headingId),
        'view.fold': foldHeading,
        'view.layout': setLayout,
        'view.tabs.close': closeTabs,
        'view.tree.search': ({ query }) => ({ files: filterTree(query) }),
        'view.tree.folder': ({ path, expanded }) => {
            if (!setTreeFolderByPath(path, expanded)) fail('NOT_FOUND', '未找到指定目录');
            return { path, expanded };
        },
        'view.tree.reveal': () => {
            requireDocument();
            if (!revealCurrentDocument()) fail('NOT_FOUND', '目录中未找到当前文档');
            return { path: currentFilePath };
        },
        'view.find': findInDocument,
        'view.search': searchWorkspace,
        'view.copy': copy,
        'view.download': () => {
            requireDocument();
            downloadFile();
            return { started: true, path: currentFilePath };
        },
        'view.history.clear': async () => {
            if (!window.preferenceCenter?.clearHistory) fail('NOT_READY', '设置中心尚未就绪');
            await window.preferenceCenter.clearHistory();
            return { cleared: true };
        }
    };

    // Network requests are never replayed on cancellation or timeout. The
    // desktop bus supplies durable receipts; this map also guards the UI while
    // several approved requests are running in this renderer.
    const running = new Map();
    const receipts = new Map();
    const responses = new Map();

    function recordedResponse(tab) {
        const proof = responses.get(tab.id);
        if (proof && proof.scope === viewStorage.scope() && proof.path === currentFilePath
            && proof.snapshot === JSON.stringify(tab)) return proof;
    }

    function readRecordedResponse({ requestId }) {
        const tab = getActiveRequestTab();
        if (recordedResponse(tab)?.id !== requestId) conflict('请求或响应已变更，请核对当前标签与请求编号');
        const raw = tab.responseText || '';
        const redact = value => value
            .replace(/\b(Bearer|Basic)\s+[^\s,"']+/gi, '$1 [redacted]')
            .replace(/((?:token|password|secret|authorization|cookie|api[-_]?key)["']?\s*[:=]\s*)[^\r\n&]+/gi, '$1[redacted]');
        let body;
        let format = 'text';
        try {
            const parsed = JSON.parse(raw);
            body = JSON.stringify(parsed, (key, value) => {
                if (/password|passwd|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credential|密钥|密码/i.test(key)) return '[redacted]';
                return typeof value === 'string' ? redact(value) : value;
            });
            format = 'json';
        } catch {
            body = redact(raw);
        }
        const truncated = body.length > 65536;
        return {
            requestId, status: Number.parseInt(tab.responseStatus, 10) || null, format, truncated,
            body: format === 'json' && !truncated ? JSON.parse(body) : body.slice(0, 65536)
        };
    }

    function apiSnapshot() {
        const state = readRequestTabsState();
        const active = getActiveRequestTab(state);
        const { host, port } = readRequestApiConfig();
        let origin = null;
        try { origin = checkedServer(host, port).origin; }
        catch { /* Invalid saved targets can still be corrected via api.configure. */ }
        return {
            revision: getRequestRevision(),
            origin,
            method: active.method,
            route: (active.pathTemplate || '').split('?')[0],
            activeTabId: active.id,
            lastRequestId: recordedResponse(active)?.id || null,
            tabs: state.tabs.map(tab => ({
                id: tab.id, method: tab.method,
                pathParameterCount: tab.pathParams.length, queryParameterCount: tab.queryParams.length,
                hasBody: Boolean(tab.body), status: Number.parseInt(tab.responseStatus, 10) || null,
                responseIsError: tab.responseIsError
            })),
            pending: Array.from(running.values())
                .filter(job => job.scope === viewStorage.scope() && job.path === currentFilePath)
                .map(({ id, tabId }) => ({ requestId: id, tabId })),
            sections: readCollapseState(), responseView: getResponseViewMode()
        };
    }

    function checkRevision(revision) {
        if (hasPendingRequestDraft() || !revision || revision !== getRequestRevision()) {
            fail('CONFLICT', '请求已变化，请读取 view.api.state 并确认当前标签', {
                revision: getRequestRevision(), activeTabId: getActiveRequestTab().id
            });
        }
    }

    function checkedServer(host, port) {
        if (!/^(?:[a-z0-9.-]+|\[[0-9a-f:]+\])$/i.test(host) || !/^\d{1,5}$/.test(port)
            || Number(port) < 1 || Number(port) > 65535) {
            fail('INVALID_INPUT', '请指定有效的主机名或 IP 和端口');
        }
        try {
            return new URL('http://' + host + ':' + port);
        } catch { fail('INVALID_INPUT', '无效的调试地址'); }
    }

    function requestTab({ action, tabId }) {
        if (action === 'create') activateRequestTab();
        else {
            if (!readRequestTabsState().tabs.some(tab => tab.id === tabId)) fail('NOT_FOUND', '请求标签已关闭');
            if (action === 'close') closeRequestTab(tabId);
            else activateRequestTab(tabId);
        }
        return apiSnapshot();
    }

    function editRequest({ method, pathTemplate, pathParams, queryParams, body }) {
        const patch = {};
        if (method !== undefined) patch.method = method;
        if (pathTemplate !== undefined) {
            if (!pathTemplate.startsWith('/') || /^\/\/|[\\#\x00-\x1f]/.test(pathTemplate)) {
                fail('INVALID_INPUT', '请提供以 / 开头的接口相对路径');
            }
            const [route, query] = normalizeRequestPath(pathTemplate).split(/\?(.*)/s);
            patch.pathTemplate = route;
            if (query !== undefined) patch.queryParams = parseQueryString(query);
        }
        if (pathParams !== undefined) patch.pathParams = pathParams;
        if (queryParams !== undefined) patch.queryParams = queryParams;
        if (body !== undefined) patch.body = body;
        if (!Object.keys(patch).length) fail('INVALID_INPUT', '请指定要更新的请求字段');
        patchActiveRequestTab({
            ...patch, responseText: REQUEST_EMPTY_RESPONSE_TEXT, responseStatus: '', responseIsError: false
        });
        loadRequestFormState();
        return apiSnapshot();
    }

    function importRequest({ headingId }) {
        requireDocument();
        const entry = getDocumentHeading(headingId);
        if (!entry || !entry.api) fail('NOT_FOUND', '未找到可调用的接口章节');
        loadRequestFromHeading(entry.heading);
        return apiSnapshot();
    }

    function pendingJob(tabId = getActiveRequestTab().id) {
        for (const job of running.values()) {
            if (job.scope === viewStorage.scope() && job.path === currentFilePath && job.tabId === tabId) return job;
        }
    }

    function cancelRequest({ requestId }) {
        const job = running.get(requestId);
        if (!job || job.scope !== viewStorage.scope()) fail('NOT_FOUND', '没有对应的运行中请求');
        job.controller.abort();
        return { requestId, cancelled: true, outcome: 'UNKNOWN_OUTCOME' };
    }

    // A late response must never be written to a different document or a tab
    // edited in the meantime, even when its name is identical.
    function storeResponse(job, response) {
        if (job.scope !== viewStorage.scope() || job.path !== currentFilePath) return false;
        const state = readRequestTabsState();
        const tab = state.tabs.find(item => item.id === job.tabId);
        if (!tab || job.snapshot !== JSON.stringify(tab)) return false;
        patchRequestTabById(tab.id, response);
        const saved = readRequestTabsState().tabs.find(candidate => candidate.id === tab.id);
        if (saved && response.responseStatus !== 'Unknown') {
            responses.set(tab.id, { id: job.id, scope: job.scope, path: job.path, snapshot: JSON.stringify(saved) });
            if (responses.size > 24) responses.delete(responses.keys().next().value);
        } else responses.delete(tab.id);
        if (state.activeTabId === tab.id) {
            renderRequestResponse(response.responseText, response.responseStatus, response.responseIsError);
        }
        return true;
    }

    async function issueRequest(requestId, tab) {
        if (pendingJob(tab.id)) fail('BUSY', '此标签仍有运行中的请求');
        const { host, port } = readRequestApiConfig();
        const server = checkedServer(host, port);
        const url = new URL(tab.fullUrl);
        if (url.origin !== server.origin || url.username || url.password || url.hash
            || !(url.pathname === '/api' || url.pathname.startsWith('/api/'))) {
            fail('INVALID_INPUT', '调试请求必须保留指定的接口服务地址');
        }
        const controller = new AbortController();
        const job = {
            id: requestId, controller, path: currentFilePath, scope: viewStorage.scope(),
            tabId: tab.id, snapshot: JSON.stringify(tab)
        };
        running.set(requestId, job);
        const timeout = setTimeout(() => controller.abort(), 30000);
        showRequestProgress(true);
        const config = { method: tab.method, signal: controller.signal, credentials: 'omit', redirect: 'error' };
        if (tab.method === 'POST') {
            config.headers = { 'Content-Type': 'application/json' };
            config.body = tab.body || '{}';
        }
        try {
            let response;
            let responseText;
            try {
                response = await fetch(url, config);
                responseText = await response.text();
                if (response.headers.get('content-type')?.includes('application/json')) {
                    try { responseText = JSON.stringify(JSON.parse(responseText), null, 2); }
                    catch { /* Present invalid JSON as raw text. */ }
                }
            } catch {
                const message = '未收到完整响应，执行结果未知。请先核实服务端状态';
                const recorded = storeResponse(job, {
                    responseText: message, responseStatus: 'Unknown', responseIsError: true
                });
                fail('UNKNOWN_OUTCOME', message, { requestId, recorded, retryable: false });
            }
            const status = response.status;
            const recorded = storeResponse(job, {
                responseText, responseStatus: status + ' ' + response.statusText, responseIsError: !response.ok
            });
            if (recorded) pushRequestMessage('请求返回 HTTP ' + status, response.ok ? 'success' : 'error');
            else pushRequestMessage('原请求已更改，未覆盖当前结果', 'info');
            return { requestId, status, ok: response.ok, recorded, tabId: tab.id, outcome: 'RESPONSE_RECEIVED' };
        } finally {
            clearTimeout(timeout);
            running.delete(job.id);
            window.syncRequestProgress();
        }
    }

    function sendOnce({ requestId, revision }) {
        const receipt = receipts.get(requestId);
        if (receipt) {
            if (receipt.scope !== viewStorage.scope() || receipt.revision !== revision) {
                fail('CONFLICT', '请求标识已用于其他版本');
            }
            return receipt.result;
        }
        checkRevision(revision);
        const result = issueRequest(requestId, getActiveRequestTab());
        receipts.set(requestId, { revision, result, scope: viewStorage.scope() });
        if (receipts.size > 200) {
            for (const id of receipts.keys()) {
                if (!running.has(id)) {
                    receipts.delete(id);
                    break;
                }
            }
        }
        return result;
    }

    window.syncRequestProgress = () => showRequestProgress(Boolean(pendingJob()));
    window.abortViewRequests = () => {
        for (const job of running.values()) job.controller.abort();
    };
    window.runWorkbenchRequest = () => {
        const pending = pendingJob();
        if (pending) return cancelRequest({ requestId: pending.id });
        const id = 'ui-' + Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
        return issueRequest(id, getActiveRequestTab());
    };

    const apiActions = {
        'view.api.state': apiSnapshot,
        'view.api.result': readRecordedResponse,
        'view.api.configure': ({ host, port }) => {
            checkedServer(host, port);
            writeRequestApiConfig({ host, port });
            loadRequestFormState();
            return apiSnapshot();
        },
        'view.api.tab': requestTab,
        'view.api.edit': editRequest,
        'view.api.import': importRequest,
        'view.api.clear': () => {
            clearRequest();
            return apiSnapshot();
        },
        'view.api.send': sendOnce,
        'view.api.cancel': cancelRequest,
        'view.api.section': ({ section, collapsed }) => {
            if (!setRequestSectionCollapsed(section, collapsed)) fail('NOT_FOUND', '接口面板区块不存在');
            return { section, collapsed };
        },
        'view.api.response': ({ mode, pointer, collapsed }) => {
            if ((pointer === undefined) !== (collapsed === undefined)) {
                fail('INVALID_INPUT', '请同时提供 pointer 和 collapsed');
            }
            if (!setResponsePresentation(mode, pointer, collapsed)) fail('NOT_FOUND', '未找到对应的 JSON 节点');
            return { mode, pointer, collapsed };
        }
    };

    window.runViewAction = async (name, args, { expectedPath } = {}) => {
        if (!Object.hasOwn(actions, name) && !Object.hasOwn(apiActions, name)) {
            fail('NOT_FOUND', '未知的工作台操作');
        }
        if (window.electronAPI?.windowId && args.windowId !== window.electronAPI.windowId) {
            fail('FORBIDDEN', '窗口与操作目标不一致');
        }
        if (!shellInitialized || !currentWorkspaceConfig || (!currentDocument &&
            (sidebarFetchAbortController || previewFetchAbortController))) fail('NOT_READY', '工作区尚未就绪');
        if (expectedPath != null && expectedPath !== currentWorkspaceConfig.effectivePath) {
            fail('WORKSPACE_CHANGED', '工作区已切换，须重新获取上下文');
        }
        if (args.expectedPath !== undefined && args.expectedPath !== currentFilePath) conflict('当前文档已切换');
        if (name !== 'view.state' && name !== 'view.api.cancel' && name !== 'view.search'
            && (changingPage || previewFetchAbortController || rawFetchAbortController)) {
            fail('BUSY', '页面正在切换，请稍后重新获取窗口状态');
        }
        const scope = viewStorage.scope();
        let result;
        if (Object.hasOwn(apiActions, name)) {
            if (!['view.api.state', 'view.api.cancel', 'view.api.send', 'view.api.section'].includes(name)) {
                checkRevision(args.revision);
            }
            result = await apiActions[name](args);
        } else {
            result = await actions[name](args);
        }
        if (scope !== viewStorage.scope()) fail('WORKSPACE_CHANGED', '原工作区已关闭，结果未返回');
        return result;
    };
})();
