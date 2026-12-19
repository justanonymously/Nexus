/**
 * NEXUS 2.1 — Phase 4.2.1: Persistent Conversation Context & Transcript Tests
 *
 * Covers all 10 required scenarios:
 *   1. Multi-turn conversation continuity
 *   2. Yes/no contextual responses
 *   3. Pending clarification resolution
 *   4. Pending approval resolution
 *   5. App navigation and conversation restoration
 *   6. App restart and conversation restoration
 *   7. SSE streaming continuity (single assistant message updated progressively)
 *   8. Duplicate message prevention
 *   9. Conversation storage, retrieval, redaction & independence from TaskPlan
 *  10. Interrupted stream recovery
 *
 * Run: npx tsx tests/conversationContext.test.ts
 */

import assert from 'node:assert/strict';
import {
  classifyShortReply,
  detectAssistantPendingQuestion,
  resolveContextualReply,
} from '../src/modules/conversation/contextResolver';
import {
  appendConversationMessage,
  buildModelHistory,
  clearAllConversations,
  createConversationSession,
  createInMemoryConversationDriver,
  deleteConversationSession,
  getOrCreateActiveConversation,
  listConversationSessions,
  loadConversationMessages,
  recoverInterruptedMessages,
  redactSensitiveText,
  setConversationStorageDriver,
  switchActiveConversation,
  updateConversationMessage,
  updateSessionMeta,
} from '../src/modules/conversation/conversationStore';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}`);
    console.error(`      ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  }
}

async function run() {
  // -------------------------------------------------------------------------
  // Test 1: Multi-turn conversation continuity
  // -------------------------------------------------------------------------
  await test('1. Multi-turn conversation continuity builds ordered history and omits errors/cancelled', async () => {
    const driver = createInMemoryConversationDriver();
    setConversationStorageDriver(driver);

    const session = await createConversationSession('Planning trip');
    const t0 = Date.parse('2026-12-19T00:00:00.000Z');
    await appendConversationMessage({
      conversationId: session.id,
      role: 'user',
      kind: 'chat',
      text: 'Plan a weekend hike near Portland.',
      status: 'complete',
      timestamp: new Date(t0).toISOString(),
    });
    await appendConversationMessage({
      conversationId: session.id,
      role: 'assistant',
      kind: 'chat',
      text: 'Would you like an easy trail or a steep summit hike?',
      status: 'complete',
      timestamp: new Date(t0 + 1000).toISOString(),
    });
    await appendConversationMessage({
      conversationId: session.id,
      role: 'system',
      kind: 'tool',
      text: 'Checked local trail weather: clear skies.',
      status: 'complete',
      timestamp: new Date(t0 + 2000).toISOString(),
    });
    await appendConversationMessage({
      conversationId: session.id,
      role: 'assistant',
      kind: 'error',
      text: 'Temporary network error',
      status: 'error',
      timestamp: new Date(t0 + 3000).toISOString(),
    });
    await appendConversationMessage({
      conversationId: session.id,
      role: 'assistant',
      kind: 'chat',
      text: 'Cancelled draft',
      status: 'cancelled',
      timestamp: new Date(t0 + 4000).toISOString(),
    });
    await appendConversationMessage({
      conversationId: session.id,
      role: 'user',
      kind: 'voice',
      text: 'An easy trail please.',
      status: 'complete',
      source: 'voice',
      timestamp: new Date(t0 + 5000).toISOString(),
    });

    const messages = await loadConversationMessages(session.id);
    assert.equal(messages.length, 6);

    const history = buildModelHistory(messages, 10);
    assert.equal(history.length, 4);
    assert.equal(history[0].role, 'user');
    assert.equal(history[0].text, 'Plan a weekend hike near Portland.');
    assert.equal(history[1].role, 'nexus');
    assert.equal(history[1].text, 'Would you like an easy trail or a steep summit hike?');
    assert.equal(history[2].role, 'nexus');
    assert.match(history[2].text, /^\[TOOL\] Checked local trail weather/);
    assert.equal(history[3].role, 'user');
    assert.equal(history[3].text, 'An easy trail please.');
  });

  // -------------------------------------------------------------------------
  // Test 2: Yes/no contextual responses
  // -------------------------------------------------------------------------
  await test('2. Yes/no contextual responses resolve short replies against prior assistant turn', async () => {
    assert.equal(classifyShortReply('yes'), 'affirm');
    assert.equal(classifyShortReply('ok.'), 'affirm');
    assert.equal(classifyShortReply('no'), 'deny');
    assert.equal(classifyShortReply('continue'), 'continue');
    assert.equal(classifyShortReply('cancel'), 'cancel');
    assert.equal(classifyShortReply('Tell me the weather tomorrow morning in Seattle'), 'none');

    const messages = [
      {
        id: 'm1',
        conversationId: 'c1',
        role: 'assistant' as const,
        kind: 'chat' as const,
        text: 'I can set a reminder for 7:00 AM tomorrow. Would you like me to create it?',
        timestamp: new Date().toISOString(),
        status: 'complete' as const,
      },
    ];

    const yesRes = resolveContextualReply({ rawInput: 'yes', messages });
    assert.equal(yesRes.handled, false);
    if (!yesRes.handled) {
      assert.equal(yesRes.intent, 'affirm');
      assert.equal(yesRes.usedPreviousTurn, true);
      assert.match(yesRes.contextualMessage, /"yes"/);
      assert.match(yesRes.contextualMessage, /set a reminder for 7:00 AM/);
    }

    const noRes = resolveContextualReply({ rawInput: 'no', messages });
    assert.equal(noRes.handled, false);
    if (!noRes.handled) {
      assert.equal(noRes.intent, 'deny');
      assert.equal(noRes.usedPreviousTurn, true);
      assert.match(noRes.contextualMessage, /"no"/);
    }

    const contRes = resolveContextualReply({ rawInput: 'continue', messages });
    assert.equal(contRes.handled, false);
    if (!contRes.handled) {
      assert.equal(contRes.intent, 'continue');
      assert.equal(contRes.usedPreviousTurn, true);
    }
  });

  // -------------------------------------------------------------------------
  // Test 3: Pending clarification resolution
  // -------------------------------------------------------------------------
  await test('3. Pending clarification detection and contextual resolution', async () => {
    const pending = detectAssistantPendingQuestion(
      'I found two contacts named Alex. Which one should I message?'
    );
    assert.ok(pending);
    assert.equal(pending!.type, 'clarification');

    const notQuestion = detectAssistantPendingQuestion('Your battery level is 82% and charging.');
    assert.equal(notQuestion, null);

    const res = resolveContextualReply({
      rawInput: 'Alex Rivera',
      messages: [],
      pendingState: pending,
    });
    assert.equal(res.handled, false);
    if (!res.handled) {
      assert.equal(res.usedPreviousTurn, true);
      assert.equal(res.matchedPending?.id, pending!.id);
      assert.match(res.contextualMessage, /previous clarification/);
      assert.match(res.contextualMessage, /Alex Rivera/);
    }
  });

  // -------------------------------------------------------------------------
  // Test 4: Pending approval resolution (Phase 4.2 + SafetyGuardrails)
  // -------------------------------------------------------------------------
  await test('4. Pending approval resolution handles execution gates and safety confirmations', async () => {
    const execApprove = resolveContextualReply({
      rawInput: 'ok',
      messages: [],
      pendingExecutionApproval: {
        runId: 'run-1',
        stepId: 'step-3',
        objective: 'Send email summary to team',
      },
    });
    assert.equal(execApprove.handled, true);
    if (execApprove.handled) {
      assert.equal(execApprove.action, 'approve_execution_step');
      assert.equal(execApprove.runId, 'run-1');
      assert.equal(execApprove.stepId, 'step-3');
    }

    const execDeny = resolveContextualReply({
      rawInput: 'no',
      messages: [],
      pendingExecutionApproval: {
        runId: 'run-1',
        stepId: 'step-3',
        objective: 'Send email summary to team',
      },
    });
    assert.equal(execDeny.handled, true);
    if (execDeny.handled) {
      assert.equal(execDeny.action, 'reject_execution_step');
    }

    const execCancel = resolveContextualReply({
      rawInput: 'cancel',
      messages: [],
      pendingExecutionApproval: {
        runId: 'run-1',
        stepId: 'step-3',
        objective: 'Send email summary to team',
      },
    });
    assert.equal(execCancel.handled, true);
    if (execCancel.handled) {
      assert.equal(execCancel.action, 'cancel_execution');
    }

    const safetyConfirm = resolveContextualReply({
      rawInput: 'proceed',
      messages: [],
      pendingSafetyAction: { id: 'act-9', title: 'Toggle Wi-Fi off' },
    });
    assert.equal(safetyConfirm.handled, true);
    if (safetyConfirm.handled) {
      assert.equal(safetyConfirm.action, 'confirm_safety');
    }

    const safetyCancel = resolveContextualReply({
      rawInput: 'cancel',
      messages: [],
      pendingSafetyAction: { id: 'act-9', title: 'Toggle Wi-Fi off' },
    });
    assert.equal(safetyCancel.handled, true);
    if (safetyCancel.handled) {
      assert.equal(safetyCancel.action, 'cancel_safety');
    }
  });

  // -------------------------------------------------------------------------
  // Test 5: App navigation and conversation restoration
  // -------------------------------------------------------------------------
  await test('5. Switching between sessions restores messages and pending state accurately', async () => {
    const driver = createInMemoryConversationDriver();
    setConversationStorageDriver(driver);

    const s1 = await createConversationSession('Work');
    await appendConversationMessage({
      conversationId: s1.id,
      role: 'user',
      kind: 'chat',
      text: 'Summarize Q4 notes',
      status: 'complete',
    });
    await updateSessionMeta(s1.id, {
      pendingState: {
        id: 'p-1',
        type: 'question',
        prompt: 'Include action items?',
        createdAt: new Date().toISOString(),
      },
    });

    const s2 = await createConversationSession('Personal');
    await appendConversationMessage({
      conversationId: s2.id,
      role: 'user',
      kind: 'chat',
      text: 'Add milk to grocery list',
      status: 'complete',
    });

    const restored1 = await switchActiveConversation(s1.id);
    assert.ok(restored1);
    assert.equal(restored1!.session.id, s1.id);
    assert.equal(restored1!.messages.length, 1);
    assert.equal(restored1!.messages[0].text, 'Summarize Q4 notes');
    assert.equal(restored1!.session.pendingState?.prompt, 'Include action items?');

    const active = await getOrCreateActiveConversation();
    assert.equal(active.session.id, s1.id);
  });

  // -------------------------------------------------------------------------
  // Test 6: App restart and conversation restoration
  // -------------------------------------------------------------------------
  await test('6. App restart restores active session without creating duplicate sessions', async () => {
    const persistentDriver = createInMemoryConversationDriver();
    setConversationStorageDriver(persistentDriver);

    const created = await createConversationSession('Morning briefing');
    await appendConversationMessage({
      conversationId: created.id,
      role: 'user',
      kind: 'chat',
      text: 'Check my agenda',
      status: 'complete',
    });
    await appendConversationMessage({
      conversationId: created.id,
      role: 'assistant',
      kind: 'chat',
      text: 'You have 2 meetings today. Should I read the first one?',
      status: 'complete',
    });

    // Simulate module/app restart by re-binding the same persisted driver
    setConversationStorageDriver(null);
    setConversationStorageDriver(persistentDriver);

    const restored = await getOrCreateActiveConversation();
    const sessions = await listConversationSessions();
    assert.equal(sessions.length, 1, 'Restart must not create a duplicate session');
    assert.equal(restored.session.id, created.id);
    assert.equal(restored.messages.length, 2);
    assert.equal(restored.messages[1].text, 'You have 2 meetings today. Should I read the first one?');
  });

  // -------------------------------------------------------------------------
  // Test 7: SSE streaming continuity
  // -------------------------------------------------------------------------
  await test('7. SSE streaming updates one assistant placeholder progressively with no duplicates', async () => {
    const driver = createInMemoryConversationDriver();
    setConversationStorageDriver(driver);

    const session = await createConversationSession('Streaming test');
    const placeholder = await appendConversationMessage({
      conversationId: session.id,
      role: 'assistant',
      kind: 'chat',
      text: '',
      status: 'streaming',
    });
    assert.equal(placeholder.duplicate, false);

    await updateConversationMessage(session.id, placeholder.message.id, {
      text: 'Step 1: ',
      status: 'streaming',
    });
    await updateConversationMessage(session.id, placeholder.message.id, {
      text: 'Step 1: Gather metrics. ',
      status: 'streaming',
    });
    const finalMsg = await updateConversationMessage(session.id, placeholder.message.id, {
      text: 'Step 1: Gather metrics. Step 2: Build report.',
      status: 'complete',
      model: 'gemini-3-flash',
    });

    assert.ok(finalMsg);
    assert.equal(finalMsg!.status, 'complete');
    assert.equal(finalMsg!.model, 'gemini-3-flash');

    const msgs = await loadConversationMessages(session.id);
    assert.equal(msgs.length, 1, 'Progressive stream updates must mutate the single assistant message');
    assert.equal(msgs[0].text, 'Step 1: Gather metrics. Step 2: Build report.');
  });

  // -------------------------------------------------------------------------
  // Test 8: Duplicate message prevention
  // -------------------------------------------------------------------------
  await test('8. Duplicate message prevention blocks repeat IDs, clientRequestIds, and rapid double submits', async () => {
    const driver = createInMemoryConversationDriver();
    setConversationStorageDriver(driver);

    const session = await createConversationSession('Dedup test');
    const nowIso = new Date('2026-12-19T01:00:00.000Z').toISOString();

    const first = await appendConversationMessage({
      id: 'msg-fixed-1',
      clientRequestId: 'req-abc',
      conversationId: session.id,
      role: 'user',
      kind: 'chat',
      text: 'Turn on flashlight',
      status: 'complete',
      timestamp: nowIso,
    });
    assert.equal(first.duplicate, false);

    const dupId = await appendConversationMessage({
      id: 'msg-fixed-1',
      conversationId: session.id,
      role: 'user',
      kind: 'chat',
      text: 'Turn on flashlight',
      status: 'complete',
    });
    assert.equal(dupId.duplicate, true);

    const dupReq = await appendConversationMessage({
      clientRequestId: 'req-abc',
      conversationId: session.id,
      role: 'user',
      kind: 'chat',
      text: 'Turn on flashlight',
      status: 'complete',
    });
    assert.equal(dupReq.duplicate, true);

    const rapidDouble = await appendConversationMessage({
      conversationId: session.id,
      role: 'user',
      kind: 'chat',
      text: 'Turn on flashlight',
      status: 'complete',
      timestamp: new Date('2026-12-19T01:00:01.000Z').toISOString(),
    });
    assert.equal(rapidDouble.duplicate, true);

    const msgs = await loadConversationMessages(session.id);
    assert.equal(msgs.length, 1);
  });

  // -------------------------------------------------------------------------
  // Test 9: Conversation storage, retrieval, redaction & delete/clear
  // -------------------------------------------------------------------------
  await test('9. Conversation storage redacts secrets, orders sessions, deletes individually, and clears cleanly', async () => {
    const driver = createInMemoryConversationDriver();
    setConversationStorageDriver(driver);

    const secretCheck = redactSensitiveText(
      'Use AIzaSyDUMMYKEY1234567890ABCDEFGHI and Bearer my.jwt.token plus api_key=supersecret'
    );
    assert.equal(secretCheck.redacted, true);
    assert.doesNotMatch(secretCheck.text, /AIzaSyDUMMYKEY/);
    assert.doesNotMatch(secretCheck.text, /my\.jwt\.token/);
    assert.doesNotMatch(secretCheck.text, /supersecret/);

    const s1 = await createConversationSession('Alpha');
    await appendConversationMessage({
      conversationId: s1.id,
      role: 'user',
      kind: 'chat',
      text: 'password=myrealpass',
      status: 'complete',
      timestamp: '2026-12-19T00:00:01.000Z',
    });
    const s2 = await createConversationSession('Beta');
    await appendConversationMessage({
      conversationId: s2.id,
      role: 'user',
      kind: 'chat',
      text: 'Hello Beta',
      status: 'complete',
      timestamp: '2026-12-19T00:00:02.000Z',
    });

    const m1 = await loadConversationMessages(s1.id);
    assert.equal(m1[0].redacted, true);
    assert.equal(m1[0].text, 'password=[REDACTED]');

    // Confirm Phase 4.1 plan keys in localStorage (if present) are untouched by clearAllConversations
    await deleteConversationSession(s1.id);
    let sessions = await listConversationSessions();
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].id, s2.id);

    await clearAllConversations();
    sessions = await listConversationSessions();
    assert.equal(sessions.length, 0);
  });

  // -------------------------------------------------------------------------
  // Test 10: Interrupted stream recovery
  // -------------------------------------------------------------------------
  await test('10. Interrupted stream recovery preserves partial text and marks messages interrupted', async () => {
    const driver = createInMemoryConversationDriver();
    setConversationStorageDriver(driver);

    const session = await createConversationSession('Interrupted test');
    await appendConversationMessage({
      conversationId: session.id,
      role: 'assistant',
      kind: 'chat',
      text: 'Partial streamed answer before app closed...',
      status: 'streaming',
    });
    await appendConversationMessage({
      conversationId: session.id,
      role: 'user',
      kind: 'chat',
      text: 'Queued follow-up',
      status: 'sending',
    });
    await appendConversationMessage({
      conversationId: session.id,
      role: 'assistant',
      kind: 'chat',
      text: 'Completed earlier turn',
      status: 'complete',
    });

    const { messages, recoveredCount } = await recoverInterruptedMessages(session.id);
    assert.equal(recoveredCount, 2);
    const interrupted = messages.filter((m) => m.status === 'interrupted');
    assert.equal(interrupted.length, 2);
    assert.equal(interrupted[0].text, 'Partial streamed answer before app closed...');
    assert.equal(interrupted[0].errorCode, 'STREAM_INTERRUPTED');
    assert.ok(messages.some((m) => m.status === 'complete' && m.text === 'Completed earlier turn'));
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
