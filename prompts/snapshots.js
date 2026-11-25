import { clone, confirmAction, context, promptText, settings, toast, uid } from '../shared.js';
import { getPromptById, getPromptManager, getPromptOrder, isToggleAllowed, saveHostServiceSettings, scheduleHostRender } from './host.js';

const HOST_ID = 'sgp-prompt-snapshots';
let busy = false;
let activeName = '';
let selectedId = '';
let expanded = false;
let exact = false;
let generation = 0;

export function normalizeSnapshots(source) {
    const ids = new Set();
    const versions = [];
    for (const item of Array.isArray(source?.versions) ? source.versions : []) {
        const id = typeof item?.id === 'string' ? item.id : '';
        const name = typeof item?.name === 'string' ? item.name.trim() : '';
        if (!id || !name || ids.has(id)) continue;
        if (!item.states || typeof item.states !== 'object' || Array.isArray(item.states)) continue;
        const states = Object.fromEntries(Object.entries(item.states).filter(([, value]) => typeof value === 'boolean'));
        if (!Object.keys(states).length) continue;
        ids.add(id);
        versions.push({ id, name, states });
    }
    return { versions, currentVersion: ids.has(source?.currentVersion) ? source.currentVersion : null };
}

export function captureEntryStates(order) {
    return Object.fromEntries(order.filter(entry => entry?.identifier).map(entry => [entry.identifier, entry.enabled !== false]));
}

export function applyEntryStates(order, states, { exact = false, canToggle = () => true } = {}) {
    let changed = 0;
    for (const entry of order) {
        const identifier = entry?.identifier;
        if (!identifier || !canToggle(identifier)) continue;
        const known = Object.hasOwn(states, identifier);
        if (!known && !exact) continue;
        const enabled = known && states[identifier] === true;
        if (enabled === (entry.enabled !== false)) continue;
        entry.enabled = enabled;
        changed++;
    }
    return changed;
}

function currentPreset() {
    const manager = context?.getPresetManager?.('openai');
    const name = getPromptManager()?.serviceSettings?.preset_settings_openai;
    const preset = name && manager?.getCompletionPresetByName?.(name);
    return preset && typeof manager.savePreset === 'function' ? { manager, name, preset } : null;
}

function readVersions(preset) {
    // Preset Transfer stores its saved versions under extensions.entryStates.
    return normalizeSnapshots(preset?.extensions?.sgplus?.entryStates ?? preset?.extensions?.entryStates);
}

function canToggle(identifier) {
    const prompt = getPromptById(identifier);
    return Boolean(prompt && isToggleAllowed(prompt));
}

function setPresetSnapshots(target, snapshot) {
    if (!target.extensions || typeof target.extensions !== 'object' || Array.isArray(target.extensions)) target.extensions = {};
    if (!target.extensions.sgplus || typeof target.extensions.sgplus !== 'object' || Array.isArray(target.extensions.sgplus)) target.extensions.sgplus = {};
    target.extensions.sgplus.entryStates = snapshot;
}

async function saveVersions(source, snapshot, { version, restoreExact } = {}) {
    const activeGeneration = generation;
    const draft = clone(source.preset);
    setPresetSnapshots(draft, snapshot);
    const characterId = getPromptManager()?.activeCharacter?.id;
    const storedOrder = draft.prompt_order?.find(item => item?.character_id === characterId)?.order;
    if (version && Array.isArray(storedOrder)) {
        applyEntryStates(storedOrder, version.states, { exact: restoreExact, canToggle });
    }
    await source.manager.savePreset(source.name, draft, { skipUpdate: true });
    const stored = source.manager.getCompletionPresetByName(source.name);
    if (stored === source.preset) {
        setPresetSnapshots(stored, snapshot);
        if (version && Array.isArray(storedOrder)) {
            const liveStoredOrder = stored.prompt_order?.find(item => item?.character_id === characterId)?.order;
            if (Array.isArray(liveStoredOrder)) {
                const writtenStates = captureEntryStates(storedOrder);
                applyEntryStates(liveStoredOrder, writtenStates);
            }
        }
    }
    if (generation !== activeGeneration || currentPreset()?.preset !== source.preset) return;
    const host = getPromptManager();
    setPresetSnapshots(host.serviceSettings, clone(snapshot));
    if (version) {
        const changed = applyEntryStates(getPromptOrder(), version.states, { exact: restoreExact, canToggle });
        if (changed) scheduleHostRender(0);
        toast(`已应用“${version.name}”，更新 ${changed} 个条目开关`, 'success');
    }
    saveHostServiceSettings();
}

async function runAction(action) {
    const source = currentPreset();
    if (!source || busy) return;
    const start = generation;
    const state = readVersions(source.preset);
    const selected = state.versions.find(item => item.id === selectedId);
    const restoreExact = exact;
    busy = true;
    refreshSnapshots();
    try {
        if (action === 'save' || action === 'rename') {
            if (action === 'rename' && !selected) return;
            const value = await promptText(action === 'save' ? '保存条目开关状态' : '重命名状态', '请输入状态名称', selected?.name ?? '');
            const name = String(value ?? '').trim();
            if (!name) return;
            if (generation !== start || currentPreset()?.preset !== source.preset || !settings?.promptSnapshots) return;
            if (state.versions.some(item => item.name === name && (action === 'save' || item.id !== selected.id))) {
                toast('已有同名状态', 'warning');
                return;
            }
            if (action === 'save') {
                const states = captureEntryStates(getPromptOrder());
                if (!Object.keys(states).length) return;
                const version = { id: uid('ps'), name, states };
                state.versions.push(version);
                state.currentVersion = version.id;
                await saveVersions(source, state);
                if (generation === start) selectedId = version.id;
            } else {
                selected.name = name;
                await saveVersions(source, state);
            }
            toast(action === 'save' ? '条目开关状态已保存' : '状态已重命名', 'success');
        } else if (selected && action === 'apply') {
            state.currentVersion = selected.id;
            await saveVersions(source, state, { version: selected, restoreExact });
        } else if (selected && action === 'delete') {
            if (!await confirmAction('删除条目状态', `删除“${selected.name}”？`)) return;
            if (generation !== start || currentPreset()?.preset !== source.preset || !settings?.promptSnapshots) return;
            state.versions = state.versions.filter(item => item !== selected);
            if (state.currentVersion === selected.id) state.currentVersion = null;
            await saveVersions(source, state);
            toast('状态已删除', 'success');
        }
    } catch (error) {
        console.error('[SGplus] 条目状态操作失败', error);
        toast('条目状态操作失败，请检查连接后重试', 'error');
    } finally {
        busy = false;
        refreshSnapshots();
    }
}

function createPanel(list) {
    const details = document.createElement('details');
    details.id = HOST_ID;
    details.className = 'sgp-prompt-tools';
    details.open = expanded;
    details.innerHTML = `
        <summary>条目开关状态</summary>
        <div class="sgp-snapshot-actions">
            <select aria-label="保存的条目开关状态"></select>
            <button type="button" class="menu_button" data-sgp-snapshot="apply">应用</button>
            <button type="button" class="menu_button" data-sgp-snapshot="save">保存当前</button>
            <button type="button" class="menu_button" data-sgp-snapshot="rename">重命名</button>
            <button type="button" class="menu_button" data-sgp-snapshot="delete">删除</button>
        </div>
        <label class="checkbox_label"><input type="checkbox">同时停用状态中未记录的条目</label>
    `;
    details.addEventListener('toggle', () => { expanded = details.open; });
    details.querySelector('select').addEventListener('change', event => {
        selectedId = event.target.value;
        refreshSnapshots();
    });
    details.querySelector('input').checked = exact;
    details.querySelector('input').addEventListener('change', event => { exact = event.target.checked; });
    details.querySelectorAll('[data-sgp-snapshot]').forEach(button => {
        button.addEventListener('click', () => void runAction(button.dataset.sgpSnapshot));
    });
    list.before(details);
    return details;
}

export function refreshSnapshots() {
    const list = getPromptManager()?.listElement;
    const source = settings?.enabled && settings.promptSnapshots && list?.isConnected ? currentPreset() : null;
    const existing = document.getElementById(HOST_ID);
    if (!source) {
        existing?.remove();
        return;
    }
    if (existing && existing.parentElement !== list.parentElement) existing.remove();
    const panel = existing?.isConnected ? existing : createPanel(list);
    const state = readVersions(source.preset);
    if (source.name !== activeName) {
        selectedId = state.currentVersion ?? '';
        activeName = source.name;
    }
    const select = panel.querySelector('select');
    const optionsMatch = select.options.length === state.versions.length + 1
        && state.versions.every((item, index) => select.options[index + 1].value === item.id && select.options[index + 1].text === item.name);
    if (!optionsMatch) select.replaceChildren(new Option('选择已保存状态', ''), ...state.versions.map(item => new Option(item.name, item.id)));
    const value = state.versions.some(item => item.id === selectedId) ? selectedId : '';
    if (select.value !== value) select.value = value;
    select.disabled = busy || !state.versions.length;
    for (const button of panel.querySelectorAll('[data-sgp-snapshot]')) {
        button.disabled = busy || (button.dataset.sgpSnapshot === 'save' ? !getPromptOrder().length : !select.value);
    }
}

export function resetSnapshots() {
    generation++;
    activeName = '';
    selectedId = '';
}

export function removeSnapshots() {
    resetSnapshots();
    document.getElementById(HOST_ID)?.remove();
}
