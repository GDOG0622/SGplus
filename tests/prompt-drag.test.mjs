import assert from 'node:assert/strict';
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
let ghost, capture, allowed = true;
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
cancelPromptDrag();
assert.equal(pointer('pointerdown',10),false);
console.log('prompt-drag.test.mjs: handles, order, groups, scroll, cancellation and cleanup verified');
