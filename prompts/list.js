import { tokenLabel } from '../performance/tokens.js';
import { familyKey, normalizeName } from '../grouping.js';
import {
    bindSearchInput,
    confirmAction,
    DISPLAY_NAME,
    escapeHtml,
    isCoarsePointer,
    promptText,
    scheduleSave,
    readHostContext,
    settings,
    toast,
} from '../shared.js';
import {
    destroyNativeSortable,
    getOrderEntry,
    getPrefix,
    getPromptById,
    getPromptManager,
    getPromptOrder,
    getScrollContainer,
    getTokenCounts,
    invokeNativeHandler,
    isDeletionAllowed,
    isToggleAllowed,
    renderNativeList,
    saveHostServiceSettings,
    scheduleHostRender,
} from './host.js';
import { getFavoriteIds, refreshFavoriteRow, removeFavorites, syncFavorites, toggleFavorite } from './favorites.js';
import { bindPromptDrag, cancelPromptDrag } from './drag.js';
import {
    chooseInsertGroup,
    createLibraryGroup,
    deleteLibraryGroup,
    deleteLibraryItem,
    editLibraryItemDialog,
    exportLibrary,
    importLibrary,
    insertLibraryItems,
    moveLibraryItem,
    readLibrary,
    renameLibraryGroup,
    setLibraryCollapsed,
    setLibraryGroupCollapsed,
    storePromptInLibrary,
    commitLibrary,
} from './library.js';
import {
    assignPrompt,
    assignPrompts,
    buildBlocks,
    createGroup,
    createEmptyState,
    deleteGroup,
    findGroup,
    getMutedPromptIds,
    getPresetName,
    moveBlock,
    movePromptNextTo,
    movePromptWithin,
    placeBlock,
    readState,
    renameGroup,
    setGroupCollapsed,
    setGroupEnabled,
} from './state.js';

const MENU_ID = 'sgp-row-menu';
const LIBRARY_HOST_ID = 'sgp-global-library-host';

const view = {
    search: '',
    selecting: false,
    selection: new Set(),
    groupRange: null,
    librarySelecting: false,
    librarySelection: new Set(),
};

let renderScheduled = false;

export function isTakeoverEnabled() {
    return Boolean(settings?.enabled && (isGroupingEnabled() || settings.promptLibraryEnabled || settings.promptFavoritesEnabled
        || settings.promptSearch || settings.promptEditInMenu || settings.promptQuickActions || usesCustomDrag() || settings.promptDragLocked));
}

export function isGroupingEnabled() {
    return Boolean(settings?.enabled && settings?.enhancePromptEntries);
}

export function managesDrag() {
    return isTakeoverEnabled() && (isGroupingEnabled() || usesCustomDrag() || settings.promptDragLocked || Boolean(normalizeName(view.search)));
}

function usesCustomDrag() {
    return settings.promptDragOptimization || (settings.promptMobileWholeRowDrag && isCoarsePointer());
}

export function makeGroupedDraggable() {
    if (!isGroupingEnabled() || usesCustomDrag() || settings.promptDragLocked
        || view.selecting || view.groupRange || normalizeName(view.search)) return;
    const list = getPromptManager()?.listElement;
    const $ = globalThis.jQuery;
    if (!list || !$?.fn?.sortable) return;
    $(list).sortable({
        items: '> li.sgp-row:not(.sgp-group-member-collapsed)',
        handle: '.drag-handle',
        update(_event, ui) {
            const row = ui.item[0];
            const next = row.nextElementSibling;
            const previous = row.previousElementSibling;
            $(list).sortable('cancel');
            if (previous?.matches('li.sgp-group')) {
                const firstMember = next?.matches('li.sgp-row:not(.sgp-group-member-collapsed)')
                    && next.dataset.sgpGroupMember === previous.dataset.sgpGroup;
                if (dropPrompt(row, firstMember ? next : previous, false)) rerender();
            } else if (next?.matches('li.sgp-row:not(.sgp-group-member-collapsed)')) {
                if (dropPrompt(row, next, false)) rerender();
            } else if (previous?.matches('li.sgp-row:not(.sgp-group-member-collapsed)') && dropPrompt(row, previous, true)) rerender();
        },
    });
}

export function resetView() {
    cancelPromptDrag();
    view.search = '';
    view.selecting = false;
    view.selection.clear();
    view.groupRange = null;
    view.librarySelecting = false;
    view.librarySelection.clear();
}

function promptLabel(identifier) {
    return normalizeName(getPromptById(identifier)?.name) || identifier;
}

function matchesSearch(identifier) {
    const query = normalizeName(view.search).toLocaleLowerCase();
    if (!query) return true;
    const prompt = getPromptById(identifier);
    return promptLabel(identifier).toLocaleLowerCase().includes(query)
        || String(prompt?.content ?? '').toLocaleLowerCase().includes(query);
}

/** Builds one flat group-header row; member prompts remain native sibling rows. */
function renderGroupHeader(block, { index, total, dragEnabled, searching }) {
    const group = block.group;
    const collapsed = searching ? false : group.collapsed !== false;
    const muted = group.enabled === false;
    const enabledCount = muted ? 0 : block.members.filter(entry => entry.enabled !== false).length;

    return `
        <li class="sgp-block pgm-group sgp-group sgp-group-head ${collapsed ? 'collapsed' : ''} ${muted ? 'sgp-group-muted' : ''}" data-sgp-group="${escapeHtml(group.id)}" data-sgp-block="${escapeHtml(group.id)}">
            <span class="pgm-drag sgp-block-drag" draggable="${dragEnabled && !window.PointerEvent && !isCoarsePointer() ? 'true' : 'false'}" ${dragEnabled ? `data-sgp-drag-block="${escapeHtml(group.id)}" title="拖动分组排序"` : 'aria-hidden="true"'}>⠿</span>
            <button type="button" class="pgm-group-toggle sgp-group-toggle" data-sgp-collapse="${escapeHtml(group.id)}" aria-expanded="${collapsed ? 'false' : 'true'}">
                <span class="pgm-chevron">▾</span><strong class="pgm-group-name">${escapeHtml(group.name)}</strong><span class="pgm-count">${enabledCount}/${block.members.length}</span>
            </button>
            <span class="pgm-group-actions sgp-group-actions">
                <button type="button" class="pgm-row-btn sgp-group-more" data-sgp-group-menu="${escapeHtml(group.id)}" title="更多分组操作" aria-label="更多分组操作" aria-expanded="false"><i class="fa-solid fa-ellipsis" aria-hidden="true"></i></button>
                <button type="button" class="pgm-row-btn sgp-power ${muted ? 'muted' : ''}" data-sgp-group-action="power" aria-pressed="${!muted}" aria-label="分组参与生成" title="${muted ? '启用整组' : '关闭整组'}"><i class="fa-solid fa-power-off" aria-hidden="true"></i></button>
                <span class="sgp-group-inline-actions" aria-hidden="true">
                    <button type="button" class="pgm-row-btn" data-sgp-group-action="up" ${index <= 0 ? 'disabled' : ''} title="上移分组"><i class="fa-solid fa-arrow-up"></i></button>
                    <button type="button" class="pgm-row-btn" data-sgp-group-action="down" ${index >= total - 1 ? 'disabled' : ''} title="下移分组"><i class="fa-solid fa-arrow-down"></i></button>
                    <button type="button" class="pgm-row-btn" data-sgp-group-action="rename" title="重命名分组"><i class="fa-solid fa-pencil"></i></button>
                    <button type="button" class="pgm-row-btn danger" data-sgp-group-action="delete" title="删除分组"><i class="fa-solid fa-xmark"></i></button>
                </span>
            </span>
        </li>
    `;
}

function createNodes(html) {
    const template = document.createElement('template');
    template.innerHTML = html.trim();
    return [...template.content.childNodes];
}

function labelNativeControl(control, label) {
    control.title = label;
    control.setAttribute('aria-label', label);
    if (control.matches('button, a[href]')) return;
    control.tabIndex = 0;
    control.setAttribute('role', 'button');
    control.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        if (!event.repeat) control.click();
    });
}

function updateNativeToggle(toggle, enabled) {
    toggle.classList.toggle('fa-toggle-on', enabled);
    toggle.classList.toggle('fa-toggle-off', !enabled);
    toggle.title = enabled ? '停用此条目' : '启用此条目';
    toggle.setAttribute('aria-pressed', String(enabled));
}

function wrapPromptName(nameCell) {
    const label = nameCell?.querySelector(':scope > a[title], :scope > span[title]:not(.fa-solid)');
    if (!label) return;
    const copy = document.createElement('span');
    copy.className = 'sgp-prompt-copy';
    nameCell.insertBefore(copy, label);
    while (copy.nextSibling) copy.appendChild(copy.nextSibling);
}

/**
 * Adds SGplus controls to the exact `<li>` created by SillyTavern. Native
 * edit/toggle/detach nodes are retained, so their event handlers and any
 * custom CSS that targets the host row continue to work.
 */
function decorateNativeRow(row, entry, { dragEnabled, state, grouped, favorite, collapsed = false, blockId = '' }) {
    const identifier = entry.identifier;
    const prompt = getPromptById(identifier);
    if (!prompt) return null;
    const groupId = state.assignments[identifier] || '';
    const group = groupId ? findGroup(state, groupId) : null;
    const muted = group?.enabled === false;

    row.classList.add('sgp-row');
    row.classList.toggle('sgp-row-muted', muted);
    row.classList.toggle('sgp-row-selected', view.selection.has(identifier));
    row.classList.toggle('sgp-loose-row', !groupId);
    row.classList.toggle('sgp-group-member-collapsed', collapsed);
    row.dataset.sgpGroupMember = groupId;
    row.dataset.sgpBlock = blockId || groupId || identifier;
    row.draggable = Boolean(dragEnabled && !isCoarsePointer());
    row.classList.toggle('sgp-hold-drag', Boolean(dragEnabled && settings.promptMobileWholeRowDrag));

    const nameCell = row.querySelector(`.${getPrefix()}prompt_manager_prompt_name`);
    if (grouped) wrapPromptName(nameCell);

    let handle = row.querySelector('.drag-handle');
    if (!handle && dragEnabled) {
        handle = document.createElement('span');
        handle.className = 'drag-handle';
        handle.textContent = '⠿';
        row.prepend(handle);
    }
    if (handle && managesDrag()) {
        if (grouped) handle.textContent = '⠿';
        const nativeGroupDrag = grouped && !usesCustomDrag() && !settings.promptDragLocked && !normalizeName(view.search)
            && !view.groupRange;
        handle.hidden = view.selecting || (!nativeGroupDrag && !dragEnabled);
        if (!handle.hidden) handle.title = '按住拖动排序';
        handle.classList.toggle('ui-sortable-handle', Boolean((dragEnabled || nativeGroupDrag) && !view.selecting));
        handle.toggleAttribute('data-sgp-row-handle', Boolean(dragEnabled && !view.selecting));
    }
    if (view.selecting) {
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.className = 'sgp-check';
        check.dataset.sgpSelectRow = identifier;
        check.checked = view.selection.has(identifier);
        check.setAttribute('aria-label', `选择 ${prompt.name ?? identifier}`);
        row.prepend(check);
    }

    const controls = row.querySelector('.prompt_manager_prompt_controls');
    if (!controls) return row;
    const nativeToggle = controls.querySelector('.prompt-manager-toggle-action');
    if (settings.promptQuickActions && nativeToggle) {
        nativeToggle.addEventListener('click', event => {
            if (!settings?.enabled || !settings.promptQuickActions) return;
            event.stopImmediatePropagation();
            toggleEntry(row.closest('ul'), identifier);
        }, true);
    }
    const nativeEdit = controls.querySelector('.prompt-manager-edit-action');
    const moveEdit = settings.promptEditInMenu && nativeEdit;
    if (!grouped && !settings.promptLibraryEnabled && !settings.promptFavoritesEnabled && !moveEdit) return row;
    const controlCell = controls.parentElement === row ? controls : controls.parentElement;
    controlCell?.classList.add('sgp-controls-cell');
    for (const child of [...controls.children]) {
        if (child.classList.length === 1 && child.classList.contains('fa-solid')) child.remove();
    }

    const nativeDetach = controls.querySelector('.prompt-manager-detach-action');
    const actionButton = (action, icon, title) => `<button type="button" class="menu_button sgp-prompt-action" data-sgp-row-action="${action}" data-sgp-row-id="${escapeHtml(identifier)}" data-sgp-label="${title}" aria-label="${title}"><i class="fa-solid ${icon}" aria-hidden="true"></i></button>`;
    const actions = document.createElement('span');
    actions.className = 'sgp-prompt-actions';
    actions.setAttribute('aria-hidden', 'true');
    actions.innerHTML = [
        settings.promptFavoritesEnabled ? actionButton('favorite', favorite ? 'fa-star-half-stroke' : 'fa-star', favorite ? '取消收藏' : '收藏条目') : '',
        grouped && !groupId ? actionButton('range', 'fa-folder-plus', '以此创建分组') : '',
        grouped ? actionButton('move', 'fa-folder-tree', '移动到分组') : '',
        settings.promptLibraryEnabled ? actionButton('library', 'fa-database', '加入全局库') : '',
        grouped ? actionButton('copy', 'fa-copy', '复制条目') : '',
        grouped ? actionButton('up', 'fa-arrow-up', '上移条目') : '',
        grouped ? actionButton('down', 'fa-arrow-down', '下移条目') : '',
    ].join('');
    if (nativeEdit) {
        labelNativeControl(nativeEdit, '编辑条目');
        if (moveEdit) {
            nativeEdit.classList.add('sgp-prompt-action');
            nativeEdit.dataset.sgpLabel = '编辑条目';
            actions.prepend(nativeEdit);
        } else {
            nativeEdit.classList.add('sgp-prompt-icon-button');
        }
    }
    if (nativeDetach) {
        nativeDetach.classList.add('sgp-prompt-action', 'danger');
        nativeDetach.dataset.sgpLabel = '从预设移除';
        labelNativeControl(nativeDetach, '从预设移除');
        actions.appendChild(nativeDetach);
    }
    if (grouped && isDeletionAllowed(prompt)) actions.insertAdjacentHTML('beforeend', actionButton('delete', 'fa-trash', '删除条目定义'));

    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'menu_button sgp-prompt-icon-button sgp-more';
    more.dataset.sgpMenu = identifier;
    more.title = '更多操作';
    more.setAttribute('aria-label', more.title);
    more.setAttribute('aria-expanded', 'false');
    more.innerHTML = '<i class="fa-solid fa-ellipsis" aria-hidden="true"></i>';
    controls.prepend(more, actions);
    if (!moveEdit && nativeEdit) controls.appendChild(nativeEdit);
    if (nativeToggle) {
        nativeToggle.classList.add('sgp-prompt-icon-button');
        labelNativeControl(nativeToggle, '条目参与生成');
        updateNativeToggle(nativeToggle, entry.enabled !== false);
        controls.appendChild(nativeToggle);
    } else if (grouped) {
        const placeholder = document.createElement('span');
        placeholder.className = 'sgp-toggle-placeholder';
        placeholder.setAttribute('aria-hidden', 'true');
        controls.appendChild(placeholder);
    }
    if (favorite) {
        const star = document.createElement('button');
        star.type = 'button';
        star.className = 'menu_button sgp-prompt-icon-button sgp-favorite-shortcut fa-solid fa-star';
        star.dataset.sgpRowAction = 'favorite';
        star.dataset.sgpRowId = identifier;
        star.title = '取消收藏';
        star.setAttribute('aria-label', star.title);
        controls.prepend(star);
    }
    return row;
}

/**
 * The cross-preset snippet shelf, rendered above and outside the preset list
 * so it keeps the same stable hierarchy as Prompt Manager's own controls.
 */
function renderLibrary() {
    const library = readLibrary();
    const query = normalizeName(view.search).toLocaleLowerCase();
    const matches = item => !query || item.name.toLocaleLowerCase().includes(query);
    const visible = library.items.filter(matches);
    const collapsed = query ? !visible.length : library.collapsed !== false;

    const renderItems = items => items.map(item => `
        <li class="sgp-library-row" data-sgp-library-item="${escapeHtml(item.id)}">
            ${view.librarySelecting ? `<input type="checkbox" data-sgp-library-select="${escapeHtml(item.id)}" aria-label="选择 ${escapeHtml(item.name)}" ${view.librarySelection.has(item.id) ? 'checked' : ''}>` : ''}
            <span class="sgp-library-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
            <span class="sgp-library-actions">
                <span class="sgp-library-inline-actions" aria-hidden="true">
                    <button type="button" class="pgm-row-btn" data-sgp-library-insert="${escapeHtml(item.id)}" title="插入到当前预设"><i class="fa-solid fa-file-circle-plus"></i></button>
                    <button type="button" class="pgm-row-btn" data-sgp-library-edit="${escapeHtml(item.id)}" title="编辑内容"><i class="fa-solid fa-pencil"></i></button>
                    <button type="button" class="pgm-row-btn danger" data-sgp-library-delete="${escapeHtml(item.id)}" title="从库中删除"><i class="fa-solid fa-trash"></i></button>
                </span>
                <button type="button" class="pgm-row-btn sgp-library-more" data-sgp-library-menu="${escapeHtml(item.id)}" title="更多操作" aria-expanded="false"><i class="fa-solid fa-ellipsis"></i></button>
            </span>
        </li>
    `).join('');

    const sections = [];
    const loose = visible.filter(item => !item.groupId);
    if (loose.length) sections.push(`<ul class="sgp-library-list" data-sgp-library-drop="">${renderItems(loose)}</ul>`);

    for (const group of library.groups) {
        const items = visible.filter(item => item.groupId === group.id);
        if (query && !items.length && !group.name.toLocaleLowerCase().includes(query)) continue;
        const groupCollapsed = query ? false : group.collapsed !== false;
        sections.push(`
            <div class="sgp-library-group ${groupCollapsed ? 'collapsed' : ''}" data-sgp-library-group="${escapeHtml(group.id)}">
                <div class="sgp-library-group-head">
                    <button type="button" class="pgm-group-toggle sgp-group-toggle" data-sgp-library-collapse="${escapeHtml(group.id)}" aria-expanded="${groupCollapsed ? 'false' : 'true'}">
                        <span class="pgm-chevron">▾</span><strong class="pgm-group-name">${escapeHtml(group.name)}</strong><span class="pgm-count">${items.length}</span>
                    </button>
                    <div class="pgm-group-actions">
                        <button type="button" class="pgm-row-btn" data-sgp-library-group-rename="${escapeHtml(group.id)}" title="重命名分组">✎</button>
                        <button type="button" class="pgm-row-btn danger" data-sgp-library-group-delete="${escapeHtml(group.id)}" title="删除分组（条目回到未分组）">×</button>
                    </div>
                </div>
                <ul class="sgp-library-list" data-sgp-library-drop="${escapeHtml(group.id)}">${groupCollapsed ? '' : (renderItems(items) || '<li class="sgp-library-empty">这个分组还是空的</li>')}</ul>
            </div>
        `);
    }

    const body = collapsed
        ? ''
        : `${view.librarySelecting ? renderLibraryBatch(library) : ''}${sections.join('') || '<div class="sgp-library-empty-large">全局库还是空的。在任意条目的“⋯”菜单里选“添加到全局库”，即可跨预设复用。</div>'}`;

    return `
        <div class="sgp-library ${collapsed ? 'collapsed' : ''}">
            <div class="pgm-group-head sgp-group-head sgp-library-head">
                <button type="button" class="pgm-group-toggle sgp-group-toggle" data-sgp-library-toggle aria-expanded="${collapsed ? 'false' : 'true'}">
                    <span class="pgm-chevron">▾</span><strong class="pgm-group-name"><i class="fa-solid fa-box-archive sgp-library-icon"></i> 全局库</strong><span class="pgm-count">${library.items.length}</span>
                </button>
                <div class="sgp-library-head-actions">
                    <button type="button" class="pgm-row-btn" data-sgp-library-add-group title="新建库分组"><i class="fa-solid fa-folder-plus"></i></button>
                    <button type="button" class="pgm-row-btn" data-sgp-library-batch-mode title="${view.librarySelecting ? '退出批量选择' : '批量选择库条目'}"><i class="fa-solid ${view.librarySelecting ? 'fa-xmark' : 'fa-list-check'}"></i></button>
                    <button type="button" class="pgm-row-btn sgp-library-tools-more" data-sgp-library-tools-menu title="库工具" aria-expanded="false"><i class="fa-solid fa-ellipsis"></i></button>
                    <span class="sgp-library-tools-actions" aria-hidden="true">
                        <button type="button" class="pgm-row-btn" data-sgp-library-export title="导出库"><i class="fa-solid fa-file-export"></i></button>
                        <button type="button" class="pgm-row-btn" data-sgp-library-import title="导入库"><i class="fa-solid fa-file-import"></i></button>
                    </span>
                </div>
            </div>
            <div class="sgp-library-body">${body}</div>
            <input type="file" accept="application/json,.json" data-sgp-library-import-file hidden>
        </div>
    `;
}

function renderLibraryBatch(library) {
    const disabled = view.librarySelection.size ? '' : 'disabled';
    return `<div class="sgp-library-batch">
        <span>已选 ${view.librarySelection.size} 条</span>
        <button type="button" class="menu_button" data-sgp-library-batch="insert" ${disabled}>插入预设</button>
        <select aria-label="批量移动到库分组" data-sgp-library-batch="move" ${disabled}>
            <option value="">移动到库分组</option><option value="__none">未分组</option>
            ${library.groups.map(group => `<option value="${escapeHtml(group.id)}">${escapeHtml(group.name)}</option>`).join('')}
        </select>
        <button type="button" class="menu_button" data-sgp-library-batch="delete" ${disabled}>删除</button>
    </div>`;
}

function renderListHeader(state, counts) {
    const order = getPromptOrder();
    const locked = Boolean(settings.promptDragLocked);
    const selectedCount = view.selection.size;
    const mutedIds = getMutedPromptIds(state);
    const tokenTotal = tokenLabel(order, counts, mutedIds);

    const batchBar = view.selecting
        ? `
            <div class="sgp-batch-bar">
                <span class="sgp-batch-count">已选 ${selectedCount} 条</span>
                <button type="button" class="pgm-btn" data-sgp-batch="enable" ${selectedCount ? '' : 'disabled'}>启用</button>
                <button type="button" class="pgm-btn" data-sgp-batch="disable" ${selectedCount ? '' : 'disabled'}>停用</button>
                <select class="pgm-move sgp-batch-move" data-sgp-batch-move ${selectedCount ? '' : 'disabled'}>
                    <option value="">移动到…</option>
                    <option value="__none">未分组</option>
                    ${state.groups.map(group => `<option value="${escapeHtml(group.id)}">${escapeHtml(group.name)}</option>`).join('')}
                </select>
                <button type="button" class="pgm-btn" data-sgp-batch="all">全选</button>
                <button type="button" class="pgm-btn" data-sgp-select-mode="off">完成</button>
            </div>
        `
        : '';

    return `
        <li class="${getPrefix()}prompt_manager_list_head sgp-list-head">
            <span class="sgp-token-total" title="已启用的预设条目，不含聊天记录、世界书、角色信息和示例对话">预设总 Token: ${tokenTotal}</span>
            <span class="sgp-list-head-actions">
                <button type="button" class="menu_button fa-solid ${view.groupRange ? 'fa-xmark' : 'fa-folder-plus'}" data-sgp-range-mode title="${view.groupRange ? '取消分组选择' : '创建预设分组'}" aria-label="${view.groupRange ? '取消分组选择' : '创建预设分组'}"></button>
                ${view.groupRange ? '' : `<button type="button" class="menu_button fa-solid ${view.selecting ? 'fa-xmark' : 'fa-list-check'}" data-sgp-select-mode="${view.selecting ? 'off' : 'on'}" title="${view.selecting ? '取消批量操作' : '批量操作'}" aria-label="${view.selecting ? '取消批量操作' : '批量操作'}"></button>`}
                <button type="button" class="menu_button fa-solid ${locked ? 'fa-lock' : 'fa-lock-open'} sgp-lock ${locked ? 'active' : ''}" data-sgp-lock title="${locked ? '解锁预设拖拽' : '锁定预设拖拽'}"></button>
            </span>
        </li>
        ${batchBar ? `<li class="sgp-block sgp-batch-block">${batchBar}</li>` : ''}
        ${view.groupRange ? '<li class="sgp-range-hint" aria-live="polite"></li>' : ''}
    `;
}

function syncSearch(list) {
    const anchor = getPromptManager()?.containerElement ?? list;
    let search = document.getElementById('sgp-prompt-search');
    if (!settings.promptSearch) {
        search?.remove();
        return;
    }
    if (!search || search.parentElement !== anchor.parentElement) {
        search?.remove();
        search = document.createElement('input');
        search.id = 'sgp-prompt-search';
        search.className = 'text_pole';
        search.type = 'text';
        search.placeholder = '搜索条目名称或内容';
        search.setAttribute('aria-label', search.placeholder);
        bindSearchInput(search, ({ value }) => {
            if (!search.isConnected || !settings?.promptSearch) return;
            if (normalizeName(value)) view.groupRange = null;
            view.search = value;
            cancelPromptDrag();
            rerender();
        });
        anchor.before(search);
    }
    if (document.activeElement !== search && search.value !== view.search) search.value = view.search;
}

function syncLibraryHost(list) {
    let host = document.getElementById(LIBRARY_HOST_ID);
    if (!host) {
        host = document.createElement('div');
        host.id = LIBRARY_HOST_ID;
        list.before(host);
    }
    host.innerHTML = renderLibrary();
    bindLibraryEvents(host, { searching: false });
    return host;
}

export function removeLibraryHost() {
    document.getElementById(LIBRARY_HOST_ID)?.remove();
}

export function removeListEnhancements() {
    cancelPromptDrag();
    removeLibraryHost();
    removeFavorites();
    document.getElementById('sgp-prompt-search')?.remove();
}

/** Draws the grouped prompt list into SillyTavern's own list element. */
export async function renderGroupedList() {
    closeRowMenu();
    closeGroupMenu();
    const manager = getPromptManager();
    const list = manager?.listElement;
    if (!list) return;
    cancelPromptDrag();
    const grouped = isGroupingEnabled();
    if (!grouped) {
        view.selecting = false;
        view.selection.clear();
        view.groupRange = null;
    }
    if (!settings.promptSearch) view.search = '';
    const state = grouped ? readState() : createEmptyState();
    const counts = getTokenCounts();
    const searching = Boolean(normalizeName(view.search));
    const dragEnabled = !searching && !view.selecting && !view.groupRange && !settings.promptDragLocked && usesCustomDrag();
    const blocks = buildBlocks(state, getPromptOrder());

    const scroller = getScrollContainer();
    const previousScrollTop = scroller?.scrollTop ?? 0;
    await renderNativeList();
    if (!isTakeoverEnabled() || grouped !== isGroupingEnabled() || list !== manager.listElement || !list.isConnected) return;

    const nativeRows = new Map(
        [...list.querySelectorAll('li[data-pm-identifier]')]
            .map(row => [row.dataset.pmIdentifier, row]),
    );
    const fragment = document.createDocumentFragment();
    if (grouped) {
        for (const node of createNodes(renderListHeader(state, counts))) fragment.appendChild(node);
    } else {
        const header = list.querySelector(`.${getPrefix()}prompt_manager_list_head`);
        if (header) fragment.appendChild(header);
        const divider = list.querySelector(`.${getPrefix()}prompt_manager_list_separator`);
        if (divider) fragment.appendChild(divider);
    }
    const favorites = new Set(getFavoriteIds());

    for (let index = 0; index < blocks.length; index++) {
        const block = blocks[index];
        if (block.type === 'group') {
            const visible = block.members.filter(entry => matchesSearch(entry.identifier));
            if (searching && !visible.length && !block.group.name.toLocaleLowerCase().includes(view.search.toLocaleLowerCase())) continue;
            for (const node of createNodes(renderGroupHeader(block, { index, total: blocks.length, dragEnabled, searching }))) {
                fragment.appendChild(node);
            }
            const collapsed = !searching && block.group.collapsed !== false;
            for (const entry of visible) {
                const row = nativeRows.get(entry.identifier);
                const decorated = row && decorateNativeRow(row, entry, {
                    dragEnabled,
                    state,
                    grouped,
                    favorite: favorites.has(entry.identifier),
                    collapsed,
                    blockId: block.group.id,
                });
                if (decorated) fragment.appendChild(decorated);
            }
            continue;
        }
        const entry = block.members[0];
        if (!entry || !matchesSearch(entry.identifier)) continue;
        const row = nativeRows.get(entry.identifier);
        const decorated = row && decorateNativeRow(row, entry, { dragEnabled, state, grouped, favorite: favorites.has(entry.identifier), blockId: block.id });
        if (decorated) fragment.appendChild(decorated);
    }

    if (!fragment.querySelector?.('li[data-pm-identifier], li.sgp-group')) {
        for (const node of createNodes('<li class="pgm-empty sgp-empty sgp-empty-large">没有匹配的条目</li>')) fragment.appendChild(node);
    }
    list.replaceChildren(fragment);

    if (settings.promptLibraryEnabled) syncLibraryHost(list);
    else removeLibraryHost();
    syncFavorites(list, { matchesSearch, toggleEntry: (id, row) => {
        if (settings.promptQuickActions) toggleEntry(list, id);
        else invokeNativeHandler('handleToggle', row);
    } });
    syncSearch(list);
    if (managesDrag()) destroyNativeSortable();
    bindListEvents(list, { dragEnabled, searching });
    if (scroller && previousScrollTop) {
        scroller.scrollTop = Math.min(previousScrollTop, Math.max(0, scroller.scrollHeight - scroller.clientHeight));
    }
    if (view.groupRange?.reveal) {
        rowFor(list, view.groupRange.reveal)?.scrollIntoView?.({ block: 'nearest' });
        view.groupRange.reveal = null;
    }
}

/** Re-renders our own list without asking SillyTavern for a token recount. */
export function rerender() {
    if (renderScheduled) return;
    renderScheduled = true;
    requestAnimationFrame(() => {
        renderScheduled = false;
        if (!isTakeoverEnabled()) return;
        const manager = getPromptManager();
        void manager?.renderPromptManagerListItems().then(() => manager.makeDraggable());
    });
}

function rowFor(list, identifier) {
    return list.querySelector(`[data-pm-identifier="${CSS.escape(identifier)}"]`);
}

export function updateEditedRow(identifier, previous) {
    const manager = getPromptManager();
    const list = manager?.listElement;
    const row = list && rowFor(list, identifier);
    const prompt = getPromptById(identifier);
    if (!row || !prompt || normalizeName(view.search)) return false;
    const visualFields = ['role', 'marker', 'system_prompt', 'forbid_overrides', 'injection_position', 'injection_depth'];
    if (visualFields.some(field => !Object.is(previous[field], prompt[field]))) return false;
    const name = row.querySelector('[data-pm-name]');
    const label = name?.querySelector('a[title], span[title]:not(.fa-solid)');
    if (!label) return false;
    label.title = label.textContent = prompt.name ?? '';
    name.dataset.pmName = label.textContent;
    refreshFavoriteRow(identifier, prompt);
    return true;
}

/** Flips a prompt on or off in place, then defers the expensive token recount. */
function toggleEntry(list, identifier) {
    const entry = getOrderEntry(identifier);
    if (!entry) return;
    const prompt = getPromptById(identifier);
    if (prompt && !isToggleAllowed(prompt)) return;
    entry.enabled = entry.enabled === false;
    const counts = getTokenCounts();
    if (!(settings.tokenRefresh && isGroupingEnabled()) && counts && identifier in counts) counts[identifier] = null;
    // ST coalesces these saves itself. Avoid allocating a SETTINGS_UPDATED
    // subscription per click when nobody awaits the result.
    const live = readHostContext();
    if (live?.saveSettingsDebounced) live.saveSettingsDebounced();
    else saveHostServiceSettings();

    const prefix = getPrefix();
    for (const row of list.querySelectorAll(`[data-pm-identifier="${CSS.escape(identifier)}"]`)) {
        row.classList.toggle(`${prefix}prompt_manager_prompt_disabled`, entry.enabled === false);
        const toggle = row.querySelector('.prompt-manager-toggle-action');
        if (toggle) updateNativeToggle(toggle, entry.enabled !== false);
    }
    refreshFavoriteRow(identifier);
    if (isGroupingEnabled()) updateGroupCounters(list);
    scheduleHostRender();
}

function updateGroupCounters(list) {
    const state = readState();
    for (const block of buildBlocks(state, getPromptOrder())) {
        if (block.type !== 'group') continue;
        const counter = list.querySelector(`[data-sgp-group="${CSS.escape(block.id)}"] .pgm-count`);
        if (!counter) continue;
        const enabled = block.group.enabled === false ? 0 : block.members.filter(entry => entry.enabled !== false).length;
        counter.textContent = `${enabled}/${block.members.length}`;
    }
    const hint = list.querySelector('.sgp-hint');
    if (hint) {
        const order = getPromptOrder();
        const mutedIds = getMutedPromptIds(state);
        const enabled = order.filter(entry => entry?.identifier && entry.enabled !== false && !mutedIds.has(entry.identifier)).length;
        hint.textContent = hint.textContent.replace(/已启用 \d+ 条/, `已启用 ${enabled} 条`);
    }
}

/** Duplicates a prompt definition and its order entry, keeping the group. */
function copyEntry(identifier) {
    const manager = getPromptManager();
    const source = getPromptById(identifier);
    if (!manager || !source) return;
    const prompts = manager.serviceSettings?.prompts;
    const order = getPromptOrder();
    if (!Array.isArray(prompts) || !order.length) return;

    const hostContext = globalThis.SillyTavern?.getContext?.();
    const newId = hostContext?.uuidv4?.() || `sgp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
    const copy = structuredClone(source);
    copy.identifier = newId;
    copy.name = `${source.name ?? identifier} 副本`;
    copy.system_prompt = false;
    prompts.push(copy);

    const sourceIndex = order.findIndex(entry => entry?.identifier === identifier);
    const sourceEntry = order[sourceIndex];
    order.splice(sourceIndex + 1, 0, { identifier: newId, enabled: sourceEntry?.enabled !== false });

    const groupId = readState().assignments[identifier] || '';
    if (!groupId || !movePromptNextTo(newId, identifier, true, { grouped: true })) saveHostServiceSettings();
    toast(`已复制“${source.name ?? identifier}”`, 'success');
    scheduleHostRender(0);
}

function closeRowMenu() {
    document.getElementById(MENU_ID)?.remove();
    document.querySelectorAll('.sgp-row-actions-open').forEach(row => {
        row.classList.remove('sgp-row-actions-open', 'sgp-row-actions-above');
        row.querySelector('[data-sgp-menu]')?.setAttribute('aria-expanded', 'false');
        row.querySelector('.sgp-prompt-actions')?.setAttribute('aria-hidden', 'true');
    });
}

function closeGroupMenu() {
    document.querySelectorAll('.sgp-group-actions-open').forEach(group => {
        group.classList.remove('sgp-group-actions-open');
        group.querySelector('[data-sgp-group-menu]')?.setAttribute('aria-expanded', 'false');
        group.querySelector('.sgp-group-inline-actions')?.setAttribute('aria-hidden', 'true');
    });
}

function toggleRowActions(anchor) {
    const row = anchor.closest('.sgp-row');
    const opening = !row?.classList.contains('sgp-row-actions-open');
    closeRowMenu();
    closeGroupMenu();
    if (!opening || !row) return;
    const actions = row.querySelector('.sgp-prompt-actions');
    if (!actions) return;
    row.classList.add('sgp-row-actions-open');
    anchor.setAttribute('aria-expanded', 'true');
    actions.setAttribute('aria-hidden', 'false');

    const drawer = getScrollContainer()?.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const below = Math.min(drawer?.bottom ?? window.innerHeight, window.innerHeight) - rowRect.bottom - 6;
    const above = rowRect.top - Math.max(drawer?.top ?? 0, 0) - 6;
    actions.style.removeProperty('--sgp-menu-max-height');
    const openAbove = actions.getBoundingClientRect().height > below && above > below;
    row.classList.toggle('sgp-row-actions-above', openAbove);
    actions.style.setProperty('--sgp-menu-max-height', `${Math.max(48, Math.floor(openAbove ? above : below))}px`);
}

function toggleGroupActions(anchor) {
    const group = anchor.closest('.sgp-group');
    const opening = !group?.classList.contains('sgp-group-actions-open');
    closeRowMenu();
    closeGroupMenu();
    if (!opening || !group) return;
    group.classList.add('sgp-group-actions-open');
    anchor.setAttribute('aria-expanded', 'true');
    group.querySelector('.sgp-group-inline-actions')?.setAttribute('aria-hidden', 'false');
}

/** Group choice is the only row action that needs a compact secondary picker. */
function openRowMoveMenu(anchor, identifier) {
    document.getElementById(MENU_ID)?.remove();
    const state = readState();
    const prompt = getPromptById(identifier);
    if (!prompt) return;
    const groupId = state.assignments[identifier] || '';

    const preset = getPresetName();
    const options = ['<option value="__none"' + (groupId ? '' : ' selected') + '>未分组</option>']
        .concat(state.groups.map(group => `<option value="${escapeHtml(group.id)}" ${group.id === groupId ? 'selected' : ''}>${escapeHtml(group.name)}</option>`))
        .join('');

    const menu = document.createElement('div');
    menu.id = MENU_ID;
    menu.className = 'sgp-menu';
    menu.innerHTML = `
        <div class="sgp-menu-title">${escapeHtml(prompt.name ?? identifier)}</div>
        <label class="sgp-menu-field"><span>移动到分组</span>
            <select class="pgm-move" data-sgp-menu-move>${options}</select>
        </label>
    `;
    document.getElementById('srg-root')?.appendChild(menu) ?? document.body.appendChild(menu);

    // The picker lives outside the drawer. Keep ST's HTML-level outside-tap
    // handler from closing the drawer as the native select is opened.
    for (const type of ['touchstart', 'mousedown']) menu.addEventListener(type, event => event.stopPropagation());
    const rect = anchor.getBoundingClientRect();
    const gap = 6;
    const width = menu.offsetWidth || 220;
    const height = menu.offsetHeight || 240;
    let left = Math.min(rect.right - width, window.innerWidth - width - gap);
    let top = rect.bottom + gap;
    if (top + height > window.innerHeight - gap) top = Math.max(gap, rect.top - height - gap);
    menu.style.left = `${Math.max(gap, left)}px`;
    menu.style.top = `${top}px`;

    menu.querySelector('[data-sgp-menu-move]')?.addEventListener('change', event => {
        const value = event.currentTarget.value;
        if (!menu.isConnected || getPresetName() !== preset || !getOrderEntry(identifier)) return;
        closeRowMenu();
        const destination = value === '__none' ? '' : value;
        if (destination && !findGroup(readState(), destination)) return;
        assignPrompt(identifier, destination);
        view.selection.delete(identifier);
        rerender();
    });
}

async function runRowAction(list, identifier, action, anchor) {
    const prompt = getPromptById(identifier);
    const row = rowFor(list, identifier);
    if (!prompt || !row) return;
    if (action === 'move') {
        const trigger = row.querySelector('[data-sgp-menu]') ?? anchor;
        closeRowMenu();
        openRowMoveMenu(trigger, identifier);
        return;
    }
    closeRowMenu();
    if (action === 'range') {
        startGroupRange(identifier);
        return;
    }
    if ((action === 'up' || action === 'down') && movePromptWithin(identifier, action === 'up' ? -1 : 1)) rerender();
    if (action === 'copy') copyEntry(identifier);
    if (action === 'library' && storePromptInLibrary(identifier)) rerender();
    if (action === 'favorite' && settings.promptFavoritesEnabled) {
        toggleFavorite(identifier);
        rerender();
    }
    if (action === 'edit') invokeNativeHandler('handleEdit', row.querySelector('.prompt-manager-inspect-action') || row);
    if (action === 'inspect') invokeNativeHandler('handleInspect', row.querySelector('.prompt-manager-inspect-action') || row);
    if (action === 'detach') {
        if (!await confirmAction('从预设移除', `把“${prompt.name ?? identifier}”从当前预设的条目列表移除？条目定义仍然保留，可以再次添加。`)) return;
        invokeNativeHandler('handleDetach', row);
        scheduleHostRender(0);
    }
    if (action === 'delete' && isDeletionAllowed(prompt)) {
        const manager = getPromptManager();
        const prompts = manager?.serviceSettings?.prompts;
        if (!Array.isArray(prompts) || !prompts.includes(prompt)) return;
        if (!await confirmAction('删除条目定义', `删除“${prompt.name ?? identifier}”及其在当前预设中的位置？`)) return;
        if (!isGroupingEnabled() || manager.serviceSettings.prompts !== prompts || !prompts.includes(prompt)) return;
        manager.detachPrompt(prompt, manager.activeCharacter);
        prompts.splice(prompts.indexOf(prompt), 1);
        commit(draft => { delete draft.assignments[identifier]; });
        saveHostServiceSettings();
        scheduleHostRender(0);
        rerender();
    }
}

async function runGroupAction(groupId, action) {
    closeGroupMenu();
    const liveGroup = findGroup(readState(), groupId);
    if (!liveGroup) return;
    if (action === 'power') {
        const name = liveGroup.name;
        const shouldEnable = liveGroup.enabled === false;
        setGroupEnabled(groupId, shouldEnable);
        toast(shouldEnable ? `“${name}”已恢复参与生成` : `“${name}”已整组静音`, 'success');
        rerender();
        scheduleHostRender();
        return;
    }
    if (action === 'up' || action === 'down') {
        if (moveBlock(groupId, action === 'up' ? -1 : 1)) rerender();
        return;
    }
    if (action === 'rename') {
        const name = normalizeName(await promptText('重命名分组', '请输入新的分组名称：', liveGroup.name));
        if (!name || name === liveGroup.name) return;
        if (readState().groups.some(item => item.id !== groupId && familyKey(item.name) === familyKey(name))) {
            toast('已有同名分组', 'warning');
            return;
        }
        renameGroup(groupId, name);
        toast('分组名称已更新', 'success');
        rerender();
        return;
    }
    if (action === 'delete') {
        if (!await confirmAction('删除分组', `删除“${liveGroup.name}”？其中的条目会回到未分组，条目本体不会被删除。`)) return;
        deleteGroup(groupId);
        rerender();
    }
}

function batchTargets() {
    return [...view.selection].filter(identifier => getOrderEntry(identifier));
}

/** Keeps the batch controls in step with the checkboxes without a full redraw. */
function syncBatchBar(list) {
    const counter = list.querySelector('.sgp-batch-count');
    if (counter) counter.textContent = `已选 ${view.selection.size} 条`;
    const hasSelection = view.selection.size > 0;
    for (const control of list.querySelectorAll('[data-sgp-batch]:not([data-sgp-batch="all"]), [data-sgp-batch-move]')) {
        control.disabled = !hasSelection;
    }
}

function runBatchAction(action) {
    const targets = batchTargets();
    if (!targets.length && action !== 'all') return;
    if (action === 'enable' || action === 'disable') {
        const wanted = action === 'enable';
        let applied = 0;
        for (const identifier of targets) {
            const entry = getOrderEntry(identifier);
            const prompt = getPromptById(identifier);
            if (!entry || (prompt && !isToggleAllowed(prompt))) continue;
            entry.enabled = wanted;
            applied++;
        }
        saveHostServiceSettings();
        const skipped = targets.length - applied;
        toast(`已${wanted ? '启用' : '停用'} ${applied} 个条目${skipped ? `，${skipped} 个不支持开关已跳过` : ''}`, 'success');
        scheduleHostRender(0);
        rerender();
        return;
    }
    if (action === 'all') {
        const order = getPromptOrder();
        const all = order.map(entry => entry?.identifier).filter(identifier => identifier && matchesSearch(identifier));
        const shouldSelectAll = view.selection.size < all.length;
        view.selection.clear();
        if (shouldSelectAll) for (const identifier of all) view.selection.add(identifier);
        rerender();
        return;
    }
}

function getGroupRangeOrder() {
    return buildBlocks().flatMap(block => block.members)
        .map(entry => entry.identifier).filter(identifier => getPromptById(identifier));
}

function getGroupRangeIds(range, order, end = range.end || range.hover) {
    const startIndex = order.indexOf(range.start);
    const endIndex = order.indexOf(end);
    if (startIndex < 0 || endIndex < 0) return [];
    return order.slice(Math.min(startIndex, endIndex), Math.max(startIndex, endIndex) + 1);
}

function paintGroupRange(list, range) {
    const ids = new Set(getGroupRangeIds(range, range.order));
    for (const row of list.querySelectorAll('li.sgp-row')) {
        const identifier = row.dataset.pmIdentifier;
        row.classList.toggle('sgp-range-inside', ids.has(identifier));
        row.classList.toggle('sgp-range-start', identifier === range.start);
        row.classList.toggle('sgp-range-end', Boolean(range.start) && identifier === (range.end || range.hover));
    }
    const hint = list.querySelector('.sgp-range-hint');
    if (hint) hint.textContent = range.start ? '请选择分组的结束条目' : '请选择分组的起始条目';
}

function startGroupRange(identifier = null) {
    const order = getGroupRangeOrder();
    if (!order.length) {
        toast('没有可用于分组的预设条目', 'warning');
        return;
    }
    if (identifier && (!order.includes(identifier) || readState().assignments[identifier])) return;
    const reveal = view.search ? identifier : null;
    view.search = '';
    const search = document.getElementById('sgp-prompt-search');
    if (search) search.value = '';
    cancelPromptDrag();
    view.selecting = false;
    view.selection.clear();
    view.groupRange = { start: identifier, end: null, hover: identifier, order, reveal };
    rerender();
}

async function selectGroupRange(list, identifier) {
    const range = view.groupRange;
    if (!range || range.end) return;
    if (!range.start || range.start === identifier) {
        range.start = range.start ? null : identifier;
        range.hover = range.start;
        paintGroupRange(list, range);
        return;
    }
    range.end = identifier;
    paintGroupRange(list, range);
    const order = getPromptOrder();
    const ids = getGroupRangeIds(range, range.order);
    const rawName = await promptText('预设分组名称', '', '', { okButton: '创建分组', cancelButton: '取消' });
    if (view.groupRange !== range || order !== getPromptOrder() || !isGroupingEnabled()) return;
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (!name) {
        if (typeof rawName === 'string') toast('分组名称不能为空', 'warning');
        range.end = null;
        paintGroupRange(list, range);
        return;
    }
    const currentIds = getGroupRangeIds(range, getGroupRangeOrder());
    if (!ids.length || currentIds.length !== ids.length || ids.some((id, index) => id !== currentIds[index])) {
        toast('条目顺序已变化，请重新选择分组范围', 'warning');
        view.groupRange = null;
        rerender();
        return;
    }
    createGroup(name, ids);
    view.groupRange = null;
    rerender();
}

function bindListEvents(list, { dragEnabled, searching }) {
    list.querySelectorAll('[data-sgp-select-mode]').forEach(button => {
        button.addEventListener('click', () => {
            view.selecting = button.dataset.sgpSelectMode === 'on';
            view.selection.clear();
            view.groupRange = null;
            rerender();
        });
    });
    list.querySelector('[data-sgp-range-mode]')?.addEventListener('click', () => {
        if (!view.groupRange) startGroupRange();
        else {
            view.groupRange = null;
            rerender();
        }
    });
    const range = view.groupRange;
    if (range) {
        range.order = getGroupRangeOrder();
        paintGroupRange(list, range);
        for (const row of list.querySelectorAll('li.sgp-row')) {
            const identifier = row.dataset.pmIdentifier;
            row.addEventListener('click', event => {
                if (view.groupRange !== range) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                void selectGroupRange(list, identifier);
            }, true);
            row.addEventListener('mouseenter', () => {
                if (view.groupRange !== range || !range.start || range.end || range.hover === identifier) return;
                range.hover = identifier;
                paintGroupRange(list, range);
            });
        }
    }
    list.querySelector('[data-sgp-lock]')?.addEventListener('click', () => {
        settings.promptDragLocked = !settings.promptDragLocked;
        const settingsInput = document.querySelector('[data-srg-setting="promptDragLocked"]');
        if (settingsInput) settingsInput.checked = settings.promptDragLocked;
        scheduleSave();
        rerender();
    });
    list.querySelectorAll('[data-sgp-batch]').forEach(button => {
        button.addEventListener('click', () => runBatchAction(button.dataset.sgpBatch));
    });
    list.querySelector('[data-sgp-batch-move]')?.addEventListener('change', event => {
        const value = event.currentTarget.value;
        const targets = batchTargets();
        event.currentTarget.value = '';
        if (!value || !targets.length) return;
        const groupId = value === '__none' ? '' : value;
        if (groupId && !findGroup(readState(), groupId)) {
            toast('目标分组已不存在，请重新选择', 'warning');
            rerender();
            return;
        }
        const changed = assignPrompts(targets, groupId);
        // End this batch even when the entries were already in place.
        view.selection.clear();
        syncBatchBar(list);
        view.selecting = false;
        if (changed) toast(`已移动 ${targets.length} 个条目`, 'success');
        else toast('所选条目已在目标位置');
        rerender();
    });
    list.querySelectorAll('[data-sgp-select-row]').forEach(input => {
        const row = input.closest('.sgp-row');
        // Capture before the host opens the prompt inspector. Leave action buttons alone.
        row.addEventListener('click', event => {
            if (!view.selecting || event.target.closest('.sgp-controls-cell, input, button, select, textarea')) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            input.click();
        }, true);
        input.addEventListener('click', event => event.stopPropagation());
        input.addEventListener('change', () => {
            const identifier = input.dataset.sgpSelectRow;
            if (input.checked) view.selection.add(identifier);
            else view.selection.delete(identifier);
            row.classList.toggle('sgp-row-selected', input.checked);
            syncBatchBar(list);
        });
    });

    list.querySelectorAll('[data-sgp-collapse]').forEach(button => {
        button.addEventListener('click', () => {
            if (searching) return;
            const groupId = button.dataset.sgpCollapse;
            const group = findGroup(readState(), groupId);
            setGroupCollapsed(groupId, group?.collapsed === false);
            rerender();
        });
    });
    list.querySelectorAll('[data-sgp-group-menu]').forEach(button => {
        button.addEventListener('click', event => {
            event.stopPropagation();
            toggleGroupActions(button);
        });
    });
    list.querySelectorAll('[data-sgp-group-action]').forEach(button => {
        button.addEventListener('click', event => {
            event.stopPropagation();
            const groupId = button.closest('[data-sgp-group]')?.dataset.sgpGroup || '';
            void runGroupAction(groupId, button.dataset.sgpGroupAction);
        });
    });

    list.querySelectorAll('[data-sgp-menu]').forEach(element => {
        element.addEventListener('click', event => {
            event.stopPropagation();
            toggleRowActions(element);
        });
    });
    list.querySelectorAll('[data-sgp-row-action]').forEach(element => {
        element.addEventListener('click', event => {
            event.stopPropagation();
            void runRowAction(list, element.dataset.sgpRowId, element.dataset.sgpRowAction, element);
        });
    });
    if (!dragEnabled) return;
    const preset = getPresetName();
    bindPromptDrag(list, {
        getScrollContainer,
        wholeRow: settings.promptMobileWholeRowDrag,
        canDrag: () => settings.enabled && !settings.promptDragLocked && usesCustomDrag()
            && !view.selecting && !view.groupRange && !normalizeName(view.search)
            && getPromptManager()?.listElement === list && getPresetName() === preset,
        onDrop: (source, target, after) => {
            if (dropPrompt(source, target, after)) rerender();
        },
    });
}

async function handleLibraryBatch(action, groupId) {
    const ids = new Set(view.librarySelection);
    if (!ids.size || !settings?.enabled || !settings.promptLibraryEnabled) return;
    if (action === 'insert') {
        const order = getPromptOrder();
        const target = await chooseInsertGroup();
        if (!target || order !== getPromptOrder() || !settings.promptLibraryEnabled) return;
        const inserted = insertLibraryItems([...ids], target);
        if (inserted) toast(`已插入 ${inserted} 个条目`, 'success');
    } else if (action === 'move') {
        commitLibrary(library => {
            const selectedGroup = library.groups.some(group => group.id === groupId) ? groupId : null;
            for (const item of library.items) {
                if (ids.has(item.id)) item.groupId = selectedGroup;
            }
        });
    } else if (action === 'delete') {
        if (!await confirmAction('删除库条目', `从全局库删除选中的 ${ids.size} 个条目？`)) return;
        if (!settings?.enabled || !settings.promptLibraryEnabled) return;
        commitLibrary(library => { library.items = library.items.filter(item => !ids.has(item.id)); });
    }
    view.librarySelection.clear();
    rerender();
}

function bindLibraryEvents(list, { searching }) {
    list.querySelector('[data-sgp-library-batch-mode]')?.addEventListener('click', () => {
        view.librarySelecting = !view.librarySelecting;
        view.librarySelection.clear();
        if (view.librarySelecting) setLibraryCollapsed(false);
        rerender();
    });
    list.querySelectorAll('[data-sgp-library-select]').forEach(check => check.addEventListener('change', () => {
        if (check.checked) view.librarySelection.add(check.dataset.sgpLibrarySelect);
        else view.librarySelection.delete(check.dataset.sgpLibrarySelect);
        const bar = check.closest('.sgp-library-body')?.querySelector('.sgp-library-batch');
        if (!bar) return;
        bar.querySelector('span').textContent = `已选 ${view.librarySelection.size} 条`;
        bar.querySelectorAll('[data-sgp-library-batch]').forEach(button => { button.disabled = !view.librarySelection.size; });
    }));
    list.querySelectorAll('button[data-sgp-library-batch]').forEach(button => {
        button.addEventListener('click', () => void handleLibraryBatch(button.dataset.sgpLibraryBatch));
    });
    list.querySelector('select[data-sgp-library-batch]')?.addEventListener('change', event => {
        if (event.target.value) void handleLibraryBatch('move', event.target.value);
    });
    list.querySelector('[data-sgp-library-tools-menu]')?.addEventListener('click', event => {
        event.stopPropagation();
        const library = event.currentTarget.closest('.sgp-library');
        const opening = !library?.classList.contains('sgp-library-tools-open');
        library?.classList.toggle('sgp-library-tools-open', opening);
        event.currentTarget.setAttribute('aria-expanded', String(opening));
        library?.querySelector('.sgp-library-tools-actions')?.setAttribute('aria-hidden', String(!opening));
    });
    list.querySelectorAll('[data-sgp-library-menu]').forEach(button => {
        button.addEventListener('click', event => {
            event.stopPropagation();
            const row = button.closest('.sgp-library-row');
            const opening = !row?.classList.contains('sgp-library-actions-open');
            list.querySelectorAll('.sgp-library-actions-open').forEach(item => item.classList.remove('sgp-library-actions-open'));
            row?.classList.toggle('sgp-library-actions-open', opening);
            button.setAttribute('aria-expanded', String(opening));
            row?.querySelector('.sgp-library-inline-actions')?.setAttribute('aria-hidden', String(!opening));
        });
    });
    list.querySelector('[data-sgp-library-toggle]')?.addEventListener('click', () => {
        if (searching) return;
        setLibraryCollapsed(readLibrary().collapsed === false);
        rerender();
    });
    list.querySelectorAll('[data-sgp-library-collapse]').forEach(button => {
        button.addEventListener('click', () => {
            if (searching) return;
            const groupId = button.dataset.sgpLibraryCollapse;
            const group = readLibrary().groups.find(item => item.id === groupId);
            setLibraryGroupCollapsed(groupId, group?.collapsed === false);
            rerender();
        });
    });
    list.querySelector('[data-sgp-library-add-group]')?.addEventListener('click', async () => {
        const name = normalizeName(await promptText('新建库分组', '请输入分组名称：', ''));
        if (!name) return;
        if (readLibrary().groups.some(group => familyKey(group.name) === familyKey(name))) {
            toast('全局库里已有同名分组', 'warning');
            return;
        }
        createLibraryGroup(name);
        rerender();
    });
    list.querySelector('[data-sgp-library-export]')?.addEventListener('click', exportLibrary);
    const fileInput = list.querySelector('[data-sgp-library-import-file]');
    list.querySelector('[data-sgp-library-import]')?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        fileInput.value = '';
        if (!file) return;
        await importLibrary(file);
        rerender();
    });

    list.querySelectorAll('[data-sgp-library-insert]').forEach(button => {
        button.addEventListener('click', async () => {
            const itemId = button.dataset.sgpLibraryInsert;
            const target = await chooseInsertGroup();
            if (!target) return;
            const inserted = insertLibraryItems([itemId], target);
            if (inserted) toast(`已插入 ${inserted} 个条目到当前预设`, 'success');
            else toast('插入失败，请稍后再试', 'error');
            rerender();
        });
    });
    list.querySelectorAll('[data-sgp-library-edit]').forEach(button => {
        button.addEventListener('click', async () => {
            const itemId = button.dataset.sgpLibraryEdit;
            const item = readLibrary().items.find(entry => entry.id === itemId);
            if (!item) return;
            const result = await editLibraryItemDialog({ title: '编辑全局库条目', name: item.name, content: item.content });
            if (!result) return;
            commitLibrary(library => {
                const target = library.items.find(entry => entry.id === itemId);
                if (!target) return false;
                target.name = result.name;
                target.content = result.content;
                return true;
            });
            toast('全局库条目已更新', 'success');
            rerender();
        });
    });
    list.querySelectorAll('[data-sgp-library-delete]').forEach(button => {
        button.addEventListener('click', async () => {
            const itemId = button.dataset.sgpLibraryDelete;
            const item = readLibrary().items.find(entry => entry.id === itemId);
            if (!item || !await confirmAction('删除全局库条目', `从全局库删除“${item.name}”？已经插入到预设里的条目不会受影响。`)) return;
            deleteLibraryItem(itemId);
            rerender();
        });
    });
    list.querySelectorAll('[data-sgp-library-group-rename]').forEach(button => {
        button.addEventListener('click', async () => {
            const groupId = button.dataset.sgpLibraryGroupRename;
            const group = readLibrary().groups.find(item => item.id === groupId);
            if (!group) return;
            const name = normalizeName(await promptText('重命名库分组', '请输入新的分组名称：', group.name));
            if (!name || name === group.name) return;
            renameLibraryGroup(groupId, name);
            rerender();
        });
    });
    list.querySelectorAll('[data-sgp-library-group-delete]').forEach(button => {
        button.addEventListener('click', async () => {
            const groupId = button.dataset.sgpLibraryGroupDelete;
            const group = readLibrary().groups.find(item => item.id === groupId);
            if (!group || !await confirmAction('删除库分组', `删除“${group.name}”？组内条目会回到未分组，不会被删除。`)) return;
            deleteLibraryGroup(groupId);
            rerender();
        });
    });

    // Dragging a library row onto a folder header or list moves it there.
    let draggingLibraryItem = '';
    list.querySelectorAll('[data-sgp-library-item]').forEach(row => {
        row.draggable = true;
        row.addEventListener('dragstart', event => {
            event.stopPropagation();
            draggingLibraryItem = row.dataset.sgpLibraryItem || '';
            row.classList.add('sgp-dragging');
            try {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', draggingLibraryItem);
            } catch {
                // Same-panel drags only need the state above.
            }
        });
        row.addEventListener('dragend', () => {
            draggingLibraryItem = '';
            list.querySelectorAll('.sgp-dragging, .sgp-drag-over').forEach(element => element.classList.remove('sgp-dragging', 'sgp-drag-over'));
        });
    });
    list.querySelectorAll('[data-sgp-library-drop]').forEach(target => {
        target.addEventListener('dragover', event => {
            if (!draggingLibraryItem) return;
            event.preventDefault();
            event.stopPropagation();
            target.classList.add('sgp-drag-over');
        });
        target.addEventListener('dragleave', event => {
            if (!target.contains(event.relatedTarget)) target.classList.remove('sgp-drag-over');
        });
        target.addEventListener('drop', event => {
            if (!draggingLibraryItem) return;
            event.preventDefault();
            event.stopPropagation();
            moveLibraryItem(draggingLibraryItem, target.dataset.sgpLibraryDrop || '');
            draggingLibraryItem = '';
            rerender();
        });
    });
}

function dropPrompt(source, target, after) {
    const sourceGroup = source.dataset.sgpGroup;
    const targetGroup = target.dataset.sgpGroup;
    const sourceId = source.dataset.pmIdentifier;
    if (sourceGroup) return placeBlock(sourceGroup, target.dataset.sgpBlock, after);
    if (targetGroup) return assignPrompt(sourceId, targetGroup);
    return movePromptNextTo(sourceId, target.dataset.pmIdentifier, after, { grouped: isGroupingEnabled() });
}

export function bindGlobalRowMenuDismissal() {
    const dismiss = event => {
        const rowMenu = document.getElementById(MENU_ID);
        if (rowMenu?.contains(event.target)) return;
        if (!event.target?.closest?.('.sgp-row-actions-open')) closeRowMenu();
        if (!event.target?.closest?.('.sgp-group-actions-open')) closeGroupMenu();
        const library = document.getElementById(LIBRARY_HOST_ID);
        if (library && !event.target?.closest?.('[data-sgp-library-menu], .sgp-library-inline-actions')) {
            library.querySelectorAll('.sgp-library-actions-open').forEach(row => row.classList.remove('sgp-library-actions-open'));
        }
        if (library && !event.target?.closest?.('[data-sgp-library-tools-menu], .sgp-library-tools-actions')) {
            library.querySelector('.sgp-library')?.classList.remove('sgp-library-tools-open');
        }
    };
    // Escape must close this menu only. Without stopping propagation the host
    // would also collapse the whole settings drawer behind it.
    const dismissOnEscape = event => {
        const hasOpenMenu = document.getElementById(MENU_ID)
            || document.querySelector('.sgp-row-actions-open, .sgp-group-actions-open, .sgp-library-actions-open, .sgp-library-tools-open');
        if (event.key !== 'Escape' || !hasOpenMenu) return;
        event.preventDefault();
        event.stopPropagation();
        const trigger = document.querySelector('.sgp-row-actions-open [data-sgp-menu]');
        closeRowMenu();
        closeGroupMenu();
        trigger?.focus();
    };
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('keydown', dismissOnEscape, true);
    return () => {
        document.removeEventListener('pointerdown', dismiss, true);
        document.removeEventListener('keydown', dismissOnEscape, true);
        closeRowMenu();
        closeGroupMenu();
    };
}

export { closeRowMenu };
