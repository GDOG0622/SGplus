import { readHostContext, toast } from '../shared.js';

let backup;
export function chatKey(c) {
    const id = c?.getCurrentChatId?.() ?? c?.chatId;
    const owner = c?.groupId || c?.characters?.[c?.characterId]?.avatar;
    return id && owner ? JSON.stringify([!!c.groupId, owner, id]) : '';
}

export function matchesRead(key, url, init) {
    if (!key || init?.method !== 'POST' || typeof init.body !== 'string') return false;
    try {
        const [group, owner, id] = JSON.parse(key);
        const body = JSON.parse(init.body);
        return group ? url === '/api/chats/group/get' && body.id === id
            : url === '/api/chats/get' && body.avatar_url === owner && body.file_name === id;
    } catch { return false; }
}

function keepCopy(snapshot) {
    try { backup = structuredClone(snapshot); }
    catch { backup = snapshot; }
    const button = document.querySelector('[data-srg-recovery]');
    if (button) {
        button.hidden = false;
        button.textContent = '下载重载前的聊天副本（' + snapshot.messages.length + ' 层）';
    }
}

export function downloadRecovery() {
    if (!backup) return;
    const lines = [backup.header, ...backup.messages].map(item => JSON.stringify(item));
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'application/jsonl' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'SGplus-chat-' + backup.time + '.jsonl';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// Only the read inside the host's reload mutex is protected. Never intercept
// edits, saves or ordinary navigation, and never force-write a chat file.
export function guardReload(host, current = readHostContext) {
    const mutex = host?.reloadChatMutex;
    const original = mutex?.callback;
    if (typeof original !== 'function' || original.__baiBaiToolkitOriginal) return null;
    async function guarded(...args) {
        const c = current();
        const key = chatKey(c);
        if (!key || !(c.chat?.length > 1)) return original.apply(this, args);
        const snapshot = {
            header: { chat_metadata: { ...c.chatMetadata }, user_name: c.name1, character_name: c.name2 },
            messages: c.chat.slice(), time: Date.now(),
        };
        const previous = window.fetch;
        let waiting = true;
        async function protectedFetch(url, init) {
            if (!waiting || !matchesRead(key, url, init) || key !== chatKey(current())) {
                return previous.apply(this, arguments);
            }
            waiting = false;
            let response, rows, failure;
            try {
                response = await previous.apply(this, arguments);
                if (response.ok) {
                    rows = await response.json();
                    // The host consumes json() immediately. Reuse the parsed rows on
                    // the normal path; no stringify/parse pass over a large chat.
                    response.json = async () => rows;
                }
            } catch (error) { failure = error; }
            const same = chatKey(current()) === key;
            const offset = c.groupId && !Object.hasOwn(rows?.[0] ?? {}, 'chat_metadata') ? 0 : 1;
            if (same && (!Array.isArray(rows) || rows.length <= offset)) {
                keepCopy(snapshot);
                toast('聊天重载失败，已保留原记录。请检查连接，可在 SGplus 下载副本。', 'warning');
                return new Response(JSON.stringify([snapshot.header, ...snapshot.messages]), {
                    headers: { 'Content-Type': 'application/json' },
                });
            } else if (same && rows.length - offset < snapshot.messages.length) {
                keepCopy(snapshot);
                toast('聊天重载后楼层减少，已在 SGplus 保留重载前的副本。', 'warning');
            }
            if (failure) throw failure;
            return response;
        }
        window.fetch = protectedFetch;
        try { return await original.apply(this, args); }
        finally {
            waiting = false;
            if (window.fetch === protectedFetch) window.fetch = previous;
        }
    }
    mutex.callback = guarded;
    return () => { if (mutex.callback === guarded) mutex.callback = original; };
}

export function skipTranslation(c, index) {
    const msg = c?.chat?.[index];
    return !!msg && !msg.is_system && c.extensionSettings?.translate?.auto_mode === 'none'
        && !msg.extra?.display_text && !msg.extra?.reasoning_display_text;
}

export function guardTranslation(c) {
    const handlers = c.eventSource?.events?.[c.eventTypes?.MESSAGE_UPDATED];
    if (!Array.isArray(handlers)) return;
    const candidates = handlers.filter(fn => {
        const code = Function.prototype.toString.call(fn);
        return code.includes('shouldTranslateFunction()') && code.includes('await translateFunction(');
    });
    if (candidates.length !== 1) return;
    const [native] = candidates;
    function check(id, ...args) {
        if (!skipTranslation(readHostContext(), id)) return native.call(this, id, ...args);
    }
    handlers[handlers.indexOf(native)] = check;
    return () => {
        const idx = handlers.indexOf(check);
        if (idx >= 0) handlers[idx] = native;
    };
}
