import { moveBlockBy, placeBlockAt } from '../blocks.js';
import { normalizeName } from '../grouping.js';
import { clone, context, DISPLAY_NAME, scheduleSave, settings, uid } from '../shared.js';
import { getActiveCharacter, getOrderEntry, getPromptById, getPromptManager, getPromptOrder, saveHostServiceSettings, scheduleHostRender } from './host.js';
import { convertEntryGrouping } from './group-import.js';
import { buildPromptBlocks, movePromptItems, serializePromptBlocks } from './group-model.js';

export const PORTABLE_NAMESPACE = 'sgplus';
export const PORTABLE_FIELD = 'promptEntries';
const BAIBAI_NAMESPACE = 'baibaiToolkit';
const LOOSE_ID = '__loose';

let cache = null;

function chatCompletionSettings() {
    return context?.chatCompletionSettings || context?.oai_settings || null;
}

export function getPresetName() {
    const raw = chatCompletionSettings()?.preset_settings_openai;
    return normalizeName(raw) || '';
}

function extensionsRoot({ create = false } = {}) {
    const oai = chatCompletionSettings();
    if (!oai) return null;
    if (!oai.extensions || typeof oai.extensions !== 'object' || Array.isArray(oai.extensions)) {
        if (!create) return null;
        oai.extensions = {};
    }
    return oai.extensions;
}

function getSavedPreset() {
    // The host lookup requires the original name, including any full-width characters.
    const name = chatCompletionSettings()?.preset_settings_openai;
    if (!name) return null;
    try {
        return context?.getPresetManager?.('openai')?.getCompletionPresetByName?.(name) ?? null;
    } catch {
        return null;
    }
}

function getPresetOrder(preset) {
    const lists = preset?.prompt_order;
    if (!Array.isArray(lists)) return [];
    const manager = getPromptManager();
    const ids = [getActiveCharacter()?.id, manager?.configuration?.promptOrder?.dummyId, 100001];
    for (const id of ids) {
        if (id == null) continue;
        const list = lists.find(item => String(item?.character_id) === String(id));
        if (Array.isArray(list?.order)) return list.order;
    }
    return lists.length === 1 && Array.isArray(lists[0]?.order) ? lists[0].order : [];
}

export function createEmptyState() {
    return {
        version: 2,
        updatedAt: 0,
        groups: [],
        assignments: {},
    };
}

export function normalizePromptState(input) {
    const output = createEmptyState();
    if (!input || typeof input !== 'object') return output;
    output.updatedAt = Number(input.updatedAt) || 0;

    const ids = new Set();
    output.groups = (Array.isArray(input.groups) ? input.groups : [])
        .filter(group => group && typeof group === 'object')
        .map((group, index) => ({
            id: String(group.id || uid('pg')),
            name: String(group.name ?? '').trim() || '未命名分组',
            collapsed: group.collapsed !== false,
            enabled: group.enabled !== false,
            order: Number.isFinite(Number(group.order)) ? Number(group.order) : index,
        }))
        .sort((left, right) => left.order - right.order)
        .filter(group => {
            if (ids.has(group.id)) return false;
            ids.add(group.id);
            return true;
        })
        .map(({ id, name, collapsed, enabled }) => ({ id, name, collapsed, enabled }));

    const source = input.prompts ?? input.assignments;
    if (source && typeof source === 'object' && !Array.isArray(source)) {
        const assignments = new Map();
        for (const [promptId, value] of Object.entries(source)) {
            const groupId = String(input.prompts ? value?.groupId ?? '' : value);
            if (promptId && ids.has(groupId)) assignments.set(promptId, groupId);
        }
        output.assignments = Object.fromEntries(assignments);
    }

    return output;
}

function readCompatibleState(root, savedRoot, order) {
    const baibaiGroups = root?.[BAIBAI_NAMESPACE]?.presetPromptGroups ?? savedRoot?.[BAIBAI_NAMESPACE]?.presetPromptGroups;
    if (baibaiGroups && typeof baibaiGroups === 'object') {
        const state = normalizePromptState(baibaiGroups);
        if (state.groups.length) return state;
    }

    const legacy = convertEntryGrouping(root?.entryGrouping ?? savedRoot?.entryGrouping, order);
    return legacy ? normalizePromptState(legacy) : null;
}

function readPortableState(root) {
    const stored = root?.[PORTABLE_NAMESPACE]?.[PORTABLE_FIELD];
    return stored && typeof stored === 'object' ? stored : null;
}

function readMirrorState(presetName) {
    if (!presetName) return null;
    const stored = settings?.promptGroups?.[presetName];
    return stored && typeof stored === 'object' ? stored : null;
}

/**
 * Resolves the metadata for the active preset.
 *
 * Two copies are kept on purpose: a mirror in the extension settings that is
 * always saved immediately (so nothing is lost when a preset is switched
 * without being saved), and a portable copy inside the preset's own
 * `extensions` field (so groups travel with preset export and import).
 * @returns {{version: number, updatedAt: number, groups: object[], assignments: Record<string, string>}}
 */
export function readState() {
    const presetName = getPresetName();
    const root = extensionsRoot();
    if (cache && cache.presetName === presetName && cache.root === root) return cache.state;

    const livePortable = readPortableState(root);
    const savedPreset = !livePortable ? getSavedPreset() : null;
    const portable = livePortable || readPortableState(savedPreset?.extensions);
    const mirror = readMirrorState(presetName);
    let chosen = null;
    if (portable && mirror) {
        chosen = Number(mirror.updatedAt) > Number(portable.updatedAt) ? mirror : portable;
    } else if (portable || mirror) {
        chosen = portable || mirror;
    } else {
        const liveOrder = getPromptOrder();
        const order = liveOrder.length ? liveOrder : getPresetOrder(savedPreset);
        chosen = readCompatibleState(root, savedPreset?.extensions, order);
    }

    const state = normalizePromptState(chosen);
    cache = { presetName, root, state };
    return state;
}

export function invalidateStateCache() {
    cache = null;
}

/** Drops metadata for a preset that no longer exists. */
export function forgetPreset(presetName) {
    const name = normalizeName(presetName);
    if (!name || !settings?.promptGroups) return;
    delete settings.promptGroups[name];
    if (cache?.presetName === name) cache = null;
    scheduleSave();
}

/** Moves metadata across a rename so groups survive it. */
export function renamePreset(oldName, newName) {
    const from = normalizeName(oldName);
    const to = normalizeName(newName);
    if (!from || !to || from === to || !settings?.promptGroups) return;
    const stored = settings.promptGroups[from];
    if (stored) {
        settings.promptGroups[to] = stored;
        delete settings.promptGroups[from];
    }
    if (cache?.presetName === from) cache.presetName = to;
    scheduleSave();
}

function serializeState(state) {
    return {
        version: state.version,
        updatedAt: state.updatedAt,
        groups: state.groups.map((group, order) => ({ ...group, order })),
        prompts: Object.fromEntries(Object.entries(state.assignments).map(([id, groupId]) => [id, { groupId }])),
    };
}

function writePortableState(root, payload) {
    if (!root) return;
    if (!root[PORTABLE_NAMESPACE] || typeof root[PORTABLE_NAMESPACE] !== 'object' || Array.isArray(root[PORTABLE_NAMESPACE])) {
        root[PORTABLE_NAMESPACE] = {};
    }
    root[PORTABLE_NAMESPACE][PORTABLE_FIELD] = payload;
}

/** The import event runs before the incoming preset is applied. */
export function prepareImportedGroups(preset, presetName) {
    const root = preset?.extensions;
    if (!root || typeof root !== 'object' || Array.isArray(root)) return;
    const native = readPortableState(root);
    const imported = native ? normalizePromptState(native) : readCompatibleState(root, null, getPresetOrder(preset));
    if (!imported) return;

    for (const group of imported.groups) group.collapsed = true;
    // A same-name import replaces the saved preset. Its grouping wins over the old mirror.
    const oldMirror = readMirrorState(normalizeName(presetName));
    imported.updatedAt = Math.max(Date.now(), Number(oldMirror?.updatedAt) || 0, imported.updatedAt);
    writePortableState(root, serializeState(imported));
}

function writeState(presetName, state) {
    const payload = serializeState(state);
    if (presetName && settings?.promptGroups) settings.promptGroups[presetName] = clone(payload);
    writePortableState(extensionsRoot({ create: true }), payload);
    scheduleSave();
}

/**
 * Applies a mutation to the active preset's metadata and persists both copies.
 * @param {(state: object) => void|boolean} mutator returns false to abort the write
 */
export function commit(mutator) {
    const presetName = getPresetName();
    const current = readState();
    const state = clone(current);
    try {
        if (mutator(state) === false) return current;
    } catch (error) {
        console.error(`[${DISPLAY_NAME}] 预设条目分组更新失败`, error);
        return current;
    }
    state.updatedAt = Math.max(Date.now(), current.updatedAt + 1);
    pruneState(state);
    writeState(presetName, state);
    cache = { presetName, root: extensionsRoot(), state };
    return state;
}

/** Removes references to prompts and groups that no longer exist. */
export function pruneState(state) {
    const known = new Set(getPromptOrder().map(entry => entry?.identifier).filter(Boolean));
    if (!known.size) return state;
    const groupIds = new Set(state.groups.map(group => group.id));
    for (const promptId of Object.keys(state.assignments)) {
        if (!known.has(promptId) || !groupIds.has(state.assignments[promptId])) delete state.assignments[promptId];
    }
    return state;
}

export function findGroup(state, groupId) {
    return state.groups.find(group => group.id === groupId) || null;
}

export function getMutedPromptIds(state = readState(), order = getPromptOrder()) {
    const muted = new Set();
    const mutedGroups = new Set(state.groups.filter(group => !group.enabled).map(group => group.id));
    for (const entry of order) {
        if (entry?.identifier && mutedGroups.has(state.assignments[entry.identifier])) muted.add(entry.identifier);
    }
    return muted;
}

export function isPromptMuted(identifier) {
    const state = readState();
    const groupId = state.assignments[identifier];
    return Boolean(groupId && findGroup(state, groupId)?.enabled === false && getOrderEntry(identifier));
}

/**
 * Turns the flat prompt order into the block sequence the list renders.
 *
 * A group is simply a contiguous run of prompts in SillyTavern's own
 * `prompt_order`, positioned where its first member sits. That keeps the native
 * order authoritative: if this extension is ever removed, the order survives
 * and only the grouping is lost.
 * @returns {{type: 'item'|'group', id: string, group?: object, members: {identifier: string, enabled: boolean}[]}[]}
 */
export function buildBlocks(state = readState(), order = getPromptOrder()) {
    return buildPromptBlocks(state, order);
}

/**
 * Rewrites the native order so every group's members sit together, then hands
 * the change to SillyTavern's own save path.
 * @returns {boolean} whether the order actually changed
 */
export function normalizeOrder(state = readState()) {
    const order = getPromptOrder();
    if (!order.length) return false;
    return commitBlocks(buildBlocks(state, order), order, state);
}

/** Moves a whole block (a loose prompt or an entire group) by one position. */
export function moveBlock(blockId, delta) {
    const order = getPromptOrder();
    const next = moveBlockBy(buildBlocks(readState(), order), blockId, delta);
    return next ? commitBlocks(next, order) : false;
}

/** Drops a block before or after another block. */
export function placeBlock(sourceId, targetId, placeAfter = false) {
    const order = getPromptOrder();
    const next = placeBlockAt(buildBlocks(readState(), order), sourceId, targetId, placeAfter);
    return next ? commitBlocks(next, order) : false;
}

function commitBlocks(blocks, order, state = readState()) {
    const next = serializePromptBlocks(blocks);
    const orderChanged = next.order.length !== order.length || next.order.some((entry, index) => entry !== order[index]);
    const groupOrderChanged = next.groups.length !== state.groups.length || next.groups.some((group, index) => group.id !== state.groups[index]?.id);
    const assignmentsChanged = Object.keys(next.assignments).length !== Object.keys(state.assignments).length
        || Object.entries(next.assignments).some(([id, groupId]) => state.assignments[id] !== groupId);

    if (orderChanged) order.splice(0, order.length, ...next.order);
    if (groupOrderChanged || assignmentsChanged) {
        commit(draft => {
            draft.groups = next.groups;
            draft.assignments = next.assignments;
        });
    }
    if (orderChanged || groupOrderChanged || assignmentsChanged) saveHostServiceSettings();
    if (orderChanged || assignmentsChanged) scheduleHostRender();
    return orderChanged || groupOrderChanged || assignmentsChanged;
}

/**
 * Assigns a prompt to a group and repositions it so the group stays contiguous.
 * @param {string} identifier prompt identifier
 * @param {string} groupId target group, or an empty string for "未分组"
 */
export function assignPrompt(identifier, groupId) {
    return assignPrompts([identifier], groupId);
}

export function assignPrompts(identifiers, groupId) {
    const order = getPromptOrder();
    const blocks = buildBlocks(readState(), order);
    return movePromptItems(blocks, identifiers, { groupId }) && commitBlocks(blocks, order);
}

export function movePromptNextTo(identifier, sibling, after, { grouped }) {
    if (!identifier || !sibling || identifier === sibling) return false;
    const order = getPromptOrder();
    if (grouped) {
        const state = readState();
        const blocks = buildBlocks(state, order);
        return movePromptItems(blocks, [identifier], { groupId: state.assignments[sibling] || '', sibling, after })
            && commitBlocks(blocks, order, state);
    }
    const from = order.findIndex(entry => entry?.identifier === identifier);
    const to = order.findIndex(entry => entry?.identifier === sibling);
    if (from < 0 || to < 0) return false;
    const index = to - Number(to > from) + Number(after);
    if (index === from) return false;
    const [entry] = order.splice(from, 1);
    order.splice(index, 0, entry);
    saveHostServiceSettings();
    return true;
}

/** Reorders a prompt inside its own group (or among loose prompts). */
export function movePromptWithin(identifier, delta) {
    const state = readState();
    const order = getPromptOrder();
    const groupId = state.assignments[identifier] || '';
    const siblings = order.filter(entry => (state.assignments[entry?.identifier] || '') === groupId);
    const localIndex = siblings.findIndex(entry => entry?.identifier === identifier);
    const target = localIndex + delta;
    if (localIndex < 0 || target < 0 || target >= siblings.length) return false;
    return movePromptNextTo(identifier, siblings[target].identifier, delta > 0, { grouped: true });
}

export function createGroup(name, promptIds) {
    const label = typeof name === 'string' ? name.trim() : '';
    if (!label || !promptIds.length) return null;
    const state = readState();
    const order = getPromptOrder();
    const displayed = buildBlocks(state, order).flatMap(block => block.members);
    const selected = new Set(promptIds);
    if (!displayed.some(entry => selected.has(entry.identifier))) return null;
    const created = { id: uid('pg'), name: label, collapsed: true, enabled: true };
    const assignments = new Map(Object.entries(state.assignments));
    for (const entry of displayed) {
        if (selected.has(entry.identifier)) assignments.set(entry.identifier, created.id);
    }
    const next = { groups: [...state.groups, created], assignments: Object.fromEntries(assignments) };
    // Retain the position of any unselected prefix of the source group.
    const blocks = buildBlocks(next, displayed).filter(block => block.members.length);
    commitBlocks(blocks, order, state);
    return created;
}

export function renameGroup(groupId, name) {
    const label = normalizeName(name);
    if (!label) return false;
    let ok = false;
    commit(state => {
        const group = findGroup(state, groupId);
        if (!group) return false;
        group.name = label;
        ok = true;
        return true;
    });
    return ok;
}

/** Deletes a group. Its prompts fall back to "未分组"; nothing is removed. */
export function deleteGroup(groupId) {
    let ok = false;
    commit(state => {
        const index = state.groups.findIndex(group => group.id === groupId);
        if (index < 0) return false;
        state.groups.splice(index, 1);
        for (const [promptId, assigned] of Object.entries(state.assignments)) {
            if (assigned === groupId) delete state.assignments[promptId];
        }
        ok = true;
        return true;
    });
    if (ok) scheduleHostRender();
    return ok;
}

export function setGroupCollapsed(groupId, collapsed) {
    commit(state => {
        const group = findGroup(state, groupId);
        if (!group) return false;
        group.collapsed = Boolean(collapsed);
        return true;
    });
}

export function setGroupEnabled(groupId, enabled) {
    commit(state => {
        const group = findGroup(state, groupId);
        if (!group) return false;
        group.enabled = Boolean(enabled);
        return true;
    });
}

export function clearGroups() {
    commit(state => {
        state.groups = [];
        state.assignments = {};
    });
}

/** Names shown in the list, used by the smart-grouping engine. */
export function promptNames(order = getPromptOrder()) {
    const names = new Map();
    for (const entry of order) {
        const prompt = getPromptById(entry?.identifier);
        const name = normalizeName(prompt?.name);
        if (name && !names.has(name)) names.set(name, entry.identifier);
    }
    return names;
}

export const LOOSE_SECTION_ID = LOOSE_ID;
