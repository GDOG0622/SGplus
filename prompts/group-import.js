import { normalizeName } from '../grouping.js';
import { uid } from '../shared.js';

/** Converts the older entryGrouping formats used by compatible presets. */
export function convertEntryGrouping(value, order) {
    if (!value || typeof value !== 'object') return null;
    const definitions = Array.isArray(value) ? value
        : [value.groups, value.entries, value.entryGroups, value.items].find(Array.isArray) ?? [];
    const promptIds = [...new Set(order.map(entry => entry?.identifier).filter(Boolean))];
    const position = new Map(promptIds.map((id, index) => [id, index]));
    const groups = [];
    const assigned = new Map();
    const byLegacyId = new Map();

    for (const definition of definitions) {
        if (!definition) continue;
        const name = normalizeName(typeof definition === 'string' ? definition : definition.name);
        const members = definition.memberIdentifiers;
        const start = position.get(definition.startIdentifier);
        const end = position.get(definition.endIdentifier);
        const exclusive = Number(String(definition.mode).toLowerCase() === 'exclusive');
        const hasRange = start !== undefined && end !== undefined;
        if (!name && !Array.isArray(members) && !hasRange) continue;

        const id = String(definition.id ?? uid('pg'));
        byLegacyId.set(String(definition.id ?? name), id);
        groups.push({ id, name, collapsed: definition.collapsed !== false, enabled: definition.enabled !== false });

        const ids = Array.isArray(members) ? members.map(String)
            : hasRange ? promptIds.slice(Math.min(start, end) + exclusive, Math.max(start, end) + 1 - exclusive) : [];
        for (const promptId of ids) {
            if ((!position.size || position.has(promptId)) && !assigned.has(promptId)) assigned.set(promptId, id);
        }
    }

    for (const [promptId, assignment] of Object.entries(value.assignments ?? value.prompts ?? {})) {
        const legacyId = assignment && typeof assignment === 'object' ? assignment.groupId ?? assignment.group : assignment;
        const id = byLegacyId.get(String(legacyId ?? ''));
        if (promptId && id && (!position.size || position.has(promptId))) assigned.set(promptId, id);
    }
    return groups.length ? { groups, assignments: Object.fromEntries(assigned) } : null;
}
