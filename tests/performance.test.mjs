import assert from 'node:assert/strict';
import { setContext, loadSettings } from '../shared.js';
import { performanceControls, cleanupPerformance, initPerformance } from '../performance/index.js';
import { guardReload, matchesRead, chatKey, skipTranslation, guardTranslation } from '../performance/guards.js';
import { canBatch, persistRegexJob } from '../performance/regex.js';
import { installTokens, scheduleTokens, presetTotal, tokenLabel } from '../performance/tokens.js';
import { limitPaints, richDisplay } from '../performance/stream.js';
import { chatFiles, lazyWorldInfo } from '../performance/lists.js';

const warnings = [];
globalThis.window = globalThis;
globalThis.toastr = { warning: msg => warnings.push(msg) };
const timers = new Map();
let clock = 0;
globalThis.setTimeout = (fn, ms) => { timers.set(++clock, { fn, ms }); return clock; };
globalThis.clearTimeout = id => timers.delete(id);
const tick = async () => {
    const batch = [...timers.values()];
    timers.clear();
    for (const { fn } of batch) await fn();
};
const dom = new EventTarget();
const nodes = new Map();
dom.getElementById = id => nodes.get(id);
dom.querySelector = () => null;
dom.querySelectorAll = () => [];
dom.documentElement = { classList: { toggle() {}, remove() {} } };
dom.hidden = false;
globalThis.document = dom;
globalThis.MutationObserver = class { observe() {} disconnect() {} };
const ctx = { name1:'User', name2:'A', chatId:'archive', characters:[{avatar:'a.png'}, {avatar:'b.png'}],
    characterId:0, chatMetadata:{integrity:'original'}, chat:[{mes:'1'},{mes:'2'},{mes:'3'}],
    extensionSettings:{ translate:{auto_mode:'none'} }, eventTypes:{ MESSAGE_UPDATED:'edit' },
    eventSource:{ events:{ edit:[] } }, getRequestHeaders:()=>({}) };
globalThis.SillyTavern = {getContext:()=>ctx};
setContext(ctx);
const settings = loadSettings();
const checks = [...performanceControls().matchAll(/data-srg-setting="([^"]+)"/g)].map(m => m[1]);
assert.equal(checks.length,11);
for (const key of checks) assert.equal(settings[key],true);
assert.doesNotMatch(performanceControls(), /键盘|输入法自动|focus\(/);
const body = {method:'POST',body:JSON.stringify({avatar_url:'a.png',file_name:'archive'})};
const key=chatKey(ctx);
assert.equal(matchesRead(key,'/api/chats/save',body),false);
assert.equal(matchesRead(key,'/api/chats/get',body),true);
assert.equal(matchesRead(key,'/api/chats/get',{...body,body:'{}'}),false);
assert.notEqual(chatKey({...ctx,characterId:1}),key);
assert.equal(skipTranslation(ctx,0),true);
ctx.chat[0].extra = {display_text:'translated'};
assert.equal(skipTranslation(ctx,0),false);
let translated = 0;
const shouldTranslateFunction = () => true;
const translateFunction = async () => { translated++; };
const translate = async data => { if (shouldTranslateFunction()) await translateFunction(data); };
ctx.eventSource.events.edit.push(translate);
const removeGuard = guardTranslation(ctx);
await ctx.eventSource.events.edit[0](1);
await ctx.eventSource.events.edit[0](0);
ctx.extensionSettings.translate.auto_mode='both';
await ctx.eventSource.events.edit[0](1);
assert.equal(translated,2);
removeGuard();
assert.equal(ctx.eventSource.events.edit[0],translate);
for (const group of [false,true]) {
    ctx.groupId = group ? 'group' : undefined;
    const url = group ? '/api/chats/group/get' : '/api/chats/get';
    const init = group ? {method:'POST',body:JSON.stringify({id:'archive'})} : body;
    let reads=0, outcome, responseBody;
    const network = async (path) => {
        assert.equal(path,url,'no automatic write');
        reads++;
        if (outcome === 'offline') throw Error('offline');
        if (outcome === 'switch') ctx.chatId='other';
        if (outcome === 'error') return new Response('',{status:500});
        return Response.json(outcome === 'switch' ? [] : outcome);
    };
    window.fetch = network;
    const native = async () => { responseBody = await (await fetch(url,init)).json(); };
    const host={reloadChatMutex:{callback:native}};
    const undo=guardReload(host);
    for (outcome of [[], 'offline', 'error', [{chat_metadata:{}}]]) {
        await host.reloadChatMutex.callback();
        assert.deepEqual(responseBody.slice(1),ctx.chat);
        assert.equal(responseBody[0].chat_metadata.integrity,'original');
        assert.equal(window.fetch,network);
    }
    outcome = [{chat_metadata:{}},{mes:'intentional deletion'}];
    await host.reloadChatMutex.callback();
    assert.deepEqual(responseBody,outcome);
    outcome = 'switch';
    await host.reloadChatMutex.callback();
    assert.deepEqual(responseBody,[]);
    ctx.chatId='archive';
    outcome = [{chat_metadata:{}}, ...ctx.chat, {mes:'4'}];
    await host.reloadChatMutex.callback();
    assert.deepEqual(responseBody,outcome);
    assert.equal(reads,7);
    undo();
    assert.equal(host.reloadChatMutex.callback,native);
    assert.equal(window.fetch,network);
}
ctx.groupId = undefined;
assert.equal(warnings.length,10);
assert.equal(canBatch(1,ctx,{isScopedScriptsAllowed:()=>false}),false);
assert.equal(canBatch(1,ctx,{isScopedScriptsAllowed:ch=>ch.avatar==='a.png'}),true);
assert.equal(canBatch(2,ctx,{}),false);
// While the previous save is running the selection can change and characters
// can be reordered. Resolve the original avatar again, never the active index.
const scripts = [{id:'r1', disabled:true}];
const writes = [];
const former = {avatar:'a.png',data:{extensions:{regex_scripts:scripts}}};
const live = {
    characterId:0, characters:[{avatar:'b.png'},former],
    writeExtensionField:async (...args)=>writes.push(args),
};
const api = {
    current:()=>live, scopeKeyFor:type=>['global','scoped:b.png','preset:openai:B'][type],
    getScripts:type=>type===0?scripts:[], saveScripts:async (...args)=>!!writes.push(args),
};
const scoped = {key:'scoped:a.png',type:1,avatar:'a.png',scripts};
await persistRegexJob(scoped,api);
assert.deepEqual(writes.pop(),[1,'regex_scripts',scripts]);
former.data.extensions.regex_scripts=[];
await assert.rejects(persistRegexJob(scoped,api),/character changed/);
const named = {key:'preset:openai:A',type:2,name:'A',scripts,manager:{
    getCompletionPresetByName:n=>n==='A'?{}:null,
    writePresetExtensionField:async args=>writes.push(args),
}};
await persistRegexJob(named,api);
assert.deepEqual(writes.pop(),{name:'A',path:'regex_scripts',value:scripts});
await assert.rejects(persistRegexJob({...named,name:'deleted'},api),/preset missing/);
await assert.rejects(persistRegexJob({...named,key:'preset:openai:B'},api),/list replaced/);
await persistRegexJob({key:'global',type:0,scripts},api);
assert.deepEqual(writes,[[0,scripts]]);
const order = ['main','chatHistory','worldInfoBefore','charDescription','off','muted'].map(identifier => ({identifier,enabled:identifier!=='off'}));
const muted = new Set(['muted']);
const counts = { main:14,chatHistory:300,worldInfoBefore:20,charDescription:40,off:7,muted:8 };
assert.equal(presetTotal(order,counts,muted),14);
assert.equal(presetTotal(order,{},muted),null);
assert.equal(presetTotal([],counts),0);
let dryRuns=0, busy=false, visible=true, pause;
const header={};
const manager = {
    serviceSettings:{prompts:[{identifier:'main',content:'test'}],preset_settings_openai:'Preset'},
    getPromptOrderForCharacter:()=>order, tokenHandler:{getCounts:()=>counts},
    listElement:{querySelector:q=>q==='.sgp-token-total'?header:null,querySelectorAll:()=>[]},
    containerElement:{getClientRects:()=>visible?[1]:[],querySelector:()=>null},
    tryGenerate:async()=>{dryRuns++;if(pause)await pause;},renderDebounced(){throw Error('unexpected fallback');},
};
const oldRender=manager.renderDebounced;
const undo=installTokens(manager,()=>muted,{isGenerating:()=>busy});
for(let i=0;i<10;i++)scheduleTokens();
assert.equal(timers.size,1);
assert.equal([...timers.values()][0].ms,1000);
await tick();
assert.equal(dryRuns,1);
assert.equal(header.textContent,'预设总 Token: 14');
scheduleTokens(); await tick(); assert.equal(dryRuns,1);
visible=false; manager.renderDebounced(); await tick();assert.equal(dryRuns,1);
visible=true;busy=true;dom.dispatchEvent(new Event('visibilitychange'));await tick();assert.equal(dryRuns,1);
busy=false;await tick();assert.equal(dryRuns,2);
let resume;
pause=new Promise(resolve=>{resume=resolve});
scheduleTokens(0,true);
const inFlight=tick();
manager.serviceSettings.preset_settings_openai='new';
scheduleTokens(0,true);
resume();await inFlight;pause=null;
assert.equal(tokenLabel(order,counts,muted),'计算中');
counts.main=48;
await tick();
assert.equal(header.textContent,'预设总 Token: 48');
undo();assert.equal(manager.renderDebounced,oldRender);
assert.equal(scheduleTokens(),false);
const painted=[];
let time=0;
const processor={messageId:2,onProgressStreaming(id,text,final){painted.push([text,final]);}};
const original=processor.onProgressStreaming;
const restore=limitPaints(processor,()=>time);
for (time=0;time<60;time++) await processor.onProgressStreaming(2,'partial',false);
await processor.onProgressStreaming(2,'complete',true);
assert.deepEqual(painted,[['partial',false],['complete',true]]);
restore();assert.equal(processor.onProgressStreaming,original);
assert.ok(richDisplay({markdownOnly:true,placement:[2],replaceString:'```html'}));
assert.ok(!richDisplay({promptOnly:true,placement:[2],replaceString:'```html'}));
// Keyword click-to-edit requires an immediate Select2 sibling, but filter
// widgets may wait until the expanded world entry becomes visible.
let mounts = 0, reveal;
const select2 = Object.assign(function () { mounts++; return this; }, {amd:{}});
window.jQuery = el => ({0:el,length:1,data(){},select2:window.jQuery.fn.select2});
window.jQuery.fn = {select2};
window.IntersectionObserver = class {
    constructor(fn){reveal=fn;}
    observe(){} unobserve(){} disconnect(){}
};
const wi = new AbortController();
const resetWI = lazyWorldInfo(wi.signal);
const filter = {closest:()=>true, matches:q=>q.includes('characterFilter')};
const keywords = {closest:()=>true, matches:q=>q.includes('keyselect')};
window.jQuery(filter).select2({});
assert.equal(mounts,0);
window.jQuery(keywords).select2({});
assert.equal(mounts,1);
assert.equal(window.jQuery.fn.select2.amd,select2.amd);
reveal([{target:filter,isIntersecting:true}]);
reveal([{target:filter,isIntersecting:true}]);
assert.equal(mounts,2);
wi.abort();resetWI();
assert.equal(window.jQuery.fn.select2,select2);
delete window.jQuery;
delete window.IntersectionObserver;
const search = new EventTarget();
search.value='';
nodes.set('select_chat_search',search);
nodes.set('select_chat_div',{querySelectorAll:()=>[],matches:()=>false,scrollTop:0,append(){}});
nodes.set('shadow_select_chat_popup',{style:{display:'block'}});
const stop = new AbortController();
const close = chatFiles(stop.signal);
let finish;
const back = (url,init) => url==='/api/characters/chats'
    ? Promise.resolve(Response.json([{file_id:'archive',file_name:'archive.jsonl'}]))
    : new Promise(resolve=>{ finish=resolve; });
window.fetch=back;
let render;
globalThis.requestAnimationFrame = fn => {render=fn;};
dom.closest=q=>q==='#option_select_chat';
dom.dispatchEvent(new Event('click'));
const result=await fetch('/api/chats/search',{method:'POST',body:JSON.stringify({avatar_url:'a.png',query:''})});
assert.equal((await result.json())[0].file_name,'archive','ST needs the id without the jsonl extension');
const previewCell = {textContent:'正在加载…'};
const row = {querySelector:q=>q==='.select_chat_block_filename'?{textContent:'archive'}:q==='.select_chat_block_mes'?previewCell:null};
const chatList=nodes.get('select_chat_div');
chatList.querySelectorAll=()=>[row];
row.parentNode=chatList;
finish(Response.json([{file_name:'archive',preview_message:'<test>'}]));
await render();await tick();
assert.equal(previewCell.textContent,'<test>');
assert.equal(window.fetch,back);stop.abort();close();
settings.enabled=false;
await initPerformance();cleanupPerformance();
console.log('performance.test.mjs: control lifecycle, recovery, isolation, translation, scope, tokens, streaming and chat files verified');
