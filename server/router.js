const stop = new Set('a an the and or to for of in on at with from it this that i you we my our your please can could would should task project code app make build add fix update work session into through use using'.split(' '));
export function tokens(value) {
  return [...new Set(String(value || '').toLowerCase().match(/[a-z0-9]{3,}/g)?.filter(x => !stop.has(x)) || [])];
}
export function rankSessions(prompt, sessions, harness = 'auto') {
  const words = tokens(prompt);
  const now = Date.now();
  return sessions.filter(s => harness === 'auto' || s.harness === harness).map(session => {
    const titleWords = new Set(tokens(session.title));
    const recentWords = new Set(tokens(session.lastPrompt));
    const pathWords = new Set(tokens(session.cwd.replaceAll('/', ' ')));
    const titleHits = words.filter(w => titleWords.has(w));
    const recentHits = words.filter(w => recentWords.has(w));
    const pathHits = words.filter(w => pathWords.has(w));
    const ageDays = Math.max(0, (now - (Date.parse(session.updatedAt) || 0)) / 86400000);
    const score = titleHits.length * 4 + recentHits.length * 2 + pathHits.length * 3 + Math.max(0, 2 - Math.log2(ageDays + 1));
    return { session, score, reason: titleHits.length ? `Matches ${titleHits.slice(0, 3).join(', ')} in the session topic` : recentHits.length ? `Matches ${recentHits.slice(0, 3).join(', ')} in the recent conversation` : pathHits.length ? `Matches ${pathHits.slice(0, 3).join(', ')} in the project` : 'Recent session' };
  }).sort((a, b) => b.score - a.score);
}
// Harnesses switched off here are never picked by Auto routing (new sessions and matched sessions alike).
// Choosing one by hand, or following up in one of its sessions, still works.
export function autoRoutePrefs(saved = {}, known = []) {
  return { off:[...new Set((Array.isArray(saved.off) ? saved.off : []).filter(name => known.includes(name)))] };
}
export function routableHarnesses(healthy, prefs = {}) {
  return healthy.filter(name => !(prefs.off || []).includes(name));
}
export function chooseRoute(prompt, sessions, harness = 'auto', sessionId = null) {
  if (sessionId) {
    const session = sessions.find(s => s.id === sessionId);
    if (!session) throw new Error('That session is no longer available.');
    return { session, reason: 'Sent to the session you selected', confidence: 'selected' };
  }
  const ranked = rankSessions(prompt, sessions, harness);
  if (ranked[0]?.score >= 6) return { session: ranked[0].session, reason: ranked[0].reason, confidence: 'matched' };
  return { session: null, harness: harness === 'auto' ? 'codex' : harness, reason: 'Starting a fresh session because no existing topic matched closely', confidence: 'new' };
}

export async function decideRoute(prompt, sessions, harness = 'auto', sessionId = null, options = {}) {
  const local = chooseRoute(prompt, sessions, harness, sessionId);
  if (sessionId) return { ...local, source:'selected' };
  if (local.session) return { ...local, source:'local' };
  const availableHarnesses = (options.availableHarnesses || [...new Set(sessions.map(session => session.harness))]).filter(Boolean);
  const chosenHarness = harness === 'auto' ? (availableHarnesses[0] || local.harness || 'codex') : harness;
  return { ...local, harness:chosenHarness, source:harness === 'auto' ? 'local' : 'selected' };
}

// Existing sessions keep their native harness and context. Only an explicit user handoff starts a different harness.
export async function decideFollowup(prompt, session, options = {}) {
  const mode = options.mode || 'auto';
  if (!['auto', 'stay', session.harness].includes(mode)) {
    if (!(options.availableHarnesses || []).includes(mode)) throw new Error(`${mode} is not ready.`);
    return { session:null, harness:mode, handoff:true, reason:`Handing this session off to ${mode} as you selected`, source:'selected' };
  }
  if (options.currentReady === false) {
    throw new Error(`${options.currentDetail || `${session.harness} is not ready.`} This session stays on ${session.harness}; restore it or explicitly choose a handoff.`);
  }
  return { session, harness:session.harness, handoff:false, reason:`Continuing in the same ${session.harness} session`, source:'selected' };
}

export function sessionModel(id, models) {
  if (!id) return null;
  const value = id.toLowerCase();
  const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // An ID ending in a digit (claude-opus-5) is not found inside a longer version (claude-opus-5-5).
  // Aliases like "opus" match full IDs like "claude-opus-5-5"; the longest alias wins so "flash-lite" beats "flash".
  return [...models].sort((a, b) => b.id.length - a.id.length)
    .find(model => new RegExp(`(^|[^a-z0-9])${escape(model.id.toLowerCase())}(?![a-z0-9])${/\d$/.test(model.id) ? '(?!-\\d)' : ''}`).test(value)) || null;
}

export async function decideModel(prompt, harness, config, options = {}) {
  const enabled = config.models.filter(model => model.enabled);
  const defaultModel = config.defaultModel && enabled.some(model => model.id === config.defaultModel) ? config.defaultModel : '';
  const current = options.session?.harness === harness ? sessionModel(options.session.currentModel, enabled) : null;
  const fallback = current ? { model:current.id, source:'session', reason:`Keeping the session's current model, ${current.label}` }
    : { model:defaultModel || null, source:defaultModel ? 'default' : 'harness-default', reason:defaultModel ? 'Using the configured default model' : 'Using the harness default model' };
  if (options.override) {
    const selected = enabled.find(model => model.id === options.override);
    if (!selected) throw new Error('The selected model is not enabled for this harness.');
    return { model:selected.id, source:'selected', reason:'Using the model you selected' };
  }
  if (enabled.length === 1) return { model:enabled[0].id, source:'single-option', reason:'Only one model is enabled for this harness' };
  return fallback;
}
