import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../src-tauri/src/desktop_badge.js', import.meta.url), 'utf8');
function mount(localStorage = new Map()) {
  const viewport = {clientWidth: 800, clientHeight: 600};
  const pill = {style:{}};
  const btn = {style:{}, offsetWidth:100, offsetHeight:30, setPointerCapture(){}, setAttribute(){},
    getBoundingClientRect:()=>({left:parseFloat(pill.style.left),top:parseFloat(pill.style.top)})};
  const pop = {style:{display:'none'},offsetWidth:248,offsetHeight:160};
  const listeners = new Set();
  runInNewContext(script,{pill,btn,pop,document:{documentElement:viewport},
    window:{addEventListener:(_,fn)=>listeners.add(fn),removeEventListener:(_,fn)=>listeners.delete(fn)},
    localStorage:{getItem:k=>localStorage.get(k),setItem:(k,v)=>localStorage.set(k,v)}});
  const press = () => {
    const {left,top}=btn.getBoundingClientRect();
    btn.onpointerdown({button:0,isPrimary:true,pointerId:1,clientX:left+10,clientY:top+5});
  };
  return {btn,pop,pill,press,viewport,listeners};
}
test('drag stays in bounds, suppresses the click and survives remount',()=>{
  const store = new Map();
  const {btn,pop,pill,press,listeners}=mount(store);
  press();
  btn.onpointermove({pointerId:1,clientX:-80,clientY:900});
  btn.onpointerup({pointerId:1});
  btn.onclick({detail:1,preventDefault(){}});
  assert.equal(pop.style.display,'none');
  assert.deepEqual(btn.getBoundingClientRect(),{left:6,top:564});
  pill.disposeBadge();
  assert.equal(listeners.size,0);
  assert.deepEqual(mount(store).btn.getBoundingClientRect(),{left:6,top:564});
});
test('normal click opens above bottom edge, resize preserves visibility and keyboard toggles',()=>{
  const {btn,pop,press,listeners,viewport}=mount();
  press();
  const {left,top}=btn.getBoundingClientRect();
  btn.onpointermove({pointerId:1,clientX:left+11,clientY:top+6});
  btn.onpointerup({pointerId:1});
  btn.onclick({detail:1});
  assert.equal(pop.style.display,'block');
  assert.ok(parseFloat(pop.style.top)<top);
  viewport.clientWidth=310;
  viewport.clientHeight=250;
  listeners.forEach(fn=>fn());
  assert.ok(btn.getBoundingClientRect().left<=204);
  assert.ok(parseFloat(pop.style.left)<=56);
  btn.onclick({detail:0});
  assert.equal(pop.style.display,'none');
});
test('storage denial and cancelled drag leave the control usable',()=>{
  const {press,btn,pop}=mount({get(){throw Error()},set(){throw Error()}});
  press();
  btn.onpointermove({pointerId:1,clientX:100,clientY:30});
  btn.onpointercancel({pointerId:1});
  press();
  btn.onpointerup({pointerId:1});
  btn.onclick({detail:1});
  assert.equal(pop.style.display,'block');
  assert.ok(parseFloat(pop.style.top)>30);
});
