import { scheduleSave, settings } from '../shared.js';
import { getOrderEntry, getPrefix, getPromptById, getPromptManager, getPromptOrder, invokeNativeHandler, isEditAllowed, isToggleAllowed } from './host.js';

const HOST_ID = 'sgp-prompt-favorites';

function presetKey(name = getPromptManager()?.serviceSettings?.preset_settings_openai) {
    return name ? `preset:${name}` : '';
}

function readFavorites() {
    if (!settings?.promptFavoritesEnabled) return { ids: [], collapsed: true };
    const saved = settings.promptFavorites[presetKey()];
    const compatible = getPromptManager()?.serviceSettings?.extensions?.baibaiToolkit?.presetPromptFavorites;
    const source = saved ?? (compatible && { ids: compatible.promptIds, collapsed: compatible.collapsed });
    return {
        ids: Array.isArray(source?.ids) ? [...new Set(source.ids.filter(id => typeof id === 'string'))] : [],
        collapsed: source?.collapsed !== false,
    };
}

function writeFavorites(state) {
    const key = presetKey();
    if (!key || !settings?.promptFavoritesEnabled) return;
    settings.promptFavorites[key] = state;
    scheduleSave();
}

export function getFavoriteIds() {
    return readFavorites().ids;
}

export function toggleFavorite(identifier) {
    const state = readFavorites();
    state.ids = state.ids.includes(identifier) ? state.ids.filter(id => id !== identifier) : [...state.ids, identifier];
    writeFavorites(state);
}

export function renameFavorites(oldName, newName) {
    const oldKey = presetKey(oldName);
    const newKey = presetKey(newName);
    const store = settings?.promptFavorites;
    if (!oldKey || !newKey || oldKey === newKey || !store || !Object.hasOwn(store, oldKey)) return;
    store[newKey] = store[oldKey];
    delete store[oldKey];
    scheduleSave();
}

export function forgetFavorites(name) {
    const key = presetKey(name);
    const store = settings?.promptFavorites;
    if (!key || !store || !Object.hasOwn(store, key)) return;
    delete store[key];
    scheduleSave();
}

export function removeFavorites() {
    document.getElementById(HOST_ID)?.remove();
}

export function syncFavorites(list, { matchesSearch, toggleEntry }) {
    removeFavorites();
    if (!settings?.promptFavoritesEnabled || !presetKey()) return;
    const state = readFavorites();
    const ids = new Set(state.ids);
    const entries = getPromptOrder().filter(entry => ids.has(entry?.identifier) && matchesSearch(entry.identifier));
    if (!entries.length) return;

    const details = document.createElement('details');
    details.id = HOST_ID;
    details.className = 'sgp-prompt-tools';
    const title = document.createElement('summary');
    title.textContent = `收藏（${entries.length}）`;
    details.append(title);
    const rows = document.createElement('ul');
    rows.className = 'sgp-favorite-rows';
    details.append(rows);

    const render = () => {
        rows.replaceChildren();
        if (!details.open) return;
        for (const { identifier } of entries) {
            const prompt = getPromptById(identifier);
            if (!prompt) continue;
            const row = document.createElement('li');
            const name = document.createElement('span');
            name.className = 'sgp-favorite-name';
            name.textContent = prompt.name ?? identifier;
            name.title = name.textContent;
            row.append(name);
            const nativeControls = list.querySelector(`li[data-pm-identifier="${CSS.escape(identifier)}"]`);
            if (isEditAllowed(prompt) && nativeControls) {
                const edit = document.createElement('button');
                edit.type = 'button';
                edit.className = 'menu_button fa-solid fa-pencil';
                edit.setAttribute('aria-label', '编辑收藏条目');
                edit.title = '编辑条目';
                edit.addEventListener('click', () => invokeNativeHandler('handleEdit', nativeControls.querySelector(`.${getPrefix()}prompt_manager_prompt_name`) || nativeControls));
                row.append(edit);
            }
            if (isToggleAllowed(prompt)) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'menu_button fa-solid';
                button.dataset.sgpFavoriteToggle = identifier;
                updateFavoriteToggle(button, getOrderEntry(identifier)?.enabled !== false);
                button.addEventListener('click', () => toggleEntry(identifier, nativeControls));
                row.append(button);
            }
            rows.append(row);
        }
    };
    details.open = !state.collapsed;
    details.addEventListener('toggle', () => {
        if (!details.isConnected) return;
        const current = readFavorites();
        if (current.collapsed !== !details.open) writeFavorites({ ...current, collapsed: !details.open });
        render();
    });
    render();
    list.before(details);
}

function updateFavoriteToggle(button, enabled) {
    button.classList.toggle('fa-toggle-on', enabled);
    button.classList.toggle('fa-toggle-off', !enabled);
    button.title = enabled ? '停用条目' : '启用条目';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', String(enabled));
}

export function refreshFavoriteRow(identifier, prompt) {
    const button = document.querySelector(`[data-sgp-favorite-toggle="${CSS.escape(identifier)}"]`);
    if (button) updateFavoriteToggle(button, getOrderEntry(identifier)?.enabled !== false);
    if (prompt) {
        const row = button?.closest('li');
        const name = row?.querySelector('.sgp-favorite-name');
        if (name) name.title = name.textContent = prompt.name ?? identifier;
    }
}
