import { readHostContext, settings } from '../shared.js';

const injected = new Set(['chatHistory', 'worldInfoBefore', 'worldInfoAfter', 'charDescription',
    'charPersonality', 'scenario', 'personaDescription', 'dialogueExamples']);

export function presetTotal(order, counts, muted = new Set(), complete = false) {
    let sum = 0;
    for (const entry of order) {
        const id = entry?.identifier;
        if (!id || entry.enabled === false || muted.has(id) || injected.has(id)) continue;
        // A completed dry run omits empty prompts and inactive injection triggers.
        const value = complete && !Object.hasOwn(counts, id) ? 0 : counts[id];
        if (value == null || !Number.isFinite(Number(value))) return null;
        sum += Number(value);
    }
    return Math.round(sum);
}

export function tokenKey(manager, order, muted, c) {
    const s = manager.serviceSettings;
    const prompts = new Map((s.prompts || []).map(p => [p.identifier, p]));
    return JSON.stringify([s.preset_settings_openai, s.chat_completion_source, c.getChatCompletionModel?.(),
        c.getTokenizerModel?.(), s.openai_max_context, s.openai_max_tokens, c.chatId, c.characterId, c.groupId,
        c.chat?.length, c.chat?.at(-1)?.mes, order.map(e => [e.identifier, e.enabled, muted.has(e.identifier), prompts.get(e.identifier)])]);
}

let queue;
export function scheduleTokens(delay = 1000, invalidate = false) {
    if (!queue || !settings?.enabled || !settings.tokenRefresh) return false;
    queue.request(delay, invalidate);
    return true;
}

export function tokenLabel(order, counts, muted) {
    if (queue?.pending) return '计算中';
    const total = presetTotal(order, queue?.estimate ?? counts, muted, !!queue?.complete);
    return total === null ? '待计算' : (queue?.estimate ? '约 ' : '') + total;
}

function paint(manager, order, muted, counts, estimate) {
    const list = manager.listElement;
    if (!list) return;
    const header = list.querySelector('.sgp-token-total');
    if (header) header.textContent = '预设总 Token: ' + tokenLabel(order, counts, muted);
    for (const row of list.querySelectorAll('li[data-pm-identifier]')) {
        const cell = row.querySelector('.prompt_manager_prompt_tokens');
        if (!cell) continue;
        const id = row.dataset.pmIdentifier;
        const value = muted.has(id) ? '-' : counts[id] || '-';
        const label = String(value);
        if (cell.dataset.pmTokens === label) continue;
        cell.dataset.pmTokens = label;
        const last = cell.lastChild;
        if (last?.nodeType === 3) last.nodeValue = label;
        else cell.append(label);
    }
    const total = manager.containerElement?.querySelector('.completion_prompt_manager_header [data-i18n="Total Tokens:"]')?.nextSibling;
    if (!estimate && total?.nodeType === 3) total.nodeValue = ' ' + manager.tokenUsage + ' ';
}

export function installTokens(manager, mutedIds, host) {
    if (!manager?.tryGenerate || !manager.tokenHandler || !manager.renderDebounced) return;
    const native = manager.renderDebounced;
    const scope = new AbortController();
    const cache = new Map();
    let timer, revision = 0, active = false, lastKey, lastCounts, pending = false, estimate;
    const visible = () => !document.hidden && !!manager.containerElement?.getClientRects().length;
    const order = () => manager.getPromptOrderForCharacter(manager.activeCharacter) || [];
    const key = () => tokenKey(manager, order(), mutedIds(), readHostContext());
    const retry = delay => { clearTimeout(timer); timer = setTimeout(run, delay); };
    function request(delay, invalidate) {
        if (invalidate) lastKey = undefined;
        revision++;
        pending = true;
        estimate = undefined;
        const header = manager.listElement?.querySelector('.sgp-token-total');
        if (header) header.textContent = '预设总 Token: 计算中';
        retry(delay);
    }
    async function run() {
        if (!pending || active || scope.signal.aborted) return;
        hidden = !visible();
        if (hidden) return;
        const c = readHostContext();
        if (!c || (c.mainApi && c.mainApi !== 'openai')) return;
        if (host?.isGenerating?.() || manager.listElement?.querySelector('.sgp-dragging,.ui-sortable-helper')) return retry(550);
        const current = revision;
        active = true;
        try {
            const signature = key();
            const staticOnly = c.characterId == null || !c.characters?.[c.characterId];
            let counts = lastCounts;
            if (lastKey !== signature) {
                if (staticOnly) {
                    counts = {};
                    const muted = mutedIds();
                    for (const entry of order()) {
                        const id = entry.identifier;
                        if (entry.enabled === false || injected.has(id) || muted.has(id)) continue;
                        if (scope.signal.aborted || current !== revision) return;
                        if (host?.isGenerating?.() || !visible()) { retry(550); return; }
                        const text = manager.getPromptById(id)?.content || '';
                        const idKey = JSON.stringify([c.getTokenizerModel?.(), c.getChatCompletionModel?.(), text]);
                        if (!cache.has(idKey)) {
                            const value = text ? await c.getTokenCountAsync(text, 0) : 0;
                            if (current !== revision || scope.signal.aborted) return;
                            if (cache.size >= 256) cache.delete(cache.keys().next().value);
                            cache.set(idKey, value);
                        }
                        counts[id] = cache.get(idKey);
                    }
                } else {
                    await manager.tryGenerate();
                    counts = { ...manager.tokenHandler.getCounts() };
                }
            }
            if (scope.signal.aborted || current !== revision) return;
            if (key() !== signature) return request(250, true);
            lastKey = signature;
            lastCounts = counts;
            pending = false;
            estimate = staticOnly ? counts : undefined;
            paint(manager, order(), mutedIds(), counts, staticOnly);
        } catch (error) {
            if (!scope.signal.aborted && current === revision) {
                pending = false;
                lastKey = undefined;
                console.warn('[SGplus] 使用酒馆原生 Token 刷新', error);
                native.call(manager);
            }
        } finally {
            active = false;
            if (!scope.signal.aborted && current !== revision && pending) retry(300);
        }
    }
    // Host requests can include edits to older messages or world info; never use
    // our last signature to suppress those refreshes.
    function deferred(...args) {
        if (!settings.enabled || !settings.tokenRefresh) return native.apply(this, args);
        request(1000, true);
    }
    manager.renderDebounced = deferred;
    let hidden = !visible();
    const wake = () => {
        if (!pending) return;
        const wasHidden = hidden;
        hidden = !visible();
        if (wasHidden && !hidden) retry(100);
    };
    const observer = window.IntersectionObserver && new IntersectionObserver(wake);
    const opener = window.ResizeObserver && new ResizeObserver(wake);
    if (manager.containerElement) opener?.observe(manager.containerElement);
    if (manager.containerElement) observer?.observe(manager.containerElement);
    document.addEventListener('visibilitychange', wake, { signal: scope.signal });
    document.addEventListener('transitionend', wake, { signal: scope.signal });
    queue = { request, get complete() { return lastKey !== undefined; }, get pending() { return pending; }, get estimate() { return estimate; } };
    request(250, true);
    return () => {
        scope.abort();
        revision++;
        clearTimeout(timer);
        observer?.disconnect();
        opener?.disconnect();
        if (manager.renderDebounced === deferred) manager.renderDebounced = native;
        queue = null;
    };
}
