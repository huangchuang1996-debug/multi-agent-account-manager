import {test} from 'node:test';
import assert from 'node:assert/strict';
import {newOrder,mailCommand} from '../src/prism-mail-order.ts';
const sample=()=>({...newOrder('sample01@muse.ai','example@dotmail.com'),brief:'蓝色亚麻布，玻璃梨'});
test('one unique subject across both actions; no brief before mail',()=>{
  const job=sample(),cmd=mailCommand(job);
  assert.notEqual(sample().id,job.id);
  assert.ok(cmd.includes(job.id));
  assert.ok(!cmd.includes("启动监看"));
  assert.equal(JSON.parse(cmd.split('\n').at(-1)).brief,job.brief);
});
test('reject other destinations and header injection',()=>{
  for(const patch of [{muse:'x@other.com'},{dot:'x@dotmail.com\nBcc:a'},{dot:'x@dotmail.com.test'},{id:'abc'},{brief:' '},{brief:'0'.repeat(1801)}])
    assert.throws(()=>mailCommand({...sample(),...patch}));
});
test('brief is encoded as data, preserves line breaks and quotes',()=>{
  const job={...sample(),brief:'静物\n“苹果” "冷光"\n第二行'};
  assert.deepEqual(JSON.parse(mailCommand(job).split('\n').at(-1)),{brief:job.brief});
});
test('default is chat, follow-up retains thread; new art uses a fresh subject',()=>{
 const chat=sample(),art=newOrder(chat.muse,chat.dot,'ART');
 assert.match(chat.id,/^PRISM-CHAT-/);assert.match(art.id,/^PRISM-ART-/);
 const msg=mailCommand({...chat,follow:true});
 assert.ok(msg.includes(chat.id)&&msg.includes("不要新建邮件"));
});
