import assert from 'node:assert/strict';
import { cancelScheduledSave, loadSettings, setContext } from '../shared.js';
import { buildBlocks, getMutedPromptIds, invalidateStateCache, normalizePromptState, prepareImportedGroups, readState, setGroupEnabled } from '../prompts/state.js';
import { movePromptItems, serializePromptBlocks } from '../prompts/group-model.js';
import { collectWithMutedGroups } from '../prompts/group-generation.js';
import { normalizeLibrary } from '../prompts/library.js';
import { applyEntryStates, captureEntryStates, normalizeSnapshots } from '../prompts/snapshots.js';
import { normalizeScope } from '../regex/state.js';
import { applyBlocks, buildBlocks as buildBlockModel, moveBlockBy, placeBlockAt } from '../blocks.js';

function withExtensions(extensions) {
    setContext({ chatCompletionSettings: { preset_settings_openai: 'Default', extensions } });
    invalidateStateCache();
}

// --------------------------------------------------------------- normalization
{
    const state = normalizePromptState(null);
    assert.deepEqual(state.groups, [], 'a missing state must normalize to an empty one');
    assert.deepEqual(state.assignments, {});
    assert.equal('favorites' in state, false, 'favorites must remain independent of grouping state');
}

{
    const state = normalizePromptState({
        groups: [
            { id: 'a', name: '  世界观  ' },
            { id: 'a', name: '重复 id 应被丢弃' },
            { id: 'b', name: '', collapsed: false, enabled: false },
            null,
        ],
        assignments: { one: 'a', two: 'b', orphan: 'missing' },
    });
    assert.equal(state.groups.length, 2, 'duplicate group ids must collapse into one');
    assert.equal(state.groups[0].name, '世界观', 'group names must be trimmed');
    assert.equal(state.groups[0].collapsed, true, 'groups must default to collapsed');
    assert.equal(state.groups[1].name, '未命名分组', 'blank group names need a fallback');
    assert.equal(state.groups[1].enabled, false, 'an explicit muted flag must survive');
    assert.deepEqual(state.assignments, { one: 'a', two: 'b' }, 'assignments pointing at missing groups must be dropped');
}

// ------------------------------------------------- 柏宝箱 / legacy compatibility
{
    withExtensions({
        baibaiToolkit: {
            presetPromptGroups: {
                version: 1,
                groups: [
                    { id: 'g1', name: '角色设定', collapsed: false, enabled: false },
                    { id: 'g2', name: '输出格式' },
                ],
                prompts: {
                    charDescription: { groupId: 'g1' },
                    charPersonality: { groupId: 'g1' },
                    main: { groupId: 'nope' },
                },
            },
        },
    });
    const state = readState();
    assert.ok(state, '柏宝箱 metadata must be recognised');
    assert.equal(state.groups.length, 2);
    assert.equal(state.groups[0].name, '角色设定');
    assert.equal(state.groups[0].enabled, false, 'a muted 柏宝箱 group must stay muted');
    assert.equal(state.groups[1].collapsed, true, 'missing collapsed flags default to collapsed');
    assert.deepEqual(state.assignments, { charDescription: 'g1', charPersonality: 'g1' }, 'assignments to unknown groups must be ignored');
}

{
    withExtensions({
        entryGrouping: {
            groups: [{ id: 1, name: '旧分组' }],
            assignments: { alpha: 1, beta: 1, gamma: 99 },
        },
    });
    const state = readState();
    assert.ok(state, 'the older entryGrouping shape must still import');
    assert.equal(state.groups.length, 1);
    assert.equal(state.groups[0].name, '旧分组');
    const groupId = state.groups[0].id;
    assert.deepEqual(state.assignments, { alpha: groupId, beta: groupId });
}

{
    withExtensions({});
    assert.deepEqual(readState().groups, [], 'an empty preset must not invent groups');
}

{
    const extensions = { unrelated: {} };
    const savedGroups = {
        groups: [{ id: 'saved', name: '已保存的组', collapsed: false, enabled: false }],
        prompts: { one: { groupId: 'saved' } },
    };
    const current = { preset_settings_openai: '预设Ａ', extensions };
    setContext({
        chatCompletionSettings: current,
        getPresetManager(apiId) {
            assert.equal(apiId, 'openai');
            return { getCompletionPresetByName(name) {
                assert.equal(name, '预设Ａ', 'the preset manager must receive the exact saved name');
                return { extensions: { baibaiToolkit: { presetPromptGroups: savedGroups } } };
            } };
        },
    });
    invalidateStateCache();
    assert.deepEqual(readState().assignments, { one: 'saved' });
    assert.equal(readState().groups[0].enabled, false);
    current.extensions = { baibaiToolkit: { presetPromptGroups: {
        groups: [{ id: 'live', name: '运行中的组' }], prompts: { two: { groupId: 'live' } },
    } } };
    assert.deepEqual(readState().assignments, { two: 'live' }, 'the live field wins and replacing extension data refreshes the cache');
}

{
    const oldMirror = { updatedAt: Date.now() + 1_000, groups: [{ id: 'old', name: '当前组', collapsed: false }] };
    const current = { preset_settings_openai: 'Default', extensions: { sgplus: { promptEntries: oldMirror } } };
    setContext({ extensionSettings: {}, chatCompletionSettings: current });
    const settings = loadSettings();
    settings.promptGroups.Default = oldMirror;
    invalidateStateCache();
    const incoming = {
        prompt_order: [{ character_id: 100001, order: ['a', 'b', 'c', 'd'].map(identifier => ({ identifier })) }],
        extensions: { entryGrouping: [
            { id: 'range', name: '范围组', startIdentifier: 'c', endIdentifier: 'a', mode: 'exclusive', collapsed: false },
            { id: 'members', name: '成员组', memberIdentifiers: ['b', 'd', 'absent'], enabled: false },
        ] },
    };

    prepareImportedGroups(incoming, 'Default');
    assert.equal(readState().groups[0].collapsed, false, 'preparing an import must not collapse the current preset');
    assert.equal(settings.promptGroups.Default, oldMirror, 'the import may still fail, so the old mirror must remain available');
    current.extensions = incoming.extensions;
    const imported = readState();
    assert.deepEqual(imported.groups.map(group => [group.id, group.collapsed, group.enabled]), [
        ['range', true, true], ['members', true, false],
    ]);
    assert.deepEqual(imported.assignments, { b: 'range', d: 'members' });
    assert.deepEqual(incoming.extensions.entryGrouping[1].memberIdentifiers, ['b', 'd', 'absent']);
}

// ------------------------------------------------------------------ block model
{
    const state = normalizePromptState({
        groups: [{ id: 'g1', name: '一组' }, { id: 'g2', name: '二组' }, { id: 'g3', name: '空组' }],
        assignments: { b: 'g1', d: 'g1', c: 'g2' },
    });
    const order = ['a', 'b', 'c', 'd', 'e'].map(identifier => ({ identifier, enabled: true }));
    const blocks = buildBlocks(state, order);

    assert.deepEqual(
        blocks.map(block => block.id),
        ['a', 'g1', 'g2', 'e', 'g3'],
        'a group must sit where its first member sits, and empty groups go last',
    );
    assert.deepEqual(blocks[1].members.map(entry => entry.identifier), ['b', 'd'], 'group members must be gathered in order');
    assert.equal(blocks[1].type, 'group');
    assert.equal(blocks[0].type, 'item');
    assert.deepEqual(blocks[4].members, [], 'an empty group must still render');

    const flattened = blocks.flatMap(block => block.members.map(entry => entry.identifier));
    assert.deepEqual(flattened, ['a', 'b', 'd', 'c', 'e'], 'flattening blocks must keep every entry exactly once');
    assert.equal(flattened.length, order.length, 'flattening must never drop or duplicate an entry');
}

{
    const state = normalizePromptState({ groups: [], assignments: {} });
    const order = [{ identifier: 'x', enabled: true }, { identifier: 'y', enabled: false }];
    const blocks = buildBlocks(state, order);
    assert.deepEqual(blocks.map(block => block.type), ['item', 'item'], 'with no groups every entry stays a loose block');
}

{
    // A group whose members are scattered must still produce one contiguous block,
    // which is what lets normalizeOrder repair the native order.
    const state = normalizePromptState({
        groups: [{ id: 'g1', name: '散落' }],
        assignments: { a: 'g1', c: 'g1', e: 'g1' },
    });
    const order = ['a', 'b', 'c', 'd', 'e'].map(identifier => ({ identifier, enabled: true }));
    const blocks = buildBlocks(state, order);
    assert.equal(blocks.length, 3, 'scattered members must collapse into a single group block');
    assert.deepEqual(blocks[0].members.map(entry => entry.identifier), ['a', 'c', 'e']);
    assert.deepEqual(blocks.flatMap(block => block.members.map(entry => entry.identifier)), ['a', 'c', 'e', 'b', 'd']);
}

{
    const state = normalizePromptState({
        groups: [{ id: 'one' }, { id: 'two' }],
        assignments: { a: 'one', b: 'one', d: 'two' },
    });
    const order = ['a', 'b', 'c', 'd', 'z'].map(identifier => ({ identifier }));
    order[1].enabled = false;
    const blocks = buildBlocks(state, [...order, order[1], null]);
    assert.equal(movePromptItems(blocks, ['b', 'c'], { groupId: 'two', sibling: 'd', after: true }), true);
    assert.equal(movePromptItems(blocks, ['a'], { sibling: 'z', after: true }), true);
    const result = serializePromptBlocks(blocks);
    assert.deepEqual(result.order.map(entry => entry.identifier), ['d', 'b', 'c', 'z', 'a']);
    assert.deepEqual(result.assignments, { d: 'two', b: 'two', c: 'two' });
    assert.equal(result.order[1], order[1], 'reordering must preserve the original native entry and its switch');
}

{
    const legacy = { version: 1, groups: [{ id: 'one', name: '第一组' }], assignments: { main: 'one' } };
    const extensions = { sgplus: { promptEntries: legacy } };
    const host = { extensionSettings: {}, chatCompletionSettings: { preset_settings_openai: 'Default', extensions } };
    setContext(host);
    const config = loadSettings();
    globalThis.window = { setTimeout };
    invalidateStateCache();
    try {
        assert.equal(readState().assignments.main, 'one');
        setGroupEnabled('one', false);
        const payload = extensions.sgplus.promptEntries;
        assert.equal(payload.version, 2);
        assert.deepEqual(payload.prompts, { main: { groupId: 'one' } });
        assert.deepEqual(config.promptGroups.Default, payload);
        invalidateStateCache();
        const order = [{ identifier: 'main', enabled: true }, { identifier: 'loose', enabled: true }];
        assert.deepEqual([...getMutedPromptIds(readState(), order)], ['main']);
        assert.equal(getMutedPromptIds(readState(), [order[1]]).size, 0);
        setGroupEnabled('one', true);
        assert.equal(getMutedPromptIds(readState(), order).size, 0);
    } finally {
        cancelScheduledSave();
        delete globalThis.window;
    }
}

{
    const order = [
        { identifier: 'main', enabled: true }, { identifier: 'on', enabled: true },
        { identifier: 'off', enabled: false }, { identifier: 'missingFlag' }, { identifier: 'loose', enabled: true },
    ];
    const before = structuredClone(order);
    const muted = new Set(['main', 'on', 'off', 'missingFlag']);
    const collection = collectWithMutedGroups(() => ({
        // The host keeps an empty main entry when disabled for relative inserts.
        entries: order.filter(entry => entry.enabled || entry.identifier === 'main')
            .map(entry => ({ identifier: entry.identifier, content: entry.enabled ? 'prompt text' : '' })),
        add(...entries) { this.entries.push(...entries); },
    }), order, muted);
    collection.add({ identifier: 'on', content: 'reintroduced' }, { identifier: 'extension', content: 'allowed' });
    assert.deepEqual(collection.entries, [
        { identifier: 'main', content: '' }, { identifier: 'loose', content: 'prompt text' },
        { identifier: 'extension', content: 'allowed' },
    ]);
    assert.deepEqual(order, before, 'muting a group cannot rewrite the switches saved on the individual entries');
    assert.throws(() => collectWithMutedGroups(() => { throw new Error('host failure'); }, order, muted), /host failure/);
    assert.deepEqual(order, before, 'the original switches must be restored on a generation failure');
}

// -------------------------------------------------------------- global library
{
    const library = normalizeLibrary(null);
    assert.deepEqual(library.items, [], 'a missing library must normalize to an empty one');
    assert.deepEqual(library.groups, []);
    assert.equal(library.collapsed, true, 'the shelf must start collapsed');
}

{
    // The earliest payloads were a bare array of snippets.
    const library = normalizeLibrary([{ id: 'a', name: '片段', content: '正文' }]);
    assert.equal(library.items.length, 1, 'a bare array of items must still import');
    assert.equal(library.items[0].groupId, null);
}

{
    const library = normalizeLibrary({
        groups: [{ id: 'g1', name: '常用' }, { id: 'g1', name: '重复应丢弃' }],
        items: [
            { id: 'i1', name: '  开场  ', content: 'hello', groupId: 'g1' },
            { id: 'i1', name: '重复 id 应重新编号', content: 'x', groupId: 'g1' },
            { id: 'i3', name: '', content: 42, groupId: 'missing' },
        ],
    });
    assert.equal(library.groups.length, 1, 'duplicate library group ids must collapse');
    assert.equal(library.items.length, 3, 'items must be kept even when their id collides');
    assert.notEqual(library.items[0].id, library.items[1].id, 'colliding item ids must be reassigned');
    assert.equal(library.items[0].name, '开场', 'snippet names must be trimmed');
    assert.equal(library.items[2].name, '未命名条目', 'a blank snippet name needs a fallback');
    assert.equal(library.items[2].content, '42', 'non-string bodies must be coerced to text');
    assert.equal(library.items[2].groupId, null, 'a snippet pointing at a missing folder falls back to ungrouped');
}

// ------------------------------------------------------------ regex group scope
{
    const scope = normalizeScope({
        groups: [{ id: 'r1', name: '  思维链  ' }, { id: 'r1', name: '重复应丢弃' }, { id: 'r2', name: '' }],
        assignments: { a: 'r1', b: 'r2', c: 'gone' },
    });
    assert.equal(scope.groups.length, 2, 'duplicate regex group ids must collapse');
    assert.equal(scope.groups[0].name, '思维链', 'regex group names must be trimmed');
    assert.equal(scope.groups[1].name, '未命名分组');
    assert.equal(scope.groups[0].collapsed, true, 'regex groups must default to collapsed');
    assert.deepEqual(scope.assignments, { a: 'r1', b: 'r2' }, 'assignments to missing groups must be dropped');
}

{
    assert.deepEqual(normalizeScope(null), { groups: [], assignments: {} }, 'a missing scope must normalize to an empty one');
}

// ------------------------------------------------- shared block model utilities
{
    // The same model drives both grouping layers, so exercise it on regex-shaped
    // items too: an id lives on `id` rather than `identifier`.
    const scripts = ['a', 'b', 'c', 'd'].map(id => ({ id, scriptName: id }));
    const groups = [{ id: 'g1', name: '一组' }];
    const assignments = { b: 'g1', d: 'g1' };
    const blocks = buildBlockModel({ items: scripts, idOf: script => script.id, assignments, groups });
    assert.deepEqual(blocks.map(block => block.id), ['a', 'g1', 'c'], 'a regex group sits where its first member sits');

    assert.equal(applyBlocks(blocks, scripts), true, 'applying blocks must rewrite the host array');
    assert.deepEqual(scripts.map(script => script.id), ['a', 'b', 'd', 'c'], 'group members must become contiguous');
    assert.equal(applyBlocks(blocks, scripts), false, 'a second apply must be a no-op');

    const moved = moveBlockBy(blocks, 'g1', -1);
    assert.deepEqual(moved.map(block => block.id), ['g1', 'a', 'c'], 'a block must be able to move up');
    assert.equal(moveBlockBy(blocks, 'g1', -5), null, 'moving past the edge must be refused');
    assert.equal(moveBlockBy(blocks, 'missing', 1), null, 'moving an unknown block must be refused');

    const placed = placeBlockAt(blocks, 'a', 'c', true);
    assert.deepEqual(placed.map(block => block.id), ['g1', 'c', 'a'], 'a block must be able to drop after another');
    assert.equal(placeBlockAt(blocks, 'a', 'a'), null, 'dropping a block on itself must be refused');
}

{
    // Refusing to change the item count is what protects the host array from a
    // partial or duplicated write.
    const items = [{ id: 'a' }, { id: 'b' }];
    const bogus = [{ type: 'item', id: 'a', group: null, members: [items[0]] }];
    assert.equal(applyBlocks(bogus, items), false, 'a block set that would lose an item must be rejected');
    assert.deepEqual(items.map(item => item.id), ['a', 'b'], 'the host array must be left untouched');
}

{
    const order = [
        { identifier: 'a', enabled: true },
        { identifier: 'b', enabled: false },
        { identifier: 'new', enabled: true },
        { identifier: 'protected', enabled: true },
    ];
    const stored = normalizeSnapshots({
        currentVersion: 'v1',
        versions: [
            { id: 'v1', name: ' 闲聊 ', states: { a: false, b: true, missing: true, malformed: 'false' } },
            { id: 'v1', name: '重复', states: { a: true } },
            { id: 'v2', name: '空', states: [] },
        ],
    });
    assert.deepEqual(stored, { currentVersion: 'v1', versions: [
        { id: 'v1', name: '闲聊', states: { a: false, b: true, missing: true } },
    ] });
    assert.equal(applyEntryStates(order, stored.versions[0].states), 2);
    assert.deepEqual(captureEntryStates(order), { a: false, b: true, new: true, protected: true });
    assert.equal(applyEntryStates(order, stored.versions[0].states, {
        exact: true,
        canToggle: identifier => identifier !== 'protected',
    }), 1);
    assert.deepEqual(captureEntryStates(order), { a: false, b: true, new: false, protected: true });
    assert.deepEqual(order.map(entry => entry.identifier), ['a', 'b', 'new', 'protected']);
}

setContext(null);
console.log('prompt-groups.test.mjs: grouping, library, snapshots and regex models verified');
