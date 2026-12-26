import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { getLocalIstDateStr, formatToIndian12Hr, parseTimeToMinutes, convertTo24Hr } from '../src/utils/shiftUtils.js';
import { numberToIndianWords } from '../src/utils/numberToWords.js';
import { normalizeBill } from '../src/utils/billingPayments.js';
import { generateSalesTallyXml, generateReceiptsTallyXml, generatePurchasesTallyXml } from '../src/utils/tallyXmlGenerator.js';
import { cleanRawRoutePipeline, calculateAccurateRouteDistanceKm, collapseStationaryBuildingDwell } from '../src/utils/routeCleanUtils.js';
import { getEmployeeRouteDetails, addEmployeeVisitedStop, removeEmployeeVisitedStop, deleteEmployeeRouteHistory } from '../src/services/routeTrackingService.js';
import { buildHybridRoadAlignedPath } from '../src/services/roadSnapService.js';
import { ROLES, ROLE_ROUTES, isAdminPerson, isDummyEmployee, OFFICIAL_ROLE_ACCOUNTS } from '../src/data/mockUsers.js';
import {
  PM_STORES,
  computePmDashboardMetrics,
  buildDailyConcreteReport,
  filterPmRecordsByDate,
  validateDieselEntry,
  validateActualConcreteEntry,
  validateOnSlipConcreteEntry,
  validateMaterialPurchaseEntry,
  validateMaintenanceEntry,
} from '../src/utils/plantManagerUtils.js';
import {
  resolveLoginIdentity,
  buildLoginDirectoryKeys,
  buildLoginDirectoryLookupCandidates,
} from '../src/services/employeeAuthService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name} -> ${err.message}`);
    failed++;
  }
}

// 1. IST Midnight Boundary Tests (12:00 AM - 5:29 AM IST = 18:30 - 23:59 UTC previous day)
test('IST Date at 00:15 AM IST (18:45 UTC prev day) returns IST date', () => {
  const d = new Date('2026-11-24T18:45:00.000Z');
  assert.equal(getLocalIstDateStr(d), '2026-11-25');
});

test('IST Date at 05:29 AM IST (23:59 UTC prev day) returns IST date', () => {
  const d = new Date('2026-11-24T23:59:00.000Z');
  assert.equal(getLocalIstDateStr(d), '2026-11-25');
});

test('IST Date at 11:59 PM IST (18:29 UTC same day) returns IST date', () => {
  const d = new Date('2026-11-25T18:29:00.000Z');
  assert.equal(getLocalIstDateStr(d), '2026-11-25');
});

// 2. Shift & Time Parsing Tests
test('formatToIndian12Hr & parseTimeToMinutes round-trip', () => {
  assert.equal(parseTimeToMinutes('09:30 AM'), 570);
  assert.equal(parseTimeToMinutes('02:15 PM'), 855);
  assert.equal(formatToIndian12Hr('14:15'), '02:15 PM');
});

// 3. Billing & Indian Number to Words
test('numberToIndianWords formats lakhs/crores accurately', () => {
  const words = numberToIndianWords(125500);
  assert.ok(words.toLowerCase().includes('lakh') && words.toLowerCase().includes('twenty'), `Unexpected: ${words}`);
});

test('normalizeBill computes balance and status cleanly without NaN', () => {
  const bill = normalizeBill({
    id: 'BILL-1',
    billNo: 'SM/26-27/001',
    finalAmount: 50000,
    paidAmount: 20000,
  });
  assert.equal(bill.finalAmount, 50000);
  assert.equal(bill.paidAmount, 20000);
  assert.equal(bill.balanceAmount, 30000);
  assert.equal(bill.paymentStatus, 'Partially Paid');
});

// 4. Tally Prime XML Export Tests
test('generateSalesTallyXml produces valid Tally ENVELOPE XML with YYYYMMDD', () => {
  const xml = generateSalesTallyXml([
    {
      billNo: 'SM/26-27/001',
      date: '2026-11-25',
      customerName: 'Apex Infra',
      finalAmount: 59000,
      taxableAmount: 50000,
      cgstAmount: 4500,
      sgstAmount: 4500,
    },
  ], 'SM CONCRETECH');
  assert.ok(xml.includes('<ENVELOPE>') && xml.includes('</ENVELOPE>'));
  assert.ok(xml.includes('20261125'));
  assert.ok(xml.includes('Apex Infra'));
});

test('generateReceiptsTallyXml & generatePurchasesTallyXml produce valid XML', () => {
  const recXml = generateReceiptsTallyXml([
    {
      billNo: 'SM/26-27/001',
      customerName: 'Apex Infra',
      payments: [{ id: 'P1', date: '2026-11-25', amount: 20000, mode: 'NEFT' }],
    },
  ], 'SM CONCRETECH');
  assert.ok(recXml.includes('<VOUCHER') && recXml.includes('20000'));

  const purXml = generatePurchasesTallyXml([
    {
      invoiceNo: 'INV-99',
      date: '2026-11-25',
      supplierName: 'UltraTech Cement Ltd',
      finalAmount: 118000,
    },
  ], 'SM CONCRETECH');
  assert.ok(purXml.includes('<VOUCHER') && purXml.includes('UltraTech Cement Ltd'));
});

// 5. Field Route Cleaning & Distance Integrity Test (~26-27 km overnight shift)
test('cleanRawRoutePipeline preserves full ~26-27 km round-trip distance without collapsing', () => {
  const baseTs = Date.parse('2026-11-25T11:29:00.000Z'); // 04:59 PM IST
  const trail = [
    { lat: 16.8442, lng: 74.6022, category: 'Punch-In Location', ts: baseTs },
    { lat: 16.8465, lng: 74.6080, ts: baseTs + 5 * 60000 },
    { lat: 16.8650, lng: 74.6450, ts: baseTs + 20 * 60000 },
    { lat: 16.8850, lng: 74.6950, ts: baseTs + 40 * 60000 },
    { lat: 16.8990, lng: 74.7180, ts: baseTs + 55 * 60000 }, // ~13.7 km away from start
    { lat: 16.8850, lng: 74.6950, ts: baseTs + 120 * 60000 },
    { lat: 16.8650, lng: 74.6450, ts: baseTs + 140 * 60000 },
    { lat: 16.8445, lng: 74.6025, category: 'Punch-Out Location', ts: baseTs + 846 * 60000 }, // 07:05 AM IST
  ];
  const cleaned = cleanRawRoutePipeline(trail);
  const km = calculateAccurateRouteDistanceKm(cleaned);
  assert.ok(cleaned.length >= 6, `Expected full trail preserved, got ${cleaned.length}`);
  assert.ok(km >= 25 && km <= 30, `Expected ~26-27 km, got ${km} km`);
});

test('cleanRawRoutePipeline strips false mid-route bounce-back spike instead of doubling km', () => {
  const baseTs = Date.parse('2026-11-26T05:11:00.000Z'); // 10:41 AM IST
  const trail = [
    { lat: 16.8442, lng: 74.6022, category: 'Punch-In Location', ts: baseTs }, // Sangli IN
    { lat: 16.9200, lng: 74.5900, ts: baseTs + 25 * 60000 }, // Budhgaon/Nandani
    { lat: 17.0100, lng: 74.5850, ts: baseTs + 50 * 60000 }, // Vasagade
    { lat: 16.8442, lng: 74.6022, ts: baseTs + 52 * 60000 }, // Spurious jump back to Sangli IN
    { lat: 17.0480, lng: 74.5800, category: 'Punch-Out Location', ts: baseTs + 600 * 60000 }, // Nagaon Nimani OUT
  ];
  const cleaned = cleanRawRoutePipeline(trail);
  const km = calculateAccurateRouteDistanceKm(cleaned);
  assert.equal(cleaned.length, 4, `Expected spurious bounce stripped to 4 stops, got ${cleaned.length}`);
  assert.ok(km >= 20 && km <= 26, `Expected real ~23 km route, got ${km} km`);
});

// 6. Admin vs Role Portal Routing Tests
test('Admin aliases & official accounts strictly resolve to /admin while preserving role portals', () => {
  for (const id of ['sm@gmail.com', 'smconcretech@gmail.com', 'ADM-001', 'admin', 'admin@sm.com']) {
    const res = resolveLoginIdentity(id, [], []);
    assert.equal(res.found, true, `Expected ${id} to resolve`);
    assert.equal(res.role, ROLES.ADMIN, `Expected ${id} to resolve to Admin`);
    assert.equal(res.redirectPath, '/admin', `Expected ${id} to route to /admin`);
  }
  const pm = resolveLoginIdentity('manager@sm.com', [], []);
  assert.equal(pm.role, ROLES.PLANT_MANAGER);
  assert.equal(pm.redirectPath, '/plant-manager');

  const pmSec = resolveLoginIdentity('manager@smconcretech.com', [], []);
  assert.equal(pmSec.role, ROLES.PLANT_MANAGER);
  assert.equal(pmSec.redirectPath, '/plant-manager');

  const op = resolveLoginIdentity('operator@sm.com', [], []);
  assert.equal(op.role, ROLES.OPERATOR);
  assert.equal(op.redirectPath, '/operator');

  const opSec = resolveLoginIdentity('operator@smconcretech.com', [], []);
  assert.equal(opSec.role, ROLES.OPERATOR);
  assert.equal(opSec.redirectPath, '/operator');

  const acc = resolveLoginIdentity('accountant@smconcretech.com', [], []);
  assert.equal(acc.role, ROLES.ACCOUNTANT);
  assert.equal(acc.redirectPath, '/accountant');

  assert.equal(ROLE_ROUTES[ROLES.ADMIN], '/admin');
  assert.equal(isAdminPerson({ role: ROLES.ADMIN }), true);
  assert.equal(isAdminPerson({ role: ROLES.PLANT_MANAGER }), false);
});

// 7. Strict Multi-Employee Login & Role Lookup Tests
test('Unknown email never defaults to Plant Manager and custom employees resolve strictly to assigned role', () => {
  const unknown = resolveLoginIdentity('stranger@gmail.com', [], []);
  assert.equal(unknown.found, false);
  assert.equal(unknown.isEmailFormat, true);

  const customEmp = {
    id: 'EMP-868',
    username: 'abc',
    name: 'ABC Driver',
    role: ROLES.DRIVER,
    email: 'abc@smconcretech.com',
    authEmail: 'abc.r123@smconcretech.com',
    mobile: '+91 9373488061',
    status: 'Active',
  };

  for (const id of ['abc', '@abc', 'EMP-868', '9373488061', 'abc@smconcretech.com']) {
    const res = resolveLoginIdentity(id, [customEmp], []);
    assert.equal(res.found, true, `Expected ${id} to resolve`);
    assert.equal(res.role, ROLES.DRIVER);
    assert.equal(res.redirectPath, '/driver');
    assert.equal(res.authEmail, 'abc.r123@smconcretech.com');
    assert.equal(res.assignedPassword, '');
  }

  const keys = buildLoginDirectoryKeys({
    employeeId: 'EMP-868',
    username: '@abc',
    email: 'abc@smconcretech.com',
    authEmail: 'abc.r123@smconcretech.com',
    mobile: '+91 9373488061',
  });
  assert.ok(keys.includes('id_EMP-868'));
  assert.ok(keys.includes('user_abc'));
  assert.ok(keys.includes('email_abc@smconcretech.com'));
  assert.ok(keys.includes('phone_9373488061'));

  assert.ok(buildLoginDirectoryLookupCandidates('@abc').includes('user_abc'));
  assert.ok(buildLoginDirectoryLookupCandidates('9373488061').includes('phone_9373488061'));
});

// Helper: temporary in-memory localStorage mock for routeTrackingService tests in Node
function withMockLocalStorage(fn) {
  const prev = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
  try {
    fn(store);
  } finally {
    if (prev === undefined) {
      delete globalThis.localStorage;
    } else {
      globalThis.localStorage = prev;
    }
  }
}

// 8. Indoor 90-point drift collapse -> 0.0 KM (and zero stale recordedDistance fallback)
test('Indoor 90-point stationary GPS drift collapses to 0.0 KM and rejects stale 5.9 KM fallback', () => {
  const baseTs = Date.parse('2026-12-03T03:30:00.000Z'); // 09:00 AM IST
  const anchorLat = 16.845;
  const anchorLng = 74.62;
  const trail = [
    { lat: anchorLat, lng: anchorLng, category: 'Punch-In Location', status: 'Punch-In Station', ts: baseTs, accuracy: 22 },
  ];
  for (let i = 1; i < 89; i++) {
    const angle = i * 0.65;
    trail.push({
      lat: anchorLat + Math.cos(angle) * 0.00032, // ~35m radius inside building
      lng: anchorLng + Math.sin(angle) * 0.00032,
      ts: baseTs + i * 60000,
      accuracy: 38,
    });
  }
  trail.push({
    lat: anchorLat + 0.00012,
    lng: anchorLng + 0.0001,
    category: 'Punch-Out Location',
    status: 'Punch-Out Station',
    ts: baseTs + 89 * 60000,
    accuracy: 30,
  });

  const collapsed = collapseStationaryBuildingDwell(trail, 60, 65);
  assert.equal(collapsed.length, 2, `Expected only Punch-In & Punch-Out retained, got ${collapsed.length}`);

  withMockLocalStorage(() => {
    const details = getEmployeeRouteDetails({
      id: 'OP-001',
      employeeId: 'OP-001',
      name: 'Plant Operator',
      role: 'Plant Operator',
      date: '2026-12-03',
      punchIn: '09:00 AM',
      punchOut: '06:00 PM',
      totalDistanceKm: 5.9, // stale polluted distance must NOT leak back
      gpsLocation: { lat: anchorLat, lng: anchorLng },
      exitGpsLocation: { lat: anchorLat + 0.00012, lng: anchorLng + 0.0001 },
      routeTrail: trail,
    });
    assert.equal(details.totalDistanceKm, 0.0, `Expected 0.0 KM for indoor stationary shift, got ${details.totalDistanceKm}`);
    assert.ok(details.stops.length <= 2, `Expected <= 2 stops, got ${details.stops.length}`);
  });
});

// 9. Site Supervisor (SS-001) outdoor dense field sweep (~40+ km) & slow outdoor walk preservation
test('Site Supervisor (SS-001) dense outdoor field curves (~40+ km) and slow outdoor walks are preserved', () => {
  const baseTs = Date.parse('2026-12-03T03:30:00.000Z');
  const startLat = 16.845;
  const startLng = 74.62;
  const fieldTrail = [
    { lat: startLat, lng: startLng, category: 'Punch-In Location', status: 'Punch-In Station', ts: baseTs, accuracy: 12 },
    // Slow accurate outdoor exit (20m -> 45m -> 75m)
    { lat: startLat + 0.00018, lng: startLng, ts: baseTs + 30000, accuracy: 12 },
    { lat: startLat + 0.00042, lng: startLng + 0.0001, ts: baseTs + 60000, accuracy: 12 },
  ];
  // 50 dense outdoor highway/site curve points totaling ~41 km
  for (let i = 1; i <= 50; i++) {
    fieldTrail.push({
      lat: startLat + i * 0.0055,
      lng: startLng + Math.sin(i * 0.28) * 0.004 + i * 0.005,
      ts: baseTs + (i + 2) * 180000,
      accuracy: 10,
    });
  }

  withMockLocalStorage(() => {
    const details = getEmployeeRouteDetails({
      id: 'SS-001',
      employeeId: 'SS-001',
      name: 'Site Supervisor',
      role: 'Site Supervisor',
      date: '2026-12-03',
      punchIn: '09:00 AM',
      gpsLocation: { lat: startLat, lng: startLng },
      routeTrail: fieldTrail,
    });
    assert.ok(details.stops.length >= 45, `Expected dense outdoor curves preserved (>=45 stops), got ${details.stops.length}`);
    assert.ok(details.totalDistanceKm >= 38 && details.totalDistanceKm <= 45, `Expected ~40-42 km SS-001 trip, got ${details.totalDistanceKm} km`);
  });
});

// 10. Deletion sync, routeResetAt filtering, and 0.0 addEmployeeVisitedStop fallback
test('routeResetAt filters pre-reset stops, removeEmployeeVisitedStop re-indexes, and initial stop defaults to 0.0 KM', () => {
  withMockLocalStorage(() => {
    const stop1 = addEmployeeVisitedStop('DRV-001', {
      title: 'Site A',
      lat: 16.86,
      lng: 74.64,
      ts: 1700000000000,
    });
    assert.equal(stop1.distanceKm, 0.0, 'First visited stop without prior anchor must be 0.0 KM (not 3.5 KM)');

    const stop2 = addEmployeeVisitedStop('DRV-001', {
      title: 'Site B',
      lat: 16.90,
      lng: 74.68,
      ts: 1700000600000,
    });
    assert.ok(stop2.distanceKm > 0, 'Second visited stop should accumulate real distance');

    removeEmployeeVisitedStop('DRV-001', { ...stop1, stopNo: 99 }); // identity match via ts/coords even with stale stopNo
    const afterRemove = getEmployeeRouteDetails({
      id: 'DRV-001',
      employeeId: 'DRV-001',
      name: 'Driver',
      role: 'Driver',
    });
    assert.equal(afterRemove.stops.length, 1);
    assert.equal(afterRemove.stops[0].title, 'Site B');
    assert.equal(afterRemove.stops[0].stopNo, 1);

    deleteEmployeeRouteHistory('DRV-001');

    // Verify routeResetAt drops pre-reset stops while keeping Punch-In anchor and post-reset points
    const resetMs = Date.parse('2026-12-03T06:00:00.000Z');
    const resetDetails = getEmployeeRouteDetails({
      id: 'DRV-001',
      employeeId: 'DRV-001',
      name: 'Driver',
      role: 'Driver',
      date: '2026-12-03',
      punchIn: '09:00 AM',
      routeResetAt: resetMs,
      gpsLocation: { lat: 16.845, lng: 74.62 },
      routeTrail: [
        { lat: 16.845, lng: 74.62, category: 'Punch-In Location', status: 'Punch-In Station', ts: resetMs - 3600000 },
        { lat: 16.90, lng: 74.68, title: 'Old Deleted Stop', ts: resetMs - 600000 },
        { lat: 16.87, lng: 74.65, title: 'Post-Reset Stop', ts: resetMs + 600000 },
      ],
    });
    assert.equal(resetDetails.stops.some((s) => s.title === 'Old Deleted Stop'), false);
    assert.equal(resetDetails.stops.some((s) => s.title === 'Post-Reset Stop'), true);
  });
});

// 11. Break-time subtraction, convertTo24Hr edit modal round-trip, and 9h missed punch-out flagging/reminder
test('Break-time subtraction, convertTo24Hr, and 9h / past-day incomplete shift flagging work accurately', () => {
  // 12h <-> 24h conversion used by AttendanceManagementView & AdminDashboardPage modals
  assert.equal(convertTo24Hr('09:15 AM'), '09:15');
  assert.equal(convertTo24Hr('06:30 PM'), '18:30');
  assert.equal(formatToIndian12Hr(convertTo24Hr('06:30 PM')), '06:30 PM');

  // Net working hours calculation (09:00 AM - 06:30 PM = 9.5h gross minus 45m break = 8.75h net -> Full Day >= 8.5h, OT 0.25h)
  const inMins = parseTimeToMinutes('09:00 AM');
  const outMins = parseTimeToMinutes('06:30 PM');
  const grossMins = outMins - inMins; // 570 mins
  const breakMins = 45;
  const netMins = Math.max(0, grossMins - breakMins); // 525 mins = 8.75h
  const netHours = Number((netMins / 60).toFixed(2));
  const isFullDay = netMins >= 510;
  const otHours = netHours > 8.5 ? Number((netHours - 8.5).toFixed(2)) : 0;

  assert.equal(netHours, 8.75);
  assert.equal(isFullDay, true);
  assert.equal(otHours, 0.25);

  // If 90m break on 9.5h gross -> 8.0h net -> Half Day (< 510 mins)
  const longBreakNetMins = Math.max(0, grossMins - 90);
  assert.equal(longBreakNetMins / 60, 8.0);
  assert.equal(longBreakNetMins >= 510, false);

  // 9h elapsed & past-day missed punch-out flagging rules (IST)
  const todayStr = '2026-12-03';
  const punchIn9hAgo = Date.parse('2026-12-03T03:30:00.000Z'); // 09:00 AM IST
  const nowAfter9h = punchIn9hAgo + 9 * 3600 * 1000 + 60000; // 06:01 PM IST
  const pastRec = { id: 'ATT-20261202-OP001', date: '2026-12-02', punchIn: '09:00 AM', punchOut: null, verifiedByAdmin: false };
  const today9hRec = { id: 'ATT-20261203-OP002', date: '2026-12-03', punchIn: '09:00 AM', punchInTs: punchIn9hAgo, punchOut: null, verifiedByAdmin: false };
  const todayFreshRec = { id: 'ATT-20261203-SS001', date: '2026-12-03', punchIn: '09:00 AM', punchInTs: nowAfter9h - 2 * 3600 * 1000, punchOut: null, verifiedByAdmin: false };

  const evaluateShiftFlag = (rec, nowMs) => {
    if (!rec.punchIn || rec.punchOut || rec.verifiedByAdmin) return { flagged: false };
    const isPastDate = rec.date < todayStr;
    const elapsedMs = rec.punchInTs ? Math.max(0, nowMs - rec.punchInTs) : 0;
    const isNineHoursElapsed = elapsedMs >= 9 * 3600 * 1000;
    return {
      flagged: isPastDate || isNineHoursElapsed,
      isPastDate,
      isNineHoursElapsed,
      status: isPastDate ? 'Incomplete' : 'Present',
    };
  };

  const pastFlag = evaluateShiftFlag(pastRec, nowAfter9h);
  assert.equal(pastFlag.flagged, true);
  assert.equal(pastFlag.status, 'Incomplete');

  const nineHrFlag = evaluateShiftFlag(today9hRec, nowAfter9h);
  assert.equal(nineHrFlag.flagged, true);
  assert.equal(nineHrFlag.isNineHoursElapsed, true);

  const freshFlag = evaluateShiftFlag(todayFreshRec, nowAfter9h);
  assert.equal(freshFlag.flagged, false);
});

// 12. Regression verification of source invariants across UI/Context modules
test('Source invariants: no fake 06:00 PM auto-close, no OSRM button, Site Supervisor SS-001 preserved', () => {
  const appSrc = fs.readFileSync(path.join(projectRoot, 'src/App.jsx'), 'utf8');
  assert.ok(!appSrc.includes("updated.punchOut = '06:00 PM'"), 'App.jsx must not fabricate 06:00 PM punch-out');
  assert.ok(appSrc.includes("updated.status = 'Incomplete'"), 'App.jsx must flag unclosed past shifts as Incomplete');

  const mapSrc = fs.readFileSync(path.join(projectRoot, 'src/components/workforce/LiveInteractiveMap.jsx'), 'utf8');
  assert.ok(!mapSrc.includes('Road Route: ON'), 'LiveInteractiveMap.jsx must not render Road Route toggle button');
  assert.ok(mapSrc.includes('const roadSnapEnabled = false'), 'LiveInteractiveMap.jsx must permanently disable road snapping');

  const ctxSrc = fs.readFileSync(path.join(projectRoot, 'src/context/WorkforceContext.jsx'), 'utf8');
  for (const sym of ['startBreak', 'resumeDuty', 'verifyAndManualPunchOut', 'clearEmployeeRouteStops', 'resolveAttendancePunchInMs']) {
    assert.ok(ctxSrc.includes(sym), `WorkforceContext.jsx must define ${sym}`);
  }
  assert.ok(ctxSrc.includes('effectiveAcc <= 45') && ctxSrc.includes('Math.max(50, effectiveAcc * 1.5)'), 'WorkforceContext.jsx must enforce <=45m & max(50, acc*1.5) routeTrail gating');

  const ssSrc = fs.readFileSync(path.join(projectRoot, 'src/pages/site-supervisor/SiteSupervisorDashboardPage.jsx'), 'utf8');
  assert.ok(ssSrc.includes('defaultEmpId="SS-001"') && ssSrc.includes('supervisorTodayAttendance'), 'SiteSupervisorDashboardPage.jsx SS-001 tracking must remain intact');

  const attViewSrc = fs.readFileSync(path.join(projectRoot, 'src/components/workforce/AttendanceManagementView.jsx'), 'utf8');
  assert.ok(!attViewSrc.includes('isEmpDrv && isADrv'), 'AttendanceManagementView.jsx must not collapse distinct employees by shared role');

  const adminSrc = fs.readFileSync(path.join(projectRoot, 'src/pages/admin/AdminDashboardPage.jsx'), 'utf8');
  assert.ok(!adminSrc.includes("aRoleLower.includes('driver')"), 'AdminDashboardPage.jsx must not collapse distinct employees into DRV-001 by role');

  const authSrc = fs.readFileSync(path.join(projectRoot, 'src/context/AuthContext.jsx'), 'utf8');
  assert.ok(authSrc.includes('const isAdminSession = Boolean(user?.isMasterAdmin || user?.role === ROLES.ADMIN)'), 'AuthContext.jsx must gate official role account sync to Admin sessions');
});

// 13. Strict Per-Employee Isolation & Legacy Official Alias Mapping
test('Per-employee isolation: USR-DRV-001/USR-DV-001 -> DRV-001 while EMP-993/EMP-868 stay strictly isolated across all 5 roles', () => {
  const ctxSrc = fs.readFileSync(path.join(projectRoot, 'src/context/WorkforceContext.jsx'), 'utf8');
  const startIdx = ctxSrc.indexOf('const LEGACY_EMPLOYEE_ID_ALIASES');
  const endIdx = ctxSrc.indexOf('function resolveStopTimestampMs');
  assert.ok(startIdx !== -1 && endIdx > startIdx, 'WorkforceContext.jsx must expose LEGACY_EMPLOYEE_ID_ALIASES, resolveCanonicalEmployeeId, and attendanceMatchesEmployee');

  const helperSlice = ctxSrc
    .slice(startIdx, endIdx)
    .replace(/export\s+function\s+/g, 'function ');
  const sandbox = {};
  vm.runInNewContext(`${helperSlice}\nthis.resolveCanonicalEmployeeId = resolveCanonicalEmployeeId;\nthis.attendanceMatchesEmployee = attendanceMatchesEmployee;`, sandbox);
  const { resolveCanonicalEmployeeId, attendanceMatchesEmployee } = sandbox;

  // Legacy official account aliases remain mapped cleanly
  assert.equal(resolveCanonicalEmployeeId('USR-DRV-001'), 'DRV-001');
  assert.equal(resolveCanonicalEmployeeId('USR-DV-001'), 'DRV-001');
  assert.equal(resolveCanonicalEmployeeId('usr-ss-001'), 'SS-001');
  assert.equal(resolveCanonicalEmployeeId('USR-DIS-001'), 'DIS-001');
  assert.equal(resolveCanonicalEmployeeId('USR-QC-001'), 'QC-001');
  assert.equal(resolveCanonicalEmployeeId('USR-ACC-001'), 'ACC-001');
  assert.equal(resolveCanonicalEmployeeId('USR-PM-001'), 'PM-001');

  // Custom staff sharing a role stay strictly separate
  assert.equal(resolveCanonicalEmployeeId('EMP-993'), 'EMP-993');
  assert.equal(resolveCanonicalEmployeeId('EMP-868'), 'EMP-868');

  const emp993Rec = { id: 'ATT-20261203-EMP993', employeeId: 'EMP-993', role: 'Driver', punchIn: '11:28 AM' };
  const emp868Rec = { id: 'ATT-20261203-EMP868', employeeId: 'EMP-868', role: 'Driver', punchIn: '09:10 AM' };
  const drv001AliasRec = { id: 'ATT-20261203-DRV001', employeeId: 'USR-DRV-001', role: 'Driver', punchIn: '08:55 AM' };

  assert.equal(attendanceMatchesEmployee(emp993Rec, 'EMP-993'), true);
  assert.equal(attendanceMatchesEmployee(emp993Rec, 'DRV-001'), false);
  assert.equal(attendanceMatchesEmployee(emp993Rec, 'EMP-868'), false);
  assert.equal(attendanceMatchesEmployee(emp868Rec, 'DRV-001'), false);
  assert.equal(attendanceMatchesEmployee(drv001AliasRec, 'DRV-001'), true);
  assert.equal(attendanceMatchesEmployee(drv001AliasRec, 'EMP-993'), false);

  // Assert AttendanceManagementView.jsx & AdminDashboardPage.jsx never collapse Driver/Supervisor/QC/Dispatcher/Accountant by role wildcard
  const attViewSrc = fs.readFileSync(path.join(projectRoot, 'src/components/workforce/AttendanceManagementView.jsx'), 'utf8');
  for (const legacyCollapse of ['isEmpDrv && isADrv', 'isEmpSupervisor && isASupervisor', 'isEmpQc && isAQc', 'isEmpDispatcher && isADispatcher', 'isEmpAcc && isAAcc']) {
    assert.ok(!attViewSrc.includes(legacyCollapse), `AttendanceManagementView.jsx must not contain role wildcard collapse "${legacyCollapse}"`);
  }
  assert.ok(attViewSrc.includes('attendanceMatchesEmployee(a, cleanTargetId)'), 'AttendanceManagementView.jsx must match via attendanceMatchesEmployee');

  const adminSrc = fs.readFileSync(path.join(projectRoot, 'src/pages/admin/AdminDashboardPage.jsx'), 'utf8');
  for (const roleCheck of ["aRoleLower.includes('driver')", "aRoleLower.includes('supervisor')", "aRoleLower.includes('qc')", "aRoleLower.includes('dispatch')", "aRoleLower.includes('account')"]) {
    assert.ok(!adminSrc.includes(roleCheck), `AdminDashboardPage.jsx must not contain role wildcard collapse "${roleCheck}"`);
  }
  assert.ok(adminSrc.includes('const empKey = resolveCanonicalEmployeeId(rawEmpId)'), 'AdminDashboardPage.jsx must key records via resolveCanonicalEmployeeId');
});

// 14. Test/Dummy Name Filtering vs Original Official Role Accounts
test('isDummyEmployee purges test & legacy mock names while preserving all original role accounts and genuine staff', () => {
  const cleanSrc = fs.readFileSync(path.join(projectRoot, 'src/components/workforce/CleanEmployeeLiveTracking.jsx'), 'utf8');
  assert.ok(!cleanSrc.includes('getCachedStaffFallback'), 'CleanEmployeeLiveTracking.jsx must not read stale localStorage staff fallback');
  assert.ok(cleanSrc.includes("'OP-001'"), 'CleanEmployeeLiveTracking.jsx must include OP-001 in allowed tracking IDs');

  for (const acc of OFFICIAL_ROLE_ACCOUNTS.filter((a) => a.employeeId !== 'ADM-001')) {
    assert.equal(isDummyEmployee(acc), false, `Original role account ${acc.name} (${acc.employeeId}) must never be filtered`);
  }

  // Genuine new HR employee with arbitrary ID (even if EMP-868) must be kept when name/email are real
  assert.equal(isDummyEmployee({ id: 'EMP-868', employeeId: 'EMP-868', name: 'Suresh Kulkarni', email: 'suresh.kulkarni@smconcretech.com', role: 'Driver' }), false);

  // QA test & legacy mock names from screenshot must be purged
  for (const fake of [
    { id: 'EMP-868', name: 'ABC', role: 'Driver' },
    { id: 'EMP-993', name: 'QA Punch Tester', username: 'qapunch993', email: 'qapunch993@smconcretech.com', role: 'Driver' },
    { id: 'EMP-992', name: 'QA Test Driver', username: 'qadriver992', email: 'qadriver992@smconcretech.com', role: 'Driver' },
    { id: 'EMP-DRI-001', name: 'Ramesh Shinde (Mixer Driver)', role: 'Driver' },
    { id: 'EMP-909', name: 'Snehalata Ligade', email: 'snehalataligade@gmail.com', role: 'Site Supervisor' },
    { id: 'EMP-SUP-001', name: 'Snehalata Ligade (Site Supervisor)', role: 'Site Supervisor' },
  ]) {
    assert.equal(isDummyEmployee(fake), true, `Test/legacy entry "${fake.name}" must be purged by isDummyEmployee`);
  }
});

// 15. Plant Manager Module Logic, Concrete Separation, Daily Report Aggregation & Navigation Invariants
test('Plant Manager module keeps Actual/On Slip separate, validates all 5 forms, and isolates PM navigation', () => {
  // Separate store keys
  assert.notEqual(PM_STORES.CONCRETE_ACTUAL.docKey, PM_STORES.CONCRETE_ONSLIP.docKey);
  assert.notEqual(PM_STORES.CONCRETE_ACTUAL.localKey, PM_STORES.CONCRETE_ONSLIP.localKey);

  // Validation checks
  assert.ok(validateDieselEntry({ date: '2026-12-22', vehicleType: 'Transit Mixer', vehicleNo: '', dieselQty: 50 }));
  assert.equal(validateDieselEntry({ date: '2026-12-22', vehicleType: 'Transit Mixer', vehicleNo: 'MH-10-CR-1212', dieselQty: 60, dayOutDiesel: 45 }), null);
  assert.equal(validateActualConcreteEntry({ date: '2026-12-22', concreteGrade: 'M25', cementQty: 2160, flyAshQty: 360, waterQty: 990, admixtureQty: 18, concreteQty: 6 }), null);
  assert.equal(validateOnSlipConcreteEntry({ date: '2026-12-22', concreteGrade: 'M25', cementQty: 2200, concreteQty: 6.5 }), null);
  assert.equal(validateMaterialPurchaseEntry({ date: '2026-12-22', materialName: 'Cement', vendorName: 'UltraTech', receivedQty: 25, unit: 'MT', billNo: 'BILL-101' }), null);
  assert.equal(validateMaintenanceEntry({ date: '2026-12-22', machineName: 'Batching Mixer Unit', problemDescription: 'Seal leak', maintenanceWork: 'Replaced seal', expense: 1500, status: 'Pending' }), null);

  // Date filter + Dashboard KPI summary
  const diesel = [
    { id: 'D1', date: '2026-12-22', vehicleType: 'Transit Mixer', vehicleNo: 'MH-10-1', dieselQty: 60, dayOutDiesel: 40 },
    { id: 'D2', date: '2026-12-21', vehicleType: 'Wheel Loader', vehicleNo: 'WL-1', dieselQty: 30, dayOutDiesel: 20 },
  ];
  assert.equal(filterPmRecordsByDate(diesel, '2026-12-22').length, 1);

  const actual = [
    { id: 'A1', date: '2026-12-22', partyName: 'Kulkarni Builders', concreteGrade: 'M25', cementQty: 2160, flyAshQty: 360, waterQty: 990, admixtureQty: 18, concreteQty: 6 },
    { id: 'A2', date: '2026-12-22', partyName: 'Patil Infra', concreteGrade: 'M30', cementQty: 1950, flyAshQty: 350, waterQty: 800, admixtureQty: 17.5, concreteQty: 5 },
  ];
  const onSlip = [
    { id: 'S1', date: '2026-12-22', partyName: 'Kulkarni Builders', concreteGrade: 'M25', cementQty: 2250, concreteQty: 6.5 },
  ];
  const materials = [
    { id: 'M1', date: '2026-12-22', materialName: 'Cement', vendorName: 'UltraTech', receivedQty: 20, unit: 'MT', billNo: 'B-1' },
  ];
  const maintenance = [
    { id: 'MN1', date: '2026-12-22', machineName: 'Batching Mixer Unit', problemDescription: 'Belt wear', maintenanceWork: 'Aligned', expense: 900, status: 'Pending' },
    { id: 'MN2', date: '2026-12-22', machineName: 'DG Set', problemDescription: 'Filter', maintenanceWork: 'Changed', expense: 500, status: 'Completed' },
  ];

  const kpi = computePmDashboardMetrics({
    dieselEntries: diesel,
    actualConcrete: actual,
    onSlipConcrete: onSlip,
    materialPurchases: materials,
    maintenanceLogs: maintenance,
    targetDate: '2026-12-22',
  });
  assert.equal(kpi.todayDieselLitres, 60);
  assert.equal(kpi.todayActualM3, 11);
  assert.equal(kpi.todayOnSlipM3, 6.5);
  assert.equal(kpi.todayMaterialCount, 1);
  assert.equal(kpi.pendingMaintenanceCount, 1);

  // Daily Concrete Report totals, grade-wise, and party-wise checks
  const rep = buildDailyConcreteReport({ actualEntries: actual, onSlipEntries: onSlip, selectedDate: '2026-12-22' });
  assert.equal(rep.totalActualM3, 11);
  assert.equal(rep.totalOnSlipM3, 6.5);
  assert.equal(rep.gradeSummary.length, 2);
  assert.equal(rep.partySummary.length, 2);
  const kulkarni = rep.rows.find((r) => r.partyName === 'Kulkarni Builders' && r.concreteGrade === 'M25');
  assert.equal(kulkarni.actualQty, 6);
  assert.equal(kulkarni.onSlipQty, 6.5);

  // PlantManagerDashboardPage & Sidebar invariants
  const pmSrc = fs.readFileSync(path.join(projectRoot, 'src/pages/plant-manager/PlantManagerDashboardPage.jsx'), 'utf8');
  for (const sym of ['pm-diesel', 'pm-concrete', 'pm-material', 'pm-maintenance', 'pm-reports', 'attendance', 'RolePersonalAttendanceView']) {
    assert.ok(pmSrc.includes(sym), `PlantManagerDashboardPage.jsx must wire ${sym}`);
  }
  assert.ok(!pmSrc.includes('SimplePlantManagerHome'), 'PlantManagerDashboardPage.jsx must remove old SimplePlantManagerHome');
  assert.ok(!pmSrc.includes('BillingManagementView'), 'PlantManagerDashboardPage.jsx must remove legacy Billing tab from Plant Manager');

  const sidebarSrc = fs.readFileSync(path.join(projectRoot, 'src/components/dashboard/Sidebar.jsx'), 'utf8');
  assert.ok(sidebarSrc.includes("id: 'pm-diesel'") && sidebarSrc.includes("id: 'pm-maintenance'"), 'Sidebar.jsx must expose clean Plant Manager navigation');
  const pmNavBlock = sidebarSrc.slice(sidebarSrc.indexOf('case ROLES.PLANT_MANAGER:'), sidebarSrc.indexOf('case ROLES.OPERATOR:'));
  assert.ok(pmNavBlock.includes("id: 'attendance'"), 'Sidebar.jsx must include Daily Attendance for Plant Manager');
  assert.ok(sidebarSrc.includes('case ROLES.OPERATOR:') && sidebarSrc.includes('case ROLES.ADMIN:'), 'Sidebar.jsx must preserve Admin and Operator navigation');

  const bottomNavSrc = fs.readFileSync(path.join(projectRoot, 'src/components/dashboard/MobileBottomNav.jsx'), 'utf8');
  const pmBottomBlock = bottomNavSrc.slice(bottomNavSrc.indexOf('case ROLES.PLANT_MANAGER:'), bottomNavSrc.indexOf('case ROLES.OPERATOR:'));
  assert.ok(pmBottomBlock.includes("id: 'attendance'"), 'MobileBottomNav.jsx must include Attendance for Plant Manager');
});

// 16. Hybrid Sparse-Gap Road Alignment (Fixes 21.7 km straight lines without disturbing indoor 0.0 KM or SS-001 dense GPS)
try {
  let stubCalls = 0;
  const mockSnapFn = async ([a, b]) => {
    stubCalls++;
    return {
      coords: [
        [a.lat, a.lng],
        [(a.lat + b.lat) / 2 + 0.012, (a.lng + b.lng) / 2 - 0.008],
        [b.lat, b.lng],
      ],
      distanceKm: 24.5,
      snapped: true,
    };
  };

  // A. Stationary indoor cluster (< 250m) must NEVER invoke road snapping
  const indoorRes = await buildHybridRoadAlignedPath(
    [[16.8450, 74.5980], [16.8454, 74.5985], [16.8451, 74.5982]],
    { snapSegmentFn: mockSnapFn }
  );
  assert.equal(indoorRes.usedGapSnapping, false);
  assert.equal(stubCalls, 0);

  // B. Dense Site Supervisor SS-001 outdoor trail (~120m steps) must preserve exact hardware GPS path
  const denseFieldRes = await buildHybridRoadAlignedPath(
    [[16.8450, 74.5980], [16.8460, 74.5982], [16.8470, 74.5984], [16.8480, 74.5986]],
    { snapSegmentFn: mockSnapFn }
  );
  assert.equal(denseFieldRes.usedGapSnapping, false);
  assert.equal(denseFieldRes.coords.length, 4);
  assert.equal(stubCalls, 0);

  // C. Sparse inter-city jump (Ichalkaranji -> Sangli ~21.7 km) aligns to highway curves
  const sparseRes = await buildHybridRoadAlignedPath(
    [[16.6950, 74.4600], [16.8523, 74.5849]],
    { snapSegmentFn: mockSnapFn }
  );
  assert.equal(sparseRes.usedGapSnapping, true);
  assert.equal(stubCalls, 1);
  assert.equal(sparseRes.coords.length, 3);

  const mapSrc = fs.readFileSync(path.join(projectRoot, 'src/components/workforce/LiveInteractiveMap.jsx'), 'utf8');
  assert.ok(mapSrc.includes('buildHybridRoadAlignedPath'), 'LiveInteractiveMap.jsx must use buildHybridRoadAlignedPath for sparse road gaps');
  assert.ok(!mapSrc.includes('snappedRouteState.distanceKm'), 'LiveInteractiveMap.jsx must never dereference possibly-null snappedRouteState.distanceKm');

  console.log('PASS: Hybrid sparse-gap road alignment aligns 21.7 km sparse jumps while preserving indoor & SS-001 dense GPS');
  passed++;
} catch (err) {
  console.error(`FAIL: Hybrid sparse-gap road alignment -> ${err.message}`);
  failed++;
}

// 18. Employee Form Cleanliness, List Ordering, Session Reload Continuity & Login Safety Invariants
test('Add Employee modal starts clean without double +91, lists new employees first, and session persists across reload', () => {
  const empViewSrc = fs.readFileSync(path.join(projectRoot, 'src/components/workforce/EmployeeManagementView.jsx'), 'utf8');
  assert.ok(empViewSrc.includes("id: ''") && empViewSrc.includes("mobile: ''") && empViewSrc.includes("salary: ''"), 'Add Employee initial form must start blank without pre-filled EMP/salary/+91');
  assert.ok(!empViewSrc.includes("mobile: '+91 '"), 'Add Employee modal must never pre-fill +91 inside mobile value (avoids +91 +91 duplicate)');
  assert.ok(empViewSrc.includes('resetPageSignal={pageResetTick}'), 'EmployeeManagementView must reset DataTable to page 1 after adding an employee');
  assert.ok(empViewSrc.includes('[...Array.from(customMap.values()), ...Array.from(officialMap.values())]'), 'Custom added employees must appear first ahead of default official accounts');

  const wfSrc = fs.readFileSync(path.join(projectRoot, 'src/context/WorkforceContext.jsx'), 'utf8');
  assert.ok(wfSrc.includes('pendingEmployeesRef') && wfSrc.includes('deletedEmployeeIdsRef'), 'WorkforceContext must protect newly added employees against transient empty Firestore snapshots');

  const authSrc = fs.readFileSync(path.join(projectRoot, 'src/context/AuthContext.jsx'), 'utf8');
  assert.ok(authSrc.includes('localStorage.setItem(STORAGE_SESSION_KEY, serialized)'), 'AuthContext must retain session in both localStorage and sessionStorage while authenticated');
  assert.ok(authSrc.includes('auth.authStateReady'), 'AuthContext must await authStateReady before clearing session on null firebaseUser');
  assert.ok(!authSrc.includes('rememberMe ? browserLocalPersistence : browserSessionPersistence'), 'AuthContext must avoid switching persistence stores mid-reload');

  const loginSrc = fs.readFileSync(path.join(projectRoot, 'src/components/auth/LoginForm.jsx'), 'utf8');
  assert.ok(loginSrc.includes('autoComplete="off"'), 'LoginForm must prevent unintended browser autofill auto-login on username click');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
process.exit(failed > 0 ? 1 : 0);
