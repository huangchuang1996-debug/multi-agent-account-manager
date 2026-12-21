import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDraftController, DraftContextError } from './draft-context.mjs';

// 全部为虚构样例数据。
const A1 = { accountId: 'acct-demo-1', projectId: 'proj-x', threadId: 'th-1' };
const A1T2 = { accountId: 'acct-demo-1', projectId: 'proj-x', threadId: 'th-2' };
const A1P2 = { accountId: 'acct-demo-1', projectId: 'proj-y', threadId: 'th-1' };
const B1 = { accountId: 'acct-demo-2', projectId: 'proj-x', threadId: 'th-1' };
const FILE_A = { id: 'att-a', name: 'demo-a.png', mime: 'image/png', size: 10 };
const FILE_B = { id: 'att-b', name: 'demo-b.pdf', mime: 'application/pdf', size: 20 };

function fixedClock() {
  let t = 1_000;
  return () => (t += 1);
}

test('跨账号：相同 project/thread 互不可见', () => {
  const c = createDraftController({ now: fixedClock() });
  c.setText(A1, '账号一的草稿');
  c.addAttachment(A1, FILE_A);
  c.setText(B1, '账号二的草稿');

  assert.equal(c.getDraft(A1).text, '账号一的草稿');
  assert.deepEqual(c.getDraft(A1).attachments.map((a) => a.id), ['att-a']);
  assert.equal(c.getDraft(B1).text, '账号二的草稿');
  assert.equal(c.getDraft(B1).attachments.length, 0);
});

test('同号：不同 thread 与不同 project 互相隔离', () => {
  const c = createDraftController();
  c.setText(A1, 'thread-1');
  c.setText(A1T2, 'thread-2');
  c.addAttachment(A1P2, FILE_B);

  assert.equal(c.getDraft(A1).text, 'thread-1');
  assert.equal(c.getDraft(A1T2).text, 'thread-2');
  assert.equal(c.getDraft(A1P2).text, '');
  assert.deepEqual(c.getDraft(A1P2).attachments.map((a) => a.id), ['att-b']);
  assert.equal(c.getDraft(A1).attachments.length, 0);
  assert.equal(c.stats().drafts, 3);
});

test('键碰撞：分隔符拼接歧义与原型属性名不会串区', () => {
  const c = createDraftController();
  const pairs = [
    [{ accountId: 'a', projectId: 'b:c', threadId: 'd' }, { accountId: 'a', projectId: 'b', threadId: 'c:d' }],
    [{ accountId: 'a', projectId: 'b/c', threadId: 'd' }, { accountId: 'a', projectId: 'b', threadId: 'c/d' }],
    [{ accountId: 'a', projectId: '["b","c"]', threadId: 'd' }, { accountId: 'a', projectId: 'b', threadId: 'c","d' }],
    [{ accountId: 'a|b', projectId: 'c', threadId: 'd' }, { accountId: 'a', projectId: 'b|c', threadId: 'd' }],
  ];
  pairs.forEach(([x, y], i) => {
    c.setText(x, `x${i}`);
    c.setText(y, `y${i}`);
    assert.equal(c.getDraft(x).text, `x${i}`);
    assert.equal(c.getDraft(y).text, `y${i}`);
  });

  const proto = { accountId: '__proto__', projectId: 'constructor', threadId: 'prototype' };
  c.setText(proto, 'proto-safe');
  assert.equal(c.getDraft(proto).text, 'proto-safe');
  assert.equal({}.text, undefined);
  assert.equal(Object.prototype.text, undefined);
});

test('切换：离开时保存，返回时恢复，未改动不升版本', () => {
  const c = createDraftController();
  assert.equal(c.switchTo(A1).text, '');

  const restoredT2 = c.switchTo(A1T2, { text: '写了一半', attachments: [FILE_A] });
  assert.equal(restoredT2.text, '');
  assert.equal(c.getDraft(A1).text, '写了一半');
  const v1 = c.getDraft(A1).version;

  const restoredA1 = c.switchTo(A1, { text: 'T2 内容', attachments: [] });
  assert.equal(restoredA1.text, '写了一半');
  assert.deepEqual(restoredA1.attachments.map((a) => a.id), ['att-a']);
  assert.equal(c.getDraft(A1T2).text, 'T2 内容');

  c.switchTo(A1T2, { text: '写了一半', attachments: [FILE_A] });
  assert.equal(c.getDraft(A1).version, v1, '内容未变时不应升版本');
  assert.equal(c.getActive().threadId, 'th-2');
});

test('附件引用隔离：只保留白名单字段，外部修改不影响内部，快照冻结', () => {
  const c = createDraftController();
  const ref = { ...FILE_A, data: 'BINARY-BLOB', token: 'fake-secret' };
  c.addAttachment(A1, ref);
  ref.name = 'mutated.png';

  const snap = c.getDraft(A1);
  assert.deepEqual(snap.attachments[0], { id: 'att-a', name: 'demo-a.png', mime: 'image/png', size: 10 });
  assert.ok(Object.isFrozen(snap));
  assert.ok(Object.isFrozen(snap.attachments));
  assert.throws(() => snap.attachments.push(FILE_B), TypeError);
  assert.equal(c.getDraft(A1T2).attachments.length, 0);

  c.addAttachment(A1, FILE_A);
  c.addAttachment(A1, FILE_B);
  c.removeAttachment(A1, 'att-a');
  assert.deepEqual(c.getDraft(A1).attachments.map((a) => a.id), ['att-b']);
});

test('迟到异步：切换后结果写回发起上下文，不写当前上下文', () => {
  const c = createDraftController();
  c.switchTo(A1);
  const upload = c.beginAsync(A1);
  c.switchTo(B1, { text: 'A1 正文' });

  const r = c.resolveAsync(upload, { addAttachment: FILE_A });
  assert.equal(r.applied, true);
  assert.equal(r.draft.accountId, 'acct-demo-1');
  assert.deepEqual(c.getDraft(A1).attachments.map((a) => a.id), ['att-a']);
  assert.equal(c.getDraft(A1).text, 'A1 正文');
  assert.equal(c.getActive().accountId, 'acct-demo-2');
  assert.equal(c.getDraft(B1).attachments.length, 0);
});

test('过期回调：注销、丢弃、发送清空后与重复回调均被拒绝', async () => {
  const c = createDraftController();

  const t1 = c.beginAsync(A1);
  c.logout('acct-demo-1');
  c.setText(A1, '重新登录后的新草稿');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(c.resolveAsync(t1, { addAttachment: FILE_A }).reason, 'unknown-ticket');
  assert.equal(c.getDraft(A1).attachments.length, 0);

  const t2 = c.beginAsync(A1);
  c.discard(A1);
  c.setText(A1, '丢弃后新建');
  assert.deepEqual(c.resolveAsync(t2, { addAttachment: FILE_A }), { applied: false, reason: 'stale' });
  assert.equal(c.getDraft(A1).attachments.length, 0);

  const t3 = c.beginAsync(A1);
  const { ticket } = c.beginSend(A1);
  assert.equal(c.completeSend(ticket, { ok: true }).cleared, true);
  assert.equal(c.resolveAsync(t3, { text: '幽灵文本' }).reason, 'stale');
  assert.equal(c.getDraft(A1).text, '');

  const t4 = c.beginAsync(A1T2);
  assert.equal(c.resolveAsync(t4, { text: '一次' }).applied, true);
  assert.equal(c.resolveAsync(t4, { text: '两次' }).reason, 'unknown-ticket');
  assert.equal(c.getDraft(A1T2).text, '一次');

  assert.equal(c.resolveAsync({ ticketId: 't999' }, { text: 'x' }).reason, 'unknown-ticket');
  assert.equal(c.resolveAsync(null, { text: 'x' }).reason, 'unknown-ticket');
  const t5 = c.beginAsync(A1T2);
  assert.equal(c.completeSend(t5, { ok: true }).reason, 'unknown-ticket', '异步票据不能冒充发送票据');
  assert.equal(c.cancelAsync(t5), true, '类型不符的误用不消耗原票据');
  const t6 = c.beginAsync(A1T2);
  assert.equal(c.cancelAsync(t6), true);
  assert.equal(c.resolveAsync(t6, { text: 'x' }).reason, 'unknown-ticket');
});

test('发送成功：版本未变则整稿清除', () => {
  const c = createDraftController();
  c.setText(A1, '你好');
  c.addAttachment(A1, FILE_A);
  const { ticket, payload } = c.beginSend(A1);
  assert.equal(payload.text, '你好');
  assert.deepEqual(c.completeSend(ticket, { ok: true }), { cleared: true, reason: 'sent' });
  assert.equal(c.getDraft(A1).text, '');
  assert.equal(c.getDraft(A1).attachments.length, 0);
  assert.equal(c.stats().drafts, 0);
});

test('发送成功：发送期间的新编辑保留，只移除已发送部分', () => {
  const c = createDraftController();
  c.setText(A1, '第一条');
  c.addAttachment(A1, FILE_A);
  const { ticket } = c.beginSend(A1);
  c.setText(A1, '第二条（发送中继续输入）');
  c.addAttachment(A1, FILE_B);

  const r = c.completeSend(ticket, { ok: true });
  assert.equal(r.cleared, false);
  assert.equal(r.reason, 'newer-edits-kept');
  assert.equal(c.getDraft(A1).text, '第二条（发送中继续输入）');
  assert.deepEqual(c.getDraft(A1).attachments.map((a) => a.id), ['att-b']);

  c.setText(A1T2, '同文本');
  c.addAttachment(A1T2, FILE_A);
  const s2 = c.beginSend(A1T2);
  c.addAttachment(A1T2, FILE_B);
  const r2 = c.completeSend(s2.ticket, { ok: true });
  assert.equal(r2.reason, 'newer-edits-kept');
  assert.equal(c.getDraft(A1T2).text, '');
  assert.deepEqual(c.getDraft(A1T2).attachments.map((a) => a.id), ['att-b']);
});

test('发送失败：草稿原样保留并可重试', () => {
  const c = createDraftController();
  c.setText(A1, '会失败的消息');
  c.addAttachment(A1, FILE_A);
  const before = c.getDraft(A1);
  const { ticket } = c.beginSend(A1);
  const r = c.completeSend(ticket, { ok: false });
  assert.equal(r.cleared, false);
  assert.equal(r.reason, 'send-failed');
  assert.equal(r.payload.text, '会失败的消息');
  assert.deepEqual(c.getDraft(A1), before);
  assert.equal(c.completeSend(ticket, { ok: true }).reason, 'unknown-ticket');

  const retry = c.beginSend(A1);
  assert.equal(c.completeSend(retry.ticket, { ok: true }).cleared, true);
});

test('空草稿不可发送；注销后迟到的发送回执不清任何东西也不回传内容', () => {
  const c = createDraftController();
  assert.throws(() => c.beginSend(A1), (e) => e instanceof DraftContextError && e.code === 'EMPTY_DRAFT');

  c.setText(A1, '注销前');
  const { ticket } = c.beginSend(A1);
  c.logout('acct-demo-1');
  c.setText(A1, '重新登录后');
  assert.deepEqual(c.completeSend(ticket, { ok: false }), { cleared: false, reason: 'unknown-ticket' });
  assert.equal(c.getDraft(A1).text, '重新登录后');

  const s2 = c.beginSend(A1);
  c.discard(A1);
  assert.deepEqual(c.completeSend(s2.ticket, { ok: false }), { cleared: false, reason: 'stale' });
});

test('注销：只清该账号的草稿与票据，并解除当前上下文', () => {
  const c = createDraftController();
  c.setText(A1, 'a');
  c.setText(A1T2, 'b');
  c.setText(B1, 'c');
  c.beginAsync(A1);
  c.beginAsync(B1);
  c.switchTo(A1);

  assert.equal(c.logout('acct-demo-1'), 2);
  assert.equal(c.getActive(), null);
  assert.equal(c.getDraft(A1).text, '');
  assert.equal(c.getDraft(A1T2).text, '');
  assert.equal(c.getDraft(B1).text, 'c');
  assert.deepEqual(c.stats(), { accounts: 1, drafts: 1, pendingTickets: 1 });

  c.switchTo(B1);
  c.logout('acct-demo-1');
  assert.equal(c.getActive().accountId, 'acct-demo-2');
});

test('参数校验', () => {
  const c = createDraftController({ limits: { maxTextLength: 5, maxAttachments: 1 } });
  const isCode = (code) => (e) => e instanceof DraftContextError && e.code === code;
  assert.throws(() => c.setText({ accountId: '', projectId: 'p', threadId: 't' }, 'x'), isCode('INVALID_CONTEXT'));
  assert.throws(() => c.setText({ accountId: 'a', projectId: 1, threadId: 't' }, 'x'), isCode('INVALID_CONTEXT'));
  assert.throws(() => c.getDraft(null), isCode('INVALID_CONTEXT'));
  assert.throws(() => c.setText(A1, 42), isCode('INVALID_TEXT'));
  assert.throws(() => c.setText(A1, '123456'), isCode('TEXT_TOO_LONG'));
  assert.throws(() => c.addAttachment(A1, { name: 'no-id' }), isCode('INVALID_ATTACHMENT'));
  assert.throws(() => c.addAttachment(A1, { id: 'x', size: -1 }), isCode('INVALID_ATTACHMENT'));
  c.addAttachment(A1, FILE_A);
  assert.throws(() => c.addAttachment(A1, FILE_B), isCode('TOO_MANY_ATTACHMENTS'));
  assert.throws(() => c.logout(''), isCode('INVALID_CONTEXT'));
});

test('不落盘：模块源码不引入任何 I/O 或网络能力', () => {
  const src = readFileSync(new URL('./draft-context.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bimport\b/);
  assert.doesNotMatch(src, /\brequire\s*\(/);
  assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB|fetch\s*\(|process\.|node:/);
});
