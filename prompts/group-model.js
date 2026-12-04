/** Build one ordered list of loose entries and groups with their own members. */
export function buildPromptBlocks({ groups, assignments }, order) {
    const blocks = [];
    const byGroup = new Map(groups.map(group => [group.id, { type: 'group', id: group.id, group, members: [] }]));
    const seen = new Set();
    for (const entry of order) {
        const id = entry?.identifier;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const block = byGroup.get(assignments[id]);
        if (block) {
            if (!block.members.length) blocks.push(block);
            block.members.push(entry);
        } else {
            blocks.push({ type: 'item', id, group: null, members: [entry] });
        }
    }
    for (const block of byGroup.values()) {
        if (!block.members.length) blocks.push(block);
    }
    return blocks;
}

/** Move entries in the grouped model, then let the caller serialize it once. */
export function movePromptItems(blocks, identifiers, { groupId = '', sibling = '', after = false } = {}) {
    const group = groupId && blocks.find(block => block.type === 'group' && block.id === groupId);
    if (groupId && !group) return false;
    const wanted = new Set(identifiers);
    const siblingBlock = sibling && blocks.find(block => block.members.some(entry => entry.identifier === sibling));
    if (sibling && (!siblingBlock || wanted.has(sibling))) return false;
    const firstSource = blocks.find(block => block.members.some(entry => wanted.has(entry.identifier)));
    if (!firstSource) return false;

    const moved = [];
    for (const block of blocks) {
        block.members = block.members.filter(entry => {
            if (!wanted.has(entry.identifier)) return true;
            moved.push(entry);
            return false;
        });
    }
    if (group) {
        const index = sibling ? group.members.findIndex(entry => entry.identifier === sibling) : -1;
        group.members.splice(index < 0 ? group.members.length : index + Number(after), 0, ...moved);
    } else {
        const anchor = siblingBlock || firstSource;
        const index = blocks.indexOf(anchor) + Number(after || (!sibling && anchor.type === 'group'));
        blocks.splice(index, 0, ...moved.map(entry => ({ type: 'item', id: entry.identifier, group: null, members: [entry] })));
    }
    for (let index = blocks.length - 1; index >= 0; index--) {
        if (blocks[index].type === 'item' && !blocks[index].members.length) blocks.splice(index, 1);
    }
    return true;
}

export function serializePromptBlocks(blocks) {
    const order = [];
    const groups = [];
    const assignments = new Map();
    for (const block of blocks) {
        if (block.group) {
            groups.push(block.group);
            for (const entry of block.members) assignments.set(entry.identifier, block.group.id);
        }
        order.push(...block.members);
    }
    return { order, groups, assignments: Object.fromEntries(assignments) };
}
