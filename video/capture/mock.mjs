// Shared by the capture scripts: demo data instead of the real API, and no Laya anywhere on the page.
import { demo } from './demo-data.mjs';

// Laya stays out of this video: its name is hidden or reworded on every page as it renders.
export const NO_LAYA = () => {
  try { localStorage.setItem('shed-notify-dismissed', '1'); } catch {}
  const clean = () => {
    if (!document.body) return;
    document.querySelectorAll('.brand small, #router-status, .settings-card').forEach(el => { el.style.display = 'none'; });
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) if (/laya/i.test(node.nodeValue)) node.nodeValue = node.nodeValue.replace(/✦ Laya chooses/g, '✦ Auto').replace(/Laya chooses/g, 'Shed chooses').replace(/local Laya/g, 'Shed').replace(/Laya/g, 'Shed');
    document.querySelectorAll('option').forEach(o => { if (/laya/i.test(o.textContent)) o.textContent = o.textContent.replace(/Laya chooses/g, 'Auto'); });
  };
  let queued = false;
  const schedule = () => { if (queued || !document.body) return; queued = true; setTimeout(() => { queued = false; clean(); }, 0); };
  new MutationObserver(schedule).observe(document, { childList:true, subtree:true, characterData:true });
  document.addEventListener('DOMContentLoaded', schedule);
};
export async function mock(page, state, landingPng) {
  await page.addInitScript(NO_LAYA);
  await page.route('**/api/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const res = demo.respond(state, req.method(), url.pathname, url.searchParams, req.postData());
    if (res === 'events') return route.fulfill({ status:200, headers:{ 'content-type':'text/event-stream' }, body:': demo\n\n' });
    if (res === 'landing') return route.fulfill({ status:200, headers:{ 'content-type':'image/png' }, body:landingPng });
    return route.fulfill({ status:res.status || 200, headers:{ 'content-type':'application/json' }, body:JSON.stringify(res.body) });
  });
}

// The bakery landing page an agent "made", used for the image preview in the Files tab.
export async function bakeryPng(browser) {
  const art = await browser.newPage({ viewport:{ width:1200, height:800 } });
  await art.setContent(`<body style="margin:0;font-family:Georgia,serif;background:linear-gradient(135deg,#f4d7b5,#e9b98c);height:800px;position:relative">
  <div style="background:#5b3a24;color:#fff3e2;padding:26px 40px;font:800 40px system-ui;display:flex">Rise Bakery<span style="margin-left:auto;font:500 24px system-ui">Tue–Sun · 7am–3pm</span></div>
  <div style="padding:90px 60px;color:#4a2e1c"><div style="font:800 96px/1 system-ui">Fresh sourdough<br>every morning</div>
  <div style="margin-top:40px;font:400 32px system-ui">Today: cardamom buns, rye loaf, plum tart</div>
  <div style="margin-top:44px;display:inline-block;background:#a6573d;color:#fff;font:600 30px system-ui;border-radius:14px;padding:20px 32px">Order for pickup</div></div></body>`);
  const png = await art.screenshot();
  await art.close();
  return png;
}

