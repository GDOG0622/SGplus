import { readHostContext, toast } from '../shared.js';
import { getScripts, LIST_TARGETS, regexEngine, SCRIPT_TYPES, scopeKeyFor, saveScripts } from '../regex/host.js';
import { readScope } from '../regex/state.js';
import { chatKey } from './guards.js';

export function canBatch(type, c, engine) {
    if (type === SCRIPT_TYPES.GLOBAL) return true;
    if (type === SCRIPT_TYPES.SCOPED) return !c.groupId && c.characterId != null
        && !!engine?.isScopedScriptsAllowed?.(c.characters?.[c.characterId]);
    return !!engine?.isPresetScriptsAllowed?.(engine.getCurrentPresetAPI(), engine.getCurrentPresetName());
}

function paint(container, type, scripts) {
    const scope = readScope(type);
    const totals = new Map();
    let enabled = 0;
    for (const script of scripts) {
        const id = scope.assignments[script.id];
        const count = totals.get(id) ?? [0, 0];
        count[1]++;
        if (!script.disabled) { count[0]++; enabled++; }
        totals.set(id, count);
    }
    const hint = container.querySelector('.sgr-hint');
    if (hint) hint.textContent = hint.textContent.replace(/已启用 \d+ 条/, '已启用 ' + enabled + ' 条');
    for (const group of container.querySelectorAll('[data-sgr-group]')) {
        const [on,total] = totals.get(group.dataset.sgrGroup) ?? [0,0];
        const count = group.querySelector('.pgm-count');
        if (count) count.textContent = on + '/' + total;
        const button = group.querySelector('[data-sgr-toggle-group]');
        if (button) {
            button.title = on ? '停用整组' : '启用整组';
            button.querySelector('i').className = 'fa-solid fa-toggle-' + (on ? 'on' : 'off');
        }
    }
}

async function edit(c, script) {
    const form = window.jQuery(await c.renderExtensionTemplateAsync('regex', 'editor'));
    const fields = {
        scriptName: '.regex_script_name', findRegex: '.find_regex', replaceString: '.regex_replace_string',
        trimStrings: '.regex_trim_strings', substituteRegex: '[name=substitute_regex]',
        minDepth: '[name=min_depth]', maxDepth: '[name=max_depth]',
        disabled: '[name=disabled]', markdownOnly: '[name=only_format_display]',
        promptOnly: '[name=only_format_prompt]', runOnEdit: '[name=run_on_edit]',
    };
    const placements = form.find('[name=replace_position]');
    if (!placements.length || !Object.values(fields).every(sel => form.find(sel).length)) throw Error('regex template');
    for (const [key, sel] of Object.entries(fields)) {
        const field = form.find(sel);
        if (field.is(':checkbox')) field.prop('checked', !!script[key]);
        else field.val(key === 'trimStrings' ? (script.trimStrings || []).join('\n') : (script[key] ?? ''));
    }
    placements.each((_, el) => { el.checked = script.placement?.includes(Number(el.value)); });
    const read = () => {
        const next = { ...script };
        for (const [key, sel] of Object.entries(fields)) {
            const field = form.find(sel);
            const value = field.val();
            if (field.is(':checkbox')) next[key] = field.prop('checked');
            else if (key === 'trimStrings') next[key] = String(value).split('\n').filter(Boolean);
            else if (key === 'substituteRegex') next[key] = Number(value);
            else if (key.endsWith('Depth')) next[key] = value === '' ? null : Number(value);
            else next[key] = value;
        }
        next.placement = placements.toArray().filter(el => el.checked).map(el => Number(el.value));
        return next;
    };
    const test = () => {
        if (!form.find('#regex_test_mode').is(':visible')) return;
        try {
            const result = regexEngine().runRegexScript({ ...read(), disabled: false }, String(form.find('#regex_test_input').val()));
            form.find('#regex_test_output').val(result);
        } catch { form.find('#regex_test_output').val('请检查表达式'); }
    };
    form.find('#regex_test_mode_toggle').on('click', () => { form.find('#regex_test_mode').toggleClass('displayNone'); test(); });
    form.on('input', test);
    const result = await c.callGenericPopup(form, c.POPUP_TYPE.CONFIRM, '', { okButton: '保存', cancelButton: '取消', allowVerticalScrolling: true });
    if (result !== true && result !== 1) return null;
    return read();
}

// A queued write belongs to the original avatar or named preset, even if
// the user changed the selection while another write was still pending.
export async function persistRegexJob(job, api = { getScripts, scopeKeyFor, saveScripts, current: readHostContext }) {
    const { getScripts, scopeKeyFor, saveScripts, current } = api;
    const { type, key, scripts, avatar, manager, name } = job;
    const liveKey = scopeKeyFor(type);
    if (key === liveKey && getScripts(type) === scripts) {
        if (!await saveScripts(type, scripts)) throw Error('save');
    } else if (type === SCRIPT_TYPES.SCOPED && key !== liveKey) {
        const c = current();
        const id = c.characters.findIndex(ch => ch?.avatar === avatar);
        if (id < 0 || c.characters[id].data?.extensions?.regex_scripts !== scripts) throw Error('character changed');
        await c.writeExtensionField(id, 'regex_scripts', scripts);
    } else if (type === SCRIPT_TYPES.PRESET && manager && name && key !== liveKey) {
        if (!manager.getCompletionPresetByName?.(name)) throw Error('preset missing');
        await manager.writePresetExtensionField({ name, path: 'regex_scripts', value: scripts });
    } else {
        // A native import, deletion or reorder can supersede an older pending array.
        throw Error('list replaced');
    }
}

export function quickRegex(host, signal) {
    const pending = new Map();
    let timer, reload, saving, changedChat;
    async function refresh() {
        if (signal.aborted || !changedChat || changedChat !== chatKey(readHostContext())) return;
        if (host?.isGenerating?.() || host?.isChatSaving || host?.reloadChatMutex?.isBusy || document.querySelector('#chat .edit_textarea, #regex_editor_template')) {
            reload = setTimeout(refresh, 700);
            return;
        }
        changedChat = '';
        try { await readHostContext()?.reloadCurrentChat?.(); }
        catch (e) { console.warn('[SGplus] 正则已保存，聊天未刷新', e); }
    }
    function flush() {
        clearTimeout(timer);
        if (saving || !pending.size) return saving;
        const jobs = [...pending.values()];
        pending.clear();
        saving = Promise.all(jobs.map(async job => {
            try {
                await persistRegexJob(job);
            } catch (e) {
                changedChat = '';
                console.warn('[SGplus] 正则保存未完成', e);
                toast('正则列表已变化或保存失败，请检查修改。', 'warning');
            }
        })).finally(() => {
            saving = null;
            if (pending.size) flush();
            else if (!signal.aborted) reload = setTimeout(refresh, 180);
        });
        return saving;
    }
    async function action(event) {
        const el = event.target.closest?.('.regex-toggle-on, .regex-toggle-off, .edit_existing_regex, [data-sgr-toggle-group]');
        if (!el || event.shiftKey || !el.closest('.sgr-shell')) return;
        const target = LIST_TARGETS.find(t => el.closest(t.selector));
        if (!target) return;
        const { type, selector } = target;
        const c = readHostContext(), engine = regexEngine();
        if (!canBatch(type, c, engine)) return;
        const container = el.closest(selector);
        const key = scopeKeyFor(type), scripts = getScripts(type);
        const row = el.closest('.regex-script-label');
        const group = el.dataset.sgrToggleGroup;
        const scope = readScope(type);
        const affected = scripts.filter(s => group ? scope.assignments[s.id] === group : s.id === row?.id);
        const editing = el.matches('.edit_existing_regex');
        if (!affected.length || (editing && (!c.renderExtensionTemplateAsync || !c.callGenericPopup || !window.jQuery))) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (editing) {
            const patch = await edit(c, affected[0]);
            if (!patch) return;
            if (!patch.scriptName?.trim()) return toast('正则名称不能为空', 'warning');
            if (signal.aborted || key !== scopeKeyFor(type) || !getScripts(type).includes(affected[0])) {
                return toast('正则列表已变化，已取消写入', 'warning');
            }
            Object.assign(affected[0], patch);
            const label = row.querySelector('.regex_script_name');
            if (label) label.title = label.textContent = patch.scriptName;
        } else {
            const disabled = affected.some(s => !s.disabled);
            for (const script of affected) script.disabled = disabled;
        }
        for (const script of affected) {
            const box = container.querySelector('#' + CSS.escape(script.id) + ' .disable_regex');
            if (box) box.checked = !!script.disabled;
        }
        paint(container, type, scripts);
        pending.set(key, { key, type, scripts, avatar: c.characters?.[c.characterId]?.avatar,
            manager: type === SCRIPT_TYPES.PRESET ? c.getPresetManager?.() : null,
            name: type === SCRIPT_TYPES.PRESET ? engine.getCurrentPresetName?.() : null });
        changedChat = chatKey(c);
        clearTimeout(timer);
        clearTimeout(reload);
        timer = setTimeout(flush, 550);
    }
    document.addEventListener('click', e => {
        if (!e.target.closest?.('.sgr-shell')) flush();
        void action(e).catch(error => {
            console.warn('[SGplus] 正则快速操作不可用', error);
            toast('快速操作失败，按住 Shift 点击可使用酒馆原生编辑器。', 'warning');
        });
    }, { capture: true, signal });
    document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); }, { signal });
    document.addEventListener('change', e => {
        if (e.target.matches?.('#settings_preset_openai,#main_api')) flush();
    }, { capture: true, signal });
    return () => { clearTimeout(reload); flush(); };
}
