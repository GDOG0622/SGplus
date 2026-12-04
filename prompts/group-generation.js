/** Let SillyTavern build a collection with muted entries treated as disabled. */
export function collectWithMutedGroups(collect, order, mutedIds) {
    const changed = [];
    let collection;
    try {
        for (const entry of order) {
            if (!mutedIds.has(entry?.identifier) || entry.enabled === false) continue;
            changed.push({ entry, enabled: entry.enabled, hadEnabled: Object.hasOwn(entry, 'enabled') });
            entry.enabled = false;
        }
        // When `main` is disabled, SillyTavern supplies its own empty insertion anchor.
        collection = collect();
    } finally {
        for (const { entry, enabled, hadEnabled } of changed) {
            if (hadEnabled) entry.enabled = enabled;
            else delete entry.enabled;
        }
    }

    // SillyTavern also adds system and extension prompts after building the collection.
    const add = collection?.add;
    if (typeof add === 'function') {
        collection.add = function (...prompts) {
            const allowed = prompts.filter(prompt => !mutedIds.has(prompt?.identifier));
            if (allowed.length) return add.apply(this, allowed);
        };
    }
    return collection;
}
