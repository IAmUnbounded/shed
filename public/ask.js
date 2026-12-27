// The question an agent is waiting on, as a card in the chat: what it asks, the command, change or plan it is about, and
// its own options to tap. One card is used by the chat, the Terminal tab, sign-in windows and a factory's live page.
// The Mac reads the question from the agent's Terminal and types the answer there (server/menu.js, server/answer.js).
const CHECK_MS = 1200;

// `target()` says which Terminal to ask: { key, url, name, sessionId? } or null. `followUp(text)` sends a normal message.
export function createAskCard(box, { api, escapeHtml:esc, showFeedback, target, followUp, onChange = () => {}, onAnswered = () => {} }) {
  let shown = null, targetKey = '', version = '', picks = new Set(), sending = false, checking = false, blanks = 0, epoch = 0;

  const ownIndex = q => q.options.findIndex(option => option.text);
  const denyWords = q => q.deny !== undefined && Boolean(target()?.sessionId);

  function show(q, tail = '') {
    const card = q || (tail ? { key:`tail:${tail}`, tail } : null);
    const print = card && JSON.stringify([card.key, card.tail, card.steps, card.options?.map(option => [option.label, option.checked])]);
    if (print === (shown && shown.print)) return;
    const same = card && shown && card.key === shown.key;
    const words = same ? box.querySelector('.ask-words')?.value || '' : '', focused = same && box.contains(document.activeElement) && document.activeElement.classList.contains('ask-words');
    if (!same) picks = new Set((card?.options || []).flatMap((option, i) => (option.checked && !option.text ? [i] : [])));
    shown = card && { ...card, print };
    box.classList.toggle('hidden', !card);
    box.innerHTML = card ? (card.tail ? tailHtml(card) : questionHtml(card)) : '';
    if (words) box.querySelector('.ask-words').value = words;
    if (focused) box.querySelector('.ask-words')?.focus();
    syncSend();
    onChange(Boolean(card));
  }
  const head = right => `<div class="ask-head"><span class="ask-kicker">${esc(target()?.name || 'The agent')} needs your answer</span>${right || ''}</div>`;
  // A question Shed can't take apart: its last lines and the keys that usually answer one.
  const tailHtml = card => `${head()}<pre class="ask-detail">${esc(card.tail)}</pre><div class="ask-keys"><button type="button" class="pill" data-ask-key="">Press Enter</button><button type="button" class="pill" data-ask-key="y">Yes (y)</button><button type="button" class="pill" data-ask-key="n">No (n)</button></div>`;
  function questionHtml(q) {
    const place = q.steps ? `<span class="ask-steps">${q.steps.map(step => `<i class="${step.done ? 'done' : ''}">${step.done ? '✓ ' : ''}${esc(step.label)}</i>`).join('')}</span>` : q.progress ? `<span class="ask-steps"><i>${esc(q.progress)}</i></span>` : '';
    const options = q.options.map((option, i) => {
      if (option.submit || option.text) return ''; // these become the text box and the Send button
      const body = `<span><b>${esc(option.label)}</b>${option.description ? `<small>${esc(option.description)}</small>` : ''}</span>`;
      return option.checked === undefined
        ? `<button type="button" class="ask-option${i === q.deny ? ' is-no' : ''}" data-ask-option="${i}">${body}</button>`
        : `<button type="button" class="ask-option is-tick" role="checkbox" aria-checked="${picks.has(i)}" data-ask-pick="${i}"><i class="ask-box" aria-hidden="true"></i>${body}</button>`;
    }).join('');
    const own = ownIndex(q), words = q.typing || (own >= 0 && !(q.multi && q.returnSubmits)) || denyWords(q);
    const hint = q.typing ? 'Type your answer…' : own >= 0 ? (/^Tell Claude/.test(q.options[own].label) ? 'Or say what to change…' : q.multi ? 'Add your own…' : 'Or type your own answer…') : 'Or say no, and what to do instead…';
    // What was typed for this question earlier, when it is shown again.
    const before = own >= 0 && q.multi && q.options[own].checked ? q.options[own].label : '';
    return `${head(place)}
      ${q.title ? `<div class="ask-title">${esc(q.title)}</div>` : ''}
      <p class="ask-question">${esc(q.question)}</p>
      ${q.detail ? `<pre class="ask-detail" tabindex="0">${esc(q.detail)}</pre>` : ''}
      ${options ? `<div class="ask-options">${options}</div>` : ''}
      ${words || q.multi ? `<form class="ask-own">${words ? `<textarea class="ask-words" rows="1" maxlength="4000" aria-label="${esc(hint.replace('…', ''))}" placeholder="${esc(before ? `You wrote: ${before}` : hint)}"></textarea>` : '<span></span>'}<button type="submit" class="send-button">${q.multi ? 'Confirm' : 'Send'}</button></form>` : ''}`;
  }
  function syncSend() {
    const button = box.querySelector('.ask-own .send-button');
    if (button) button.disabled = sending || (!shown.multi && !box.querySelector('.ask-words')?.value.trim());
  }

  async function answer(input, button) {
    const to = target(), q = shown;
    if (!to || !q || sending) return;
    sending = true; epoch++;
    box.classList.add('sending'); button?.classList.add('chosen'); syncSend();
    box.querySelectorAll('button, textarea').forEach(el => { el.disabled = true; });
    const release = () => { box.classList.remove('sending'); box.querySelectorAll('.chosen').forEach(el => el.classList.remove('chosen')); box.querySelectorAll('button, textarea').forEach(el => { el.disabled = false; }); };
    let sent = false;
    try {
      // "No" plus what to do instead: the agent stops at the No, then gets the words as a message.
      const no = input.text && !q.typing && ownIndex(q) < 0 && q.deny !== undefined;
      const result = await api(to.url, { method:'POST', timeout:30000, body:JSON.stringify(q.tail ? { text:input.text } : no ? { key:q.key, option:q.deny } : { key:q.key, ...input }) });
      sent = true;
      if (target()?.key === to.key) { version = ''; if (!q.tail) show(result.question || null); else show(null); }
      if (no) await followUp(input.text, to);
      onAnswered(to);
    } catch (error) {
      // The words go back where they can be sent again.
      showFeedback(sent ? `It got your No, but not your message: ${error.message}` : error.message);
      version = '';
    } finally { sending = false; epoch++; release(); syncSend(); }
  }

  box.addEventListener('click', e => {
    const option = e.target.closest('[data-ask-option]'), pick = e.target.closest('[data-ask-pick]'), key = e.target.closest('[data-ask-key]');
    if (option) return answer({ option:Number(option.dataset.askOption) }, option);
    if (key) return answer({ text:key.dataset.askKey }, key);
    if (pick) { const i = Number(pick.dataset.askPick); if (!picks.delete(i)) picks.add(i); pick.setAttribute('aria-checked', String(picks.has(i))); }
  });
  box.addEventListener('submit', e => {
    e.preventDefault();
    const text = box.querySelector('.ask-words')?.value.trim() || '';
    if (shown?.multi) answer({ picks:[...picks], ...(text ? { text } : {}) }, e.submitter);
    else if (text) answer({ text }, e.submitter);
  });
  box.addEventListener('input', e => { e.target.style.height = ''; e.target.style.height = `${Math.min(e.target.scrollHeight + 2, 160)}px`; syncSend(); });
  box.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || !e.target.classList.contains('ask-words')) return;
    e.preventDefault(); box.querySelector('.ask-own .send-button')?.click();
  });

  async function check() {
    const to = target();
    if ((to?.key || '') !== targetKey) { targetKey = to?.key || ''; version = ''; blanks = 0; epoch++; show(null); }
    if (!to || document.hidden || checking || sending) return;
    checking = true;
    const at = epoch;
    try {
      const data = await api(`${to.url}?ask=1&v=${version}`);
      if (at !== epoch) return; // the session or the question changed while this was on its way
      if (data.same) { if (blanks === 1) { blanks = 2; show(null, shownTail); } return; }
      version = data.v;
      // Something unreadable is shown only when it is still there at the next look: it may be a screen half drawn.
      shownTail = data.tail || '';
      blanks = data.tail ? blanks + 1 : 0;
      if (data.question || !data.tail) show(data.question);
      else if (blanks > 1) show(null, data.tail);
    } catch { if (at === epoch) { version = ''; show(null); } } finally { checking = false; }
  }
  let shownTail = '';
  const timer = setInterval(check, CHECK_MS);
  return { stop:() => clearInterval(timer), get open() { return Boolean(shown); } };
}
