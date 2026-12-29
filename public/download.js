(() => {
  const root = document.getElementById('dl-root');
  if (!root) return;
  const fileUrl = root.dataset.fileUrl || '';
  const filename = root.dataset.filename || 'download';
  const mime = root.dataset.mime || 'application/octet-stream';
  const expectedSize = Number(root.dataset.size) || 0;
  const shareBtn = document.getElementById('dl-share');
  const copyBtn = document.getElementById('dl-copy');
  const statusEl = document.getElementById('dl-status');

  const fmtSize = bytes => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
  const setStatus = text => { if (statusEl) statusEl.textContent = text || ''; };

  const canShareFiles = typeof navigator.share === 'function' && typeof File === 'function';
  const SHARE_LIMIT = 100 * 1024 * 1024;
  let cachedFile = null;
  let busy = false;

  if (shareBtn && (!canShareFiles || (expectedSize && expectedSize > SHARE_LIMIT))) {
    shareBtn.hidden = true;
  }

  shareBtn?.addEventListener('click', async () => {
    if (busy || !fileUrl) return;
    if (cachedFile) {
      try {
        await navigator.share({ files: [cachedFile], title: filename });
        setStatus('');
      } catch (err) {
        if (err?.name !== 'AbortError') setStatus('Could not open the Share sheet. Try Download file instead.');
      }
      return;
    }
    busy = true;
    const origText = shareBtn.textContent;
    shareBtn.disabled = true;
    shareBtn.textContent = 'Preparing…';
    setStatus('Downloading file from your Mac…');
    try {
      const res = await fetch(fileUrl, { cache: 'no-store' });
      if (!res.ok) throw new Error(`Download failed (${res.status}).`);
      const total = Number(res.headers.get('content-length')) || expectedSize || 0;
      let blob;
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks = [];
        let loaded = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          loaded += value.byteLength;
          shareBtn.textContent = total ? `Preparing… ${Math.min(99, Math.round((loaded / total) * 100))}%` : `Preparing… ${fmtSize(loaded)}`;
        }
        blob = new Blob(chunks, { type: mime });
      } else {
        blob = await res.blob();
      }
      const file = new File([blob], filename, { type: mime });
      if (navigator.canShare && !navigator.canShare({ files: [file] })) {
        setStatus('Your browser cannot share this file type. Use Download file below.');
        shareBtn.hidden = true;
        return;
      }
      cachedFile = file;
      try {
        await navigator.share({ files: [file], title: filename });
        shareBtn.textContent = origText;
        setStatus('');
      } catch (err) {
        if (err?.name === 'AbortError') {
          shareBtn.textContent = origText;
          setStatus('');
        } else {
          // iOS expires user activation while a larger fetch runs; the next tap opens the Share sheet immediately.
          shareBtn.textContent = 'Tap to Save / Share';
          setStatus('File ready — tap Save / Share again to save to Photos or Files.');
        }
      }
    } catch (err) {
      shareBtn.textContent = origText;
      setStatus(err?.message || 'Could not fetch the file. Try Download file instead.');
    } finally {
      busy = false;
      shareBtn.disabled = false;
    }
  });

  copyBtn?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      setStatus('Download link copied — paste it into Safari if needed.');
    } catch {
      setStatus(location.href);
    }
  });
})();
