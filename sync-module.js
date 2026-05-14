// ═══════════════════════════════════════════════════════════
//  DUKAAN AI BOT — SUPABASE SYNC ENGINE v2.0
//  Drop-in module: index.html ke <head> mein include karo
//  <script src="sync-module.js"></script>
//
//  REQUIRES: Supabase JS CDN (auto-loads below)
//  COMPATIBLE: peak_hours_feature.html + all v8/v9/v10 builds
// ═══════════════════════════════════════════════════════════

// ─── CONFIG — SIRF YEH LINES BADLEIN ───────────────────────
window.DUKAAN_CONFIG = {
  SUPABASE_URL:  'https://YOUR_PROJECT_ID.supabase.co',   // ← apna URL
  SUPABASE_ANON: 'YOUR_ANON_KEY_HERE',                    // ← anon key
  APP_VERSION:   'v10',
  SYNC_INTERVAL: 15000,   // 15 seconds
  MAX_DEVICES:   {        // Per plan device limits
    trial: 1, monthly: 2, quarterly: 2, yearly: 3, lifetime: 5
  }
};
// ────────────────────────────────────────────────────────────

(function() {
  'use strict';

  // ── Auto-load Supabase JS if not present ──
  if (!window.supabase) {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js';
    script.onload = () => DukaanSync.init();
    document.head.appendChild(script);
  }

  const CFG = window.DUKAAN_CONFIG;
  let _client = null;
  let _licenseKey = null;
  let _deviceId = localStorage.getItem('dukaan_device_id') || generateDeviceId();
  let _syncTimer = null;
  let _syncQueue = [];
  let _lastSync = null;
  let _realtimeChannel = null;
  let _isOnline = navigator.onLine;

  // ── Device ID ──
  function generateDeviceId() {
    const id = 'dev-' + crypto.randomUUID().slice(0, 8);
    localStorage.setItem('dukaan_device_id', id);
    return id;
  }

  // ── Supabase Client ──
  function getClient() {
    if (!_client && window.supabase) {
      _client = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON, {
        realtime: { params: { eventsPerSecond: 10 } }
      });
    }
    return _client;
  }

  // ══════════════════════════════════════
  //  LICENSE MANAGEMENT
  // ══════════════════════════════════════

  async function verifyLicense(key) {
    if (!navigator.onLine) {
      // Offline: check local cache
      const cached = localStorage.getItem('dukaan_license_cache');
      if (cached) {
        const data = JSON.parse(cached);
        if (data.key === key) {
          updateSyncStatus('offline');
          return { valid: true, ...data };
        }
      }
      return { valid: true, plan: 'offline' }; // Offline grace
    }

    try {
      const sb = getClient();
      const { data, error } = await sb.rpc('validate_license', { p_key: key });

      if (error) throw error;
      const result = data?.[0] || data;

      if (result?.valid) {
        // Cache license info
        localStorage.setItem('dukaan_license_cache', JSON.stringify({
          key,
          plan: result.plan,
          expires_at: result.expires_at,
          shop_name: result.shop_name,
          owner_name: result.owner_name,
          cached_at: Date.now()
        }));
      }

      return result || { valid: false };
    } catch (e) {
      console.warn('License verify error:', e);
      // Network error: use cached if recent (< 24h)
      const cached = localStorage.getItem('dukaan_license_cache');
      if (cached) {
        const data = JSON.parse(cached);
        if (data.key === key && Date.now() - data.cached_at < 86400000) {
          return { valid: true, ...data };
        }
      }
      return { valid: false };
    }
  }

  function setLicense(key) {
    _licenseKey = key;
    localStorage.setItem('dukaan_license_key', key);
  }

  function getLicense() {
    return _licenseKey || localStorage.getItem('dukaan_license_key');
  }

  // ══════════════════════════════════════
  //  SYNC ENGINE
  // ══════════════════════════════════════

  // Main save function — replaces localStorage saves
  async function saveRecord(dataType, recordId, payload) {
    const key = getLicense();
    if (!key) return false;

    // 1. Save locally first (instant UI)
    const localKey = `dukaan_${dataType}_${recordId}`;
    const record = { ...payload, _dirty: true, _updated: Date.now(), _device: _deviceId };
    localStorage.setItem(localKey, JSON.stringify(record));

    // 2. Add to queue
    const queueItem = {
      license_key: key,
      data_type: dataType,
      record_id: recordId,
      payload: { ...payload, _device: _deviceId },
      device_id: _deviceId,
      ts: Date.now()
    };
    _syncQueue.push(queueItem);
    saveQueueLocal();

    // 3. Try immediate sync
    await flushQueue();
    return true;
  }

  // Delete a record
  async function deleteRecord(dataType, recordId) {
    return saveRecord(dataType, recordId, { _deleted: true, _updated: Date.now() });
  }

  // Flush queue to Supabase
  async function flushQueue() {
    const key = getLicense();
    if (!key || !navigator.onLine) { updateSyncStatus('offline'); return; }
    if (_syncQueue.length === 0) { updateSyncStatus('synced'); return; }

    updateSyncStatus('syncing');
    const batch = _syncQueue.slice(0, 50);

    try {
      const sb = getClient();
      const { error } = await sb.rpc('upsert_tenant_batch', {
        p_records: JSON.stringify(batch)
      });

      if (error) throw error;

      // Remove synced items
      _syncQueue.splice(0, batch.length);
      saveQueueLocal();
      _lastSync = new Date().toISOString();
      localStorage.setItem('dukaan_last_sync', _lastSync);
      updateSyncStatus('synced');
    } catch (e) {
      console.warn('Sync error:', e);
      updateSyncStatus('offline');
    }
  }

  // Pull all data from cloud (on login / device change)
  async function pullFromCloud(since = null) {
    const key = getLicense();
    if (!key || !navigator.onLine) return null;

    updateSyncStatus('syncing');
    try {
      const sb = getClient();
      const { data, error } = await sb.rpc('get_tenant_delta', {
        p_key: key,
        p_since: since
      });

      if (error) throw error;

      const result = {};
      (data || []).forEach(row => {
        if (!row.deleted) {
          if (!result[row.data_type]) result[row.data_type] = [];
          result[row.data_type].push({ id: row.record_id, ...row.payload });
          // Also update localStorage
          localStorage.setItem(
            `dukaan_${row.data_type}_${row.record_id}`,
            JSON.stringify({ ...row.payload, _dirty: false })
          );
        }
      });

      _lastSync = new Date().toISOString();
      localStorage.setItem('dukaan_last_sync', _lastSync);
      updateSyncStatus('synced');

      // Fire event so app can reload data
      window.dispatchEvent(new CustomEvent('dukaan:data-pulled', { detail: result }));
      return result;
    } catch (e) {
      console.warn('Pull error:', e);
      updateSyncStatus('offline');
      return null;
    }
  }

  // Queue persistence
  function saveQueueLocal() {
    localStorage.setItem('dukaan_sync_queue', JSON.stringify(_syncQueue));
  }

  function loadQueueLocal() {
    try {
      const q = localStorage.getItem('dukaan_sync_queue');
      _syncQueue = q ? JSON.parse(q) : [];
    } catch { _syncQueue = []; }
  }

  // ══════════════════════════════════════
  //  REALTIME (Multi-device live sync)
  // ══════════════════════════════════════

  function subscribeRealtime() {
    const key = getLicense();
    const sb = getClient();
    if (!key || !sb) return;

    // Unsubscribe existing
    if (_realtimeChannel) {
      sb.removeChannel(_realtimeChannel);
    }

    _realtimeChannel = sb
      .channel(`tenant-${key}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'tenant_data',
        filter: `license_key=eq.${key}`
      }, (payload) => {
        const row = payload.new;
        if (!row || row.device_id === _deviceId) return; // Apni khud ki change ignore karo

        // Update local storage
        localStorage.setItem(
          `dukaan_${row.data_type}_${row.record_id}`,
          JSON.stringify({ ...row.payload, _dirty: false })
        );

        // Fire event for app to update UI
        window.dispatchEvent(new CustomEvent('dukaan:realtime-update', {
          detail: { type: row.data_type, id: row.record_id, data: row.payload, event: payload.eventType }
        }));

        // Show sync badge
        showSaveBadge('☁️ Synced');
      })
      .subscribe();
  }

  // ══════════════════════════════════════
  //  UI HELPERS
  // ══════════════════════════════════════

  function updateSyncStatus(status) {
    const map = { synced: '🟢 Synced', syncing: '🟡 Syncing...', offline: '🔴 Offline' };
    // Update any element with id="sync-status"
    const el = document.getElementById('sync-status');
    if (el) el.textContent = map[status] || '⚪';

    // Update header online dot color
    const dot = document.querySelector('.online-dot');
    if (dot) {
      dot.style.background = status === 'synced' ? '#4caf50' : status === 'syncing' ? '#ffd600' : '#e74c3c';
    }
  }

  function showSaveBadge(text = '✅ Saved') {
    const badge = document.querySelector('.save-badge');
    if (!badge) return;
    badge.textContent = text;
    badge.classList.add('show');
    setTimeout(() => badge.classList.remove('show'), 2000);
  }

  // License screen (if not already present in HTML)
  function showLicenseScreen() {
    if (document.getElementById('dukaan-license-modal')) return;

    const modal = document.createElement('div');
    modal.id = 'dukaan-license-modal';
    modal.style.cssText = 'position:fixed;inset:0;background:linear-gradient(135deg,#0B1E6D,#162e8a 60%,#FF6A00);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
    modal.innerHTML = `
      <div style="background:#fff;border-radius:24px;padding:32px 28px;width:100%;max-width:380px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.4)">
        <img src="icon-192.png" style="width:72px;height:72px;border-radius:18px;margin-bottom:16px" onerror="this.textContent='🏪';this.style.fontSize='48px'">
        <h2 style="color:#0B1E6D;font-size:20px;font-weight:800;margin-bottom:4px">Dukaan AI Bot</h2>
        <p style="color:#888;font-size:11px;margin-bottom:24px">Madni Digital Skills — Apni license key daalen</p>
        <input id="lic-key-input" placeholder="DUKAAN-XXXX-XXXX"
          style="width:100%;padding:14px;border:2px solid #dde;border-radius:12px;font-size:16px;text-align:center;letter-spacing:3px;text-transform:uppercase;font-family:monospace;outline:none;transition:border-color .2s"
          onfocus="this.style.borderColor='#0B1E6D'"
          oninput="this.value=this.value.toUpperCase()">
        <button id="lic-activate-btn"
          style="width:100%;margin-top:14px;padding:14px;background:linear-gradient(135deg,#0B1E6D,#FF6A00);color:#fff;border:none;border-radius:12px;font-size:15px;font-weight:800;cursor:pointer;font-family:inherit;transition:opacity .2s"
          onclick="DukaanSync.activateLicense()">
          🔑 Activate
        </button>
        <p id="lic-key-error" style="color:#e74c3c;font-size:11px;margin-top:10px;min-height:16px"></p>
        <div id="lic-sync-status" style="font-size:10px;color:#aaa;margin-top:8px">Supabase se connect ho raha hai...</div>
        <p style="font-size:10px;color:#bbb;margin-top:16px">Plans lene ke liye: <a href="plans.html" style="color:#0B1E6D;text-decoration:none;font-weight:700">yahan click karein</a></p>
      </div>`;
    document.body.appendChild(modal);

    // Enter key support
    modal.querySelector('#lic-key-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') DukaanSync.activateLicense();
    });
  }

  function hideLicenseScreen() {
    document.getElementById('dukaan-license-modal')?.remove();
  }

  // ══════════════════════════════════════
  //  PUBLIC API — window.DukaanSync
  // ══════════════════════════════════════

  window.DukaanSync = {

    // Initialize (called on page load)
    async init() {
      loadQueueLocal();
      window.addEventListener('online', () => {
        _isOnline = true;
        flushQueue();
        pullFromCloud(localStorage.getItem('dukaan_last_sync'));
      });
      window.addEventListener('offline', () => {
        _isOnline = false;
        updateSyncStatus('offline');
      });

      // Check existing license
      const savedKey = getLicense();
      if (savedKey) {
        const result = await verifyLicense(savedKey);
        if (result?.valid) {
          setLicense(savedKey);
          subscribeRealtime();
          startSyncTimer();
          await pullFromCloud(localStorage.getItem('dukaan_last_sync'));
          window.dispatchEvent(new CustomEvent('dukaan:ready', { detail: { key: savedKey, ...result } }));
          return;
        }
      }

      // No valid license — show screen
      showLicenseScreen();
    },

    // Called by license screen button
    async activateLicense() {
      const input = document.getElementById('lic-key-input');
      const errEl = document.getElementById('lic-key-error');
      const btn = document.getElementById('lic-activate-btn');
      const statusEl = document.getElementById('lic-sync-status');

      const key = input?.value?.trim().toUpperCase();
      if (!key || !key.startsWith('DUKAAN-')) {
        if (errEl) errEl.textContent = '❌ Key format galat hai (DUKAAN-XXXX-XXXX)';
        return;
      }

      if (btn) { btn.textContent = '⏳ Check ho raha hai...'; btn.disabled = true; }
      if (errEl) errEl.textContent = '';

      const result = await verifyLicense(key);

      if (!result?.valid) {
        if (errEl) errEl.textContent = '❌ Invalid ya expired license. Admin se rabta karein.';
        if (btn) { btn.textContent = '🔑 Activate'; btn.disabled = false; }
        return;
      }

      // Success!
      setLicense(key);
      hideLicenseScreen();
      subscribeRealtime();
      startSyncTimer();

      const pulled = await pullFromCloud();
      window.dispatchEvent(new CustomEvent('dukaan:ready', {
        detail: { key, ...result, pulled }
      }));

      showSaveBadge('✅ Activated!');
    },

    // Save any record (call this instead of localStorage directly)
    save: saveRecord,

    // Delete a record
    delete: deleteRecord,

    // Force pull from cloud
    pull: pullFromCloud,

    // Force sync now
    sync: flushQueue,

    // Get current license key
    getKey: getLicense,

    // Get device ID
    getDeviceId: () => _deviceId,

    // Check if online
    isOnline: () => navigator.onLine,

    // Logout / clear license
    logout() {
      localStorage.removeItem('dukaan_license_key');
      localStorage.removeItem('dukaan_license_cache');
      localStorage.removeItem('dukaan_last_sync');
      _licenseKey = null;
      if (_realtimeChannel && _client) _client.removeChannel(_realtimeChannel);
      clearInterval(_syncTimer);
      window.location.reload();
    }
  };

  // ── Sync Timer ──
  function startSyncTimer() {
    clearInterval(_syncTimer);
    _syncTimer = setInterval(flushQueue, CFG.SYNC_INTERVAL);
  }

  // ── Auto-init when DOM ready ──
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      if (window.supabase) DukaanSync.init();
      // else: init called by supabase script onload above
    });
  } else {
    if (window.supabase) DukaanSync.init();
  }

})();

// ══════════════════════════════════════════════════════════════
//  HOW TO USE IN YOUR index.html (peak_hours_feature.html):
// ══════════════════════════════════════════════════════════════
//
//  1. Is script ko <head> mein include karo:
//     <script src="sync-module.js"></script>
//
//  2. Top pe CONFIG update karo:
//     window.DUKAAN_CONFIG.SUPABASE_URL = 'https://xxx.supabase.co';
//     window.DUKAAN_CONFIG.SUPABASE_ANON = 'eyJ...';
//
//  3. App ready hone pe event listen karo:
//     window.addEventListener('dukaan:ready', (e) => {
//       console.log('License:', e.detail.key);
//       loadAppData(); // apna existing init function
//     });
//
//  4. Har save operation mein DukaanSync.save() use karo:
//     // Before (localStorage):
//     localStorage.setItem('inventory', JSON.stringify(data));
//
//     // After (Supabase sync):
//     await DukaanSync.save('inventory', itemId, data);
//     localStorage.setItem('inventory', JSON.stringify(data)); // local bhi rakhna
//
//  5. Realtime updates sun-ne ke liye:
//     window.addEventListener('dukaan:realtime-update', (e) => {
//       const { type, id, data } = e.detail;
//       if (type === 'inventory') refreshInventoryUI();
//       if (type === 'khata') refreshKhataUI();
//     });
// ══════════════════════════════════════════════════════════════
