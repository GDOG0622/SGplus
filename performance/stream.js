import { readHostContext } from '../shared.js';
import { connectRegexHost, regexEngine } from '../regex/host.js';

export function richDisplay(script) {
    return !!script?.markdownOnly && !script.disabled && script.placement?.includes(2)
        && typeof script.replaceString === 'string' && script.replaceString.includes('```');
}

// ST supplies cumulative text. Limit intermediate paints, never the final frame.
// Do not mutate the user's regex definitions or change prompt construction.
export function limitPaints(processor, now = () => performance.now()) {
    const original = processor.onProgressStreaming;
    let last = -Infinity;
    if (typeof original !== 'function') return () => {};
    function progress(id, text, final, ...extra) {
        const time = now();
        if (!final && !this.isFinished && !this.isStopped && id === this.messageId
            && time - last < (text.length > 3000 ? 140 : 75)) return Promise.resolve();
        last = time;
        return original.call(this, id, text, final, ...extra);
    }
    processor.onProgressStreaming = progress;
    return () => { if (processor.onProgressStreaming === progress) processor.onProgressStreaming = original; };
}

export async function streamPaint(signal, host) {
    if (!await connectRegexHost() || signal.aborted) return;
    const engine = regexEngine();
    const c = readHostContext();
    const events = c.eventTypes;
    let active, undo, skipped;
    const bridge = '__baibaokuRegexBridge';
    const supported = String(engine.getRegexedString).includes(bridge);
    const prior = window[bridge];
    if (supported && prior?.beforeScript) return;
    if (supported) {
        const handler = { installed: true, version: 1, beforeScript(script, text, info) {
            if (info?.isMarkdown !== true || info.isPrompt || info.depth !== 0 ||
                info.placement !== engine.regex_placement.AI_OUTPUT || !richDisplay(script)) return;
            const ctx = host ?? readHostContext();
            const p = ctx.streamingProcessor;
            const message = ctx.chat[p?.messageId];
            if (!message || p.isFinished || p.isStopped || message.name !== info.characterOverride) return;
            skipped = { p, message };
            return text;
        } };
        window[bridge] = handler;
        undo = () => {
            if (window[bridge] !== handler) return;
            if (prior === undefined) delete window[bridge];
            else window[bridge] = prior;
        };
    }
    function begin() {
        const p = (host ?? readHostContext())?.streamingProcessor;
        if (!p || p === active || p.type === 'impersonate') return;
        undo?.();
        undo = null;
        active = p;
        if (engine.getRegexScripts?.({ allowedOnly: true })?.some(richDisplay)) undo = limitPaints(p);
    }
    function finish() {
        if (!supported) { undo?.(); undo = active = null; }
        const pending = skipped;
        skipped = null;
        if (pending?.p.isStopped && readHostContext()?.chat[pending.p.messageId] === pending.message) {
            c.updateMessageBlock?.(pending.p.messageId, pending.message);
        }
    }
    const handlers = [[events.GENERATION_ENDED, finish], [events.CHAT_CHANGED, finish]];
    if (!supported) handlers.push([events.STREAM_TOKEN_RECEIVED, begin]);
    for (const [type, handler] of handlers) if (type) c.eventSource.on(type, handler);
    signal.addEventListener('abort', () => {
        for (const [type, handler] of handlers) if (type) c.eventSource.removeListener(type, handler);
        undo?.();
    }, { once: true });
}
