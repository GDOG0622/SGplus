import assert from 'node:assert/strict';
import { bindGlobalRowMenuDismissal } from '../prompts/list.js';
import { bindPromptDrag, cancelPromptDrag } from '../prompts/drag.js';
import { buildPromptBlocks, movePromptItems, serializePromptBlocks } from '../prompts/group-model.js';

const list = new EventTarget();
globalThis.document = new EventTarget();
globalThis.window = new EventTarget();
const timers = new Map();
window.setTimeout = (fn, ms) => { timers.set(ms, fn); return ms; };
globalThis.clearTimeout = id => timers.delete(id);
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
let ghost, capture = null, allowed = true;
list.isConnected = true;
list.setPointerCapture = id => { capture = id; };
list.hasPointerCapture = id => capture === id;
list.releasePointerCapture = () => { capture = null; };
document.createElement = () => ({ style: {}, setAttribute() {}, remove() { ghost = null; } });
document.body = { append(node) { ghost = node; } };
function row(id, top, group = false) {
    const classes = new Set();
    const item = {
        parentElement: list, isConnected: true,
        dataset: { sgpBlock:id, ...(group ? { sgpGroup:id } : { pmIdentifier:id }) },
        getBoundingClientRect: () => ({ top, height:40, left:0, width:200 }),
        querySelector: () => ({ textContent:id }),
        matches: sel => sel === (group ? '.sgp-group' : '.sgp-row'),
        closest: sel => sel.includes('li.sgp-row') ? item : null,
        classList: {
            contains: key => classes.has(key), add: key => classes.add(key),
            remove: (...keys) => keys.forEach(key => classes.delete(key)),
        },
    };
    item.handle = { closest: sel => sel.includes('data-sgp-row-handle') ? item.handle : item.closest(sel) };
    return item;
}
const a = row('a',0), b = row('b',40), group = row('G',80,true);
document.elementFromPoint = (x,y) => x < 0 || x > 200 ? null : [a,b,group][Math.floor(y / 40)];
const moves = [];
const blocks = buildPromptBlocks({groups:[{id:'G'}],assignments:{}}, [{identifier:'a'}, {identifier:'b'}]);
const bind = wholeRow => bindPromptDrag(list, {
    getScrollContainer: () => null, canDrag: () => allowed, wholeRow,
    onDrop(from, to, after) {
        moves.push([from.dataset.sgpBlock, to.dataset.sgpBlock, after]);
        if (from !== group) movePromptItems(blocks, [from.dataset.pmIdentifier],
            { groupId:to.dataset.sgpGroup, sibling:to.dataset.pmIdentifier, after });
    },
});
function send(el, type, target, options = {}) {
    const event = new Event(type, {cancelable:true});
    Object.defineProperty(event,'target',{value:target});
    Object.assign(event,options);
    el.dispatchEvent(event);
    return event.defaultPrevented;
}
function pointer(type, y, target = a.handle, extra = {}) {
    return send(type === 'pointerdown' ? list : document, type, target,
        {pointerId:5, button:0, buttons:1, pointerType:'touch', clientX:10, clientY:y, ...extra});
}
bind(false);
assert.equal(pointer('pointerdown',10,a),false,'row body remains scrollable');
assert.equal(pointer('pointerdown',10),true);
pointer('pointermove',12);
assert.ok(!ghost,'a tap is not a drag');
pointer('pointermove',70);
assert.ok(ghost && b.classList.contains('sgp-insert-after'),'no long press required on handle');
pointer('pointerup',70);
assert.deepEqual(serializePromptBlocks(blocks).order.map(x=>x.identifier),['b','a']);
assert.equal(ghost,null);
assert.equal(capture,null);
for (const abort of ['pointercancel','outside','lock','rebind','blur','removed']) {
    pointer('pointerdown',10);
    pointer('pointermove',70);
    if (abort === 'pointercancel') pointer('pointercancel',70);
    if (abort === 'lock') allowed = false;
    if (abort === 'rebind') bind(false);
    if (abort === 'blur') window.dispatchEvent(new Event('blur'));
    if (abort === 'removed') list.isConnected = false;
    pointer('pointerup',70,a.handle,{clientX:abort === 'outside' ? -12 : 10});
    list.isConnected = allowed = true;
    assert.equal(moves.length,1,abort);
    assert.equal(ghost,null,abort);
}
const mouse = {pointerType:'mouse'};
pointer('pointerdown',10,a.handle,mouse);
pointer('pointermove',92,a.handle,mouse);
assert.ok(group.classList.contains('sgp-insert-into'));
pointer('pointerup',92,a.handle,mouse);
assert.deepEqual(serializePromptBlocks(blocks).assignments,{a:'G'});
pointer('pointerdown',90,group.handle,{pointerType:'pen'});
pointer('pointermove',45,group.handle,{pointerType:'pen'});
pointer('pointerup',45,group.handle,{pointerType:'pen'});
assert.deepEqual(moves.pop(),['G','b',false]);
const points = y => [{clientX:10,clientY:y,identifier:11}];
bind(true);
send(list,'touchstart',a,{touches:points(10)});
assert.equal(send(document,'touchmove',a,{touches:points(45)}),false);
assert.equal(timers.size,0,'a scroll cancels the row hold');
send(list,'touchstart',a,{touches:points(10)});
timers.get(420)();
assert.equal(send(document,'touchmove',a,{touches:points(44)}),true);
send(document,'touchend',a,{changedTouches:points(44)});
assert.deepEqual(moves.pop(),['a','b',false]);
assert.equal(serializePromptBlocks(blocks).assignments.a,undefined);
bind(false);
send(list,'touchstart',a.handle,{touches:points(10)});
send(document,'touchmove',a.handle,{touches:points(73)});
send(document,'touchend',a.handle,{changedTouches:points(73)});
assert.deepEqual(moves.pop(),['a','b',true]);
send(list,'dragstart',b);
send(list,'drop',a,{clientY:6});
assert.deepEqual(moves.pop(),['b','a',false]);
// Phone WebViews may report pointerdown AND touchstart and then cancel the
// pointer stream. Only touchend commits, even if the pointer stream resumes.
a.nextElementSibling = b;
b.previousElementSibling = a;
const before = moves.length;
pointer('pointerdown',15);
send(list,'touchstart',a.handle,{touches:points(15)});
pointer('pointercancel',18);
send(document,'touchmove',a.handle,{touches:points(52)});
assert.ok(b.classList.contains('sgp-insert-after'), 'a single prompt can move down onto the next row');
send(document,'touchend',a.handle,{changedTouches:points(52)});
pointer('pointerup',52);
assert.equal(moves.length,before+1);
assert.deepEqual(moves.pop(),['a','b',true]);
assert.deepEqual(serializePromptBlocks(blocks).order.map(x=>x.identifier),['b','a']);

// When whole-row dragging is enabled, the native title is an inspector
// action. Short taps must still open it and scrolling must stay available.
bind(true);
const title = { matches:q=>q==='.prompt-manager-inspect-action', closest: q => q.includes('li.sgp-row') ? b : q.includes('prompt-manager-inspect-action') || q.includes('a,') ? title : null };
assert.equal(send(list,'touchstart',title,{touches:points(64)}),false);
send(document,'touchend',title,{changedTouches:points(64)});
assert.equal(timers.size,0);
send(list,'touchstart',title,{touches:points(64)});
assert.ok(timers.has(420),'long press on an actual prompt name');
timers.get(420)();
send(document,'touchmove',title,{touches:points(32)});
send(document,'touchend',title,{changedTouches:points(32)});
assert.deepEqual(moves.pop(),['b','a',false]);
assert.equal(moves.length,before);
const picker = {closest:()=>null};
let visible = true;
const menu = {contains:el=>el===picker,remove(){visible=false;}};
document.getElementById = id => visible && id === 'sgp-row-menu' ? menu : null;
document.querySelectorAll = () => [];
const unbind = bindGlobalRowMenuDismissal();
send(document,'pointerdown',picker);
assert.ok(visible,'touching the single-entry picker must not dismiss it');
send(document,'pointerdown',a);
assert.equal(visible,false);
unbind();
cancelPromptDrag();
assert.equal(pointer('pointerdown',10),false);
console.log('prompt-drag.test.mjs: handles, order, groups, scroll, cancellation and cleanup verified');
