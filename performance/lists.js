import { readHostContext, toast } from '../shared.js';
import { chatKey } from './guards.js';

export function characterSearch(input, signal) {
    if (!input) return;
    let composing = false, timer, replay = false;
    const send = () => {
        clearTimeout(timer);
        if (!input.isConnected || composing) return;
        replay = true;
        try { input.dispatchEvent(new Event('input', { bubbles: true })); }
        finally { replay = false; }
    };
    const options = { capture: true, signal };
    input.addEventListener('compositionstart', () => { composing = true; clearTimeout(timer); }, options);
    input.addEventListener('compositionend', () => { composing = false; timer = setTimeout(send, 90); }, options);
    input.addEventListener('input', event => {
        if (replay || !event.isTrusted) return;
        clearTimeout(timer);
        if (!input.value && !composing) return;
        event.stopImmediatePropagation();
        if (!composing && !event.isComposing) timer = setTimeout(send, 90);
    }, options);
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
}

// Set hints on the templates before ST assigns the real thumbnail URLs.
export function lazyAvatars() {
    const selectors = '#character_template img, #user_avatar_template img';
    const previous = new Map();
    const apply = img => {
        if (!previous.has(img) && img.closest('#character_template, #user_avatar_template')) {
            previous.set(img, [img.loading, img.decoding]);
        }
        img.loading = 'lazy';
        img.decoding = 'async';
    };
    document.querySelectorAll(selectors + ', #rm_print_characters_block img, #user_avatar_block img, .recentChat .avatar img').forEach(apply);
    const chat = document.getElementById('chat');
    const observer = new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
            if (node.nodeType === 1) node.querySelectorAll('.recentChat .avatar img').forEach(apply);
        }
    });
    if (chat) observer.observe(chat, { childList: true });
    return () => {
        observer.disconnect();
        for (const [img, [loading, decoding]] of previous) Object.assign(img, { loading, decoding });
    };
}

// Keep native selects and values intact. Delay only the expensive Select2 decoration.
export function lazyWorldInfo(signal) {
    const jq = window.jQuery;
    const native = jq?.fn?.select2;
    if (!native || !window.IntersectionObserver) return;
    const pending = new WeakMap();
    function mount(el) {
        const args = pending.get(el);
        if (!args) return;
        pending.delete(el);
        observer.unobserve(el);
        if (!jq(el).data('select2')) native.apply(jq(el), args);
    }
    const observer = new IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting) mount(entry.target);
    }, { rootMargin: '320px' });
    function lazy(...args) {
        const el = this[0];
        // Keyword chips bind click-to-edit to Select2's generated sibling
        // immediately after initialization, so they must stay synchronous.
        if (signal.aborted || !el || this.length !== 1 || !el.matches?.('select:is([name="characterFilter"],[name="triggers"])')
            || !el.closest('.world_entry_edit, .world_entry')) return native.apply(this, args);
        if (typeof args[0] === 'string') {
            if (args[0] === 'destroy' && pending.delete(el)) {
                observer.unobserve(el);
                return this;
            }
            mount(el);
            return native.apply(this, args);
        }
        if (this.data('select2') || (el.isConnected && el.getClientRects().length)) return native.apply(this, args);
        pending.set(el, args);
        observer.observe(el);
        return this;
    }
    Object.assign(lazy, native);
    jq.fn.select2 = lazy;
    for (const type of ['focusin', 'pointerdown']) {
        document.addEventListener(type, e => mount(e.target), { capture: true, signal });
    }
    return () => {
        if (jq.fn.select2 === lazy) jq.fn.select2 = native;
        observer.disconnect();
        document.querySelectorAll('#world_popup_entries_list select').forEach(mount);
    };
}

export function recentChats(host, signal) {
    if (!host?.selectCharacterById || !host.createOrEditCharacter || !host.unshallowCharacter) return;
    let opening = false;
    document.addEventListener('click', async event => {
        const item = event.target.closest?.('.recentChatList .recentChat[data-avatar][data-file]');
        if (!item || item.dataset.group || event.target.closest('button, a, .menu_button')) return;
        const { avatar, file } = item.dataset;
        const id = host.characters.findIndex(c => c?.avatar === avatar);
        if (!file || !avatar || id < 0 || String(host.this_chid) === String(id)
            || host.isChatSaving || host.isGenerating?.() || host.characters[id].chat === file) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (opening) return;
        opening = true;
        const start = chatKey(readHostContext());
        let character, previous;
        try {
            await host.unshallowCharacter(id);
            character = host.characters[id];
            if (signal.aborted || !item.isConnected || character?.avatar !== avatar || start !== chatKey(readHostContext())) return;
            previous = character.chat;
            character.chat = file;
            await host.selectCharacterById(id);
            if (host.characters[host.this_chid] !== character || host.getCurrentChatId() !== file) return;
            host.setActiveCharacter?.(avatar);
            host.saveSettingsDebounced?.();
            const selected = document.getElementById('selected_chat_pole');
            if (selected && document.getElementById('form_create')?.getAttribute('actiontype') === 'editcharacter') {
                selected.value = file;
                await host.createOrEditCharacter(new CustomEvent('newChat'));
            }
        } catch (e) {
            console.warn('[SGplus] 打开最近聊天失败', e);
            toast('最近聊天打开失败，请从角色列表进入。', 'warning');
        } finally {
            if (previous !== undefined && character.chat === file && host.characters[host.this_chid] !== character) character.chat = previous;
            opening = false;
        }
    }, { capture: true, signal });
}

export function chatFiles(signal) {
    const popup = document.getElementById('shadow_select_chat_popup');
    const list = document.getElementById('select_chat_div');
    const search = document.getElementById('select_chat_search');
    if (!list || !popup || !search) return;
    let version = 0;
    const close = new MutationObserver(() => {
        if (popup.style.display === 'none' && list.childElementCount) {
            version++;
            list.replaceChildren();
        }
    });
    close.observe(popup, { attributes: true, attributeFilter: ['style'] });
    search.addEventListener('input', () => version++, { signal });
    document.addEventListener('click', event => {
        if (!event.target.closest?.('#option_select_chat')) return;
        const c = readHostContext();
        const avatar = c.characters?.[c.characterId]?.avatar;
        if (c.groupId || !avatar) return;
        const key = chatKey(c);
        const revision = ++version;
        const current = () => !signal.aborted && revision === version && !search.value
            && key && key === chatKey(readHostContext());
        // Limit interception to the opening click. Search, imports and group chats stay native.
        const original = window.fetch;
        const release = () => { if (window.fetch === fast) window.fetch = original; };
        async function fast(url, init) {
            const full = original.apply(this, arguments);
            if (url !== '/api/chats/search' || window.fetch !== fast) return full;
            release();
            let data;
            try { data = JSON.parse(init?.body); } catch { return full; }
            if (data?.avatar_url !== avatar || data.query || data.group_id) return full;
            const names = original.call(window, '/api/characters/chats', {
                method: 'POST', headers: c.getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar, simple: true }), signal,
            }).then(r => r.ok ? r.json() : null).catch(() => null);
            const first = await Promise.race([names, full.then(() => null)]);
            if (!current() || !Array.isArray(first) || !first.length || !first.every(f => f?.file_name && f.file_id)) return full;
            const preview = first.sort((a,b) => b.file_name.localeCompare(a.file_name)).map(f => ({
                file_name: f.file_id, last_mes: 0, preview_message: '正在加载…', file_size: '…', message_count: '…',
            }));
            // Hide provisional dates before the browser paints. Keep ST's native row actions.
            async function fillPreviews() {
                if (!current()) return;
                const rows = [...list.querySelectorAll('.select_chat_block_wrapper')];
                for (const row of rows) row.querySelector('.chat_messages_date')?.replaceChildren();
                try {
                    const response = await full;
                    if (!response.ok) throw Error(response.statusText);
                    const details = await response.json();
                    if (!current() || !Array.isArray(details)) return;
                    const byName = new Map(details.map(item => [item.file_name, item]));
                    const stamp = row => {
                        const info = byName.get(row.querySelector('.select_chat_block_filename')?.textContent);
                        return Number(c.timestampToMoment?.(info?.last_mes)) || 0;
                    };
                    if (list.scrollTop === 0 && !list.matches(':hover,:focus-within') && rows.every(row => row.parentNode === list)) {
                        const times = new Map(rows.map(row => [row, stamp(row)]));
                        rows.sort((a, b) => times.get(b) - times.get(a));
                        list.append(...rows);
                    }
                    for (const row of rows) {
                        const file = byName.get(row.querySelector('.select_chat_block_filename')?.textContent);
                        const set = (sel, text) => { const node = row.querySelector(sel); if (node) node.textContent = text; };
                        set('.select_chat_block_mes', file?.preview_message ?? '');
                        if (!file) continue;
                        set('.chat_file_size', '(' + file.file_size + ',');
                        set('.chat_messages_num', file.message_count + ' 💬)');
                        set('.chat_messages_date', c.timestampToMoment?.(file.last_mes)?.format('lll') ?? file.last_mes);
                    }
                } catch {
                    if (current()) for (const row of rows) {
                        const node = row.querySelector('.select_chat_block_mes');
                        if (node) node.textContent = '预览加载失败';
                    }
                }
            }
            // ST creates all rows synchronously after awaiting json(). Schedule from
            // that point so a slow body read cannot leave empty previews behind.
            const result = new Response(JSON.stringify(preview), { headers: { 'Content-Type': 'application/json' } });
            result.json = async () => {
                requestAnimationFrame(fillPreviews);
                return preview;
            };
            return result;
        }
        window.fetch = fast;
        setTimeout(release, 0);
    }, { capture: true, signal });
    return () => close.disconnect();
}
