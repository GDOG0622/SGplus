import { settings, toast } from '../shared.js';

const SOURCE_ID = 'completion_prompt_manager_popup_entry_form_prompt';
const POPUP_SELECTOR = '#completion_prompt_manager_popup';
const SOURCE_SELECTOR = `textarea#${SOURCE_ID}, textarea.maximized_textarea[data-for="${SOURCE_ID}"]`;
const editors = new Map();
let observer = null;
let loadModules = null;
let refreshQueued = false;
let failed = false;

function mountEditor(source, cm) {
    const wrapper = document.createElement('div');
    wrapper.className = 'sgp-code-editor';
    wrapper.classList.toggle('sgp-code-editor-maximized', source.classList.contains('maximized_textarea'));
    source.after(wrapper);

    const value = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    const previousValue = Object.getOwnPropertyDescriptor(source, 'value');
    const editable = new cm.Compartment();
    const accessibility = cm.EditorView.contentAttributes.of({
        'aria-label': '提示词内容',
        spellcheck: 'false',
        autocapitalize: 'off',
    });
    const editability = () => [
        cm.EditorState.readOnly.of(source.disabled || source.readOnly),
        cm.EditorView.editable.of(!source.disabled && !source.readOnly),
    ];
    const createState = doc => cm.EditorState.create({
        doc,
        extensions: [
            accessibility,
            editable.of(editability()),
            cm.lineNumbers(),
            cm.drawSelection(),
            cm.EditorView.lineWrapping,
            cm.history(),
            cm.search({ top: true }),
            cm.keymap.of([...cm.searchKeymap, ...cm.defaultKeymap, ...cm.historyKeymap]),
            cm.EditorView.updateListener.of(update => {
                if (!update.docChanged) return;
                value.set.call(source, update.state.doc.toString());
                source.dispatchEvent(new Event('input', { bubbles: true }));
            }),
        ],
    });
    let view;
    try {
        view = new cm.EditorView({ state: createState(source.value), parent: wrapper });
        Object.defineProperty(source, 'value', {
            configurable: true,
            get() { return value.get.call(source); },
            set(next) {
                value.set.call(source, next);
                const doc = value.get.call(source);
                if (doc !== view.state.doc.toString()) view.setState(createState(doc));
            },
        });
        const hadFocus = document.activeElement === source;
        source.classList.add('sgp-code-source');
        if (hadFocus && !source.disabled) view.focus();
        editors.set(source, {
            update() { view.dispatch({ effects: editable.reconfigure(editability()) }); },
            remove() {
                if (previousValue) Object.defineProperty(source, 'value', previousValue);
                else delete source.value;
                source.classList.remove('sgp-code-source');
                if (view.hasFocus && source.isConnected && !source.disabled) source.focus();
                view.destroy();
                wrapper.remove();
            },
        });
    } catch (error) {
        view?.destroy();
        wrapper.remove();
        throw error;
    }
}

function queueRefresh() {
    if (refreshQueued || failed || !observer) return;
    refreshQueued = true;
    queueMicrotask(async () => {
        refreshQueued = false;
        if (!observer) return;
        const session = observer;
        for (const [source, editor] of editors) {
            if (source.isConnected) continue;
            editor.remove();
            editors.delete(source);
        }
        const sources = [...document.querySelectorAll(SOURCE_SELECTOR)].filter(source => (
            !editors.has(source) && source.getClientRects().length
        ));
        if (!sources.length) return;
        try {
            loadModules ??= import('../vendor/codemirror.js');
            const cm = await loadModules;
            if (session !== observer) return;
            for (const source of sources) {
                if (!editors.has(source) && source.isConnected && source.getClientRects().length) mountEditor(source, cm);
            }
        } catch (error) {
            failed = true;
            console.warn('[SGplus] CodeMirror 无法加载，已恢复原生编辑器', error);
            toast('CodeMirror 加载失败，已恢复原生编辑器', 'warning');
            removePromptEditor();
        }
    });
}

export function refreshPromptEditor() {
    if (!settings?.enabled || !settings.promptCodeMirror) {
        removePromptEditor();
        failed = false;
        return;
    }
    if (observer || failed) return;
    observer = new MutationObserver(mutations => {
        if (mutations.some(mutation => {
            if (mutation.type === 'attributes') {
                if (mutation.target.matches(SOURCE_SELECTOR)) {
                    if (mutation.attributeName === 'disabled' || mutation.attributeName === 'readonly') editors.get(mutation.target)?.update();
                    return true;
                }
                return Boolean(mutation.target.closest(POPUP_SELECTOR) || mutation.target.matches('dialog'));
            }
            const touchesEditor = node => node.nodeType === 1 && (node.matches(SOURCE_SELECTOR) || node.querySelector(SOURCE_SELECTOR));
            return [...mutation.addedNodes, ...mutation.removedNodes].some(touchesEditor);
        })) queueRefresh();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'open', 'disabled', 'readonly'] });
    queueRefresh();
}

export function removePromptEditor() {
    observer?.disconnect();
    observer = null;
    for (const editor of editors.values()) editor.remove();
    editors.clear();
}
