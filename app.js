/* ============================================================
   NimbusVault — app.js  (Direct S3 upload, no backend needed)
   Bucket: my-file-storage0001
   ============================================================ */
'use strict';

// ══════════════════════════════════════════════════════════════
//  ⚙️  CONFIGURATION — Fill in your AWS credentials here
// ══════════════════════════════════════════════════════════════
const AWS_CONFIG = {
  accessKeyId:     'AKIASDTNZJBPD3MUUAUY',          // ← paste your Access Key ID
  secretAccessKey: 'LJtIeejHSSEFsHHnvUVuvaQSgtsecalzy3C5STcM',          // ← paste your Secret Access Key
  region:          'ap-south-1', // ← your bucket region
  bucket:          'my-file-storage0001',
};

// ── State ─────────────────────────────────────────────────────
const STATE = {
  files:        [],
  filter:       'all',
  search:       '',
  sort:         'date-desc',
  viewMode:     'grid',
  selectedFile: null,
  totalUsed:    0,
  MAX_STORAGE:  5 * 1024 * 1024 * 1024,
};

// ── DOM refs ──────────────────────────────────────────────────
const $  = id => document.getElementById(id);
const uploadZone    = $('upload-zone');
const fileInput     = $('file-input');
const filesGrid     = $('files-grid');
const emptyState    = $('empty-state');
const searchInput   = $('search-input');
const sortSelect    = $('sort-select');
const viewToggle    = $('view-toggle');
const viewIconGrid  = $('view-icon-grid');
const viewIconList  = $('view-icon-list');
const progressPanel = $('progress-panel');
const progressList  = $('progress-list');
const uploadCount   = $('upload-count');
const configBanner  = $('config-banner');
const settingsModal = $('settings-modal');
const fileModal     = $('file-modal');
const storageFill   = $('storage-fill');
const storagePct    = $('storage-pct');
const storageDetail = $('storage-detail');
const filesTitle    = $('files-title');
const toastEl       = $('toast');

// ── Helpers ───────────────────────────────────────────────────
function isConfigured() {
  const cfg = getSavedConfig();
  return !!(cfg.accessKeyId && cfg.secretAccessKey);
}

function getSavedConfig() {
  // Merge hardcoded config with anything saved in localStorage
  try {
    const saved = JSON.parse(localStorage.getItem('nimbus_aws_config') || '{}');
    return {
      accessKeyId:     saved.accessKeyId     || AWS_CONFIG.accessKeyId,
      secretAccessKey: saved.secretAccessKey || AWS_CONFIG.secretAccessKey,
      region:          saved.region          || AWS_CONFIG.region,
      bucket:          saved.bucket          || AWS_CONFIG.bucket,
    };
  } catch { return { ...AWS_CONFIG }; }
}

// ── Persist ───────────────────────────────────────────────────
function loadData() {
  try {
    const savedFiles = localStorage.getItem('nimbus_files');
    if (savedFiles) {
      STATE.files    = JSON.parse(savedFiles);
      STATE.totalUsed = STATE.files.reduce((a, f) => a + (f.size || 0), 0);
    }
  } catch(e) { console.warn('loadData error', e); }
}
function saveFiles() {
  localStorage.setItem('nimbus_files', JSON.stringify(STATE.files));
}

// ── AWS Signature V4 (pure browser, no SDK needed) ────────────
async function sha256hex(data) {
  const buf = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2,'0')).join('');
}

async function hmac(key, msg) {
  const k = typeof key === 'string' ? new TextEncoder().encode(key) : key;
  const m = typeof msg === 'string' ? new TextEncoder().encode(msg) : msg;
  const ck = await crypto.subtle.importKey('raw', k, { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', ck, m));
}

function hex(buf) {
  return [...buf].map(b => b.toString(16).padStart(2,'0')).join('');
}

async function buildPresignedUrl(cfg, s3Key, contentType, expiresSeconds = 300) {
  const { accessKeyId, secretAccessKey, region, bucket } = cfg;
  const host     = `${bucket}.s3.${region}.amazonaws.com`;
  const now      = new Date();
  const amzDate  = now.toISOString().replace(/[:\-]|\.\d{3}/g,'').slice(0,15) + 'Z';
  const dateStamp= amzDate.slice(0,8);
  const credScope= `${dateStamp}/${region}/s3/aws4_request`;
  const credential = `${accessKeyId}/${credScope}`;

  // Canonical query string (must be sorted)
  const queryParams = new URLSearchParams({
    'X-Amz-Algorithm':     'AWS4-HMAC-SHA256',
    'X-Amz-Credential':    credential,
    'X-Amz-Date':          amzDate,
    'X-Amz-Expires':       String(expiresSeconds),
    'X-Amz-SignedHeaders': 'content-type;host',
  });
  // Sort keys alphabetically
  const sortedQuery = [...queryParams.entries()]
    .sort(([a],[b]) => a < b ? -1 : 1)
    .map(([k,v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const canonicalRequest = [
    'PUT',
    '/' + s3Key,
    sortedQuery,
    `content-type:${contentType}\nhost:${host}\n`,
    'content-type;host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credScope,
    await sha256hex(canonicalRequest),
  ].join('\n');

  const kDate    = await hmac('AWS4' + secretAccessKey, dateStamp);
  const kRegion  = await hmac(kDate,  region);
  const kService = await hmac(kRegion,'s3');
  const kSigning = await hmac(kService,'aws4_request');
  const signature = hex(await hmac(kSigning, stringToSign));

  return `https://${host}/${s3Key}?${sortedQuery}&X-Amz-Signature=${signature}`;
}

// ── Upload a single file to S3 ────────────────────────────────

// ── Presigned DELETE URL ──────────────────────────────────────
async function buildPresignedDeleteUrl(cfg, s3Key, expiresSeconds = 60) {
  const { accessKeyId, secretAccessKey, region, bucket } = cfg;
  const host      = `${bucket}.s3.${region}.amazonaws.com`;
  const now       = new Date();
  const amzDate   = now.toISOString().replace(/[:\-]|\\.\d{3}/g,'').slice(0,15) + 'Z';
  const dateStamp = amzDate.slice(0,8);
  const credScope = `${dateStamp}/${region}/s3/aws4_request`;
  const credential= `${accessKeyId}/${credScope}`;

  const queryParams = new URLSearchParams({
    'X-Amz-Algorithm':     'AWS4-HMAC-SHA256',
    'X-Amz-Credential':    credential,
    'X-Amz-Date':          amzDate,
    'X-Amz-Expires':       String(expiresSeconds),
    'X-Amz-SignedHeaders': 'host',
  });
  const sortedQuery = [...queryParams.entries()]
    .sort(([a],[b]) => a < b ? -1 : 1)
    .map(([k,v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const canonicalRequest = [
    'DELETE',
    '/' + s3Key,
    sortedQuery,
    `host:${host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credScope,
    await sha256hex(canonicalRequest),
  ].join('\n');

  const kDate    = await hmac('AWS4' + secretAccessKey, dateStamp);
  const kRegion  = await hmac(kDate,   region);
  const kService = await hmac(kRegion, 's3');
  const kSigning = await hmac(kService,'aws4_request');
  const signature = hex(await hmac(kSigning, stringToSign));

  return `https://${host}/${s3Key}?${sortedQuery}&X-Amz-Signature=${signature}`;
}

// ── Delete file from S3 ───────────────────────────────────────
async function deleteFromS3(s3Key) {
  const cfg = getSavedConfig();
  if (!cfg.accessKeyId || !cfg.secretAccessKey || !s3Key) return;
  const url  = await buildPresignedDeleteUrl(cfg, s3Key);
  const resp = await fetch(url, { method: 'DELETE' });
  // S3 returns 204 No Content on success
  if (resp.status !== 204 && resp.status !== 200) {
    const text  = await resp.text();
    const match = text.match(/<Message>(.*?)<\/Message>/);
    throw new Error(match ? match[1] : `S3 delete failed (HTTP ${resp.status})`);
  }
}

async function uploadToS3(file, onProgress) {
  const cfg = getSavedConfig();

  if (!cfg.accessKeyId || !cfg.secretAccessKey) {
    throw new Error('AWS credentials not configured. Click ⚙ Settings to add them.');
  }

  const s3Key      = `uploads/${Date.now()}_${file.name.replace(/\s+/g,'_')}`;
  const contentType= file.type || 'application/octet-stream';
  const url        = await buildPresignedUrl(cfg, s3Key, contentType);

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url, true);
    xhr.setRequestHeader('Content-Type', contentType);

    xhr.upload.onprogress = e => {
      if (e.lengthComputable) onProgress(Math.round(e.loaded / e.total * 100));
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({
          key:    s3Key,
          fileUrl:`https://${cfg.bucket}.s3.${cfg.region}.amazonaws.com/${s3Key}`,
        });
      } else {
        // Parse AWS error XML for a readable message
        const match = xhr.responseText.match(/<Message>(.*?)<\/Message>/);
        const msg   = match ? match[1] : `HTTP ${xhr.status}`;
        reject(new Error(`S3 error: ${msg}`));
      }
    };
    xhr.onerror = () => reject(new Error('Network error. Check bucket CORS settings.'));
    xhr.send(file);
  });
}

// ── Handle file selection ─────────────────────────────────────
async function handleFiles(fileList) {
  const files = Array.from(fileList);
  if (!files.length) return;

  uploadCount.textContent = files.length;
  progressPanel.classList.add('show');
  progressList.innerHTML = '';

  for (const file of files) {
    // Build progress row
    const item = document.createElement('div');
    item.className = 'progress-item';
    item.innerHTML = `
      <div class="progress-item-name">
        <span>${truncate(file.name, 28)}</span>
        <span class="progress-item-pct">0%</span>
      </div>
      <div class="progress-bar-wrap">
        <div class="progress-bar-fill" style="width:0%"></div>
      </div>`;
    progressList.appendChild(item);

    const barFill  = item.querySelector('.progress-bar-fill');
    const pctLabel = item.querySelector('.progress-item-pct');

    // Add file card immediately (uploading state)
    const fileId  = 'f_' + Date.now() + '_' + Math.random().toString(36).slice(2);
    const fileObj = {
      id:     fileId,
      name:   file.name,
      size:   file.size,
      type:   file.type,
      key:    '',
      url:    '',
      date:   new Date().toISOString(),
      status: 'uploading',
    };
    STATE.files.unshift(fileObj);
    renderFiles();

    try {
      const result = await uploadToS3(file, pct => {
        barFill.style.width     = pct + '%';
        pctLabel.textContent    = pct + '%';
      });

      barFill.style.width  = '100%';
      pctLabel.textContent = '100%';

      fileObj.key    = result.key;
      fileObj.url    = result.fileUrl;
      fileObj.status = 'done';
      STATE.totalUsed += file.size;
      showToast(`✓ ${file.name} uploaded`, 'success');

    } catch (err) {
      fileObj.status = 'error';
      console.error('Upload error:', err);
      showToast('✗ ' + err.message, 'error');

      // Show friendly error in progress row
      const errDiv = document.createElement('div');
      errDiv.style.cssText = 'color:#fc8181;font-size:0.72rem;margin-top:4px;';
      errDiv.textContent = err.message;
      item.appendChild(errDiv);
    }

    saveFiles();
    updateStorageMeter();
    renderFiles();
  }

  setTimeout(() => progressPanel.classList.remove('show'), 4000);
}

// ── Render helpers ────────────────────────────────────────────
const CATEGORY_MAP = {
  images:    t => t.startsWith('image/'),
  videos:    t => t.startsWith('video/'),
  documents: t => ['pdf','msword','wordprocessing','spreadsheet','presentation','text/plain'].some(x => t.includes(x)),
};

function getCategory(type) {
  for (const [cat, fn] of Object.entries(CATEGORY_MAP)) {
    if (fn(type)) return cat;
  }
  return 'other';
}

const ICON_MAP = {
  'image':           '🖼',
  'video':           '🎬',
  'audio':           '🎵',
  'application/pdf': '📕',
  'text':            '📄',
  'word':            '📘',
  'spreadsheet':     '📗',
  'excel':           '📗',
  'presentation':    '📙',
  'powerpoint':      '📙',
  'zip':             '📦',
  'json':            '⚙️',
  'default':         '📁',
};

function getIcon(type) {
  const t = type || '';
  for (const [key, icon] of Object.entries(ICON_MAP)) {
    if (t.includes(key)) return icon;
  }
  return ICON_MAP.default;
}

function formatSize(b) {
  if (!b) return '—';
  if (b < 1024)            return b + ' B';
  if (b < 1024**2)         return (b/1024).toFixed(1)    + ' KB';
  if (b < 1024**3)         return (b/1024**2).toFixed(1) + ' MB';
  return                         (b/1024**3).toFixed(2)  + ' GB';
}

function formatDate(iso) {
  return new Date(iso).toLocaleDateString('en-IN', { day:'numeric', month:'short', year:'numeric' });
}

function truncate(s, n) { return s.length > n ? s.slice(0,n-1)+'…' : s; }

function getFilteredFiles() {
  let list = [...STATE.files];
  if (STATE.filter !== 'all') list = list.filter(f => getCategory(f.type) === STATE.filter);
  if (STATE.search) {
    const q = STATE.search.toLowerCase();
    list = list.filter(f => f.name.toLowerCase().includes(q));
  }
  list.sort((a,b) => {
    switch(STATE.sort) {
      case 'date-desc': return new Date(b.date)-new Date(a.date);
      case 'date-asc':  return new Date(a.date)-new Date(b.date);
      case 'name-asc':  return a.name.localeCompare(b.name);
      case 'name-desc': return b.name.localeCompare(a.name);
      case 'size-desc': return b.size-a.size;
      default: return 0;
    }
  });
  return list;
}

function renderFiles() {
  filesGrid.querySelectorAll('.file-card').forEach(c => c.remove());
  const list = getFilteredFiles();

  if (!list.length) { emptyState.style.display = 'block'; return; }
  emptyState.style.display = 'none';

  list.forEach((file, idx) => {
    const card = document.createElement('div');
    card.className = 'file-card';
    card.style.animationDelay = `${idx * 0.04}s`;
    card.dataset.id = file.id;

    const isImg  = file.type.startsWith('image/');
    const thumb  = (isImg && file.url && file.url !== '#demo')
      ? `<img class="file-thumb" src="${file.url}" alt="" loading="lazy" onerror="this.style.display='none'">`
      : '';
    const icon   = `<span class="file-icon">${getIcon(file.type)}</span>`;

    card.innerHTML = `
      <div class="file-status ${file.status === 'uploading' ? 'uploading' : file.status === 'error' ? 'error' : ''}"></div>
      ${thumb || icon}
      <div class="file-name" title="${file.name}">${truncate(file.name, 22)}</div>
      <div class="file-meta-row">
        <span>${formatSize(file.size)}</span>
        <span>${formatDate(file.date)}</span>
      </div>`;

    if (file.status === 'error') card.style.opacity = '0.5';
    card.addEventListener('click', () => openFileModal(file));
    filesGrid.appendChild(card);
  });
}

// ── Storage meter ─────────────────────────────────────────────
function updateStorageMeter() {
  const pct = Math.min(100, (STATE.totalUsed / STATE.MAX_STORAGE) * 100);
  storageFill.style.width   = pct.toFixed(1) + '%';
  storagePct.textContent    = pct.toFixed(1) + '%';
  storageDetail.textContent = `${formatSize(STATE.totalUsed)} of 5 GB used`;
}

// ── File detail modal ─────────────────────────────────────────
function openFileModal(file) {
  STATE.selectedFile = file;
  $('file-modal-name').textContent = file.name;
  $('fm-type').textContent = file.type || 'Unknown';
  $('fm-size').textContent = formatSize(file.size);
  $('fm-date').textContent = formatDate(file.date);
  $('fm-key').textContent  = file.key || '—';

  const area = $('file-preview-area');
  area.innerHTML = '';
  if (file.type.startsWith('image/') && file.url && file.url !== '#demo') {
    const img = document.createElement('img');
    img.src = file.url;
    img.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:8px';
    img.onerror = () => { area.innerHTML = `<div class="big-file-icon">${getIcon(file.type)}</div>`; };
    area.appendChild(img);
  } else {
    area.innerHTML = `<div class="big-file-icon">${getIcon(file.type)}</div>`;
  }

  fileModal.classList.add('show');
}

function closeFileModal() {
  fileModal.classList.remove('show');
  STATE.selectedFile = null;
}

$('delete-file-btn').addEventListener('click', async () => {
  const f = STATE.selectedFile;
  if (!f) return;

  // Disable button to prevent double-click
  const btn = $('delete-file-btn');
  btn.disabled = true;
  btn.textContent = 'Deleting…';

  // 1️⃣ Delete from S3 first (if file was successfully uploaded)
  if (f.key && f.status === 'done') {
    try {
      await deleteFromS3(f.key);
    } catch (err) {
      console.error('S3 delete error:', err);
      showToast('⚠️ S3 delete failed: ' + err.message, 'error');
      btn.disabled = false;
      btn.textContent = 'Delete';
      return; // Don't remove from UI if S3 delete failed
    }
  }

  // 2️⃣ Remove from local state & UI
  STATE.files     = STATE.files.filter(x => x.id !== f.id);
  STATE.totalUsed = Math.max(0, STATE.totalUsed - f.size);
  saveFiles(); updateStorageMeter(); renderFiles();
  closeFileModal();
  showToast(`🗑 ${f.name} deleted from S3`, 'success');
});

$('download-file-btn').addEventListener('click', () => {
  const f = STATE.selectedFile;
  if (!f || !f.url || f.url === '#demo') { showToast('No file URL available', 'info'); return; }
  Object.assign(document.createElement('a'), { href: f.url, download: f.name, target: '_blank' }).click();
});

$('close-file-modal').addEventListener('click', closeFileModal);
fileModal.addEventListener('click', e => { if(e.target === fileModal) closeFileModal(); });

// ── Settings modal ────────────────────────────────────────────
function openSettings() {
  const cfg = getSavedConfig();
  $('aws-key').value    = cfg.accessKeyId;
  $('aws-secret').value = cfg.secretAccessKey;
  $('aws-region').value = cfg.region;
  settingsModal.classList.add('show');
}
function closeSettings() { settingsModal.classList.remove('show'); }

$('open-settings').addEventListener('click', openSettings);
$('close-settings').addEventListener('click', closeSettings);
$('cancel-settings').addEventListener('click', closeSettings);
settingsModal.addEventListener('click', e => { if(e.target === settingsModal) closeSettings(); });

$('save-settings').addEventListener('click', () => {
  const key    = $('aws-key').value.trim();
  const secret = $('aws-secret').value.trim();
  const region = $('aws-region').value;

  if (!key || !secret) { showToast('Both Access Key and Secret Key are required', 'error'); return; }

  localStorage.setItem('nimbus_aws_config', JSON.stringify({
    accessKeyId:     key,
    secretAccessKey: secret,
    region:          region,
    bucket:          'my-file-storage0001',
  }));

  configBanner.classList.add('hidden');
  closeSettings();
  showToast('✓ AWS credentials saved! Try uploading a file.', 'success');
});

// Check config on load
function checkConfig() {
  if (isConfigured()) {
    configBanner.classList.add('hidden');
  } else {
    configBanner.classList.remove('hidden');
  }
}

// ── Drag & drop ───────────────────────────────────────────────
uploadZone.addEventListener('dragover', e => { e.preventDefault(); uploadZone.classList.add('drag-over'); });
uploadZone.addEventListener('dragleave', ()=> uploadZone.classList.remove('drag-over'));
uploadZone.addEventListener('drop', e => {
  e.preventDefault();
  uploadZone.classList.remove('drag-over');
  handleFiles(e.dataTransfer.files);
});
uploadZone.addEventListener('click', e => { if(e.target.tagName !== 'LABEL') fileInput.click(); });
fileInput.addEventListener('change', () => { if(fileInput.files.length) handleFiles(fileInput.files); fileInput.value=''; });

// ── Close progress panel ──────────────────────────────────────
$('close-progress').addEventListener('click', () => progressPanel.classList.remove('show'));

// ── Config banner ─────────────────────────────────────────────
$('close-banner').addEventListener('click', () => configBanner.classList.add('hidden'));

// ── Sidebar nav ───────────────────────────────────────────────
document.querySelectorAll('.nav-item').forEach(item => {
  item.addEventListener('click', e => {
    e.preventDefault();
    document.querySelectorAll('.nav-item').forEach(i => i.classList.remove('active'));
    item.classList.add('active');
    STATE.filter = item.dataset.section;
    filesTitle.textContent = { all:'All Files', images:'Images', documents:'Documents', videos:'Videos', other:'Other' }[STATE.filter] || 'Files';
    renderFiles();
  });
});

searchInput.addEventListener('input', () => { STATE.search = searchInput.value.trim(); renderFiles(); });
sortSelect.addEventListener('change', () => { STATE.sort = sortSelect.value; renderFiles(); });

viewToggle.addEventListener('click', () => {
  STATE.viewMode = STATE.viewMode === 'grid' ? 'list' : 'grid';
  filesGrid.classList.toggle('list-view', STATE.viewMode === 'list');
  viewIconGrid.style.display = STATE.viewMode === 'list' ? 'block' : 'none';
  viewIconList.style.display = STATE.viewMode === 'grid' ? 'block' : 'none';
});

// ── Toast ─────────────────────────────────────────────────────
let toastTimer;
function showToast(msg, type = 'info') {
  toastEl.textContent = msg;
  toastEl.className   = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3500);
}

// ── Animated background ───────────────────────────────────────
(function() {
  const canvas = $('bg-canvas');
  const ctx    = canvas.getContext('2d');
  let W, H, pts;

  function resize() { W = canvas.width = innerWidth; H = canvas.height = innerHeight; }
  function init()   {
    pts = Array.from({length:55}, () => ({
      x: Math.random()*W, y: Math.random()*H,
      vx:(Math.random()-.5)*.35, vy:(Math.random()-.5)*.35,
      r: Math.random()*1.6+.3, a: Math.random()*.5+.15,
    }));
  }
  function draw() {
    ctx.clearRect(0,0,W,H);
    pts.forEach(p => {
      p.x+=p.vx; p.y+=p.vy;
      if(p.x<0)p.x=W; if(p.x>W)p.x=0;
      if(p.y<0)p.y=H; if(p.y>H)p.y=0;
      ctx.beginPath(); ctx.arc(p.x,p.y,p.r,0,Math.PI*2);
      ctx.fillStyle=`rgba(99,179,237,${p.a})`; ctx.fill();
    });
    for(let i=0;i<pts.length;i++) for(let j=i+1;j<pts.length;j++){
      const dx=pts[i].x-pts[j].x, dy=pts[i].y-pts[j].y, d=Math.hypot(dx,dy);
      if(d<130){
        ctx.beginPath(); ctx.moveTo(pts[i].x,pts[i].y); ctx.lineTo(pts[j].x,pts[j].y);
        ctx.strokeStyle=`rgba(99,179,237,${.08*(1-d/130)})`; ctx.lineWidth=.5; ctx.stroke();
      }
    }
    requestAnimationFrame(draw);
  }
  resize(); init(); draw();
  addEventListener('resize', ()=>{ resize(); init(); });
})();

// ── Init ──────────────────────────────────────────────────────
loadData();
updateStorageMeter();
renderFiles();
checkConfig();