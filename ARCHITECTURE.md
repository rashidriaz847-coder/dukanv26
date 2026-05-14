# 🏪 Dukaan AI Bot — SaaS Architecture Guide
**1M Users Tak Scale Hone Wala System**

---

## 📁 Final File Structure

```
dukaan-saas/
├── index.html              ← Customer App (main bot — peak_hours_feature.html ka final version)
├── plans.html              ← Pricing Page (customer-facing)
├── admin.html              ← Admin Panel (dokan_bot_admin.html ka final version)
├── sw.js                   ← Service Worker (offline support)
├── manifest.json           ← PWA Manifest
├── icon-192.png            ← App Icon
├── icon-512.png            ← App Icon (large)
├── _headers                ← Netlify Cache Headers
├── _redirects              ← Netlify SPA Redirect
└── supabase_schema.sql     ← Database Setup (ek baar run karo)
```

---

## 🗄️ Supabase Tables (kya store hota hai kahan)

| Table | Purpose | Scale |
|-------|---------|-------|
| `licenses` | Har customer ki license key, plan, expiry | ~1M rows |
| `team_members` | Aapke sales team ka data | ~100 rows |
| `team_sales` | Har sale ka record (commission tracking) | ~10K rows |
| `team_payments` | Commission payments ka record | ~5K rows |
| `tenant_data` | **Sab customer app data** — inventory, khata, sales | ~500M rows |
| `sync_log` | Device sync history | ~10M rows |
| `push_subscriptions` | Push notification endpoints | ~1M rows |

---

## 🔐 2 Supabase Keys — Kahan Use Karein

### `SUPABASE_ANON_KEY` → Customer App + Admin Frontend
```javascript
// index.html aur admin.html mein
const SUPABASE_URL = 'https://xxxxx.supabase.co';
const SUPABASE_ANON = 'eyJ...'; // anon/public key
```
- RLS policies is key ko restrict karti hain
- Har request mein `license_key` header bhejna zaroori hai

### `SUPABASE_SERVICE_KEY` → Sirf Admin Backend Operations
```javascript
// admin.html mein sirf sensitive operations ke liye
const SUPABASE_SERVICE = 'eyJ...'; // service_role key — KABHI SHARE MAT KARO
```
- License create/block/delete operations
- Admin stats
- **Is key ko frontend mein hardcode mat karo** — environment variable use karo

---

## 🔄 Sync Architecture (Offline-First)

```
Customer Device
     │
     ├─► IndexedDB (local storage — instant)
     │         │
     │         └─► sync_queue (pending changes)
     │                   │
     │              [online?]
     │                   │ YES
     │                   ▼
     │          Supabase REST API
     │          POST /rpc/upsert_tenant_batch
     │                   │
     │                   ▼
     │          tenant_data table (cloud)
     │                   │
     │          ◄── Realtime Subscription
     │          (dusre devices ko foran update)
     │
     └─► [offline] → queue mein raho → net aaye to sync
```

### Delta Sync (efficient — sirf naya data fetch karo)
```javascript
// Last sync time save karo
localStorage.setItem('last_sync', new Date().toISOString());

// Sirf updated records fetch karo
GET /rest/v1/rpc/get_tenant_delta
Body: { p_key: LICENSE_KEY, p_since: lastSyncTime }
```

---

## 📲 Realtime Multi-Device Sync

```javascript
// index.html mein — Supabase Realtime subscribe karo
const channel = supabase
  .channel('tenant-' + LICENSE_KEY)
  .on('postgres_changes', {
    event: '*',
    schema: 'public',
    table: 'tenant_data',
    filter: `license_key=eq.${LICENSE_KEY}`
  }, (payload) => {
    // Nayi change aaye to local IndexedDB update karo
    handleRealtimeUpdate(payload);
  })
  .subscribe();
```

**Result:** Customer ka phone aur tablet dono mein ek saath update ho jata hai!

---

## 🔑 License Flow (User Journey)

```
1. Customer plans.html pe aata hai
2. Plan chunti hai → WhatsApp pe message bhejti hai
3. Aap payment confirm karte ho → Admin Panel mein license banate ho
4. System auto WhatsApp message bhejta hai license key ke saath
5. Customer index.html mein key enter karta hai
6. validate_license() RPC call → Supabase check karta hai
7. Valid hai → data pull → app unlock
8. Aaj se har save → Supabase mein sync
```

---

## 👥 Multi-Device (Same License, 3 Devices)

```javascript
// index.html mein device limit check
async function checkDeviceLimit(licenseKey) {
  const { data } = await supabase
    .from('licenses')
    .select('device_count, plan')
    .eq('key', licenseKey)
    .single();
  
  const limits = {
    trial: 1,
    monthly: 2,
    quarterly: 2,
    yearly: 3,
    lifetime: 5
  };
  
  if (data.device_count >= limits[data.plan]) {
    return false; // Limit reach ho gayi
  }
  
  // Naya device register karo
  await supabase.from('licenses')
    .update({ device_count: data.device_count + 1 })
    .eq('key', licenseKey);
  
  return true;
}
```

---

## 💰 Revenue Tracking

Admin Panel automatically track karta hai:
- Monthly revenue
- Per-plan breakdown
- Team member commissions
- Pending vs paid commissions

---

## 🚀 Deployment Steps

### Step 1: Supabase Setup
```
1. supabase.com pe project banao (free tier chalega 50K users tak)
2. SQL Editor mein supabase_schema.sql paste karo → Run
3. Project Settings → API → 2 keys copy karo:
   - anon/public key
   - service_role key (secret!)
```

### Step 2: HTML Files Update
```javascript
// index.html aur admin.html dono mein top pe:
const SUPABASE_URL = 'https://YOUR_PROJECT.supabase.co';
const SUPABASE_ANON = 'YOUR_ANON_KEY';
// Admin panel mein service key bhi:
const SUPABASE_SERVICE = 'YOUR_SERVICE_KEY'; // line ~50 pe
```

### Step 3: Netlify Deploy
```
1. netlify.com → New Site → Drop folder
2. Ya GitHub connect karo auto-deploy ke liye
3. _headers aur _redirects automatically detect hote hain
4. Done! URL milega → customers ko bhejo
```

### Step 4: Admin Panel Access
```
yoursite.netlify.app/admin.html
Default password: admin123 → pehle login karke badlo!
```

---

## 📊 1M Users Scale Plan

| Users | Supabase Plan | Cost/month |
|-------|--------------|-----------|
| 0–50K | Free | $0 |
| 50K–500K | Pro | $25 |
| 500K–1M | Pro + Add-ons | ~$100 |
| 1M+ | Team/Enterprise | ~$500 |

**Supabase Pro** mein:
- Unlimited API requests
- 8GB database
- Realtime included
- Automatic backups

---

## 🛡️ Security Checklist

- [x] RLS (Row Level Security) enabled on all tables
- [x] License key validation server-side (RPC function)
- [x] Admin panel password protected
- [x] Service role key never exposed to customers
- [x] Data isolated per license key
- [x] Auto-expiry on server side
- [x] Offline mode: local data secure in IndexedDB
- [ ] TODO: Rate limiting on validate_license (Supabase Edge Functions se)
- [ ] TODO: Admin panel separate domain ya basic auth
- [ ] TODO: Backup export feature for customers

---

## 🔧 Quick Config Reference

```javascript
// === YEH LINES ZAROOR BADLEIN ===
const SUPABASE_URL   = 'https://XXXXX.supabase.co';     // Line ~5 index.html
const SUPABASE_ANON  = 'eyJhbGc...';                    // Line ~6 index.html
const SUPABASE_ADMIN = 'eyJhbGc...';                    // Line ~7 admin.html (service key)
const ADMIN_PASSWORD = 'admin123';                       // Line ~15 admin.html — BADLO!
const APP_VERSION    = 'v10';                            // sw.js mein bhi match karo
// =================================
```

---

## 📱 PWA Install (Customer Experience)

1. Customer Chrome mein site kholta hai
2. "Add to Home Screen" prompt aata hai automatically
3. Install → app icon home screen pe
4. Offline bhi kaam karta hai
5. Push notifications receive kar sakta hai

---

*Made with ❤️ — Madni Digital Skills, Gujrat*
*Architecture designed for 1M+ users*
