import { readHostContext, settings } from '../shared.js';
import { getPromptManager } from '../prompts/host.js';
import { getMutedPromptIds } from '../prompts/state.js';
import { guardReload, guardTranslation, downloadRecovery } from './guards.js';
import { characterSearch, chatFiles, lazyAvatars, lazyWorldInfo, recentChats } from './lists.js';
import { quickRegex } from './regex.js';
import { streamPaint } from './stream.js';
import { installTokens } from './tokens.js';

const options = {
    tokenRefresh: ['合并预设 Token 计算', '启用预设条目分组后生效。连续操作结束 1 秒后更新，隐藏面板时暂缓。总数只计算预设本身。'],
    regexQuick: ['正则快速编辑和开关', '启用正则分组后生效。连续修改合并保存，Shift 点击可用原生操作。'],
    protectChat: ['防止重载时丢失聊天', '读空或读取失败时恢复内存中的原聊天。若记录变短，可在这里下载本次副本。'],
    longChat: ['长聊天滚动优化', '屏幕外的旧楼层暂缓绘制，保留占位高度。'],
    streamPaint: ['流式美化优化', '有柏宝库接口时延后执行美化正则，否则降低重型美化的中间刷新频率。'],
    worldList: ['世界书按需加载', '推迟初始化下拉菜单，减少屏幕外条目的绘制。'],
    avatarLazy: ['头像按需加载', '延后加载角色、用户和最近聊天列表的屏幕外头像。'],
    characterSearch: ['优化角色搜索', '拼音输入完成后再搜索，合并连续输入。'],
    recentDirect: ['最近聊天直达', '直接进入选中的单人聊天，跳过上次聊天的渲染。'],
    chatFiles: ['聊天文件列表加速', '先显示文件名，异步补充预览，关闭后释放列表。'],
    translationGuard: ['跳过无效翻译更新', '关闭自动翻译且没有翻译缓存时，跳过翻译插件的重复处理。'],
};
export function performanceControls() {
    return '<div class="srg-settings-group-title">性能优化</div>' +
        Object.entries(options).map(([key, [label, hint]]) =>
            `<label class="checkbox_label" title="${hint}"><input type="checkbox" data-srg-setting="${key}"><span>${label}</span></label>`
        ).join('') +
        '<button type="button" class="menu_button" data-srg-recovery hidden>下载聊天副本</button>' +
        '<small data-srg-performance-note></small>';
}

const live = new Map();
let host, generation = 0;
const features = {
    tokenRefresh: () => installTokens(getPromptManager(), () => settings.enhancePromptEntries ? getMutedPromptIds() : new Set(), host),
    regexQuick: signal => quickRegex(host, signal),
    protectChat: () => guardReload(host),
    streamPaint: signal => { void streamPaint(signal, host).catch(report); },
    worldList: signal => lazyWorldInfo(signal),
    avatarLazy: () => lazyAvatars(),
    characterSearch: signal => characterSearch(document.getElementById('character_search_bar'), signal),
    recentDirect: signal => recentChats(host, signal),
    chatFiles: signal => chatFiles(signal),
    translationGuard: () => guardTranslation(readHostContext()),
    longChat: () => {},
};
function report(error) { console.warn('[SGplus] 性能优化未启用，保留原生行为', error); }
function stop(key) {
    const item = live.get(key);
    if (!item) return;
    live.delete(key);
    item.controller.abort();
    try { item.undo?.(); } catch (error) { report(error); }
}

export function syncPerformance() {
    if (host === undefined) return;
    for (const [key, install] of Object.entries(features)) {
        const enabled = settings.enabled && settings[key]
            && (key !== 'regexQuick' || settings.enhanceRegex)
            && (key !== 'tokenRefresh' || settings.enhancePromptEntries);
        document.documentElement.classList.toggle('srg-' + key, !!enabled);
        if (!enabled) { stop(key); continue; }
        if (live.has(key)) continue;
        const controller = new AbortController();
        try {
            const undo = install(controller.signal);
            if (!undo && ['tokenRefresh','translationGuard','protectChat'].includes(key)) continue;
            live.set(key, { controller, undo });
        } catch (error) { controller.abort(); report(error); }
    }
    const note = document.querySelector('[data-srg-performance-note]');
    if (note) note.textContent = settings.enabled && settings.protectChat && !live.has('protectChat')
        ? '未接管聊天重载。请检查酒馆版本或其他插件的防丢档功能。' : '';
}

export async function initPerformance() {
    const session = ++generation;
    const url = new URL(import.meta.url);
    const root = url.pathname.indexOf('/scripts/');
    let script = null;
    try {
        if (root !== -1) {
            url.pathname = url.pathname.slice(0, root) + '/script.js';
            script = await import(/* webpackIgnore: true */ url.href);
        }
    } catch (error) { report(error); }
    if (session !== generation) return;
    host = script;
    const ctx = readHostContext();
    const ready = ctx.eventTypes?.APP_READY;
    if (ready) ctx.eventSource?.once?.(ready, () => { if (session === generation) syncPerformance(); });
    syncPerformance();
}
export function cleanupPerformance() {
    generation++;
    for (const key of Object.keys(features)) {
        stop(key);
        document.documentElement.classList.remove('srg-' + key);
    }
    host = undefined;
}
export { downloadRecovery };
