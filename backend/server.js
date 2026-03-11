/**
 * AmbulanceConnect AI — Backend Server (Fixed)
 * ─────────────────────────────────────────────
 * Run:  cd backend && npm install && node server.js
 * Open: http://localhost:5000
 */

const express = require('express');
const cors    = require('cors');
const path    = require('path');

const app  = express();
const PORT = 5000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ════════════════════════════════════════════════════════
// FLEET TEMPLATES  (no lat/lng here — added dynamically)
// ════════════════════════════════════════════════════════
const FLEET_TEMPLATES = [
  { id:'AMB-001', name:'Unit Alpha',   startStatus:'available', hospital:'City Hospital',     driver:'Ravi Kumar',   phone:'+91-9876543210' },
  { id:'AMB-002', name:'Unit Beta',    startStatus:'available', hospital:'General Hospital',  driver:'Suresh Reddy', phone:'+91-9876543211' },
  { id:'AMB-003', name:'Unit Gamma',   startStatus:'available', hospital:'Care Hospital',     driver:'Mahesh Babu',  phone:'+91-9876543212' },
  { id:'AMB-004', name:'Unit Delta',   startStatus:'available', hospital:'Apollo Hospital',   driver:'Prasad Rao',   phone:'+91-9876543213' },
  { id:'AMB-005', name:'Unit Echo',    startStatus:'busy',      hospital:'Metro Hospital',    driver:'Venkat Swamy', phone:'+91-9876543214' },
  { id:'AMB-006', name:'Unit Foxtrot', startStatus:'available', hospital:'Citizens Hospital', driver:'Ramesh Nair',  phone:'+91-9876543215' },
  { id:'AMB-007', name:'Unit Golf',    startStatus:'available', hospital:'Global Hospital',   driver:'Ajay Singh',   phone:'+91-9876543216' },
  { id:'AMB-008', name:'Unit Hotel',   startStatus:'busy',      hospital:'Rainbow Hospital',  driver:'Deepak Verma', phone:'+91-9876543217' },
];

// How far each ambulance is spread from center (in degrees)
const SPREAD = [
  { dLat:  0.0045, dLng:  0.0030 }, // ~560m  NE
  { dLat: -0.0060, dLng:  0.0050 }, // ~780m  SE
  { dLat:  0.0090, dLng: -0.0070 }, // ~1.1km NW
  { dLat: -0.0110, dLng: -0.0080 }, // ~1.4km SW
  { dLat:  0.0200, dLng:  0.0150 }, // ~2.5km NE
  { dLat: -0.0250, dLng:  0.0200 }, // ~3.2km SE
  { dLat:  0.0300, dLng: -0.0250 }, // ~3.9km NW
  { dLat: -0.0350, dLng: -0.0300 }, // ~4.6km SW
];

// Zone templates (offsets + metadata)
const ZONE_TEMPLATES = [
  { dLat:.008,  dLng:.006,  score:92, risk:'HIGH',   name:'Junction A'      },
  { dLat:-.010, dLng:.008,  score:91, risk:'HIGH',   name:'Highway Crossing'},
  { dLat:.015,  dLng:-.012, score:90, risk:'HIGH',   name:'Bus Terminal'    },
  { dLat:-.018, dLng:-.010, score:87, risk:'HIGH',   name:'Flyover'         },
  { dLat:.022,  dLng:.018,  score:86, risk:'HIGH',   name:'Market Circle'   },
  { dLat:-.025, dLng:.020,  score:84, risk:'HIGH',   name:'School Zone'     },
  { dLat:.030,  dLng:-.022, score:88, risk:'HIGH',   name:'Hospital Road'   },
  { dLat:-.032, dLng:-.025, score:76, risk:'MEDIUM', name:'Railway Gate'    },
  { dLat:.038,  dLng:.030,  score:72, risk:'MEDIUM', name:'Mall Entrance'   },
  { dLat:-.040, dLng:.032,  score:71, risk:'MEDIUM', name:'Bridge Point'    },
  { dLat:.045,  dLng:-.038, score:71, risk:'MEDIUM', name:'Main Signal'     },
  { dLat:-.048, dLng:-.040, score:68, risk:'MEDIUM', name:'Industrial Area' },
  { dLat:.052,  dLng:.044,  score:62, risk:'MEDIUM', name:'Stadium Road'    },
  { dLat:-.055, dLng:.048,  score:52, risk:'LOW',    name:'Toll Plaza'      },
  { dLat:.060,  dLng:-.050, score:45, risk:'LOW',    name:'Ring Road'       },
];

// ════════════════════════════════════════════════════════
// STATE
// ════════════════════════════════════════════════════════
let CENTER     = { lat: 17.3850, lng: 78.4867 }; // default = Hyderabad
let AMBULANCES = [];
let ZONES      = [];

// Build fleet + zones around a given center
function rebuildWorld(lat, lng) {
  CENTER = { lat, lng };

  AMBULANCES = FLEET_TEMPLATES.map((t, i) => ({
    id:       t.id,
    name:     t.name,
    status:   t.startStatus,
    hospital: t.hospital,
    driver:   t.driver,
    phone:    t.phone,
    lat:      lat + SPREAD[i].dLat,
    lng:      lng + SPREAD[i].dLng,
    homeLat:  lat + SPREAD[i].dLat,  // for reset
    homeLng:  lng + SPREAD[i].dLng,
  }));

  ZONES = ZONE_TEMPLATES.map((z, i) => ({
    id:     i + 1,
    lat:    lat + z.dLat,
    lng:    lng + z.dLng,
    weight: z.score / 100,
    score:  z.score,
    risk:   z.risk,
    zone:   z.name,
  }));

  console.log(`🌍 World rebuilt around (${lat.toFixed(4)}, ${lng.toFixed(4)})`);
}

// Build with default center on startup
rebuildWorld(CENTER.lat, CENTER.lng);

// ════════════════════════════════════════════════════════
// GPS SIMULATION ENGINE
// ════════════════════════════════════════════════════════
const activeMovements = {}; // { ambId → movement object }

function startGPSSimulation(ambId, targetLat, targetLng, adjETA) {
  // Cancel any existing simulation for this ambulance
  if (activeMovements[ambId]) {
    clearInterval(activeMovements[ambId].intervalId);
    delete activeMovements[ambId];
  }

  const amb = AMBULANCES.find(a => a.id === ambId);
  if (!amb) return; // safety check — FIX: was crashing if amb not found

  const totalSteps = Math.max(1, adjETA * 30); // 30 steps per minute
  const startLat   = amb.lat;
  const startLng   = amb.lng;
  let   stepCount  = 0;

  // Create the movement record FIRST before interval fires — FIX: was crashing on first tick
  activeMovements[ambId] = {
    targetLat, targetLng,
    intervalId: null, // filled in below
    steps: 0,
    totalSteps,
    ambId,
  };

  const intervalId = setInterval(() => {
    stepCount++;
    activeMovements[ambId].steps = stepCount; // safe — object exists now

    const progress = stepCount / totalSteps;

    if (progress >= 1.0) {
      amb.lat    = targetLat;
      amb.lng    = targetLng;
      amb.status = 'arrived';
      clearInterval(intervalId);
      delete activeMovements[ambId];
      console.log(`✅ ${ambId} ARRIVED`);
      return;
    }

    // Interpolate + small road wiggle
    amb.lat = startLat + (targetLat - startLat) * progress + (Math.random() - 0.5) * 0.0006;
    amb.lng = startLng + (targetLng - startLng) * progress + (Math.random() - 0.5) * 0.0006;

  }, 2000);

  activeMovements[ambId].intervalId = intervalId; // attach after creation — FIX
  console.log(`🛰️  GPS started: ${ambId} → ${totalSteps} steps`);
}

function stopAllSimulations() {
  Object.values(activeMovements).forEach(m => {
    if (m.intervalId) clearInterval(m.intervalId);
  });
  Object.keys(activeMovements).forEach(k => delete activeMovements[k]);
}

// ════════════════════════════════════════════════════════
// AI HELPERS
// ════════════════════════════════════════════════════════
function haversine(lat1, lng1, lat2, lng2) {
  const R   = 6371;
  const toR = v => v * Math.PI / 180;
  const a   = Math.sin(toR(lat2 - lat1) / 2) ** 2
    + Math.cos(toR(lat1)) * Math.cos(toR(lat2)) * Math.sin(toR(lng2 - lng1) / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function adjustETA(base, severity) {
  return Math.max(1, Math.round(base * (severity === 'high' ? 0.70 : severity === 'medium' ? 0.85 : 1.0)));
}

function predictRisk(traffic) {
  const h   = new Date().getHours();
  const tod = (h >= 8 && h <= 10) || (h >= 17 && h <= 20) ? 90 : 50;
  const s   = Math.min(100, Math.round(0.4 * traffic + 0.3 * tod + 0.3 * (Math.random() * 40 + 40)));
  return {
    score:   s,
    level:   s > 80 ? 'HIGH' : s > 50 ? 'MEDIUM' : 'LOW',
    message: s > 80 ? '⚠️ HIGH RISK ZONE — Priority dispatch activated'
           : s > 50 ? '🟡 Moderate risk area — Dispatch confirmed'
           :          '🟢 Low risk zone — Standard dispatch',
  };
}

// ════════════════════════════════════════════════════════
// ROUTES
// ════════════════════════════════════════════════════════

// GET /api/ambulances
app.get('/api/ambulances', (req, res) => {
  res.json({
    success:    true,
    total:      AMBULANCES.length,
    available:  AMBULANCES.filter(a => a.status === 'available').length,
    busy:       AMBULANCES.filter(a => a.status === 'busy').length,
    ambulances: AMBULANCES,
  });
});

// GET /api/accident-zones
app.get('/api/accident-zones', (req, res) => {
  res.json({
    success: true,
    summary: {
      total:  ZONES.length,
      high:   ZONES.filter(z => z.risk === 'HIGH').length,
      medium: ZONES.filter(z => z.risk === 'MEDIUM').length,
      low:    ZONES.filter(z => z.risk === 'LOW').length,
    },
    zones: ZONES,
  });
});

// GET /api/live-locations  — polled every 2s by frontend
app.get('/api/live-locations', (req, res) => {
  res.json({
    success:   true,
    timestamp: Date.now(),
    locations: AMBULANCES.map(a => ({
      id:       a.id,
      name:     a.name,
      lat:      a.lat,
      lng:      a.lng,
      status:   a.status,
      moving:   !!activeMovements[a.id],
      progress: activeMovements[a.id]
        ? Math.round((activeMovements[a.id].steps / activeMovements[a.id].totalSteps) * 100)
        : (a.status === 'arrived' ? 100 : 0),
    })),
  });
});

// POST /api/set-location  — called immediately when user allows GPS
// Repositions ALL ambulances and zones around user's real location
app.post('/api/set-location', (req, res) => {
  const { lat, lng } = req.body;

  // Validate — FIX: was not catching non-numeric values
  const parsedLat = parseFloat(lat);
  const parsedLng = parseFloat(lng);
  if (isNaN(parsedLat) || isNaN(parsedLng)) {
    return res.status(400).json({ success: false, message: 'lat and lng must be valid numbers' });
  }

  stopAllSimulations();
  rebuildWorld(parsedLat, parsedLng);

  res.json({
    success:    true,
    message:    `Fleet repositioned around (${parsedLat.toFixed(4)}, ${parsedLng.toFixed(4)})`,
    ambulances: AMBULANCES,
    zones:      ZONES,
  });
});

// POST /api/dispatch
app.post('/api/dispatch', (req, res) => {
  const { userLat, userLng, severity, trafficDensity = 65 } = req.body;

  const lat = parseFloat(userLat);
  const lng = parseFloat(userLng);
  if (isNaN(lat) || isNaN(lng) || !severity) {
    return res.status(400).json({ success: false, message: 'userLat, userLng, severity required' });
  }

  const available = AMBULANCES.filter(a => a.status === 'available');
  if (!available.length) {
    return res.status(503).json({ success: false, message: 'No ambulances available. Call 108.' });
  }

  // Find nearest
  let nearest = available[0], minDist = Infinity;
  available.forEach(a => {
    const d = haversine(lat, lng, a.lat, a.lng);
    if (d < minDist) { minDist = d; nearest = a; }
  });

  const adjETA = adjustETA(Math.max(1, Math.round(minDist / (40 / 60))), severity);
  const risk   = predictRisk(trafficDensity);

  nearest.status = 'busy';
  startGPSSimulation(nearest.id, lat, lng, adjETA);

  console.log(`🚑 Dispatched ${nearest.name} → ${minDist.toFixed(2)} km, ETA ${adjETA} min`);

  res.json({
    success:      true,
    dispatchId:   `DISP-${Date.now()}`,
    ambulance:    nearest,
    distance:     minDist.toFixed(2),
    adjustedETA:  adjETA,
    severity,
    riskAnalysis: risk,
    gpsTracking:  true,
    timestamp:    new Date().toISOString(),
  });
});

// POST /api/reset
app.post('/api/reset', (req, res) => {
  stopAllSimulations();
  rebuildWorld(CENTER.lat, CENTER.lng); // rebuild around last known user location
  console.log('🔄 Fleet reset');
  res.json({
    success:    true,
    message:    'Fleet reset',
    ambulances: AMBULANCES,
    zones:      ZONES,
  });
});

// GET /api/status — health check
app.get('/api/status', (req, res) => {
  res.json({
    status:            'OK',
    uptime:            Math.round(process.uptime()) + 's',
    activeSimulations: Object.keys(activeMovements).length,
    center:            CENTER,
    ambulances:        AMBULANCES.length,
  });
});

// Catch-all → serve frontend
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ════════════════════════════════════════════════════════
// GLOBAL ERROR HANDLER — FIX: unhandled errors crashed server silently
// ════════════════════════════════════════════════════════
app.use((err, req, res, next) => {
  console.error('❌ Server error:', err.message);
  res.status(500).json({ success: false, message: 'Internal server error: ' + err.message });
});

process.on('uncaughtException',  err => console.error('❌ Uncaught:', err.message));
process.on('unhandledRejection', err => console.error('❌ Unhandled:', err));

app.listen(PORT, () => {
  console.log('\n╔═══════════════════════════════════════════════╗');
  console.log('║   🚑  AmbulanceConnect AI — GPS Edition       ║');
  console.log('╚═══════════════════════════════════════════════╝');
  console.log(`\n  🌐  Open:             http://localhost:${PORT}`);
  console.log(`  📡  Live GPS:         http://localhost:${PORT}/api/live-locations`);
  console.log(`  🚑  Ambulances:       http://localhost:${PORT}/api/ambulances`);
  console.log(`  ⚠️   Accident Zones:  http://localhost:${PORT}/api/accident-zones`);
  console.log(`  📍  Set Location:     http://localhost:${PORT}/api/set-location  [POST]`);
  console.log(`  🆘  Dispatch:         http://localhost:${PORT}/api/dispatch      [POST]`);
  console.log(`  🔄  Reset:            http://localhost:${PORT}/api/reset         [POST]`);
  console.log(`  🩺  Health:           http://localhost:${PORT}/api/status\n`);
});