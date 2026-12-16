import { scheduleTokens } from '../performance/tokens.js';
import { context, DISPLAY_NAME, isCoarsePointer, settings } from '../shared.js';
import { refreshPromptEditor, removePromptEditor } from './editor.js';
import { forgetFavorites, renameFavorites } from './favorites.js';
import {
    connectHost,
    getPromptById,
    getPromptManager,
    installPatches,
    isHostConnected,
    isPatched,
    removePatches,
    requestPresetSave,
    scheduleHostRender,
} from './host.js';
import { closeLibraryDialog } from './library.js';
import {
    bindGlobalRowMenuDismissal,
    closeRowMenu,
    isGroupingEnabled,
    isTakeoverEnabled,
    makeGroupedDraggable,
    managesDrag,
    removeListEnhancements,
    renderGroupedList,
    rerender,
    resetView,
    updateEditedRow,
} from './list.js';
import { refreshSnapshots, removeSnapshots, resetSnapshots } from './snapshots.js';
import {
    forgetPreset,
    invalidateStateCache,
    getMutedPromptIds,
    isPromptMuted,
    normalizeOrder,
    prepareImportedGroups,
    renamePreset,
} from './state.js';

const cleanupFns = [];
let ready = false;
let initializing = null;
let pendingEdit = null;
let presetGeneration = 0;

export const promptSettingKeys = [
    'tokenRefresh', 'enhancePromptEntries', 'promptDragLocked', 'promptDragOptimization', 'promptMobileWholeRowDrag',
    'promptQuickActions', 'promptFastSwitch', 'promptScrollOptimization', 'promptEditInMenu', 'promptSearch',
    'promptCodeMirror', 'promptSnapshots', 'promptLibraryEnabled', 'promptFavoritesEnabled', 'promptAutoSaveOnEntryEdit',
];

function isPromptFeatureEnabled() {
    return Boolean(settings?.enabled && promptSettingKeys.some(key => settings[key]));
}

export function isPromptTakeoverReady() {
    return ready && isHostConnected();
}

function refreshFromHost({ render = true } = {}) {
    invalidateStateCache();
    if (isGroupingEnabled()) normalizeOrder();
    refreshSnapshots();
    if (render && isTakeoverEnabled()) rerender();
}

function bindLifecycleEvents() {
    const eventSource = context?.eventSource || globalThis.eventSource;
    const eventTypes = context?.eventTypes || context?.event_types || globalThis.event_types || {};
    if (!eventSource?.on) return;

    const bind = (name, handler) => {
        const type = eventTypes[name];
        if (!type) return;
        eventSource.on(type, handler);
        cleanupFns.push(() => {
            try {
                eventSource.removeListener?.(type, handler);
                eventSource.off?.(type, handler);
            } catch {
                // Best-effort cleanup on page unload.
            }
        });
    };

    bind('OAI_PRESET_CHANGED_BEFORE', () => {
        presetGeneration++;
        closeRowMenu();
        closeLibraryDialog();
        resetView();
        resetSnapshots();
        invalidateStateCache();
    });
    bind('OAI_PRESET_CHANGED_AFTER', () => {
        const fast = Boolean(settings?.enabled && settings.promptFastSwitch);
        if (scheduleTokens(fast ? 250 : 1000, true)) {
            // The native footer's available prompts also belong to the new preset.
            refreshFromHost({ render: false });
            getPromptManager()?.render(false);
            return;
        }
        refreshFromHost({ render: fast || isGroupingEnabled() });
        if (fast && !isTakeoverEnabled()) getPromptManager()?.render(false);
    });
    bind('OAI_PRESET_IMPORT_READY', event => {
        if (isGroupingEnabled()) prepareImportedGroups(event?.data, event?.presetName);
    });
    bind('PRESET_RENAMED', data => {
        if (String(data?.apiId || '') !== 'openai') return;
        renamePreset(data?.oldName, data?.newName);
        renameFavorites(data?.oldName, data?.newName);
        invalidateStateCache();
        refreshSnapshots();
    });
    bind('PRESET_DELETED', data => {
        if (String(data?.apiId || '') !== 'openai') return;
        forgetPreset(data?.name);
        forgetFavorites(data?.name);
        refreshSnapshots();
    });
    bind('CHATCOMPLETION_MODEL_CHANGED', () => {
        invalidateStateCache();
        scheduleTokens(250, true);
    });
    bind('CHAT_CHANGED', () => scheduleTokens(250, true));
}

/**
 * Optionally writes the preset to disk after an entry edit is saved.
 *
 * SillyTavern normally keeps edited entries in the live settings until the user
 * clicks "update preset", so this is off by default. Saving also carries the
 * group metadata into the preset file as a side effect.
 */
function bindEntryEditActions() {
    let timer = 0;
    const selector = '#completion_prompt_manager_popup_entry_form_save';
    const rememberEdit = event => {
        if (!settings?.enabled || !settings.promptQuickActions) return;
        const identifier = event.target?.closest?.(selector)?.dataset.pmPrompt;
        const prompt = identifier && getPromptById(identifier);
        if (!prompt) return;
        pendingEdit = { identifier, previous: { ...prompt } };
        queueMicrotask(() => { pendingEdit = null; });
    };
    const handleSaveClick = event => {
        if (!settings?.enabled || !settings.promptAutoSaveOnEntryEdit || !event.target?.closest?.(selector)) return;
        const originalGeneration = presetGeneration;
        const name = getPromptManager()?.serviceSettings?.preset_settings_openai;
        if (!name) return;
        if (timer) clearTimeout(timer);
        timer = window.setTimeout(() => {
            timer = 0;
            if (!settings?.enabled || !settings.promptAutoSaveOnEntryEdit || originalGeneration !== presetGeneration
                || getPromptManager()?.serviceSettings?.preset_settings_openai !== name) return;
            if (requestPresetSave()) console.debug(`[${DISPLAY_NAME}] 条目编辑已保存，已顺带更新预设`);
        }, 600);
    };
    document.addEventListener('click', rememberEdit, true);
    document.addEventListener('click', handleSaveClick);
    cleanupFns.push(() => {
        if (timer) clearTimeout(timer);
        pendingEdit = null;
        document.removeEventListener('click', rememberEdit, true);
        document.removeEventListener('click', handleSaveClick);
    });
}

function finishQuickEdit() {
    const edit = pendingEdit;
    pendingEdit = null;
    return Boolean(edit && updateEditedRow(edit.identifier, edit.previous));
}

function bindPresetSelect() {
    const blurOnMobile = event => {
        if (!settings?.enabled || !settings.promptFastSwitch || !isCoarsePointer()) return;
        if (event.target?.matches?.('#settings_preset_openai')) event.target.blur();
    };
    document.addEventListener('change', blurOnMobile, true);
    cleanupFns.push(() => document.removeEventListener('change', blurOnMobile, true));

    const manager = context?.getPresetManager?.('openai');
    if (typeof manager?.deletePreset !== 'function') return;
    const nativeDelete = manager.deletePreset;
    async function selectNextPreset(name) {
        const select = document.getElementById('settings_preset_openai');
        if (name || !settings?.enabled || !settings.promptFastSwitch || !select || select.selectedIndex < 0) {
            return nativeDelete.call(this, name);
        }
        const nextValue = select.options[select.selectedIndex + 1]?.value;
        const result = await nativeDelete.call(this, name);
        if (result && settings.enabled && settings.promptFastSwitch && nextValue && select.selectedIndex === 0
            && [...select.options].some(option => option.value === nextValue) && select.value !== nextValue) {
            select.value = nextValue;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return result;
    }
    manager.deletePreset = selectNextPreset;
    cleanupFns.push(() => {
        if (manager.deletePreset === selectNextPreset) manager.deletePreset = nativeDelete;
    });
}

function bindFlushEvents() {
    // The metadata mirror is written on every change, so flushing here is only
    // about making sure a debounced settings save actually lands.
    const flush = () => {
        try {
            context?.saveSettingsDebounced?.();
        } catch {
            // The host will save on its own schedule.
        }
    };
    const handleVisibility = () => {
        if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', flush);
    cleanupFns.push(() => {
        document.removeEventListener('visibilitychange', handleVisibility);
        window.removeEventListener('pagehide', flush);
    });
}

/**
 * Connects to SillyTavern's prompt manager and takes over its list rendering.
 * Returns false when the host internals are unavailable, in which case the
 * native prompt list is left completely untouched.
 */
async function connectPrompts() {
    if (ready) return true;
    if (!await connectHost()) return false;
    if (!isPromptFeatureEnabled()) return false;

    const installed = installPatches({
        isEnabled: () => isTakeoverEnabled(),
        isGroupingEnabled,
        managesDrag,
        makeGroupedDraggable,
        finishQuickEdit,
        afterRender: refreshSnapshots,
        renderList: () => renderGroupedList(),
        getMutedPromptIds,
        isPromptMuted,
    });
    if (!installed) return false;

    bindLifecycleEvents();
    bindEntryEditActions();
    bindPresetSelect();
    bindFlushEvents();
    cleanupFns.push(bindGlobalRowMenuDismissal());
    ready = true;

    refreshFromHost({ render: false });
    refreshPromptTakeover();
    return true;
}

export function initPrompts() {
    if (!isPromptFeatureEnabled()) return Promise.resolve(false);
    if (!initializing) initializing = connectPrompts().finally(() => { initializing = null; });
    return initializing;
}

/** Re-applies or releases the takeover after the user flips its setting. */
export function refreshPromptTakeover() {
    document.documentElement.classList.toggle('sgp-prompt-scroll', Boolean(settings?.enabled && settings.promptScrollOptimization));
    refreshPromptEditor();
    if (!ready) {
        if (isPromptFeatureEnabled()) void initPrompts();
        return;
    }
    closeRowMenu();
    if (!settings?.enabled || !settings.promptLibraryEnabled) closeLibraryDialog();
    refreshSnapshots();
    if (!isTakeoverEnabled()) {
        resetView();
        removeListEnhancements();
    }
    invalidateStateCache();
    if (isGroupingEnabled()) normalizeOrder();
    getPromptManager()?.render(false);
}

export function cleanupPrompts() {
    closeRowMenu();
    removeListEnhancements();
    closeLibraryDialog();
    removeSnapshots();
    removePromptEditor();
    document.documentElement.classList.remove('sgp-prompt-scroll');
    if (isPatched()) removePatches();
    cleanupFns.splice(0).forEach(fn => {
        try {
            fn();
        } catch {
            // Nothing else to do during teardown.
        }
    });
    ready = false;
    try {
        getPromptManager()?.render(false);
    } catch {
        // The page is going away anyway.
    }
}
