import test from 'node:test';
import assert from 'node:assert/strict';
import { autoRoutePrefs, routableHarnesses, decideRoute, decideFollowup, decideModel, sessionModel } from '../server/router.js';

const known = ['codex', 'claude', 'gemini', 'pi', 'opencode'];
const sessions = [
  { id:'codex:one', nativeId:'one', harness:'codex', title:'Lunar dashboard', lastPrompt:'Add moon charts', cwd:'/tmp/lunar', updatedAt:new Date().toISOString() },
  { id:'codex:two', nativeId:'two', harness:'codex', title:'Billing service', lastPrompt:'Fix invoices', cwd:'/tmp/billing', updatedAt:new Date().toISOString() },
];

test('a harness switched off is left out of what Auto routing can pick', () => {
  const prefs = autoRoutePrefs({ off:['codex'] }, known);
  assert.deepEqual(routableHarnesses(['codex', 'claude', 'gemini'], prefs), ['claude', 'gemini']);
});

test('nothing is switched off by default, and unknown or repeated names are dropped', () => {
  assert.deepEqual(autoRoutePrefs(undefined, known), { off:[] });
  assert.deepEqual(autoRoutePrefs({ off:['codex', 'codex', 'bogus', 7] }, known), { off:['codex'] });
  assert.deepEqual(autoRoutePrefs({ off:'codex' }, known), { off:[] });
});

test('decideRoute matches closely related sessions or picks an available harness for a fresh task', async () => {
  const matched = await decideRoute('Improve the lunar dashboard', sessions, 'auto', null, { availableHarnesses:['codex'] });
  assert.equal(matched.session.id, 'codex:one');
  assert.equal(matched.source, 'local');

  const fresh = await decideRoute('Research this architecture', [], 'auto', null, { availableHarnesses:['gemini', 'codex'] });
  assert.equal(fresh.session, null);
  assert.equal(fresh.harness, 'gemini');
  assert.equal(fresh.source, 'local');

  const chosen = await decideRoute('Plan and verify the UI in browser', [], 'antigravity', null, { availableHarnesses:['codex', 'antigravity'] });
  assert.equal(chosen.harness, 'antigravity');
  assert.equal(chosen.source, 'selected');
});

test('automatic follow-ups stay in the original session and unavailable harness never triggers an automatic handoff', async () => {
  for (const mode of [undefined, 'auto', 'stay', 'codex']) {
    const result = await decideFollowup('Research charting libraries with screenshots', sessions[0], { mode, availableHarnesses:['codex', 'claude', 'gemini'] });
    assert.equal(result.handoff, false);
    assert.equal(result.session, sessions[0]);
    assert.equal(result.harness, 'codex');
  }
  for (const availableHarnesses of [[], ['gemini'], ['claude', 'gemini']]) {
    for (const preview of [false, true]) {
      await assert.rejects(decideFollowup('Keep going', sessions[0], { currentReady:false, currentDetail:'Sign in to Codex.', availableHarnesses, preview }), /Sign in to Codex.*This session stays on codex/);
    }
  }
  const handoff = await decideFollowup('x', sessions[0], { mode:'gemini', availableHarnesses:['codex', 'gemini'] });
  assert.equal(handoff.harness, 'gemini');
  assert.equal(handoff.handoff, true);
  assert.equal(handoff.source, 'selected');
  await assert.rejects(decideFollowup('x', sessions[0], { mode:'pi', availableHarnesses:['gemini'] }), /not ready/);
});

test('decideModel honors overrides, session models, single enabled models, and defaults', async () => {
  const config = { models:[
    { id:'fast', label:'Fast', description:'Simple edits', enabled:true },
    { id:'deep', label:'Deep', description:'Complex reasoning', enabled:true },
    { id:'off', label:'Off', description:'Disabled', enabled:false },
  ], defaultModel:'fast' };
  assert.equal((await decideModel('Design a parser', 'codex', config, { override:'deep' })).model, 'deep');
  await assert.rejects(decideModel('Design a parser', 'codex', config, { override:'off' }), /not enabled/);
  const kept = await decideModel('Keep going', 'codex', config, { session:{ ...sessions[0], currentModel:'deep' } });
  assert.equal(kept.model, 'deep');
  assert.equal(kept.source, 'session');
  const def = await decideModel('Simple fix', 'codex', config);
  assert.equal(def.model, 'fast');
  assert.equal(def.source, 'default');
  const single = await decideModel('Simple fix', 'codex', { models:[{ id:'only', label:'Only', enabled:true }], defaultModel:'' });
  assert.equal(single.model, 'only');
  assert.equal(single.source, 'single-option');
});

test('session model IDs map onto roster aliases', () => {
  const roster = [{ id:'flash' }, { id:'flash-lite' }, { id:'opus' }];
  assert.equal(sessionModel('gemini-2.5-flash-lite', roster).id, 'flash-lite');
  assert.equal(sessionModel('claude-opus-5-5', roster).id, 'opus');
  assert.equal(sessionModel('sonnet', roster), null);
});
