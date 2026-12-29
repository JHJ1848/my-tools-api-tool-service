(() => {
    const commands = {
        menuFile: event => toggleMenuDropdown('menu-item-file', event),
        handleNewWindow: () => handleNewWindow(),
        handleRestartApp: () => handleRestartApp(),
        showNetwork: () => openSettingsModal('network'),
        openWorkspaceDirPicker: () => openWorkspaceDirPicker(),
        showPreferences: () => openSettingsModal('basic'),
        handleWindowClose: event => handleWindowClose(event),
        menuView: event => toggleMenuDropdown('menu-item-view', event),
        toggleSidebarView: () => toggleSidebarView(),
        toggleTocView: () => toggleTocView(),
        toggleRequestPanel: () => toggleRequestPanel(),
        showPreview: () => toggleView('preview'),
        showRaw: () => toggleView('raw'),
        handleZoomIn: () => handleZoomIn(),
        handleZoomOut: () => handleZoomOut(),
        handleZoomReset: () => handleZoomReset(),
        refreshCurrentDocument: () => refreshCurrentDocument(),
        menuWindow: event => toggleMenuDropdown('menu-item-window', event),
        handleWindowMinimize: event => handleWindowMinimize(event),
        handleWindowMaximize: event => handleWindowMaximize(event),
        closeTab: () => closeTab(currentFilePath),
        closeOtherTabs: () => closeOtherTabs(currentFilePath),
        closeAllTabs: () => closeAllTabs(),
        copyDesktopUrl: () => copyDesktopUrl(),
        handleDesktopUrlGo: () => handleDesktopUrlGo(),
        openGlobalSearch: () => openGlobalSearch(),
        openLocalSearch: () => openLocalSearch(),
        downloadFile: () => downloadFile(),
        setImmersiveReading: () => setImmersiveReading(!isImmersiveReading()),
        scrollToTop: () => scrollToTop(),
        sendRequest: () => sendRequest(),
        clearRequest: () => clearRequest(),
        handleLanServerToggle: () => handleLanServerToggle(document.getElementById("lan-server-toggle").checked),
        copyLanShareUrl: () => copyLanShareUrl(),
        hideCloseModal: () => hideCloseModal(),
        confirmCloseAction: () => confirmCloseAction(),
    }
    function dispatch(event) {
        const key = event.target.closest?.("[data-ui]")?.dataset.ui
        if (!key || !Object.hasOwn(commands, key) || (key === "handleLanServerToggle") !== (event.type === "change")) return
        commands[key](event)
    }
    document.addEventListener("click", dispatch)
    document.addEventListener("change", dispatch)

    const byId = id => document.getElementById(id);
    const sidebar = byId('sidebar-container');
    const outline = byId('toc-container');
    const requests = byId('request-panel');
    const sidebarButton = byId('btn-sidebar');
    const outlineButton = byId('btn-toc');
    const requestButton = byId('btn-request-panel');
    const immersiveButton = byId('btn-immersive');
    const preview = byId('btn-preview');
    const raw = byId('btn-raw');
    const menus = Array.from(document.querySelectorAll('.menubar-item'));
    let savedLayout = null;

    const isVisible = element => getComputedStyle(element).display !== 'none';
    const setPressed = (button, pressed) => button.setAttribute('aria-pressed', String(pressed));
    const updateButtons = () => {
        setPressed(sidebarButton, isVisible(sidebar));
        setPressed(outlineButton, isVisible(outline));
        setPressed(requestButton, requests.classList.contains('expanded'));
        setPressed(immersiveButton, window.isImmersiveReading());
        setPressed(preview, preview.classList.contains('active'));
        setPressed(raw, raw.classList.contains('active'));

        for (const menu of menus) {
            menu.querySelector('.menubar-trigger').setAttribute('aria-expanded', String(menu.classList.contains('active')));
        }
    };

    window.isImmersiveReading = () =>
        Boolean(savedLayout) && !isVisible(sidebar) && !isVisible(outline) && !requests.classList.contains('expanded');

    window.setImmersiveReading = (on) => {
        if (on && window.isImmersiveReading()) return;
        if (on) {
            savedLayout = {
                sidebar: isVisible(sidebar),
                outline: isVisible(outline),
                requests: requests.classList.contains('expanded'),
            };
            if (savedLayout.sidebar) toggleSidebarView({ silent: true });
            if (savedLayout.outline) toggleTocView({ silent: true });
            if (savedLayout.requests) toggleRequestPanel();
        } else if (savedLayout) {
            if (isVisible(sidebar) !== savedLayout.sidebar) toggleSidebarView({ silent: true });
            if (isVisible(outline) !== savedLayout.outline) toggleTocView({ silent: true });
            if (requests.classList.contains('expanded') !== savedLayout.requests) toggleRequestPanel();
            savedLayout = null;
        }
        updateButtons();
    };

    const closeDialog = byId('close-modal-overlay');
    const closeConfirm = closeDialog.querySelector('.modal-btn.primary');
    const trayOption = closeDialog.querySelector('input[value="minimize-to-tray"]');
    const exitOption = closeDialog.querySelector('input[value="exit"]');

    window.showCloseModal = async () => {
        if (!window.electronAPI || closeDialog.open) return;
        byId('close-remember-choice').checked = false;
        trayOption.disabled = true;
        exitOption.checked = true;
        closeDialog.showModal();
        try {
            const { values } = await window.nativeCall('settings.get');
            trayOption.disabled = values.trayEnabled === false;
        } catch {
            trayOption.disabled = true;
        }
    };

    window.hideCloseModal = () => {
        if (closeDialog.open) closeDialog.close();
    };

    window.confirmCloseAction = async () => {
        if (!closeDialog.open || closeConfirm.disabled) return;
        const action = trayOption.checked && !trayOption.disabled ? 'minimize-to-tray' : 'exit';
        closeConfirm.disabled = true;
        try {
            await window.electronAPI.performCloseAction(action, byId('close-remember-choice').checked);
            closeDialog.close();
        } catch (error) {
            closeDialog.close();
            pushRequestMessage(error.message || '无法关闭工作台', 'error');
        } finally {
            closeConfirm.disabled = false;
        }
    };

    const narrowSidebar = matchMedia('(max-width: 650px)');
    const narrowOutline = matchMedia('(max-width: 900px)');
    function controlOverlay(panel, query) {
        let wide = panel.style.display || 'flex';
        let compact = 'none';
        if (query.matches) panel.style.display = compact;
        query.addEventListener('change', () => {
            if (window.isImmersiveReading()) return;
            if (query.matches) {
                wide = panel.style.display || 'flex';
                panel.style.display = compact;
            } else {
                compact = panel.style.display || 'none';
                panel.style.display = wide;
            }
        });
    }
    controlOverlay(sidebar, narrowSidebar);
    controlOverlay(outline, narrowOutline);

    const observer = new MutationObserver(updateButtons);
    for (const element of [sidebar, outline, requests, preview, raw, ...menus]) {
        observer.observe(element, { attributes: true, attributeFilter: ['style', 'class'] });
    }

    for (const menu of menus) {
        const trigger = menu.querySelector('.menubar-trigger');
        const dropdown = menu.querySelector('.menubar-dropdown');
        dropdown.id = `${menu.id}-dropdown`;
        trigger.setAttribute('aria-controls', dropdown.id);

        menu.addEventListener('keydown', event => {
            if (event.key === 'Escape' && menu.classList.contains('active')) {
                closeAllMenuDropdowns();
                trigger.focus();
                event.preventDefault();
                return;
            }
            if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
            if (!menu.classList.contains('active')) toggleMenuDropdown(menu.id, event);
            const actions = Array.from(dropdown.querySelectorAll('button')).filter(isVisible);
            const current = actions.indexOf(document.activeElement);
            const next = current < 0
                ? (event.key === 'ArrowDown' ? 0 : actions.length - 1)
                : (current + (event.key === 'ArrowDown' ? 1 : -1) + actions.length) % actions.length;
            actions[next]?.focus();
            event.preventDefault();
        });
    }
    updateButtons();
})();
