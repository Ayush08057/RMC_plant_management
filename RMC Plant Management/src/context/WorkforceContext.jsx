import React, { createContext, useContext, useState, useEffect, useMemo, useRef } from 'react';
import { 
  INITIAL_SHIFTS, 
  INITIAL_DAILY_WORK, 
  INITIAL_LEAVES, 
  INITIAL_ADVANCES, 
  INITIAL_LOANS, 
  INITIAL_DOCUMENTS, 
  INITIAL_AUDIT_LOGS, 
  INITIAL_HR_SETTINGS 
} from '../data/mockWorkforceData';
import { MOCK_PLANTS } from '../data/mockDashboardData';
import { DEFAULT_COMPANIES } from '../data/companies';
import defaultLogo from '../assets/logo.png';
import { useAuth } from './AuthContext';
import { auth, db } from '../config/firebase.js';
import { doc, setDoc } from 'firebase/firestore';
import { 
  COLLECTIONS, 
  fetchCollection, 
  saveDocumentWithId as saveRawDocumentWithId,
  updateDocument as updateRawDocument,
  removeDocument as removeRawDocument,
  subscribeToCollection,
  createDocument,
  batchSaveDocuments,
  sanitizeForFirestore,
} from '../services/firestoreService.js';
import { 
  EMPLOYEE_STATUS, 
  validateEmployeeForRegistration,
  createEmployeeFirebaseAuth,
  syncEmployeeLoginDirectory,
  removeEmployeeLoginDirectory,
  normalizeText
} from '../services/employeeAuthService.js';
import { OFFICIAL_ROLE_ACCOUNTS, isDummyEmployee } from '../data/mockUsers.js';
import { formatToIndian12Hr, parseTimeToMinutes, getNowIndian12Hr, getLocalIstDateStr } from '../utils/shiftUtils.js';
import { deleteEmployeeDocumentFile } from '../services/storageService.js';
import { calculateDistanceMeters } from '../utils/sangliGeofence.js';
import { resolveAccurateAddress } from '../services/gpsLocationService.js';
import { recordEmployeeBreadcrumb, addEmployeeVisitedStop, deleteEmployeeRouteHistory, getAllRouteHistories } from '../services/routeTrackingService.js';
import { nativeTracking } from '../services/nativeTrackingBridge.js';
import { cleanRawRoutePipeline, calculateAccurateRouteDistanceKm } from '../utils/routeCleanUtils.js';
import { realtimeSync } from '../services/realtimeTelemetrySync.js';

const WorkforceContext = createContext(null);

const STORAGE_WORKFORCE_KEY = 'rmc_workforce_state_v9';
const STORAGE_COMPANIES_KEY = 'rmc_companies_v1';
const STORAGE_ACTIVE_COMPANY_KEY = 'rmc_active_company_v1';
const DEFAULT_COMPANY_ID = DEFAULT_COMPANIES[0].id;

// Firebase write throttling map: tracks last cloud write timestamp & coordinates per employee
const locationFirestoreThrottleMap = new Map();
const locationRouteTrailThrottleMap = new Map();
const lastFirestoreCoordsMap = new Map();
const MIN_FIRESTORE_WRITE_INTERVAL_MS = 60000; // moving: write to Firebase liveLocations at most once per 60s
const MIN_STATIONARY_HEARTBEAT_MS = 300000; // stationary (<50m moved): heartbeat at most once per 5 min (MQTT stays instant)
const MIN_ROUTETRAIL_WRITE_INTERVAL_MS = 180000; // sync full routeTrail to attendance doc at most once per 3 min on movement

export const normalizeCompanyId = (id) => {
  if (!id) return DEFAULT_COMPANY_ID;
  if (id === 'CMP-SM-001') return 'sm-concretech';
  return id;
};

function getInitialCompanies() {
  try {
    const stored = localStorage.getItem(STORAGE_COMPANIES_KEY);
    if (stored) {
      const companies = JSON.parse(stored);
      if (Array.isArray(companies) && companies.length > 0) {
        return companies.map((c) => ({
          ...c,
          logo: c.logo || defaultLogo,
        }));
      }
    }
  } catch (error) {
    console.error('Failed to load company directory:', error);
  }
  return DEFAULT_COMPANIES;
}

export { isDummyEmployee } from '../data/mockUsers.js';

export const sanitizeEmployees = (empList) => {
  if (!Array.isArray(empList)) return [];
  return empList.filter((e) => !isDummyEmployee(e));
};

const LEGACY_EMPLOYEE_ID_ALIASES = {
  'USR-SS-001': 'SS-001',
  'USR-DIS-001': 'DIS-001',
  'USR-DV-001': 'DRV-001',
  'USR-DRV-001': 'DRV-001',
  'USR-PM-001': 'PM-001',
  'USR-ACC-001': 'ACC-001',
  'USR-QC-001': 'QC-001',
};

export function resolveCanonicalEmployeeId(rawId) {
  const upper = (rawId || '').toString().trim().toUpperCase();
  if (!upper) return '';
  return LEGACY_EMPLOYEE_ID_ALIASES[upper] || upper;
}

export function attendanceMatchesEmployee(record, targetEmpId) {
  if (!record || !targetEmpId) return false;
  const canonicalTarget = resolveCanonicalEmployeeId(targetEmpId);
  if (!canonicalTarget) return false;
  const recEmpId = resolveCanonicalEmployeeId(record.employeeId);
  if (recEmpId) return recEmpId === canonicalTarget;
  const recId = (record.id || '').toString().trim().toUpperCase();
  return recId === canonicalTarget || recId.endsWith(`-${canonicalTarget}`);
}

function resolveStopTimestampMs(stop, fallbackDateStr = '', punchInMins = null) {
  if (!stop) return 0;
  if (typeof stop.ts === 'number' && Number.isFinite(stop.ts) && stop.ts > 0) {
    return stop.ts;
  }
  if (stop.timestamp) {
    const parsed = Date.parse(stop.timestamp);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  if (stop.time && fallbackDateStr) {
    const mins = parseTimeToMinutes(stop.time);
    if (Number.isFinite(mins)) {
      let baseMs = Date.parse(`${fallbackDateStr}T00:00:00+05:30`);
      if (Number.isFinite(baseMs)) {
        if (punchInMins !== null && mins + 60 < punchInMins) {
          baseMs += 86400000;
        }
        return baseMs + mins * 60000;
      }
    }
  }
  return 0;
}

function parseFlexibleTimestampMs(val) {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const parsed = Date.parse(val);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function resolveAttendancePunchInMs(record) {
  if (!record || !record.punchIn) return 0;
  if (typeof record.punchInTs === 'number' && Number.isFinite(record.punchInTs) && record.punchInTs > 0) {
    return record.punchInTs;
  }
  const dateStr = record.date || (record.createdAt ? getLocalIstDateStr(record.createdAt) : '');
  if (dateStr) {
    const mins = parseTimeToMinutes(record.punchIn);
    const baseMs = Date.parse(`${dateStr}T00:00:00+05:30`);
    if (Number.isFinite(baseMs)) {
      return baseMs + mins * 60000;
    }
  }
  return parseFlexibleTimestampMs(record.createdAt);
}

export function mergeShiftRouteTrail({
  existingTrail = [],
  rawTrailPoints = [],
  punchInRecord = null,
  fallbackTime = '',
}) {
  const existing = Array.isArray(existingTrail) ? [...existingTrail] : [];
  const raw = Array.isArray(rawTrailPoints) ? rawTrailPoints : [];
  const shiftDate = punchInRecord?.date || getLocalIstDateStr();
  const shiftDocId = punchInRecord?.id || '';
  const punchInMins = punchInRecord?.punchIn ? parseTimeToMinutes(punchInRecord.punchIn) : null;
  const routeResetAtMs = parseFlexibleTimestampMs(punchInRecord?.routeResetAt);

  const isPunchInStop = (s) =>
    s && (s.category === 'Punch-In Location' || s.category === 'Punch In' || s.status === 'Punch-In Station');
  const isSiteVisitStop = (s) =>
    s && (s.category === 'Site Visit' || s.status === 'Visited Site');

  let punchInStop = existing.find(isPunchInStop) || null;
  if (!punchInStop && routeResetAtMs === 0 && punchInRecord?.gpsLocation?.lat && punchInRecord?.gpsLocation?.lng) {
    const pLat = Number(punchInRecord.gpsLocation.lat);
    const pLng = Number(punchInRecord.gpsLocation.lng);
    if (Number.isFinite(pLat) && Number.isFinite(pLng)) {
      const pTs = resolveStopTimestampMs(punchInRecord.gpsLocation, shiftDate, punchInMins) ||
        (punchInRecord.createdAt ? Date.parse(punchInRecord.createdAt) : 0);
      punchInStop = {
        stopNo: 1,
        title: `Punch-In: ${punchInRecord.geofenceStatus || punchInRecord.gpsLocation.landmarkName || 'Punch-In Station'}`,
        category: 'Punch-In Location',
        address: punchInRecord.gpsLocation.address || `${pLat.toFixed(5)}°N, ${pLng.toFixed(5)}°E`,
        time: punchInRecord.punchIn || fallbackTime,
        ts: Number.isFinite(pTs) && pTs > 0 ? pTs : undefined,
        timestamp: punchInRecord.gpsLocation.timestamp || punchInRecord.createdAt || undefined,
        lat: pLat,
        lng: pLng,
        status: 'Punch-In Station',
        distanceKm: 0.0,
        notes: 'Verified punch-in location',
      };
    }
  }

  const shiftStartMs =
    resolveStopTimestampMs(punchInStop, shiftDate, punchInMins) ||
    resolveStopTimestampMs(punchInRecord?.gpsLocation, shiftDate, punchInMins) ||
    (punchInRecord?.createdAt ? Date.parse(punchInRecord.createdAt) : 0) ||
    (punchInRecord?.punchIn ? resolveStopTimestampMs({ time: punchInRecord.punchIn }, shiftDate, punchInMins) : 0);

  const normalizeWithTs = (s) => {
    const resolvedTs = resolveStopTimestampMs(s, s.date || shiftDate, punchInMins);
    return Number.isFinite(resolvedTs) && resolvedTs > 0 && !s.ts ? { ...s, ts: resolvedTs } : s;
  };

  const preservedVisits = existing
    .filter((s) => isSiteVisitStop(s) && Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lng)))
    .map(normalizeWithTs);

  const existingNonPunchIn = existing
    .filter((s) => !isPunchInStop(s) && !isSiteVisitStop(s))
    .map(normalizeWithTs);

  // Union-merge BOTH existing accumulated stops and incoming raw native/local breadcrumbs
  // while rejecting stale points from prior shifts, different attendance docs, or pre-reset timestamps.
  const convertedRaw = raw
    .filter((pt) => {
      if (!pt) return false;
      if (pt.docId && shiftDocId && pt.docId !== shiftDocId) return false;
      if (pt.date && shiftDate && pt.date !== shiftDate) return false;
      const pLat = Number(pt.lat);
      const pLng = Number(pt.lng);
      if (!Number.isFinite(pLat) || !Number.isFinite(pLng) || pLat === 0 || pLng === 0 || Math.abs(pLat) > 90 || Math.abs(pLng) > 180) {
        return false;
      }
      if (Number.isFinite(Number(pt.accuracy)) && Number(pt.accuracy) > 45) return false;
      const ptTs = resolveStopTimestampMs(pt, pt.date || shiftDate, punchInMins);
      if (routeResetAtMs > 0 && (ptTs <= 0 || ptTs <= routeResetAtMs)) {
        return false;
      }
      if (shiftStartMs > 0 && ptTs > 0 && ptTs < shiftStartMs - 120000) {
        return false;
      }
      return true;
    })
    .map((pt, idx) => {
      const pLat = Number(pt.lat);
      const pLng = Number(pt.lng);
      const tsMs = resolveStopTimestampMs(pt, pt.date || shiftDate, punchInMins);
      const formattedTime = tsMs > 0
        ? new Date(tsMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : (pt.time || fallbackTime);
      return {
        ...pt,
        title: pt.title || ((!punchInStop && idx === 0) ? 'Punch-In Station' : `Waypoint #${idx + 1}`),
        category: pt.category || ((!punchInStop && idx === 0) ? 'Punch-In Location' : 'En Route'),
        address: pt.address || `${pLat.toFixed(5)}°N, ${pLng.toFixed(5)}°E`,
        time: formattedTime,
        timestamp: pt.timestamp || (tsMs > 0 ? new Date(tsMs).toISOString() : undefined),
        ts: tsMs > 0 ? tsMs : undefined,
        lat: pLat,
        lng: pLng,
        status: pt.status || 'Recorded',
        notes: pt.notes || 'High-precision mobile GPS fix',
      };
    })
    .filter((pt) => {
      if (punchInStop && calculateDistanceMeters(punchInStop.lat, punchInStop.lng, pt.lat, pt.lng) < 20) {
        const ptTs = pt.ts || 0;
        if (!shiftStartMs || !ptTs || Math.abs(ptTs - shiftStartMs) < 300000) {
          return false;
        }
      }
      if (preservedVisits.some((v) => calculateDistanceMeters(Number(v.lat), Number(v.lng), pt.lat, pt.lng) < 20)) {
        return false;
      }
      return true;
    });

  const mergedMiddle = [...preservedVisits, ...existingNonPunchIn, ...convertedRaw].map((stop, idx) => ({
    ...stop,
    _origIdx: idx,
    _resolvedTs: resolveStopTimestampMs(stop, stop.date || shiftDate, punchInMins),
  }));
  mergedMiddle.sort((a, b) => {
    if (a._resolvedTs && b._resolvedTs && a._resolvedTs !== b._resolvedTs) {
      return a._resolvedTs - b._resolvedTs;
    }
    if (a._resolvedTs && !b._resolvedTs) return -1;
    if (!a._resolvedTs && b._resolvedTs) return 1;
    return a._origIdx - b._origIdx;
  });

  // Deduplicate consecutive near-identical or overlapping cross-source points while keeping real return trips
  let middleStops = [];
  for (const item of mergedMiddle) {
    const { _origIdx, _resolvedTs, ...stop } = item;
    const sLat = Number(stop.lat);
    const sLng = Number(stop.lng);
    if (!Number.isFinite(sLat) || !Number.isFinite(sLng)) continue;
    const prevStop = middleStops[middleStops.length - 1];
    if (prevStop && !isSiteVisitStop(stop)) {
      const distMeters = calculateDistanceMeters(Number(prevStop.lat), Number(prevStop.lng), sLat, sLng);
      if (distMeters < 15) {
        continue;
      }
      const prevTs = resolveStopTimestampMs(prevStop, prevStop.date || shiftDate, punchInMins);
      if (prevTs > 0 && _resolvedTs > 0) {
        const dtSec = Math.abs(_resolvedTs - prevTs) / 1000;
        if (dtSec <= 90 && distMeters < 150) {
          continue;
        }
        if (dtSec > 0 && distMeters > 500 && (distMeters / dtSec) * 3.6 > 140) {
          continue;
        }
      }
    }
    middleStops.push(stop);
  }

  const combined = punchInStop ? [punchInStop, ...middleStops] : [...middleStops];
  let cumulativeMeters = 0;
  let prev = null;
  return combined.map((stop, idx) => {
    const lat = Number(stop.lat);
    const lng = Number(stop.lng);
    if (prev && Number.isFinite(lat) && Number.isFinite(lng)) {
      cumulativeMeters += calculateDistanceMeters(prev.lat, prev.lng, lat, lng);
    }
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      prev = { lat, lng };
    }
    return {
      ...stop,
      stopNo: idx + 1,
      distanceKm: Number((cumulativeMeters / 1000).toFixed(2)),
    };
  });
}

export function pickNewerAttendanceRecord(existing, incoming) {
  if (!existing) return incoming;
  if (!incoming) return existing;
  const exLocTs = existing.lastKnownLocation?.timestamp ? Date.parse(existing.lastKnownLocation.timestamp) : 0;
  const inLocTs = incoming.lastKnownLocation?.timestamp ? Date.parse(incoming.lastKnownLocation.timestamp) : 0;
  const exUpdTs = existing.updatedAt ? Date.parse(existing.updatedAt) : 0;
  const inUpdTs = incoming.updatedAt ? Date.parse(incoming.updatedAt) : 0;
  const exResetTs = parseFlexibleTimestampMs(existing.routeResetAt);
  const inResetTs = parseFlexibleTimestampMs(incoming.routeResetAt);

  const preferExistingByTime = Number.isFinite(exUpdTs) && Number.isFinite(inUpdTs) && exUpdTs > inUpdTs;
  const preferExistingLoc = existing.lastKnownLocation && (!incoming.lastKnownLocation || (Number.isFinite(exLocTs) && Number.isFinite(inLocTs) && exLocTs > inLocTs));

  let resolvedTrail;
  let resolvedResetAt;
  let resolvedDistKm;
  if (inResetTs > exResetTs) {
    resolvedTrail = Array.isArray(incoming.routeTrail) ? incoming.routeTrail : [];
    resolvedResetAt = incoming.routeResetAt;
    resolvedDistKm = (incoming.totalDistanceKm !== null && incoming.totalDistanceKm !== undefined) ? incoming.totalDistanceKm : 0;
  } else if (exResetTs > inResetTs) {
    resolvedTrail = Array.isArray(existing.routeTrail) ? existing.routeTrail : [];
    resolvedResetAt = existing.routeResetAt;
    resolvedDistKm = (existing.totalDistanceKm !== null && existing.totalDistanceKm !== undefined) ? existing.totalDistanceKm : 0;
  } else {
    const preferExistingTrail = Array.isArray(existing.routeTrail) && existing.routeTrail.length > (Array.isArray(incoming.routeTrail) ? incoming.routeTrail.length : 0) && exUpdTs > inUpdTs;
    resolvedTrail = preferExistingTrail ? existing.routeTrail : ((incoming.routeTrail && incoming.routeTrail.length > 0) ? incoming.routeTrail : existing.routeTrail);
    resolvedResetAt = incoming.routeResetAt || existing.routeResetAt || null;
    resolvedDistKm = (incoming.totalDistanceKm !== null && incoming.totalDistanceKm !== undefined) ? incoming.totalDistanceKm : existing.totalDistanceKm;
  }

  const newerRecord = preferExistingByTime ? existing : incoming;
  const olderRecord = preferExistingByTime ? incoming : existing;

  return {
    ...existing,
    ...incoming,
    punchIn: incoming.punchIn || existing.punchIn,
    punchInTs: incoming.punchInTs || existing.punchInTs || null,
    punchOut: newerRecord.punchOut !== undefined ? newerRecord.punchOut : (incoming.punchOut || existing.punchOut),
    workingHours: (newerRecord.workingHours !== null && newerRecord.workingHours !== undefined) ? newerRecord.workingHours : olderRecord.workingHours,
    eligibleHours: (newerRecord.eligibleHours !== null && newerRecord.eligibleHours !== undefined) ? newerRecord.eligibleHours : olderRecord.eligibleHours,
    grossHours: (newerRecord.grossHours !== null && newerRecord.grossHours !== undefined) ? newerRecord.grossHours : olderRecord.grossHours,
    totalDistanceKm: resolvedDistKm,
    routeResetAt: resolvedResetAt,
    gpsLocation: incoming.gpsLocation || existing.gpsLocation,
    exitGpsLocation: newerRecord.exitGpsLocation || olderRecord.exitGpsLocation,
    lastKnownLocation: preferExistingLoc ? existing.lastKnownLocation : (incoming.lastKnownLocation || existing.lastKnownLocation),
    geofenceStatus: preferExistingLoc ? (existing.geofenceStatus || incoming.geofenceStatus) : (incoming.geofenceStatus || existing.geofenceStatus),
    routeTrail: resolvedTrail,
    selfieUrl: incoming.selfieUrl || existing.selfieUrl,
    status: newerRecord.status || olderRecord.status,
    completionStatus: newerRecord.completionStatus || olderRecord.completionStatus,
    lateStatus: incoming.lateStatus !== undefined ? incoming.lateStatus : existing.lateStatus,
    lateMinutes: incoming.lateMinutes || existing.lateMinutes || 0,
    breaks: Array.isArray(newerRecord.breaks) ? newerRecord.breaks : (Array.isArray(olderRecord.breaks) ? olderRecord.breaks : []),
    isOnBreak: newerRecord.isOnBreak !== undefined ? newerRecord.isOnBreak : Boolean(olderRecord.isOnBreak),
    breakStartTime: newerRecord.breakStartTime !== undefined ? newerRecord.breakStartTime : olderRecord.breakStartTime,
    breakStartTs: newerRecord.breakStartTs !== undefined ? newerRecord.breakStartTs : olderRecord.breakStartTs,
    totalBreakMinutes: newerRecord.totalBreakMinutes !== undefined ? newerRecord.totalBreakMinutes : (olderRecord.totalBreakMinutes || 0),
    totalBreakSeconds: newerRecord.totalBreakSeconds !== undefined ? newerRecord.totalBreakSeconds : (olderRecord.totalBreakSeconds || 0),
    dutyReport: newerRecord.dutyReport || olderRecord.dutyReport || null,
    dutyReportSubmittedAt: newerRecord.dutyReportSubmittedAt || olderRecord.dutyReportSubmittedAt || null,
    isIncomplete: newerRecord.isIncomplete !== undefined ? newerRecord.isIncomplete : Boolean(olderRecord.isIncomplete),
    incompleteFlag: newerRecord.incompleteFlag !== undefined ? newerRecord.incompleteFlag : Boolean(olderRecord.incompleteFlag),
    needsAdminVerification: newerRecord.needsAdminVerification !== undefined ? newerRecord.needsAdminVerification : Boolean(olderRecord.needsAdminVerification),
    missedPunchOutAt: newerRecord.missedPunchOutAt || olderRecord.missedPunchOutAt || null,
    reminderTriggeredAt: newerRecord.reminderTriggeredAt || olderRecord.reminderTriggeredAt || null,
    verifiedByAdmin: newerRecord.verifiedByAdmin !== undefined ? newerRecord.verifiedByAdmin : Boolean(olderRecord.verifiedByAdmin),
    verifiedAt: newerRecord.verifiedAt || olderRecord.verifiedAt || null,
    manualPunchOutBy: newerRecord.manualPunchOutBy || olderRecord.manualPunchOutBy || null,
    adminVerificationNotes: newerRecord.adminVerificationNotes || olderRecord.adminVerificationNotes || null,
    updatedAt: exUpdTs > inUpdTs ? existing.updatedAt : (incoming.updatedAt || existing.updatedAt),
  };
}

export const sanitizeAttendance = (attList) => {
  if (!Array.isArray(attList)) return [];
  const map = new Map();
  attList.forEach((rawItem) => {
    if (!rawItem || isDummyEmployee(rawItem)) return;
    const dateStr = rawItem.date || (rawItem.createdAt ? getLocalIstDateStr(rawItem.createdAt) : '');
    const empId = resolveCanonicalEmployeeId(rawItem.employeeId || rawItem.id || rawItem.userId || '');
    if (!empId) return;

    const item = { ...rawItem };
    const key = String(dateStr) + String.fromCharCode(95) + String(empId);
    if (!map.has(key)) {
      map.set(key, item);
    } else {
      map.set(key, pickNewerAttendanceRecord(map.get(key), item));
    }
  });
  return Array.from(map.values());
};

export const sanitizeDailyWork = (list) => {
  if (!Array.isArray(list)) return [];
  const map = new Map();
  list.forEach((w) => {
    if (!w || isDummyEmployee(w)) return;
    const empId = (w.employeeId || '').toString().trim().toUpperCase();
    const dateStr = w.date || '';
    const key = w.id || `${empId}_${dateStr}`;
    if (!map.has(key)) {
      map.set(key, w);
    } else {
      map.set(key, { ...map.get(key), ...w });
    }
  });
  return Array.from(map.values());
};

export const sanitizeLeaves = (list) => {
  if (!Array.isArray(list)) return [];
  const map = new Map();
  list.forEach((l) => {
    if (!l || isDummyEmployee(l)) return;
    const empId = (l.employeeId || '').toString().trim().toUpperCase();
    const key = l.id || `${empId}_${l.fromDate}_${l.toDate}`;
    if (!map.has(key)) {
      map.set(key, l);
    } else {
      map.set(key, { ...map.get(key), ...l });
    }
  });
  return Array.from(map.values());
};

export const sanitizeAdvances = (list) => {
  if (!Array.isArray(list)) return [];
  const map = new Map();
  list.forEach((a) => {
    if (!a || isDummyEmployee(a)) return;
    const empId = (a.employeeId || '').toString().trim().toUpperCase();
    const dateStr = a.requestDate || a.date || '';
    const key = a.id || `${empId}_${dateStr}_${a.advanceAmount}`;
    if (!map.has(key)) {
      map.set(key, a);
    } else {
      map.set(key, { ...map.get(key), ...a });
    }
  });
  return Array.from(map.values());
};

export const sanitizeLoans = (list) => {
  if (!Array.isArray(list)) return [];
  const map = new Map();
  list.forEach((l) => {
    if (!l || isDummyEmployee(l)) return;
    const empId = (l.employeeId || '').toString().trim().toUpperCase();
    const key = l.id || `${empId}_${l.loanDate}_${l.loanAmount}`;
    if (!map.has(key)) {
      map.set(key, l);
    } else {
      map.set(key, { ...map.get(key), ...l });
    }
  });
  return Array.from(map.values());
};

function createEmptyCompanyData(companyId) {
  return {
    employees: [],
    shifts: companyId === DEFAULT_COMPANY_ID ? INITIAL_SHIFTS : [],
    plants: companyId === DEFAULT_COMPANY_ID ? MOCK_PLANTS : [],
    attendance: [],
    dailyWork: [],
    leaves: [],
    advances: [],
    loans: [],
    documents: [],
    auditLogs: [],
    hrSettings: INITIAL_HR_SETTINGS,
    payrollRecords: [],
    notifications: [],
    trips: [],
    orders: [],
  };
}

function loadCompanyData(companyId) {
  try {
    const saved = localStorage.getItem(`${STORAGE_WORKFORCE_KEY}_${companyId}`);
    if (saved) {
      const parsed = JSON.parse(saved);
      return {
        ...createEmptyCompanyData(companyId),
        ...parsed,
        shifts: Array.isArray(parsed.shifts) ? parsed.shifts : (companyId === DEFAULT_COMPANY_ID ? INITIAL_SHIFTS : []),
        plants: Array.isArray(parsed.plants) ? parsed.plants : (companyId === DEFAULT_COMPANY_ID ? MOCK_PLANTS : []),
        employees: Array.isArray(parsed.employees) ? sanitizeEmployees(parsed.employees) : [],
        attendance: Array.isArray(parsed.attendance) ? sanitizeAttendance(parsed.attendance) : [],
        leaves: Array.isArray(parsed.leaves) ? sanitizeLeaves(parsed.leaves) : [],
        advances: Array.isArray(parsed.advances) ? sanitizeAdvances(parsed.advances) : [],
        loans: Array.isArray(parsed.loans) ? sanitizeLoans(parsed.loans) : [],
        documents: Array.isArray(parsed.documents) ? parsed.documents : [],
        dailyWork: Array.isArray(parsed.dailyWork) ? sanitizeDailyWork(parsed.dailyWork) : [],
        payrollRecords: Array.isArray(parsed.payrollRecords) ? parsed.payrollRecords : [],
      };
    }
  } catch (error) {
    console.error(`Failed to load workforce data for company ${companyId}:`, error);
  }
  return createEmptyCompanyData(companyId);
}

function companyCollection(collectionName, companyId) {
  return `${collectionName}_${companyId}`;
}

export const WorkforceProvider = ({ children }) => {
  const { user } = useAuth();
  const [companies, setCompanies] = useState(getInitialCompanies);
  const [activeCompanyId, setActiveCompanyId] = useState(() => {
    try {
      const storedId = localStorage.getItem(STORAGE_ACTIVE_COMPANY_KEY);
      const normalized = normalizeCompanyId(storedId);
      return getInitialCompanies().some((company) => company.id === normalized) ? normalized : DEFAULT_COMPANY_ID;
    } catch {
      return DEFAULT_COMPANY_ID;
    }
  });

  // Ensure active company aligns with authenticated user's assigned company partition
  useEffect(() => {
    if (user?.companyId) {
      const normalized = normalizeCompanyId(user.companyId);
      if (normalized !== activeCompanyId && companies.some((c) => c.id === normalized)) {
        setActiveCompanyId(normalized);
        try {
          localStorage.setItem(STORAGE_ACTIVE_COMPANY_KEY, normalized);
        } catch {}
      }
    }
  }, [user?.companyId, companies, activeCompanyId]);

  const [data, setData] = useState(() => loadCompanyData(activeCompanyId));
  const userRef = useRef(user);
  userRef.current = user;
  const attendanceRef = useRef(data.attendance);
  attendanceRef.current = data.attendance;
  const updateLiveLocationRef = useRef(null);
  const pendingEmployeesRef = useRef(new Map());
  const deletedEmployeeIdsRef = useRef(new Set());
  const activeCompany = companies.find((company) => company.id === activeCompanyId) || companies[0];
  const scopeCollection = (collectionName) => (
    collectionName === COLLECTIONS.USERS || collectionName === COLLECTIONS.COMPANIES
      ? collectionName
      : companyCollection(collectionName, activeCompanyId)
  );
  const saveDocumentWithId = (collectionName, docId, documentData) =>
    saveRawDocumentWithId(scopeCollection(collectionName), docId, documentData);
  const updateDocument = (collectionName, docId, fields) =>
    updateRawDocument(scopeCollection(collectionName), docId, fields);
  const removeDocument = async (collectionName, docId) => {
    const scopedCol = scopeCollection(collectionName);
    await removeRawDocument(scopedCol, docId);
    if (activeCompanyId === DEFAULT_COMPANY_ID && scopedCol !== collectionName) {
      await removeRawDocument(collectionName, docId).catch(() => {});
    }
  };

  useEffect(() => {
    try {
      localStorage.removeItem('rmc_workforce_state_v1');
      localStorage.removeItem('rmc_workforce_state_v2');
      localStorage.removeItem('rmc_workforce_state_v3');
      localStorage.removeItem('rmc_workforce_state_v4');
      localStorage.removeItem('rmc_workforce_state_v5');
      localStorage.removeItem('rmc_workforce_state_v6');
      localStorage.removeItem('rmc_workforce_state_v7');
      localStorage.removeItem('rmc_workforce_state_v8');
      localStorage.setItem(STORAGE_COMPANIES_KEY, JSON.stringify(companies));
      localStorage.setItem(STORAGE_ACTIVE_COMPANY_KEY, activeCompanyId);
    } catch (error) {
      console.error('Failed to persist company selection:', error);
    }
  }, [companies, activeCompanyId]);

  useEffect(() => {
    try {
      // 1. Scrub rmc_users_db_v2
      const rawUsers = localStorage.getItem('rmc_users_db_v2');
      if (rawUsers) {
        try {
          const parsedUsers = JSON.parse(rawUsers);
          if (Array.isArray(parsedUsers)) {
            const cleanedUsers = parsedUsers.filter((u) => !isDummyEmployee(u));
            if (cleanedUsers.length !== parsedUsers.length) {
              localStorage.setItem('rmc_users_db_v2', JSON.stringify(cleanedUsers));
            }
          }
        } catch {}
      }

      // 2. Purge any stored dummy employees/attendance across all workforce state localStorage keys on load
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('rmc_workforce_state_')) {
          const raw = localStorage.getItem(key);
          if (raw) {
            try {
              const parsed = JSON.parse(raw);
              let modified = false;
              if (parsed && Array.isArray(parsed.employees)) {
                const cleaned = sanitizeEmployees(parsed.employees);
                if (cleaned.length !== parsed.employees.length) {
                  parsed.employees = cleaned;
                  modified = true;
                }
              }
              if (parsed && Array.isArray(parsed.attendance)) {
                const cleanedAtt = sanitizeAttendance(parsed.attendance);
                if (cleanedAtt.length !== parsed.attendance.length) {
                  parsed.attendance = cleanedAtt;
                  modified = true;
                }
              }
              if (parsed && Array.isArray(parsed.dailyWork)) {
                const cleanedDW = sanitizeDailyWork(parsed.dailyWork);
                if (cleanedDW.length !== parsed.dailyWork.length) {
                  parsed.dailyWork = cleanedDW;
                  modified = true;
                }
              }
              if (parsed && Array.isArray(parsed.leaves)) {
                const cleanedL = sanitizeLeaves(parsed.leaves);
                if (cleanedL.length !== parsed.leaves.length) {
                  parsed.leaves = cleanedL;
                  modified = true;
                }
              }
              if (modified) {
                localStorage.setItem(key, JSON.stringify(parsed));
              }
            } catch {}
          }
        }
      }
    } catch {}
  }, []);

  useEffect(() => {
    try {
      const sanitizedData = {
        ...data,
        employees: sanitizeEmployees(data.employees),
        attendance: sanitizeAttendance(data.attendance),
        dailyWork: sanitizeDailyWork(data.dailyWork),
        leaves: sanitizeLeaves(data.leaves),
        advances: sanitizeAdvances(data.advances),
        loans: sanitizeLoans(data.loans),
      };
      localStorage.setItem(`${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`, JSON.stringify(sanitizedData));
    } catch (err) {
      console.error('Workforce storage sync error:', err);
    }
  }, [data, activeCompanyId]);

  useEffect(() => {
    const unsubs = [];
    let isCurrentCompany = true;

    const syncCollection = (collectionName, stateKey) => {
      const scopedCollectionName = companyCollection(collectionName, activeCompanyId);

      // Avoid double read on boot: subscribeToCollection triggers its initial snapshot immediately upon attachment.
      // fetchCollection is ONLY needed once for default initialization migration if uninitialized.
      const hasInitializedKey = `rmc_initialized_${scopedCollectionName}`;
      if (activeCompanyId === DEFAULT_COMPANY_ID && !localStorage.getItem(hasInitializedKey)) {
        fetchCollection(scopedCollectionName).then(async (scopedItems) => {
          if (scopedItems.length === 0) {
            const legacyItems = await fetchCollection(collectionName);
            if (legacyItems.length > 0) {
              await batchSaveDocuments(scopedCollectionName, legacyItems);
            } else if (stateKey === 'shifts') {
              await batchSaveDocuments(scopedCollectionName, INITIAL_SHIFTS);
            } else if (stateKey === 'plants') {
              await batchSaveDocuments(scopedCollectionName, MOCK_PLANTS);
            }
          }
          localStorage.setItem(hasInitializedKey, 'true');
        }).catch((err) => console.warn(`Migration check for ${scopedCollectionName}:`, err.message));
      }

      const unsub = subscribeToCollection(scopedCollectionName, (cloudItems) => {
        let finalItems = cloudItems;
        if (stateKey === 'employees' && Array.isArray(cloudItems)) {
          finalItems = sanitizeEmployees(cloudItems);
        } else if (stateKey === 'attendance' && Array.isArray(cloudItems)) {
          finalItems = sanitizeAttendance(cloudItems);
        } else if (stateKey === 'dailyWork' && Array.isArray(cloudItems)) {
          finalItems = sanitizeDailyWork(cloudItems);
        } else if (stateKey === 'leaves' && Array.isArray(cloudItems)) {
          finalItems = sanitizeLeaves(cloudItems);
        } else if (stateKey === 'advances' && Array.isArray(cloudItems)) {
          finalItems = sanitizeAdvances(cloudItems);
        } else if (stateKey === 'loans' && Array.isArray(cloudItems)) {
          finalItems = sanitizeLoans(cloudItems);
        }
        if (isCurrentCompany && Array.isArray(finalItems)) {
          setData((prev) => {
            if (stateKey === 'employees') {
              const cloudIds = new Set(
                finalItems.map((e) => (e?.id || e?.employeeId || '').toString().trim().toUpperCase()).filter(Boolean)
              );
              const filteredCloud = finalItems.filter((e) => {
                const eid = (e?.id || e?.employeeId || '').toString().trim().toUpperCase();
                return eid && !deletedEmployeeIdsRef.current.has(eid);
              });

              // Drop confirmed employees from pending cache once snapshot contains them
              for (const key of Array.from(pendingEmployeesRef.current.keys())) {
                if (cloudIds.has(key) || Date.now() - (pendingEmployeesRef.current.get(key)?.addedAt || 0) > 300000) {
                  pendingEmployeesRef.current.delete(key);
                }
              }

              const stillPending = Array.from(pendingEmployeesRef.current.values())
                .map((entry) => entry.emp)
                .filter((emp) => {
                  const eid = (emp?.id || emp?.employeeId || '').toString().trim().toUpperCase();
                  return eid && !cloudIds.has(eid) && !deletedEmployeeIdsRef.current.has(eid);
                });

              return {
                ...prev,
                employees: sanitizeEmployees([...stillPending, ...filteredCloud]),
              };
            }

            if (stateKey === 'attendance') {
              // Merge cloud items with local state so un-synced punches (or rate-limited writes) are not wiped out by an empty cloud collection
              const prevAtt = prev.attendance || [];
              const mergedMap = new Map();
              
              // Seed from existing local state first
              prevAtt.forEach((item) => {
                if (item && item.id) mergedMap.set(item.id, item);
              });

              // Merge cloud updates with local state while never regressing fresher local/MQTT live coordinates
              finalItems.forEach((item) => {
                if (item && item.id) {
                  mergedMap.set(item.id, pickNewerAttendanceRecord(mergedMap.get(item.id), item));
                }
              });

              return {
                ...prev,
                attendance: sanitizeAttendance(Array.from(mergedMap.values())),
              };
            }

            return {
              ...prev,
              [stateKey]: finalItems,
            };
          });
        }
      });
      if (typeof unsub === 'function') unsubs.push(unsub);
    };

    syncCollection(COLLECTIONS.EMPLOYEES, 'employees');
    syncCollection(COLLECTIONS.PLANTS, 'plants');
    syncCollection(COLLECTIONS.ATTENDANCE, 'attendance');
    syncCollection(COLLECTIONS.SHIFTS, 'shifts');
    syncCollection(COLLECTIONS.LEAVES, 'leaves');
    syncCollection(COLLECTIONS.ADVANCES, 'advances');
    syncCollection(COLLECTIONS.LOANS, 'loans');
    syncCollection(COLLECTIONS.DAILY_WORK, 'dailyWork');
    syncCollection(COLLECTIONS.DOCUMENTS, 'documents');
    syncCollection(COLLECTIONS.ORDERS, 'orders');
    syncCollection(COLLECTIONS.PAYROLL, 'payrollRecords');

    // Subscribe to lightweight live tracking coordinates (liveLocations_<companyId>)
    const liveUnsub = subscribeToCollection(scopeCollection(COLLECTIONS.LIVE_LOCATIONS), (liveItems) => {
      if (!isCurrentCompany || !Array.isArray(liveItems) || liveItems.length === 0) return;
      const todayStr = getLocalIstDateStr();
      setData((prev) => {
        const prevAtt = prev.attendance || [];
        if (prevAtt.length === 0) return prev;
        let changed = false;
        const nextAtt = prevAtt.map((att) => {
          if (!att || att.punchOut) return att;
          const aDate = att.date || (att.createdAt ? getLocalIstDateStr(att.createdAt) : '');
          const matchedLive = liveItems.find((live) => {
            if (!live || live.isOnDuty === false) return false;
            const liveEmp = live.employeeId || live.id;
            const sameAtt = live.attendanceId && att.id && live.attendanceId === att.id;
            const sameTodayEmp = aDate === todayStr && liveEmp && attendanceMatchesEmployee(att, liveEmp);
            return sameAtt || sameTodayEmp;
          });
          if (!matchedLive || matchedLive.lat === undefined || matchedLive.lng === undefined) return att;
          const liveTs = matchedLive.timestamp || matchedLive.updatedAt || new Date().toISOString();
          const candidate = {
            ...att,
            geofenceStatus: matchedLive.landmarkName || matchedLive.address || att.geofenceStatus,
            lastKnownLocation: {
              lat: Number(matchedLive.lat),
              lng: Number(matchedLive.lng),
              accuracy: Number(matchedLive.accuracy || 20),
              timestamp: liveTs,
              address: matchedLive.address || att.lastKnownLocation?.address || 'Live Telemetry',
              landmarkName: matchedLive.landmarkName || att.lastKnownLocation?.landmarkName || 'Live Position',
            },
            updatedAt: matchedLive.updatedAt || liveTs,
          };
          const merged = pickNewerAttendanceRecord(att, candidate);
          if (
            merged.lastKnownLocation?.lat !== att.lastKnownLocation?.lat ||
            merged.lastKnownLocation?.lng !== att.lastKnownLocation?.lng ||
            merged.lastKnownLocation?.timestamp !== att.lastKnownLocation?.timestamp
          ) {
            changed = true;
            return merged;
          }
          return att;
        });
        return changed ? { ...prev, attendance: nextAtt } : prev;
      });
    });
    if (typeof liveUnsub === 'function') unsubs.push(liveUnsub);

    return () => {
      isCurrentCompany = false;
      unsubs.forEach((u) => typeof u === 'function' && u());
    };
  }, [activeCompanyId]);

  useEffect(() => {
    const unsubscribe = subscribeToCollection(COLLECTIONS.COMPANIES, (cloudCompanies) => {
      if (cloudCompanies.length > 0) {
        setCompanies((current) => {
          const merged = new Map(current.map((company) => [company.id, company]));
          cloudCompanies.forEach((company) => merged.set(company.id, { ...merged.get(company.id), ...company }));
          return Array.from(merged.values());
        });
      }
    });
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, []);

  // Real-time bidirectional telemetry & punch-in sync (Zero-delay WebSocket <50ms)
  useEffect(() => {
    const unsubAtt = realtimeSync.onAttendance((incomingRecord) => {
      if (!incomingRecord || (!incomingRecord.id && !incomingRecord.employeeId)) return;
      const today = getLocalIstDateStr();
      const recDate = incomingRecord.date || (incomingRecord.createdAt ? getLocalIstDateStr(incomingRecord.createdAt) : today);
      const recEmpId = resolveCanonicalEmployeeId(incomingRecord.employeeId || incomingRecord.id || '');

      setData((prev) => {
        const prevList = prev.attendance || [];
        const idx = prevList.findIndex((a) => {
          const aId = (a.id || '').toString().trim().toUpperCase();
          const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
          const isSameId = (incomingRecord.id && aId === String(incomingRecord.id).trim().toUpperCase()) ||
            attendanceMatchesEmployee(a, recEmpId);
          return (incomingRecord.id && aId === String(incomingRecord.id).trim().toUpperCase()) || (aDate === recDate && isSameId);
        });

        let updatedList;
        if (idx >= 0) {
          updatedList = [...prevList];
          updatedList[idx] = { ...prevList[idx], ...incomingRecord };
        } else {
          updatedList = [incomingRecord, ...prevList];
        }
        return { ...prev, attendance: sanitizeAttendance(updatedList) };
      });
    });

    const unsubLoc = realtimeSync.onLocation(({ employeeId, location }) => {
      if (!employeeId || !location || !location.lat) return;
      updateLiveLocationRef.current?.(employeeId, location, { skipBroadcast: true });
    });

    return () => {
      if (typeof unsubAtt === 'function') unsubAtt();
      if (typeof unsubLoc === 'function') unsubLoc();
    };
  }, []);

  const isWebTrackingActive = useMemo(() => {
    if (typeof window === 'undefined' || nativeTracking.isNativeApp()) return false;
    const empId = user?.employeeId || user?.id;
    if (!empId) return false;
    const today = getLocalIstDateStr();
    const activeRecord = (data?.attendance || []).find((a) => {
      const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
      return aDate === today && attendanceMatchesEmployee(a, empId);
    });
    return Boolean(activeRecord && activeRecord.punchIn && !activeRecord.punchOut);
  }, [data?.attendance, user?.employeeId, user?.id]);

  // Shared processor for incoming live GPS fixes (used by both Native bridge & Web geolocation)
  const routeIncomingLivePing = async (ping, inFlightRef) => {
    if (!ping || !ping.lat || !ping.lng || inFlightRef.current) return;

    const currentUser = userRef.current;
    const empId = currentUser?.employeeId || currentUser?.id;
    if (!empId) return;

    const today = getLocalIstDateStr();
    const currentAttendance = attendanceRef.current || [];
    const activeRecord = currentAttendance.find((a) => {
      const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
      return aDate === today && attendanceMatchesEmployee(a, empId);
    });

    // Only update live location / breadcrumbs while employee has actively punched in and NOT punched out
    if (!activeRecord || !activeRecord.punchIn || activeRecord.punchOut) {
      return;
    }

    inFlightRef.current = true;
    try {
      const lat = Number(Number(ping.lat).toFixed(6));
      const lng = Number(Number(ping.lng).toFixed(6));
      const addrInfo = await resolveAccurateAddress(lat, lng);
      const landmarkName = addrInfo?.landmarkName || ping.landmarkName || 'Live Device Fix';
      const address = addrInfo?.address || `${lat.toFixed(5)}°N, ${lng.toFixed(5)}°E`;

      const accRounded = Math.round(ping.accuracy || 15);
      updateLiveLocationRef.current?.(activeRecord.employeeId || empId, {
        lat,
        lng,
        accuracy: accRounded,
        timestamp: ping.timestamp || new Date().toISOString(),
        address,
        landmarkName,
      });
      if (accRounded <= 45) {
        recordEmployeeBreadcrumb(activeRecord.employeeId || empId, lat, lng, landmarkName);
      }
    } catch (err) {
      console.warn('Live ping routing error:', err);
    } finally {
      inFlightRef.current = false;
    }
  };

  // Listen to native location pings from Flutter foreground service without re-subscribing on state updates
  useEffect(() => {
    const pingInFlight = { current: false };
    const unsub = nativeTracking.onLocationPing((ping) => {
      routeIncomingLivePing(ping, pingInFlight);
    });
    return () => {
      if (typeof unsub === 'function') unsub();
    };
  }, [user?.id, user?.employeeId, user?.role]);

  // Continuous real-time browser/web GPS watcher while employee is on duty outside the Android APK
  useEffect(() => {
    if (!isWebTrackingActive || typeof navigator === 'undefined' || !navigator.geolocation) {
      return undefined;
    }
    const pingInFlight = { current: false };
    let lastDispatchedAt = 0;

    const handleGeoPosition = (pos) => {
      if (!pos?.coords) return;
      const { latitude, longitude, accuracy } = pos.coords;
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
      if (Number.isFinite(accuracy) && accuracy > 500) return;

      const now = Date.now();
      if (now - lastDispatchedAt < 4000) return;
      lastDispatchedAt = now;

      routeIncomingLivePing({
        lat: latitude,
        lng: longitude,
        accuracy: accuracy || 20,
        timestamp: new Date().toISOString(),
        source: 'BROWSER_GPS_WATCH',
      }, pingInFlight);
    };

    const pollOnce = () => {
      navigator.geolocation.getCurrentPosition(
        handleGeoPosition,
        () => {
          navigator.geolocation.getCurrentPosition(
            handleGeoPosition,
            () => {},
            { enableHighAccuracy: false, maximumAge: 0, timeout: 8000 }
          );
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 6000 }
      );
    };

    pollOnce();
    const watchId = navigator.geolocation.watchPosition(
      handleGeoPosition,
      () => {},
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 12000 }
    );

    const pollInterval = setInterval(pollOnce, 20000);

    return () => {
      navigator.geolocation.clearWatch(watchId);
      clearInterval(pollInterval);
    };
  }, [isWebTrackingActive, user?.id, user?.employeeId]);

  const switchCompany = (companyId) => {
    if (companyId === activeCompanyId || !companies.some((company) => company.id === companyId)) return;
    
    // 1. Explicitly persist current company data before switching
    try {
      if (activeCompanyId && data) {
        localStorage.setItem(`${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`, JSON.stringify(data));
      }
    } catch (err) {
      console.warn('Failed to save current company before switch:', err);
    }

    // 2. Load target company data and update active ID
    const targetData = loadCompanyData(companyId);
    setData(targetData);
    setActiveCompanyId(companyId);
    try {
      localStorage.setItem(STORAGE_ACTIVE_COMPANY_KEY, companyId);
    } catch (error) {
      console.error('Failed to save active company:', error);
    }
  };

  const addCompany = (companyData) => {
    const name = (companyData.name || '').trim();
    const code = (companyData.code || '').trim().toUpperCase();
    if (!name) throw new Error('Company name is required.');
    if (companies.some((company) => company.name.trim().toLowerCase() === name.toLowerCase())) {
      throw new Error('A company with this name already exists.');
    }
    if (code && companies.some((company) => (company.code || '').trim().toUpperCase() === code)) {
      throw new Error('A company with this node code already exists.');
    }

    const baseId = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'company';
    let id = baseId;
    let suffix = 2;
    while (companies.some((company) => company.id === id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    const company = { ...companyData, id, name, code };
    setCompanies((current) => [...current, company]);
    saveRawDocumentWithId(COLLECTIONS.COMPANIES, company.id, company).catch((error) => {
      console.warn('Company saved locally but cloud sync failed:', error.message);
    });

    // 1. Explicitly persist current active company data before switching
    try {
      if (activeCompanyId && data) {
        localStorage.setItem(`${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`, JSON.stringify(data));
      }
    } catch (err) {
      console.warn('Failed to save current company before adding new one:', err);
    }

    // 2. Initialize new company workspace with its primary plant node
    const initialCompanyData = {
      ...createEmptyCompanyData(id),
      plants: [
        {
          id: `${id}-plant-01`,
          name: `${name} Main Facility`,
          code: code || 'PLT-1',
          capacity: companyData.capacity || '90 m³/hr',
          location: companyData.location || 'Headquarters Site',
          status: 'Online',
        }
      ]
    };

    try {
      localStorage.setItem(`${STORAGE_WORKFORCE_KEY}_${id}`, JSON.stringify(initialCompanyData));
      localStorage.setItem(STORAGE_ACTIVE_COMPANY_KEY, id);
    } catch (error) {
      console.error('Failed to initialize company workspace:', error);
    }
    setData(initialCompanyData);
    setActiveCompanyId(id);
    return company;
  };

  // Helper: record an audit log entry
  const addAuditLog = (action, module, record, status = 'Success') => {
    const newLog = {
      id: `AUD-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      user: user?.name || 'System Operator',
      role: user?.role || 'Admin',
      action,
      module,
      timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
      record,
      status,
    };
    setData((prev) => ({
      ...prev,
      auditLogs: [newLog, ...prev.auditLogs],
    }));
    saveDocumentWithId(COLLECTIONS.AUDIT_LOGS, newLog.id, newLog).catch(() => {});
  };

  const removeCompany = async (companyId) => {
    if (!companyId) return;
    if (companies.length <= 1) {
      throw new Error('At least one plant or company must remain active.');
    }
    const targetCompany = companies.find((c) => c.id === companyId);
    if (!targetCompany) return;

    try {
      await removeRawDocument(COLLECTIONS.COMPANIES, companyId);
    } catch (error) {
      console.warn('Company removed locally but cloud delete notice:', error.message);
    }

    const remainingCompanies = companies.filter((c) => c.id !== companyId);
    setCompanies(remainingCompanies);

    if (activeCompanyId === companyId) {
      const nextCompany = remainingCompanies[0];
      setActiveCompanyId(nextCompany.id);
      setData(loadCompanyData(nextCompany.id));
      try {
        localStorage.setItem(STORAGE_ACTIVE_COMPANY_KEY, nextCompany.id);
      } catch (err) {
        console.error('Failed to update active company:', err);
      }
    }

    try {
      localStorage.setItem(STORAGE_COMPANIES_KEY, JSON.stringify(remainingCompanies));
      localStorage.removeItem(`${STORAGE_WORKFORCE_KEY}_${companyId}`);
    } catch (err) {
      console.error('Failed to persist company deletion:', err);
    }

    addAuditLog(`Removed Plant (${targetCompany.name})`, 'Plant Management', `Plant workspace removed: ${targetCompany.name}`);
    return targetCompany;
  };

  const updateCompany = (companyId, fields) => {
    if (!companyId) return;
    setCompanies((current) => {
      const updated = current.map((c) => (c.id === companyId ? { ...c, ...fields } : c));
      try {
        localStorage.setItem(STORAGE_COMPANIES_KEY, JSON.stringify(updated));
      } catch (err) {
        console.error('Failed to save updated company:', err);
      }
      return updated;
    });

    updateRawDocument(COLLECTIONS.COMPANIES, companyId, fields).catch((err) => {
      console.warn('Company updated locally but cloud sync notice:', err.message);
    });

    addAuditLog(`Updated Company (${companyId})`, 'Company Management', `Company properties updated.`);
  };

  const updateCompanyLogo = (companyId, logoDataUrl) => {
    updateCompany(companyId, { logo: logoDataUrl });
  };

  // Helper: emit a system notification
  const addNotification = ({ title, desc, type = 'info', category = 'system' }) => {
    const newNotif = {
      id: `NOTIF-${Date.now()}`,
      title,
      desc,
      type,
      category,
      time: 'Just now',
      read: false,
    };
    setData((prev) => ({
      ...prev,
      notifications: [newNotif, ...prev.notifications],
    }));
  };

  const markNotificationRead = (id) => {
    setData((prev) => ({
      ...prev,
      notifications: prev.notifications.map((n) => (n.id === id ? { ...n, read: true } : n)),
    }));
  };

  const clearNotifications = () => {
    setData((prev) => ({
      ...prev,
      notifications: [],
    }));
  };

  /* -------------------------------------------------------------
   * 1. EMPLOYEE MANAGEMENT & REGISTRATION VERIFICATION
   * ------------------------------------------------------------- */
  const addEmployee = async (empData) => {
    const cleanId = empData.id.trim().toUpperCase();
    const cleanUsername = (empData.username || empData.id).trim().toLowerCase().replace(/^@+/, '');

    // Unique ID check
    const existing = data.employees.find((e) => e.id.toLowerCase() === cleanId.toLowerCase());
    if (existing) {
      throw new Error(`Employee ID "${empData.id}" already exists. Please provide a unique ID.`);
    }

    // Unique Username check
    if (cleanUsername) {
      const existingUser = data.employees.find(
        (e) => (e.username || '').toLowerCase().replace(/^@+/, '') === cleanUsername && e.id.toLowerCase() !== cleanId.toLowerCase()
      );
      if (existingUser) {
        throw new Error(`Username "${cleanUsername}" is already assigned to ${existingUser.name}. Please select a different username.`);
      }
    }

    const assignedStatus = empData.status || EMPLOYEE_STATUS.ACTIVE;
    const rawPassword = typeof empData.password === 'string' ? empData.password.trim() : '';
    if (assignedStatus === EMPLOYEE_STATUS.ACTIVE && rawPassword.length < 6) {
      throw new Error('Please assign a password with at least 6 characters so the employee can log in.');
    }

    const loginEmail = normalizeText(empData.email || `${cleanUsername || cleanId.toLowerCase()}@smconcretech.com`);
    let resolvedAuthEmail = loginEmail;
    let firebaseUid = null;

    // If status is Active, synchronously provision verified Firebase Auth credentials
    if (assignedStatus === EMPLOYEE_STATUS.ACTIVE) {
      const authRes = await createEmployeeFirebaseAuth(loginEmail, rawPassword, {
        fallbackSeed: cleanUsername || cleanId,
      });
      if (!authRes.success) {
        throw new Error(authRes.error || 'Unable to create login account in Firebase Authentication.');
      }
      resolvedAuthEmail = authRes.authEmail || loginEmail;
      firebaseUid = authRes.uid || null;
    }

    const newEmp = {
      ...empData,
      id: cleanId,
      username: cleanUsername,
      email: loginEmail,
      authEmail: resolvedAuthEmail,
      firebaseUid,
      companyId: activeCompanyId,
      status: assignedStatus,
      salary: Number(empData.salary) || 30000,
      joiningDate: empData.joiningDate || getLocalIstDateStr(),
      createdAt: empData.createdAt || new Date().toISOString(),
      shiftId: empData.shiftId || 'SFT-GEN',
    };
    delete newEmp.password;

    deletedEmployeeIdsRef.current.delete(cleanId);
    pendingEmployeesRef.current.set(cleanId, { emp: newEmp, addedAt: Date.now() });

    // Sync users & pre-login lookup directory when Active
    if (newEmp.status === EMPLOYEE_STATUS.ACTIVE) {
      try {
        const storedUsersRaw = localStorage.getItem('rmc_users_db_v2');
        const currentUsers = storedUsersRaw ? JSON.parse(storedUsersRaw) : [];
        const userIndex = currentUsers.findIndex(
          (u) => (u.employeeId || '').toUpperCase() === cleanId || u.id === `USR-${cleanId}`
        );

        const userRecord = {
          id: `USR-${cleanId}`,
          uid: firebaseUid,
          firebaseUid,
          employeeId: newEmp.id,
          name: newEmp.name,
          username: newEmp.username,
          email: loginEmail,
          authEmail: resolvedAuthEmail,
          phone: newEmp.mobile,
          role: newEmp.role,
          department: newEmp.department || 'Operations',
          plantLocation: newEmp.plant || 'Plant Unit #01',
          companyId: activeCompanyId,
          status: EMPLOYEE_STATUS.ACTIVE,
          isApproved: true,
          permissions: ['ROLE_ACCESS'],
          mustChangePassword: false,
          avatar: (newEmp.name || 'EM').substring(0, 2).toUpperCase(),
          createdAt: newEmp.joiningDate || new Date().toISOString(),
          lastLoginAt: null,
        };

        if (userIndex >= 0) {
          currentUsers[userIndex] = { ...currentUsers[userIndex], ...userRecord };
        } else {
          currentUsers.unshift(userRecord);
        }
        localStorage.setItem('rmc_users_db_v2', JSON.stringify(currentUsers));

        await saveDocumentWithId(COLLECTIONS.USERS, userRecord.id, userRecord).catch(() => {});
        if (firebaseUid) {
          await saveDocumentWithId(COLLECTIONS.USERS, firebaseUid, { ...userRecord, id: firebaseUid }).catch(() => {});
        }
        await syncEmployeeLoginDirectory(newEmp, resolvedAuthEmail, firebaseUid);
      } catch (err) {
        console.warn('Failed to sync new employee to users store:', err);
      }
    }

    // Save employee into scoped Cloud Firestore collection (no plaintext password)
    try {
      await saveDocumentWithId(COLLECTIONS.EMPLOYEES, newEmp.id, newEmp);
    } catch (saveErr) {
      console.warn(`Firestore employee save failed for ${newEmp.id}, keeping local pending record:`, saveErr?.message || saveErr);
    }

    setData((prev) => ({
      ...prev,
      employees: [newEmp, ...prev.employees.filter((e) => (e.id || '').toUpperCase() !== cleanId)],
    }));

    addAuditLog(`Created Employee Profile (${newEmp.id})`, 'Employee Management', `${newEmp.name} (${newEmp.role})`);
    addNotification({
      title: 'New Employee Added',
      desc: `${newEmp.name} (${newEmp.id}) created with username "${newEmp.username}".`,
      type: 'success',
      category: 'employee',
    });

    return newEmp;
  };

  const registerEmployeeAccount = (registrationPayload) => {
    const validation = validateEmployeeForRegistration(registrationPayload, data.employees);
    if (!validation.valid) {
      throw new Error(validation.error);
    }

    const { employee } = validation;
    const updatedEmployee = {
      ...employee,
      status: EMPLOYEE_STATUS.PENDING_APPROVAL,
      registeredAt: new Date().toISOString(),
      registeredMobile: registrationPayload.mobile,
      registeredEmail: registrationPayload.email,
    };
    delete updatedEmployee.password;

    updateDocument(COLLECTIONS.EMPLOYEES, employee.id, {
      status: EMPLOYEE_STATUS.PENDING_APPROVAL,
      registeredAt: updatedEmployee.registeredAt,
      registeredMobile: updatedEmployee.registeredMobile,
      registeredEmail: updatedEmployee.registeredEmail,
    }).catch(() => {});

    setData((prev) => ({
      ...prev,
      employees: prev.employees.map((e) => ((e.id || '').toUpperCase() === (employee.id || '').toUpperCase() ? updatedEmployee : e)),
    }));

    addAuditLog(`Registration Submitted (${employee.id})`, 'Employee Verification', `${employee.name} submitted registration for role ${employee.role}. Awaiting Admin verification.`);
    addNotification({
      title: 'New Registration Submitted',
      desc: `${employee.name} (${employee.id}) registered for ${employee.role}. Pending Admin approval.`,
      type: 'warning',
      category: 'registration',
    });

    return {
      success: true,
      employee: updatedEmployee,
      assignedRole: employee.role,
      message: 'Registration successful. Your account is waiting for Admin verification.',
    };
  };

  const approveEmployeeRegistration = (employeeId) => {
    const cleanId = (employeeId || '').toUpperCase();
    const emp = data.employees.find((e) => (e.id || '').toUpperCase() === cleanId);
    if (!emp) throw new Error(`Employee ${employeeId} not found.`);

    const updatedEmp = {
      ...emp,
      status: EMPLOYEE_STATUS.ACTIVE,
      approvedAt: new Date().toISOString(),
      approvedBy: user?.name || 'System Administrator',
    };

    updateDocument(COLLECTIONS.EMPLOYEES, emp.id, {
      status: EMPLOYEE_STATUS.ACTIVE,
      approvedAt: updatedEmp.approvedAt,
      approvedBy: updatedEmp.approvedBy,
    }).catch(() => {});

    setData((prev) => ({
      ...prev,
      employees: prev.employees.map((e) => ((e.id || '').toUpperCase() === cleanId ? updatedEmp : e)),
    }));

    // Sync to users database so employee can log in immediately (without plaintext password)
    try {
      const storedUsersRaw = localStorage.getItem('rmc_users_db_v2');
      const currentUsers = storedUsersRaw ? JSON.parse(storedUsersRaw) : [];
      const userIndex = currentUsers.findIndex((u) => (u.employeeId || '').toUpperCase() === cleanId || u.id === `USR-${cleanId}`);
      
      const userRecord = {
        id: `USR-${cleanId}`,
        name: emp.name,
        email: emp.email || emp.registeredEmail,
        employeeId: emp.id,
        phone: emp.mobile || emp.registeredMobile,
        role: emp.role, // TRUSTED role from Admin record
        department: emp.department || 'Operations',
        plantLocation: emp.plant || 'Plant Unit #01',
        status: EMPLOYEE_STATUS.ACTIVE,
        mustChangePassword: false,
        avatar: (emp.name || 'EM').substring(0, 2).toUpperCase(),
        createdAt: emp.registeredAt || new Date().toISOString(),
        lastLoginAt: null,
      };

      if (userIndex >= 0) {
        currentUsers[userIndex] = { ...currentUsers[userIndex], ...userRecord };
      } else {
        currentUsers.unshift(userRecord);
      }
      localStorage.setItem('rmc_users_db_v2', JSON.stringify(currentUsers));
      saveDocumentWithId(COLLECTIONS.USERS, userRecord.id, userRecord).catch(() => {});
      if (emp.firebaseUid) {
        saveDocumentWithId(COLLECTIONS.USERS, emp.firebaseUid, { ...userRecord, id: emp.firebaseUid }).catch(() => {});
      }
      syncEmployeeLoginDirectory(updatedEmp, emp.authEmail || emp.email || emp.registeredEmail, emp.firebaseUid).catch(() => {});
    } catch (err) {
      console.warn('Failed to sync approved employee to users store:', err);
    }

    addAuditLog(`Approved Registration (${cleanId})`, 'Employee Verification', `Approved ${emp.name} for ${emp.role}`);
    addNotification({
      title: 'Registration Approved',
      desc: `Employee ${emp.name} (${cleanId}) has been approved and activated.`,
      type: 'success',
      category: 'registration',
    });

    return updatedEmp;
  };

  const rejectEmployeeRegistration = (employeeId, reason = 'Verification requirements not met') => {
    const cleanId = (employeeId || '').toUpperCase();
    const emp = data.employees.find((e) => (e.id || '').toUpperCase() === cleanId);
    if (!emp) throw new Error(`Employee ${employeeId} not found.`);

    const updatedEmp = {
      ...emp,
      status: EMPLOYEE_STATUS.REJECTED,
      rejectedAt: new Date().toISOString(),
      rejectedBy: user?.name || 'System Administrator',
      rejectionReason: reason,
    };

    updateDocument(COLLECTIONS.EMPLOYEES, emp.id, {
      status: EMPLOYEE_STATUS.REJECTED,
      rejectedAt: updatedEmp.rejectedAt,
      rejectedBy: updatedEmp.rejectedBy,
      rejectionReason: reason,
    }).catch(() => {});

    setData((prev) => ({
      ...prev,
      employees: prev.employees.map((e) => ((e.id || '').toUpperCase() === cleanId ? updatedEmp : e)),
    }));

    // Remove or deactivate from users database
    try {
      const storedUsersRaw = localStorage.getItem('rmc_users_db_v2');
      if (storedUsersRaw) {
        const currentUsers = JSON.parse(storedUsersRaw);
        const filteredUsers = currentUsers.filter((u) => (u.employeeId || '').toUpperCase() !== cleanId && u.id !== `USR-${cleanId}`);
        localStorage.setItem('rmc_users_db_v2', JSON.stringify(filteredUsers));
      }
      removeDocument(COLLECTIONS.USERS, `USR-${cleanId}`).catch(() => {});
    } catch {
      // ignore
    }

    addAuditLog(`Rejected Registration (${cleanId})`, 'Employee Verification', `Rejected ${emp.name}. Reason: ${reason}`);
    addNotification({
      title: 'Registration Rejected',
      desc: `Registration for ${emp.name} (${cleanId}) was rejected.`,
      type: 'warning',
      category: 'registration',
    });

    return updatedEmp;
  };

  // Driver Trips Management for Task-Level Access
  const addTrip = (tripData) => {
    const newTrip = {
      id: tripData.id || `TRIP-${Date.now().toString().slice(-4)}`,
      dispatchId: tripData.dispatchId || `DSP-${Date.now().toString().slice(-4)}`,
      driverId: (tripData.driverId || '').toUpperCase(),
      driverName: tripData.driverName || 'Driver',
      vehicleNo: tripData.vehicleNo || 'MH-04-AZ-9921',
      customer: tripData.customer || 'L&T Infrastructure',
      site: tripData.site || 'Metro Terminal #04',
      siteAddress: tripData.siteAddress || 'Sector 15, Vashi, Navi Mumbai',
      concreteGrade: tripData.concreteGrade || 'M35 Pumpable',
      quantity: tripData.quantity || '7.5 m³',
      status: tripData.status || 'Active',
      currentStep: tripData.currentStep || 1,
      expectedDeliveryTime: tripData.expectedDeliveryTime || '45 mins',
      assignedAt: new Date().toISOString(),
    };

    setData((prev) => ({
      ...prev,
      trips: [newTrip, ...(prev.trips || [])],
    }));

    addAuditLog(`Assigned Trip (${newTrip.id})`, 'Logistics & Dispatch', `Assigned to Driver ${newTrip.driverId}`);
    return newTrip;
  };

  const updateTripMilestone = (tripId, step) => {
    setData((prev) => ({
      ...prev,
      trips: (prev.trips || []).map((t) => (t.id === tripId ? { ...t, currentStep: step, status: step >= 7 ? 'Delivered' : 'Active' } : t)),
    }));
  };

  const getDriverTrips = (driverId) => {
    if (!driverId) return [];
    const cleanDriverId = driverId.toUpperCase();
    return (data.trips || []).filter(
      (t) => (t.driverId || '').toUpperCase() === cleanDriverId
    );
  };

  // Concrete Orders & Logistics Management (Plant Scheduling & Dispatch)
  const createOrder = (orderData) => {
    const orderId = orderData.orderId || orderData.id || `ORD-${Date.now().toString().slice(-6)}`;
    let nowIstDate;
    try {
      nowIstDate = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(new Date());
    } catch {
      nowIstDate = new Date().toISOString().split('T')[0];
    }

    const clientName = orderData.client || orderData.customer || 'Standard Client';
    const projectName = orderData.project || orderData.projectName || 'Site Project';
    const grade = orderData.grade || orderData.mixGrade || orderData.concreteGrade || 'M25';
    const rawVolume = parseFloat(orderData.volume || orderData.qty) || 6.0;
    const qtyStr = orderData.qty
      ? (String(orderData.qty).includes('m³') ? String(orderData.qty) : `${orderData.qty} m³`)
      : `${rawVolume} m³`;

    const newOrder = {
      id: orderId,
      orderId: orderId,
      plant: orderData.plant || 'Main Plant Unit #01',
      plantId: orderData.plantId || 'PLANT-001',
      client: clientName,
      customer: clientName,
      project: projectName,
      projectName: projectName,
      grade: grade,
      mixGrade: grade,
      concreteGrade: grade,
      qty: qtyStr,
      volume: rawVolume,
      site: orderData.site || orderData.pourLocation || orderData.siteAddress || 'Main Pour Location',
      pourLocation: orderData.pourLocation || orderData.site || 'Main Pour Location',
      timeSlot: orderData.timeSlot || orderData.timeWindow || '09:00 AM - 11:00 AM',
      timeWindow: orderData.timeWindow || orderData.timeSlot || '09:00 AM - 11:00 AM',
      priority: orderData.priority || 'Normal',
      status: orderData.status || 'Scheduled',
      scheduledDate: orderData.scheduledDate || nowIstDate,
      createdAt: orderData.createdAt || new Date().toISOString(),
      createdBy: user?.name || 'Authorized User',
      vehicle: orderData.vehicle || '',
      driver: orderData.driver || '',
      notes: orderData.notes || '',
    };

    saveDocumentWithId(COLLECTIONS.ORDERS, newOrder.id, newOrder).catch((err) => {
      console.warn('Failed to sync new order to Cloud Firestore:', err.message);
    });

    setData((prev) => {
      const existing = prev.orders || [];
      const filtered = existing.filter((o) => o.id !== newOrder.id && o.orderId !== newOrder.id);
      return {
        ...prev,
        orders: [newOrder, ...filtered],
      };
    });

    addAuditLog(`Created Concrete Order (${newOrder.id})`, 'Orders & Scheduling', `${newOrder.client} - ${newOrder.grade} (${newOrder.qty})`);
    addNotification({
      title: 'Order Scheduled',
      desc: `Order ${newOrder.id} for ${newOrder.client} (${newOrder.grade}) scheduled.`,
      type: 'info',
      category: 'order',
    });

    return newOrder;
  };

  const updateOrder = (orderId, fields) => {
    updateDocument(COLLECTIONS.ORDERS, orderId, fields).catch((err) => {
      console.warn('Failed to update order in Cloud Firestore:', err.message);
    });

    setData((prev) => ({
      ...prev,
      orders: (prev.orders || []).map((o) => (o.id === orderId || o.orderId === orderId ? { ...o, ...fields } : o)),
    }));

    addAuditLog(`Updated Concrete Order (${orderId})`, 'Orders & Scheduling', `Updated: ${Object.keys(fields).join(', ')}`);
  };

  const cancelOrder = (orderId, reason = 'Cancelled by operations') => {
    const cancellationFields = {
      status: 'Cancelled',
      cancelReason: reason,
      cancelledAt: new Date().toISOString(),
      cancelledBy: user?.name || 'Plant Manager',
    };

    updateDocument(COLLECTIONS.ORDERS, orderId, cancellationFields).catch((err) => {
      console.warn('Failed to cancel order in Cloud Firestore:', err.message);
    });

    setData((prev) => ({
      ...prev,
      orders: (prev.orders || []).map((o) => (o.id === orderId || o.orderId === orderId ? { ...o, ...cancellationFields } : o)),
    }));

    addAuditLog(`Cancelled Concrete Order (${orderId})`, 'Orders & Scheduling', `Reason: ${reason}`);
    addNotification({
      title: 'Order Cancelled',
      desc: `Order ${orderId} was cancelled. Reason: ${reason}`,
      type: 'warning',
      category: 'order',
    });
  };

  const updateEmployee = async (id, fields) => {
    const cleanId = (id || '').toUpperCase();
    const existingEmp = data.employees.find((e) => (e.id || '').toUpperCase() === cleanId);
    const cleanFields = { ...fields };
    if (cleanFields.username) {
      cleanFields.username = cleanFields.username.toLowerCase().replace(/^@+/, '').trim();
      const duplicateUser = data.employees.find(
        (e) => (e.username || '').toLowerCase().replace(/^@+/, '') === cleanFields.username && (e.id || '').toUpperCase() !== cleanId
      );
      if (duplicateUser) {
        throw new Error(`Username "${cleanFields.username}" is already assigned to ${duplicateUser.name}. Please select a different username.`);
      }
    }
    if (cleanFields.email) {
      cleanFields.email = normalizeText(cleanFields.email);
    }

    const requestedPassword = typeof cleanFields.password === 'string' ? cleanFields.password.trim() : '';
    delete cleanFields.password;

    if (requestedPassword && requestedPassword.length < 6) {
      throw new Error('New password must be at least 6 characters long.');
    }

    const mergedEmp = {
      ...(existingEmp || {}),
      id: existingEmp?.id || id,
      companyId: existingEmp?.companyId || activeCompanyId,
      ...cleanFields,
    };

    const loginEmail = normalizeText(
      mergedEmp.email || mergedEmp.registeredEmail || `${(mergedEmp.username || cleanId).toLowerCase()}@smconcretech.com`
    );
    let nextAuthEmail = mergedEmp.authEmail || loginEmail;
    let nextFirebaseUid = mergedEmp.firebaseUid || null;

    if (requestedPassword) {
      const hasExistingAuth = Boolean(existingEmp?.firebaseUid || existingEmp?.authEmail);
      const authRes = await createEmployeeFirebaseAuth(nextAuthEmail, requestedPassword, {
        fallbackSeed: mergedEmp.username || cleanId,
        forceNewAlias: hasExistingAuth,
        allowAliasFallback: true,
      });
      if (!authRes.success) {
        throw new Error(authRes.error || 'Unable to update employee login credentials in Firebase Authentication.');
      }
      nextAuthEmail = authRes.authEmail || nextAuthEmail;
      nextFirebaseUid = authRes.uid || nextFirebaseUid;
      cleanFields.authEmail = nextAuthEmail;
      if (nextFirebaseUid) cleanFields.firebaseUid = nextFirebaseUid;
    }

    const finalUpdatedEmp = {
      ...mergedEmp,
      email: loginEmail,
      authEmail: nextAuthEmail,
      firebaseUid: nextFirebaseUid,
    };
    delete finalUpdatedEmp.password;

    // Update in Cloud Firestore (without password)
    await updateDocument(COLLECTIONS.EMPLOYEES, id, {
      ...cleanFields,
      email: loginEmail,
      authEmail: nextAuthEmail,
      ...(nextFirebaseUid ? { firebaseUid: nextFirebaseUid } : {}),
    }).catch(() => {});

    setData((prev) => ({
      ...prev,
      employees: prev.employees.map((e) => ((e.id || '').toUpperCase() === cleanId ? finalUpdatedEmp : e)),
    }));

    // Sync updated profile, role, and lookup directory to users store & Firestore
    try {
      const storedUsersRaw = localStorage.getItem('rmc_users_db_v2');
      const currentUsers = storedUsersRaw ? JSON.parse(storedUsersRaw) : [];
      const userIndex = currentUsers.findIndex(
        (u) => (u.employeeId || '').toUpperCase() === cleanId || u.id === `USR-${cleanId}`
      );
      const baseUser = userIndex >= 0 ? currentUsers[userIndex] : {};
      const cloudUserRecord = {
        ...baseUser,
        id: `USR-${cleanId}`,
        uid: nextFirebaseUid || baseUser.uid || null,
        firebaseUid: nextFirebaseUid || baseUser.firebaseUid || null,
        employeeId: finalUpdatedEmp.id,
        name: finalUpdatedEmp.name,
        username: finalUpdatedEmp.username || cleanId.toLowerCase(),
        email: loginEmail,
        authEmail: nextAuthEmail,
        phone: finalUpdatedEmp.mobile,
        role: finalUpdatedEmp.role,
        status: finalUpdatedEmp.status || EMPLOYEE_STATUS.ACTIVE,
        department: finalUpdatedEmp.department || 'Operations',
        plantLocation: finalUpdatedEmp.plant || 'Main Plant HQ',
        companyId: finalUpdatedEmp.companyId || activeCompanyId,
      };
      delete cloudUserRecord.password;

      if (userIndex >= 0) {
        currentUsers[userIndex] = cloudUserRecord;
      } else {
        currentUsers.unshift(cloudUserRecord);
      }
      localStorage.setItem('rmc_users_db_v2', JSON.stringify(currentUsers));

      await saveDocumentWithId(COLLECTIONS.USERS, `USR-${cleanId}`, cloudUserRecord).catch(() => {});
      if (nextFirebaseUid) {
        await saveDocumentWithId(COLLECTIONS.USERS, nextFirebaseUid, { ...cloudUserRecord, id: nextFirebaseUid }).catch(() => {});
      }
      if (existingEmp) {
        await removeEmployeeLoginDirectory(existingEmp).catch(() => {});
      }
      await syncEmployeeLoginDirectory(finalUpdatedEmp, nextAuthEmail, nextFirebaseUid);
    } catch (err) {
      console.warn('Failed to sync updated employee to users store:', err);
    }

    addAuditLog(`Updated Employee (${id})`, 'Employee Management', `Fields modified: ${Object.keys(cleanFields).join(', ')}`);
    return finalUpdatedEmp;
  };

  const setEmployeeStatus = (id, status) => {
    const cleanId = (id || '').toUpperCase();
    const emp = data.employees.find((e) => (e.id || '').toUpperCase() === cleanId);

    // Update status in Cloud Firestore
    updateDocument(COLLECTIONS.EMPLOYEES, id, { status }).catch(() => {});

    setData((prev) => ({
      ...prev,
      employees: prev.employees.map((e) => (e.id === id ? { ...e, status } : e)),
    }));

    try {
      const storedUsersRaw = localStorage.getItem('rmc_users_db_v2');
      if (storedUsersRaw) {
        const currentUsers = JSON.parse(storedUsersRaw);
        const userIndex = currentUsers.findIndex(
          (u) => (u.employeeId || '').toUpperCase() === cleanId || u.id === `USR-${cleanId}`
        );
        if (userIndex >= 0) {
          currentUsers[userIndex].status = status;
          localStorage.setItem('rmc_users_db_v2', JSON.stringify(currentUsers));
        }
      }
      updateDocument(COLLECTIONS.USERS, `USR-${cleanId}`, { status }).catch(() => {});
      if (emp?.firebaseUid) {
        updateDocument(COLLECTIONS.USERS, emp.firebaseUid, { status }).catch(() => {});
      }
      if (emp) {
        syncEmployeeLoginDirectory({ ...emp, status }, emp.authEmail || emp.email, emp.firebaseUid).catch(() => {});
      }
    } catch {
      // ignore
    }

    addAuditLog(`Changed Employee Status (${id})`, 'Employee Management', `Status set to: ${status}`);
    addNotification({
      title: 'Employee Status Changed',
      desc: `Employee ${id} status updated to ${status}.`,
      type: 'info',
      category: 'employee',
    });
  };

  const deleteEmployee = async (id) => {
    const empToDelete = data.employees.find((e) => e.id === id);
    const empName = empToDelete?.name || id;
    const cleanId = (id || '').toUpperCase();

    deletedEmployeeIdsRef.current.add(cleanId);
    pendingEmployeesRef.current.delete(cleanId);

    // 1. Remove employee from Cloud Firestore (scoped AND legacy collections)
    await removeDocument(COLLECTIONS.EMPLOYEES, id);

    // 2. Cascade delete all related attendance records from Firestore
    const relatedAtt = (data.attendance || []).filter((a) => (a.employeeId || '').toUpperCase() === cleanId);
    for (const att of relatedAtt) {
      await removeDocument(COLLECTIONS.ATTENDANCE, att.id).catch(() => {});
    }

    // 3. Cascade delete related leaves, advances, loans, dailyWork from Firestore
    const relatedLeaves = (data.leaves || []).filter((l) => (l.employeeId || '').toUpperCase() === cleanId);
    for (const lev of relatedLeaves) {
      await removeDocument(COLLECTIONS.LEAVES, lev.id).catch(() => {});
    }
    const relatedAdvances = (data.advances || []).filter((a) => (a.employeeId || '').toUpperCase() === cleanId);
    for (const adv of relatedAdvances) {
      await removeDocument(COLLECTIONS.ADVANCES, adv.id).catch(() => {});
    }
    const relatedLoans = (data.loans || []).filter((l) => (l.employeeId || '').toUpperCase() === cleanId);
    for (const lon of relatedLoans) {
      await removeDocument(COLLECTIONS.LOANS, lon.id).catch(() => {});
    }
    const relatedWork = (data.dailyWork || []).filter((w) => (w.employeeId || '').toUpperCase() === cleanId);
    for (const wrk of relatedWork) {
      await removeDocument(COLLECTIONS.DAILY_WORK, wrk.id).catch(() => {});
    }

    // 4. Remove associated user credentials from users collection & localStorage
    try {
      const storedUsersRaw = localStorage.getItem('rmc_users_db_v2');
      if (storedUsersRaw) {
        const currentUsers = JSON.parse(storedUsersRaw);
        const filtered = currentUsers.filter(
          (u) => (u.employeeId || '').toUpperCase() !== cleanId && u.id !== `USR-${cleanId}`
        );
        localStorage.setItem('rmc_users_db_v2', JSON.stringify(filtered));
      }
      await removeDocument(COLLECTIONS.USERS, `USR-${cleanId}`).catch(() => {});
      await removeDocument(COLLECTIONS.USERS, cleanId).catch(() => {});
      if (empToDelete?.firebaseUid) {
        await removeDocument(COLLECTIONS.USERS, empToDelete.firebaseUid).catch(() => {});
      }
      if (empToDelete) {
        await removeEmployeeLoginDirectory(empToDelete).catch(() => {});
      }
    } catch {
      // ignore
    }

    // 5. Update state and localStorage immediately
    const nextState = {
      ...data,
      employees: data.employees.filter((e) => (e.id || '').toUpperCase() !== cleanId),
      attendance: data.attendance.filter((a) => (a.employeeId || '').toUpperCase() !== cleanId),
      leaves: data.leaves.filter((l) => (l.employeeId || '').toUpperCase() !== cleanId),
      advances: data.advances.filter((a) => (a.employeeId || '').toUpperCase() !== cleanId),
      loans: data.loans.filter((l) => (l.employeeId || '').toUpperCase() !== cleanId),
      dailyWork: data.dailyWork.filter((w) => (w.employeeId || '').toUpperCase() !== cleanId),
      documents: data.documents.filter((d) => (d.employeeId || '').toUpperCase() !== cleanId),
    };
    setData(nextState);

    try {
      localStorage.setItem(`${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`, JSON.stringify(nextState));
    } catch (err) {
      console.warn('Failed to save to localStorage:', err);
    }

    addAuditLog(`Deleted Employee (${id})`, 'Employee Management', `Permanently removed ${empName} from workforce records`);
    addNotification({
      title: 'Employee Removed',
      desc: `Employee ${empName} (${id}) has been removed from active workforce.`,
      type: 'warning',
      category: 'workforce',
    });
  };

  /* -------------------------------------------------------------
   * 2. SHIFT MANAGEMENT & PLANT INFRASTRUCTURE
   * ------------------------------------------------------------- */
  const createShift = async (shiftData) => {
    const newShift = {
      ...shiftData,
      id: shiftData.id || `SFT-${Date.now().toString().slice(-4)}`,
      status: shiftData.status || 'Active',
      gracePeriodMins: Number(shiftData.gracePeriodMins) || 15,
      otThresholdHours: Number(shiftData.otThresholdHours) || 8.5,
      otRatePerHour: Number(shiftData.otRatePerHour) || 200,
    };

    await saveDocumentWithId(COLLECTIONS.SHIFTS, newShift.id, newShift);

    const nextState = {
      ...data,
      shifts: [...data.shifts, newShift],
    };
    setData(nextState);
    try {
      localStorage.setItem(`${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`, JSON.stringify(nextState));
    } catch (err) {
      console.warn('Failed to save to localStorage:', err);
    }

    addAuditLog(`Created Shift (${newShift.name})`, 'Shift Management', `${newShift.startTime} - ${newShift.endTime}`);
    return newShift;
  };

  const updateShift = async (id, fields) => {
    await updateDocument(COLLECTIONS.SHIFTS, id, fields);

    const nextState = {
      ...data,
      shifts: data.shifts.map((s) => (s.id === id ? { ...s, ...fields } : s)),
    };
    setData(nextState);
    try {
      localStorage.setItem(`${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`, JSON.stringify(nextState));
    } catch (err) {
      console.warn('Failed to save to localStorage:', err);
    }
    addAuditLog(`Updated Shift (${id})`, 'Shift Management', `Shift parameters updated.`);
  };

  const deleteShift = async (id) => {
    const shift = data.shifts.find((s) => s.id === id);
    await removeDocument(COLLECTIONS.SHIFTS, id);

    const nextState = {
      ...data,
      shifts: data.shifts.filter((s) => s.id !== id),
      employees: data.employees.map((e) => (e.shiftId === id ? { ...e, shiftId: null } : e)),
    };
    setData(nextState);

    try {
      localStorage.setItem(`${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`, JSON.stringify(nextState));
    } catch (err) {
      console.warn('Failed to save to localStorage:', err);
    }
    addAuditLog(`Deleted Shift (${shift?.name || id})`, 'Shift Management', `Shift removed from rosters.`);
  };

  const assignShift = async (employeeId, shiftId) => {
    await updateDocument(COLLECTIONS.EMPLOYEES, employeeId, { shiftId });

    const nextState = {
      ...data,
      employees: data.employees.map((e) => (e.id === employeeId ? { ...e, shiftId } : e)),
    };
    setData(nextState);
    try {
      localStorage.setItem(`${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`, JSON.stringify(nextState));
    } catch (err) {
      console.warn('Failed to save to localStorage:', err);
    }
    const shift = data.shifts.find((s) => s.id === shiftId);
    addAuditLog(`Assigned Shift to ${employeeId}`, 'Shift Management', `Assigned to ${shift?.name || shiftId}`);
  };

  // Plant Node Management
  const addPlant = async (plantData) => {
    const newPlant = {
      ...plantData,
      id: plantData.id || `PLT-${Date.now().toString().slice(-4)}`,
      status: plantData.status || 'Online',
    };

    await saveDocumentWithId(COLLECTIONS.PLANTS, newPlant.id, newPlant);

    const nextState = {
      ...data,
      plants: [...(data.plants || []), newPlant],
    };
    setData(nextState);
    try {
      localStorage.setItem(`${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`, JSON.stringify(nextState));
    } catch (err) {
      console.warn('Failed to save to localStorage:', err);
    }
    addAuditLog(`Registered Concrete Plant (${newPlant.name})`, 'Plant Infrastructure', `Capacity: ${newPlant.capacity}`);
    return newPlant;
  };

  const updatePlant = async (id, fields) => {
    await updateDocument(COLLECTIONS.PLANTS, id, fields);

    const nextState = {
      ...data,
      plants: (data.plants || []).map((p) => (p.id === id ? { ...p, ...fields } : p)),
    };
    setData(nextState);
    try {
      localStorage.setItem(`${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`, JSON.stringify(nextState));
    } catch (err) {
      console.warn('Failed to save to localStorage:', err);
    }
    addAuditLog(`Updated Plant Node (${id})`, 'Plant Infrastructure', `Parameters adjusted.`);
  };

  const deletePlant = async (id) => {
    await removeDocument(COLLECTIONS.PLANTS, id);

    const nextState = {
      ...data,
      plants: (data.plants || []).filter((p) => p.id !== id),
    };
    setData(nextState);
    try {
      localStorage.setItem(`${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`, JSON.stringify(nextState));
    } catch (err) {
      console.warn('Failed to save to localStorage:', err);
    }
    addAuditLog(`De-registered Plant Node (${id})`, 'Plant Infrastructure', `Node removed from plant grid.`);
  };


  /* -------------------------------------------------------------
   * 3. ATTENDANCE MANAGEMENT
   * ------------------------------------------------------------- */
  const checkIn = async (employeeId, options = {}) => {
    const today = getLocalIstDateStr();
    const nowTime = options.time ? formatToIndian12Hr(options.time) : getNowIndian12Hr(false);
    const targetId = employeeId || user?.employeeId || user?.id || (
      user?.role === 'Site Supervisor' ? 'SS-001' :
      user?.role === 'Plant Manager' ? 'PM-001' :
      user?.role === 'Driver' ? 'DRV-001' :
      user?.role === 'Dispatcher' ? 'DIS-001' :
      user?.role === 'QC Engineer' ? 'QC-001' :
      user?.role === 'Accountant' ? 'ACC-001' : null
    );

    if (!targetId) {
      throw new Error('Authentication required: Employee ID could not be identified for attendance punch.');
    }
    
    // 1. Search in data.employees
    let emp = data.employees.find(
      (e) => e.id === targetId || 
             e.employeeId === targetId || 
             e.id?.toLowerCase() === targetId?.toLowerCase() ||
             e.employeeId?.toLowerCase() === targetId?.toLowerCase()
    );

    // 2. Search in OFFICIAL_ROLE_ACCOUNTS
    if (!emp) {
      const roleAcc = OFFICIAL_ROLE_ACCOUNTS.find(
        (r) => r.employeeId === targetId || 
               r.id === targetId || 
               r.employeeId?.toLowerCase() === targetId?.toLowerCase() ||
               r.email?.toLowerCase() === targetId?.toLowerCase()
      );
      if (roleAcc) {
        emp = {
          id: roleAcc.employeeId || roleAcc.id,
          employeeId: roleAcc.employeeId || roleAcc.id,
          name: roleAcc.name,
          role: roleAcc.role,
          department: roleAcc.department || 'Operations',
          plant: roleAcc.plantLocation || (data.plants && data.plants[0]?.name) || 'Main Plant HQ',
          status: 'Active',
          salary: 50000,
          mobile: roleAcc.phone || '+91 98200 00000',
          email: roleAcc.email,
          joiningDate: today,
          shiftId: data.shifts[0]?.id || 'SFT-01',
        };
        setData((prev) => ({
          ...prev,
          employees: [emp, ...prev.employees],
        }));
        saveDocumentWithId(COLLECTIONS.EMPLOYEES, emp.id, emp).catch(() => {});
      }
    }

    // 3. Fallback: check currently authenticated user
    if (!emp && user && (user.employeeId === targetId || user.id === targetId || user.email === targetId || !employeeId)) {
      emp = {
        id: user.employeeId || user.id || targetId,
        employeeId: user.employeeId || user.id || targetId,
        name: user.name || 'Staff User',
        role: user.role || 'Staff',
        department: user.department || 'Operations',
        plant: user.plantLocation || (data.plants && data.plants[0]?.name) || 'Main Plant Unit #01',
        status: 'Active',
        salary: 40000,
        mobile: user.phone || '+91 98200 44004',
        email: user.email || 'user@smconcretech.com',
        joiningDate: today,
        shiftId: data.shifts[0]?.id || 'SFT-01',
      };
      setData((prev) => ({
        ...prev,
        employees: [emp, ...prev.employees],
      }));
      saveDocumentWithId(COLLECTIONS.EMPLOYEES, emp.id, emp).catch(() => {});
    }

    // 4. Safe fallback for any legitimate portal staff member
    if (!emp) {
      emp = {
        id: targetId,
        employeeId: targetId,
        name: user?.name || options.employeeName || (user?.role ? `${user.role} User` : 'Staff Member'),
        role: user?.role || options.role || 'Staff',
        department: user?.department || 'Operations',
        plant: user?.plantLocation || (data.plants && data.plants[0]?.name) || 'Main Plant HQ',
        status: 'Active',
        salary: 40000,
        mobile: user?.phone || '+91 98200 00000',
        email: user?.email || `${targetId.toLowerCase()}@smconcretech.com`,
        joiningDate: today,
        shiftId: data.shifts[0]?.id || 'SFT-01',
      };
      setData((prev) => ({
        ...prev,
        employees: [emp, ...prev.employees],
      }));
      saveDocumentWithId(COLLECTIONS.EMPLOYEES, emp.id, emp).catch(() => {});
    }

    const shift = data.shifts.find((s) => s.id === emp.shiftId) || data.shifts[0];

    // Determine late status
    let lateStatus = false;
    let lateMinutes = 0;
    if (shift && shift.startTime) {
      const shiftMins = parseTimeToMinutes(shift.startTime);
      const nowTotalMins = parseTimeToMinutes(nowTime);
      const shiftAllowedMins = shiftMins + (shift.gracePeriodMins || 15);
      if (nowTotalMins > shiftAllowedMins) {
        lateStatus = true;
        lateMinutes = nowTotalMins - shiftMins;
      }
    }

    const canonicalEmpId = resolveCanonicalEmployeeId(emp.employeeId || emp.id || targetId);
    const docId = "ATT-" + today.replace(/-/g, '') + "-" + canonicalEmpId.replace(/[^A-Z0-9_-]/g, '');

    const existingIndex = data.attendance.findIndex((a) => {
      const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
      return (a.id === docId) || (aDate === today && attendanceMatchesEmployee(a, canonicalEmpId));
    });

    // Prevent duplicate punch-ins unless explicitly overridden (e.g. by Admin reset)
    if (existingIndex >= 0 && data.attendance[existingIndex]?.punchIn && !options.allowOverride) {
      throw new Error("Employee " + emp.name + " has already punched in today at " + formatToIndian12Hr(data.attendance[existingIndex].punchIn) + ".");
    }

    const actualPunchIn = options.time ? formatToIndian12Hr(options.time) : nowTime;
    const authUid = auth.currentUser?.uid || userRef.current?.uid || user?.uid || user?.firebaseUid || emp?.firebaseUid || null;

    let effectiveGps = options.gpsLocation || (existingIndex >= 0 ? data.attendance[existingIndex].gpsLocation : null);
    let effectiveGeofence = options.geofenceStatus || options.gpsLocation?.landmarkName || options.gpsLocation?.address || (options.gpsLocation ? 'Live GPS Verified' : 'Location Not Available');
    // Starting fresh shift punch-in: purge any stale route histories from prior days/locations
    deleteEmployeeRouteHistory(canonicalEmpId);
    let effectiveRouteTrail = [];

    // Ensure the verified punch-in location is always recorded as Waypoint #1 of the shift route
    if (effectiveGps && effectiveGps.lat && effectiveGps.lng && effectiveRouteTrail.length === 0) {
      const punchTs = Date.now();
      effectiveRouteTrail = [{
        stopNo: 1,
        title: `Punch-In: ${effectiveGeofence || 'Punch-In Station'}`,
        category: 'Punch-In Location',
        address: effectiveGps.address || `${Number(effectiveGps.lat).toFixed(5)}°N, ${Number(effectiveGps.lng).toFixed(5)}°E`,
        time: actualPunchIn,
        ts: punchTs,
        timestamp: effectiveGps.timestamp || new Date(punchTs).toISOString(),
        lat: Number(effectiveGps.lat),
        lng: Number(effectiveGps.lng),
        status: 'Punch-In Station',
        distanceKm: 0.0,
        notes: 'Verified punch-in location',
      }];
    }

    const punchInTs = options.punchInTs || Date.now();
    const newRecord = {
      ...(existingIndex >= 0 ? data.attendance[existingIndex] : {}),
      id: existingIndex >= 0 ? (data.attendance[existingIndex].id || docId) : docId,
      date: today,
      employeeId: canonicalEmpId,
      userId: authUid,
      companyId: activeCompanyId,
      employeeName: emp.name,
      role: emp.role,
      plant: emp.plant || (data.plants && data.plants[0]?.name) || 'Central Plant',
      punchIn: actualPunchIn, // Always record the actual real punch in time
      punchInTs,
      punchOut: null, // Fresh shift - punch out is null until clocked out
      workingHours: null,
      grossHours: null,
      eligibleHours: null,
      totalDistanceKm: 0.0,
      status: 'Present',
      completionStatus: 'In Progress',
      isHalfDay: false,
      lateStatus,
      lateMinutes,
      overtimeHours: 0,
      breaks: [],
      isOnBreak: false,
      breakStartTime: null,
      breakStartTs: null,
      totalBreakMinutes: 0,
      totalBreakSeconds: 0,
      dutyReport: null,
      dutyReportSubmittedAt: null,
      isIncomplete: false,
      incompleteFlag: false,
      needsAdminVerification: false,
      missedPunchOutAt: null,
      reminderTriggeredAt: null,
      verifiedByAdmin: false,
      verifiedAt: null,
      manualPunchOutBy: null,
      adminVerificationNotes: null,
      remarks: options.remarks || 'Clocked in via RMC Mobile/Web Console',
      selfieUrl: options.selfieUrl || (existingIndex >= 0 ? data.attendance[existingIndex].selfieUrl : null),
      gpsLocation: effectiveGps,
      lastKnownLocation: effectiveGps,
      routeTrail: effectiveRouteTrail,
      geofenceStatus: effectiveGeofence,
      createdAt: existingIndex >= 0 ? (data.attendance[existingIndex].createdAt || new Date().toISOString()) : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // Instant Broadcast to Admin Dashboard via real-time telemetry (<50ms)
    realtimeSync.publishAttendance(newRecord);

    // Keep attendanceRef & UI state immediately up-to-date (Local-First: never hangs on Firestore quota 429 or offline)
    const seedPrevList = attendanceRef.current || [];
    const seedIdx = seedPrevList.findIndex((a) => {
      const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
      return (a.id === newRecord.id) || (aDate === today && attendanceMatchesEmployee(a, canonicalEmpId));
    });
    if (seedIdx >= 0) {
      const seedCopy = [...seedPrevList];
      seedCopy[seedIdx] = { ...seedPrevList[seedIdx], ...newRecord };
      attendanceRef.current = sanitizeAttendance(seedCopy);
    } else {
      attendanceRef.current = sanitizeAttendance([newRecord, ...seedPrevList]);
    }

    setData((prev) => {
      const prevList = prev.attendance || [];
      const pIdx = prevList.findIndex((a) => {
        const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
        return (a.id === newRecord.id) || (aDate === today && attendanceMatchesEmployee(a, canonicalEmpId));
      });
      let updatedAttendance;
      if (pIdx >= 0) {
        updatedAttendance = [...prevList];
        updatedAttendance[pIdx] = { ...prevList[pIdx], ...newRecord };
      } else {
        updatedAttendance = [newRecord, ...prevList];
      }
      return { ...prev, attendance: sanitizeAttendance(updatedAttendance) };
    });

    // Authoritative Cloud Firestore persistence (bounded non-blocking race so quota-exceeded/offline never freezes Punch-In)
    const cleanRecord = sanitizeForFirestore(newRecord);
    const attWritePromise = saveDocumentWithId(COLLECTIONS.ATTENDANCE, newRecord.id, cleanRecord)
      .then(() => {
        console.log(`[ATTENDANCE_PUNCH_IN] Successfully confirmed document ${newRecord.id} in Firebase`);
      })
      .catch((fsErr) => {
        console.warn(`[ATTENDANCE_PUNCH_IN_NOTICE] Firestore sync deferred for ${newRecord.id} (saved locally & via MQTT):`, fsErr?.message || fsErr);
      });
    await Promise.race([
      attWritePromise,
      new Promise((res) => setTimeout(res, 1200))
    ]);

    // Seed lightweight live tracking doc cleanly (liveLocations_<companyId>/<canonicalEmpId>)
    if (effectiveGps && effectiveGps.lat !== undefined && effectiveGps.lng !== undefined) {
      const liveSeed = sanitizeForFirestore({
        id: canonicalEmpId,
        employeeId: canonicalEmpId,
        userId: auth.currentUser?.uid || userRef.current?.uid || null,
        employeeName: emp.name || canonicalEmpId,
        role: emp.role || 'Staff',
        companyId: activeCompanyId,
        date: today,
        attendanceId: newRecord.id,
        isOnDuty: true,
        lat: Number(effectiveGps.lat),
        lng: Number(effectiveGps.lng),
        accuracy: Number(effectiveGps.accuracy || 20),
        address: effectiveGps.address || effectiveGeofence || 'Punch-In Station',
        landmarkName: effectiveGps.landmarkName || effectiveGeofence || 'Punch-In',
        timestamp: effectiveGps.timestamp || new Date().toISOString(),
        updatedAt: newRecord.updatedAt,
      });
      saveDocumentWithId(COLLECTIONS.LIVE_LOCATIONS, canonicalEmpId, liveSeed).catch(() => {});
    }

    addAuditLog("Punch In (" + emp.name + ")", 'Attendance', "In: " + actualPunchIn + " (" + newRecord.geofenceStatus + ")");
    addNotification({
      title: 'Employee Punched In',
      desc: emp.name + " (" + canonicalEmpId + ") clocked in at " + actualPunchIn + " (" + (lateStatus ? "Late by " + lateMinutes + "m" : 'On Time') + ").",
      type: lateStatus ? 'warning' : 'success',
      category: 'attendance',
    });

    return newRecord;
  };

  const resolveEmployeeProfile = (targetId) => {
    let emp = data.employees.find(
      (e) => e.id === targetId ||
             e.employeeId === targetId ||
             e.id?.toLowerCase() === targetId?.toLowerCase() ||
             e.employeeId?.toLowerCase() === targetId?.toLowerCase()
    );
    if (!emp) {
      const roleAcc = OFFICIAL_ROLE_ACCOUNTS.find(
        (r) => r.employeeId === targetId ||
               r.id === targetId ||
               r.employeeId?.toLowerCase() === targetId?.toLowerCase() ||
               r.email?.toLowerCase() === targetId?.toLowerCase()
      );
      if (roleAcc) {
        emp = { id: roleAcc.employeeId || roleAcc.id, employeeId: roleAcc.employeeId || roleAcc.id, name: roleAcc.name, role: roleAcc.role, plant: roleAcc.plantLocation };
      }
    }
    if (!emp && user && (user.employeeId === targetId || user.id === targetId)) {
      emp = { id: user.employeeId || user.id, employeeId: user.employeeId || user.id, name: user.name, role: user.role, plant: user.plantLocation };
    }
    return emp || { id: targetId, employeeId: targetId, name: targetId, role: 'Staff' };
  };

  const syncAttendanceRecordState = async (updatedRecord, { persistCloud = true } = {}) => {
    const cleanRec = sanitizeForFirestore(updatedRecord);
    const seedPrevList = attendanceRef.current || [];
    const sIdx = seedPrevList.findIndex(
      (a) => a.id === updatedRecord.id || (a.date === updatedRecord.date && attendanceMatchesEmployee(a, updatedRecord.employeeId))
    );
    let nextRefList;
    if (sIdx >= 0) {
      nextRefList = [...seedPrevList];
      nextRefList[sIdx] = updatedRecord;
    } else {
      nextRefList = [updatedRecord, ...seedPrevList];
    }
    attendanceRef.current = sanitizeAttendance(nextRefList);

    realtimeSync.publishAttendance(updatedRecord);

    setData((prev) => {
      const prevList = prev.attendance || [];
      const pIdx = prevList.findIndex(
        (a) => a.id === updatedRecord.id || (a.date === updatedRecord.date && attendanceMatchesEmployee(a, updatedRecord.employeeId))
      );
      let copy;
      if (pIdx >= 0) {
        copy = [...prevList];
        copy[pIdx] = updatedRecord;
      } else {
        copy = [updatedRecord, ...prevList];
      }
      return { ...prev, attendance: sanitizeAttendance(copy) };
    });

    if (persistCloud) {
      await Promise.race([
        saveDocumentWithId(COLLECTIONS.ATTENDANCE, updatedRecord.id, cleanRec).catch((fsErr) => {
          console.warn(`Firestore attendance sync notice for ${updatedRecord.id}:`, fsErr?.message || fsErr);
        }),
        new Promise((res) => setTimeout(res, 1200))
      ]);
    }
  };

  const resetTodayAttendance = async (employeeId) => {
    const today = getLocalIstDateStr();
    const targetId = employeeId || user?.employeeId || user?.id || (
      user?.role === 'Site Supervisor' ? 'SS-001' :
      user?.role === 'Plant Manager' ? 'PM-001' :
      user?.role === 'Driver' ? 'DRV-001' :
      user?.role === 'Dispatcher' ? 'DIS-001' :
      user?.role === 'QC Engineer' ? 'QC-001' :
      user?.role === 'Accountant' ? 'ACC-001' : null
    );
    if (!targetId) return;
    const cleanTargetId = resolveCanonicalEmployeeId(targetId);

    const currentList = attendanceRef.current || data.attendance || [];
    const matchingRecords = currentList.filter((a) => {
      const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
      return aDate === today && attendanceMatchesEmployee(a, cleanTargetId);
    });

    if (matchingRecords.length > 0) {
      for (const rec of matchingRecords) {
        if (rec.id) {
          try {
            await removeDocument(COLLECTIONS.ATTENDANCE, rec.id);
          } catch (err) {
            console.error(`Error deleting attendance record ${rec.id}:`, err);
          }
        }
      }
      await removeDocument(COLLECTIONS.LIVE_LOCATIONS, cleanTargetId).catch(() => {});
      deleteEmployeeRouteHistory(cleanTargetId);
      try { nativeTracking.clearLocalTrail(cleanTargetId); } catch {}

      const nextRef = (attendanceRef.current || []).filter((a) => {
        const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
        return !(aDate === today && attendanceMatchesEmployee(a, cleanTargetId));
      });
      attendanceRef.current = sanitizeAttendance(nextRef);

      setData((prev) => {
        const nextAttendance = (prev.attendance || []).filter((a) => {
          const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
          return !(aDate === today && attendanceMatchesEmployee(a, cleanTargetId));
        });
        try {
          const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
          const stored = JSON.parse(localStorage.getItem(key) || '{}');
          stored.attendance = nextAttendance;
          localStorage.setItem(key, JSON.stringify(stored));
        } catch (err) {
          console.error('Failed to update local storage on attendance reset:', err);
        }
        return {
          ...prev,
          attendance: sanitizeAttendance(nextAttendance),
        };
      });
      addAuditLog(`Reset Attendance (${targetId})`, 'Attendance', `Cleared today's attendance record for fresh live clock-in`);
      return true;
    }
    return false;
  };

  const findOpenShiftRecord = (cleanTargetId, options = {}) => {
    const list = attendanceRef.current || data.attendance || [];
    const today = getLocalIstDateStr();
    const yesterday = getLocalIstDateStr(Date.now() - 86400000);

    if (options.attendanceId) {
      const byIdIdx = list.findIndex((a) => a.id === options.attendanceId);
      if (byIdIdx >= 0) return list[byIdIdx];
    }
    if (options.date) {
      const byDate = list.find((a) => {
        const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
        return aDate === options.date && attendanceMatchesEmployee(a, cleanTargetId);
      });
      if (byDate) return byDate;
    }
    const todayRec = list.find((a) => {
      const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
      return aDate === today && attendanceMatchesEmployee(a, cleanTargetId);
    });
    if (todayRec) return todayRec;

    return list.find((a) => {
      const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
      return aDate === yesterday && attendanceMatchesEmployee(a, cleanTargetId) && Boolean(a.punchIn) && !a.punchOut;
    }) || null;
  };

  const startBreak = async (employeeId, reason = 'Lunch / Break') => {
    const targetId = employeeId || user?.employeeId || user?.id;
    if (!targetId) throw new Error('Employee ID is required to start a break.');
    const emp = resolveEmployeeProfile(targetId);
    const cleanTargetId = resolveCanonicalEmployeeId(emp.employeeId || emp.id || targetId);
    const currentRecord = findOpenShiftRecord(cleanTargetId);

    if (!currentRecord || !currentRecord.punchIn) {
      throw new Error('Cannot start break before punching in.');
    }
    if (currentRecord.punchOut) {
      throw new Error('Shift has already ended.');
    }
    if (currentRecord.isOnBreak) {
      return currentRecord;
    }

    const nowTs = Date.now();
    const nowIso = new Date(nowTs).toISOString();
    const nowTime = getNowIndian12Hr(false);
    const existingBreaks = Array.isArray(currentRecord.breaks) ? [...currentRecord.breaks] : [];
    const newBreak = {
      id: `BRK-${nowTs}`,
      reason: reason || 'Lunch / Break',
      startTime: nowTime,
      startTs: nowTs,
      startIso: nowIso,
      endTime: null,
      endTs: null,
      durationMinutes: 0,
      durationSeconds: 0,
    };

    const updatedRecord = {
      ...currentRecord,
      breaks: [...existingBreaks, newBreak],
      isOnBreak: true,
      breakStartTime: nowTime,
      breakStartTs: nowTs,
      updatedAt: nowIso,
    };

    await syncAttendanceRecordState(updatedRecord);
    addAuditLog(`Break Started (${emp.name})`, 'Attendance', `${reason} started at ${nowTime}`);
    return updatedRecord;
  };

  const resumeDuty = async (employeeId) => {
    const targetId = employeeId || user?.employeeId || user?.id;
    if (!targetId) throw new Error('Employee ID is required to resume duty.');
    const emp = resolveEmployeeProfile(targetId);
    const cleanTargetId = resolveCanonicalEmployeeId(emp.employeeId || emp.id || targetId);
    const currentRecord = findOpenShiftRecord(cleanTargetId);

    if (!currentRecord || !currentRecord.punchIn) {
      throw new Error('No active duty session found.');
    }
    if (!currentRecord.isOnBreak) {
      return currentRecord;
    }

    const endTs = Date.now();
    const endIso = new Date(endTs).toISOString();
    const endTime = getNowIndian12Hr(false);
    const existingBreaks = Array.isArray(currentRecord.breaks) ? [...currentRecord.breaks] : [];
    let closedOne = false;
    const updatedBreaks = existingBreaks.map((brk, idx) => {
      const isLastOpen = !brk.endTime && !brk.endTs && (!closedOne && idx === existingBreaks.length - 1);
      if (isLastOpen || (!brk.endTime && !brk.endTs)) {
        closedOne = true;
        const startTs = brk.startTs || currentRecord.breakStartTs || endTs;
        const durSecs = Math.max(0, Math.round((endTs - startTs) / 1000));
        const durMins = Number((durSecs / 60).toFixed(2));
        return {
          ...brk,
          endTime,
          endTs,
          endIso,
          durationMinutes: durMins,
          durationSeconds: durSecs,
        };
      }
      return brk;
    });

    const totalBreakSeconds = updatedBreaks.reduce((sum, b) => sum + (Number(b.durationSeconds) || Math.round((Number(b.durationMinutes) || 0) * 60)), 0);
    const totalBreakMinutes = Number((totalBreakSeconds / 60).toFixed(1));

    const updatedRecord = {
      ...currentRecord,
      breaks: updatedBreaks,
      isOnBreak: false,
      breakStartTime: null,
      breakStartTs: null,
      totalBreakMinutes,
      totalBreakSeconds,
      updatedAt: endIso,
    };

    await syncAttendanceRecordState(updatedRecord);
    addAuditLog(`Duty Resumed (${emp.name})`, 'Attendance', `Resumed at ${endTime} (Total break: ${totalBreakMinutes}m)`);
    return updatedRecord;
  };

  const endBreak = resumeDuty;

  const checkOut = async (employeeId, options = {}) => {
    const today = getLocalIstDateStr();
    const nowTime = options.time ? formatToIndian12Hr(options.time) : getNowIndian12Hr(false);
    const targetId = employeeId || user?.employeeId || user?.id || (
      user?.role === 'Site Supervisor' ? 'SS-001' :
      user?.role === 'Plant Manager' ? 'PM-001' :
      user?.role === 'Driver' ? 'DRV-001' :
      user?.role === 'Dispatcher' ? 'DIS-001' :
      user?.role === 'QC Engineer' ? 'QC-001' :
      user?.role === 'Accountant' ? 'ACC-001' : null
    );

    if (!targetId) {
      throw new Error('Authentication required: Employee ID could not be identified for attendance punch out.');
    }

    const emp = resolveEmployeeProfile(targetId);
    const cleanTargetId = resolveCanonicalEmployeeId(emp.employeeId || emp.id || targetId);
    const currentRecord = findOpenShiftRecord(cleanTargetId, {
      attendanceId: options.attendanceId,
      date: options.date,
    });

    if (!currentRecord || !currentRecord.punchIn) {
      throw new Error("No punch-in recorded for " + (emp.name || targetId) + " today (" + today + "). Please punch in first.");
    }

    if (currentRecord.punchOut && !options.allowOverride) {
      throw new Error("Shift for " + (emp.name || targetId) + " has already been concluded today at " + formatToIndian12Hr(currentRecord.punchOut) + ".");
    }

    const endTs = options.endTs || Date.now();
    const endIso = new Date(endTs).toISOString();

    // Auto-close any active break before computing net duty hours
    let finalBreaks = Array.isArray(currentRecord.breaks) ? [...currentRecord.breaks] : [];
    if (currentRecord.isOnBreak || finalBreaks.some((b) => !b.endTime && !b.endTs)) {
      finalBreaks = finalBreaks.map((brk) => {
        if (!brk.endTime && !brk.endTs) {
          const startTs = brk.startTs || currentRecord.breakStartTs || endTs;
          const durSecs = Math.max(0, Math.round((endTs - startTs) / 1000));
          return {
            ...brk,
            endTime: nowTime,
            endTs,
            endIso,
            durationMinutes: Number((durSecs / 60).toFixed(2)),
            durationSeconds: durSecs,
          };
        }
        return brk;
      });
    }
    const totalBreakSeconds = finalBreaks.reduce(
      (sum, b) => sum + (Number(b.durationSeconds) || Math.round((Number(b.durationMinutes) || 0) * 60)),
      0
    );
    const actualBreakMins = options.breakDeductionMins !== undefined
      ? Math.max(0, Number(options.breakDeductionMins) || 0)
      : Number((totalBreakSeconds / 60).toFixed(1));

    // Gross elapsed minutes
    let grossMins;
    const isPastDateShift = Boolean(currentRecord.date && currentRecord.date !== today);
    if (!options.time && isPastDateShift) {
      const startMs = resolveAttendancePunchInMs(currentRecord);
      grossMins = startMs > 0 ? Math.max(0, Math.round((endTs - startMs) / 60000)) : 0;
    } else {
      const inTotalMins = parseTimeToMinutes(currentRecord.punchIn);
      const outTotalMins = parseTimeToMinutes(nowTime);
      grossMins = outTotalMins - inTotalMins;
      if (grossMins < 0) grossMins += 24 * 60; // night shift rollover
    }

    const grossHours = Number((grossMins / 60).toFixed(2));
    const netMins = Math.max(0, grossMins - actualBreakMins);
    const workingHours = Number((netMins / 60).toFixed(2));

    // Inspect company approved break policy (if configured)
    const shift = data.shifts.find((s) => s.id === emp.shiftId) || data.shifts[0];
    const policyBreakMins = Number(shift?.unpaidBreakMinutes || data.hrSettings?.unpaidBreakMinutes || 0);
    const effectiveBreakMins = Math.max(actualBreakMins, policyBreakMins);
    const eligibleMins = Math.max(0, grossMins - effectiveBreakMins);
    const eligibleHours = Number((eligibleMins / 60).toFixed(2));

    // Company Policy: 8 hours 30 mins (510 mins) eligible working time threshold
    const isFullDay = eligibleMins >= 510;
    const isHalfDay = options.status ? options.status === 'Half Day' : !isFullDay;
    const finalAttendanceStatus = options.status || (isFullDay ? 'Present' : 'Half Day');

    const otThreshold = shift?.otThresholdHours || 8.5;
    const overtimeHours = eligibleHours > otThreshold ? Number((eligibleHours - otThreshold).toFixed(2)) : 0;

    // Finalize route trail by merging native device breadcrumbs + local route histories without losing any waypoints
    const exitGps = options.exitGpsLocation || options.gpsLocation || null;
    let cleanExitGps = exitGps;
    const baseTrail = Array.isArray(options.routeTrail)
      ? [...options.routeTrail]
      : (Array.isArray(currentRecord.routeTrail) ? [...currentRecord.routeTrail] : []);
    let localRoutePts = [];
    const shiftDateStr = currentRecord.date || today;
    try {
      const allHist = getAllRouteHistories();
      if (allHist[cleanTargetId] && Array.isArray(allHist[cleanTargetId])) {
        localRoutePts = allHist[cleanTargetId].filter((pt) => !pt?.date || pt.date === shiftDateStr);
      }
    } catch {}
    const combinedRawPts = [
      ...localRoutePts,
      ...(Array.isArray(options.rawTrailPoints) ? options.rawTrailPoints : []),
    ];
    let finalRouteTrail = mergeShiftRouteTrail({
      existingTrail: baseTrail,
      rawTrailPoints: combinedRawPts,
      punchInRecord: currentRecord,
      fallbackTime: nowTime,
    });

    if (exitGps && exitGps.lat && exitGps.lng) {
      let exitLat = Number(exitGps.lat);
      let exitLng = Number(exitGps.lng);

      const anchor = (finalRouteTrail.length > 0 ? finalRouteTrail[finalRouteTrail.length - 1] : null)
        || currentRecord.lastKnownLocation
        || currentRecord.gpsLocation;

      if (anchor && anchor.lat && anchor.lng) {
        const distToAnchor = calculateDistanceMeters(Number(anchor.lat), Number(anchor.lng), exitLat, exitLng);
        if (distToAnchor > 35000) {
          console.warn(`[CHECKOUT_ANOMALY_GUARD] Rejected exit jump of ${(distToAnchor / 1000).toFixed(1)}km (${exitLat}, ${exitLng}). Clamping to verified shift anchor.`);
          exitLat = Number(anchor.lat);
          exitLng = Number(anchor.lng);
          cleanExitGps = {
            ...exitGps,
            lat: exitLat,
            lng: exitLng,
            address: anchor.address || `${exitLat.toFixed(5)}°N, ${exitLng.toFixed(5)}°E`,
            landmarkName: anchor.title || anchor.landmarkName || 'Shift End Station',
          };
        }
      }

      const lastStop = finalRouteTrail[finalRouteTrail.length - 1];
      const distToLast = lastStop ? calculateDistanceMeters(lastStop.lat, lastStop.lng, exitLat, exitLng) : 999;
      if (distToLast > 20 || finalRouteTrail.length === 0) {
        const prevKm = lastStop?.distanceKm || 0;
        const addKm = lastStop ? Number((distToLast / 1000).toFixed(2)) : 0;
        finalRouteTrail.push({
          stopNo: finalRouteTrail.length + 1,
          title: "Punch-Out: " + (cleanExitGps.landmarkName || cleanExitGps.shortName || 'Shift End Station'),
          category: 'Punch-Out Location',
          address: cleanExitGps.address || (exitLat.toFixed(4) + "°N, " + exitLng.toFixed(4) + "°E"),
          time: nowTime,
          ts: endTs,
          timestamp: cleanExitGps.timestamp || endIso,
          lat: exitLat,
          lng: exitLng,
          status: 'Punch-Out Station',
          distanceKm: Number((prevKm + addKm).toFixed(2)),
          notes: 'Verified punch-out location'
        });
      }
    }

    // Clean route trail through anti-spider & stationary halt collapse filter
    finalRouteTrail = cleanRawRoutePipeline(finalRouteTrail);
    deleteEmployeeRouteHistory(cleanTargetId);

    const computedDistanceKm = calculateAccurateRouteDistanceKm(finalRouteTrail);
    const existingDistanceKm = Number(currentRecord.totalDistanceKm || 0);
    const isExistingPlausible = existingDistanceKm > 0 && existingDistanceKm <= 350 &&
      (computedDistanceKm <= 0 || existingDistanceKm <= computedDistanceKm * 2.5 + 20);
    const totalDistanceKm = finalRouteTrail.length >= 2
      ? Number(computedDistanceKm.toFixed(2))
      : Number((isExistingPlausible ? existingDistanceKm : computedDistanceKm).toFixed(2));

    const authUid = auth.currentUser?.uid || userRef.current?.uid || currentRecord.userId || user?.uid || user?.firebaseUid || null;
    const resolvedDutyReport = options.dutyReport || currentRecord.dutyReport || null;
    const isAdminManual = Boolean(options.isAdminManualPunchOut);

    const updatedRecord = {
      ...currentRecord,
      userId: authUid,
      companyId: currentRecord.companyId || activeCompanyId,
      punchOut: nowTime,
      punchOutTs: endTs,
      grossHours,
      workingHours,
      eligibleHours,
      status: finalAttendanceStatus,
      overtimeHours,
      isHalfDay,
      completionStatus: options.completionStatus || (finalAttendanceStatus === 'Half Day' ? 'Half Day' : 'Full Day'),
      breaks: finalBreaks,
      isOnBreak: false,
      breakStartTime: null,
      breakStartTs: null,
      totalBreakMinutes: actualBreakMins,
      totalBreakSeconds,
      dutyReport: resolvedDutyReport,
      dutyReportSubmittedAt: resolvedDutyReport ? (resolvedDutyReport.submittedAt || currentRecord.dutyReportSubmittedAt || endIso) : null,
      isIncomplete: false,
      incompleteFlag: false,
      needsAdminVerification: false,
      verifiedByAdmin: isAdminManual ? true : Boolean(currentRecord.verifiedByAdmin),
      verifiedAt: isAdminManual ? endIso : (currentRecord.verifiedAt || null),
      manualPunchOutBy: isAdminManual ? (options.verifiedBy || user?.name || 'Admin') : (currentRecord.manualPunchOutBy || null),
      adminVerificationNotes: isAdminManual ? (options.verificationNotes || options.remarks || '') : (currentRecord.adminVerificationNotes || null),
      totalDistanceKm,
      exitGpsLocation: cleanExitGps,
      lastKnownLocation: cleanExitGps || currentRecord.lastKnownLocation || currentRecord.gpsLocation || null,
      exitGeofenceStatus: options.geofenceStatus || (isAdminManual ? 'Verified & Closed by Admin' : (exitGps ? 'Shift Concluded (GPS Verified)' : 'Shift Concluded')),
      routeTrail: finalRouteTrail,
      remarks: options.remarks ? ((currentRecord.remarks ? currentRecord.remarks + ' | ' : '') + 'Out: ' + options.remarks) : currentRecord.remarks,
      updatedAt: endIso,
    };

    const checkoutLiveLoc = cleanExitGps || currentRecord.lastKnownLocation || currentRecord.gpsLocation || null;
    saveDocumentWithId(COLLECTIONS.LIVE_LOCATIONS, cleanTargetId, sanitizeForFirestore({
      id: cleanTargetId,
      employeeId: cleanTargetId,
      userId: auth.currentUser?.uid || userRef.current?.uid || currentRecord.userId || null,
      employeeName: emp.name || cleanTargetId,
      role: emp.role || currentRecord.role || 'Staff',
      companyId: activeCompanyId,
      date: updatedRecord.date || today,
      attendanceId: updatedRecord.id,
      isOnDuty: false,
      ...(checkoutLiveLoc && checkoutLiveLoc.lat !== undefined && checkoutLiveLoc.lng !== undefined ? {
        lat: Number(checkoutLiveLoc.lat),
        lng: Number(checkoutLiveLoc.lng),
        accuracy: Number(checkoutLiveLoc.accuracy || 20),
        address: checkoutLiveLoc.address || 'Shift Concluded',
        landmarkName: checkoutLiveLoc.landmarkName || 'Shift Concluded',
        timestamp: checkoutLiveLoc.timestamp || updatedRecord.updatedAt,
      } : {}),
      updatedAt: updatedRecord.updatedAt,
    })).catch(() => {});

    await syncAttendanceRecordState(updatedRecord, { persistCloud: true });

    addAuditLog(
      isAdminManual ? `Admin Manual Punch Out (${emp.name})` : `Punch Out (${emp.name})`,
      'Attendance',
      `Out: ${nowTime} | Net Worked: ${workingHours}h (Break: ${actualBreakMins}m) | Status: ${finalAttendanceStatus} | Traveled: ${totalDistanceKm} km${overtimeHours > 0 ? ` | OT: ${overtimeHours}h` : ''}`
    );
    addNotification({
      title: isAdminManual
        ? 'Admin Verified & Closed Shift'
        : (finalAttendanceStatus === 'Present' ? 'Shift Completed (Full Day)' : 'Shift Completed (Half Day)'),
      desc: `${emp.name} (${cleanTargetId}) ${isAdminManual ? 'manually closed by Admin' : 'clocked out'} at ${nowTime}. Net Duty: ${workingHours}h${actualBreakMins > 0 ? ` (${actualBreakMins}m break deducted)` : ''} (${finalAttendanceStatus}${overtimeHours > 0 ? `, OT: ${overtimeHours}h` : ''}, ${totalDistanceKm} km).`,
      type: finalAttendanceStatus === 'Present' ? 'success' : 'warning',
      category: 'attendance',
    });

    return updatedRecord;
  };

  const verifyAndManualPunchOut = async (attendanceIdOrEmpId, {
    punchOutTime = '18:00',
    date = null,
    breakDeductionMins,
    status,
    verificationNotes = '',
    remarks = '',
  } = {}) => {
    const list = attendanceRef.current || data.attendance || [];
    const targetRec = list.find(
      (a) => a.id === attendanceIdOrEmpId ||
             (attendanceMatchesEmployee(a, attendanceIdOrEmpId) && (!date || a.date === date) && Boolean(a.punchIn))
    );
    if (!targetRec) {
      throw new Error('Attendance record not found for Admin verification.');
    }
    const adminName = user?.name || user?.employeeId || 'Admin';
    const noteText = verificationNotes || remarks || `Verified & manually punched out by ${adminName}`;
    return checkOut(targetRec.employeeId, {
      attendanceId: targetRec.id,
      date: targetRec.date,
      time: punchOutTime,
      allowOverride: true,
      isAdminManualPunchOut: true,
      verifiedBy: adminName,
      verificationNotes: noteText,
      breakDeductionMins,
      status,
      remarks: noteText,
    });
  };

  const addAttendanceRecord = async (attData) => {
    const emp = data.employees.find(
      (e) => e.id === attData.employeeId || e.employeeId === attData.employeeId
    ) || OFFICIAL_ROLE_ACCOUNTS.find(
      (r) => r.employeeId === attData.employeeId || r.id === attData.employeeId
    );

    const recordDate = attData.date || getLocalIstDateStr();
    const targetEmpId = (attData.employeeId || '').toString().trim().toUpperCase();
    const canonicalEmpId = resolveCanonicalEmployeeId(emp?.employeeId || emp?.id || targetEmpId);
    const docId = `ATT-${recordDate.replace(/-/g, '')}-${canonicalEmpId.replace(/[^A-Z0-9_-]/g, '')}`;

    const existingIndex = data.attendance.findIndex((a) => {
      const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
      const aName = (a.employeeName || '').toString().trim().toLowerCase();
      const empName = (emp?.name || attData.employeeName || '').toString().trim().toLowerCase();
      return (a.id === docId) || (aDate === recordDate && (attendanceMatchesEmployee(a, canonicalEmpId) || (aName && empName && aName === empName)));
    });

    const recordId = existingIndex >= 0 ? (data.attendance[existingIndex].id || docId) : docId;

    const newRecord = {
      ...(existingIndex >= 0 ? data.attendance[existingIndex] : {}),
      id: recordId,
      date: recordDate,
      employeeId: attData.employeeId,
      userId: attData.userId || user?.uid || user?.id || null,
      companyId: activeCompanyId,
      employeeName: emp?.name || attData.employeeName || attData.employeeId,
      role: emp?.role || attData.role || 'Staff',
      plant: emp?.plant || attData.plant || (data.plants && data.plants[0]?.name) || 'Central Plant',
      punchIn: attData.punchIn ? formatToIndian12Hr(attData.punchIn) : (existingIndex >= 0 ? data.attendance[existingIndex].punchIn : null),
      punchOut: attData.punchOut ? formatToIndian12Hr(attData.punchOut) : (existingIndex >= 0 ? data.attendance[existingIndex].punchOut : null),
      workingHours: attData.workingHours !== undefined ? attData.workingHours : (existingIndex >= 0 ? data.attendance[existingIndex].workingHours : null),
      overtimeHours: attData.overtimeHours || 0,
      status: attData.status || (existingIndex >= 0 ? data.attendance[existingIndex].status : 'Present'),
      lateStatus: attData.lateStatus || false,
      lateMinutes: attData.lateMinutes || 0,
      remarks: attData.remarks || 'Admin Manual Entry',
      geofenceStatus: attData.geofenceStatus || 'Verified Inside Plant',
      gpsLocation: attData.gpsLocation || null,
      updatedAt: new Date().toISOString(),
    };

    setData((prev) => {
      const prevList = prev.attendance || [];
      const pIdx = prevList.findIndex((a) => {
        const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
        const aName = (a.employeeName || '').toString().trim().toLowerCase();
        const empName = (emp?.name || attData.employeeName || '').toString().trim().toLowerCase();
        return (a.id === newRecord.id) || (aDate === recordDate && (attendanceMatchesEmployee(a, canonicalEmpId) || (aName && empName && aName === empName)));
      });
      let updated;
      if (pIdx >= 0) {
        updated = [...prevList];
        updated[pIdx] = { ...prevList[pIdx], ...newRecord };
      } else {
        updated = [newRecord, ...prevList];
      }
      return { ...prev, attendance: sanitizeAttendance(updated) };
    });

    await Promise.race([
      saveDocumentWithId(COLLECTIONS.ATTENDANCE, newRecord.id, newRecord).catch((err) => {
        console.warn(`Manual attendance Firestore sync notice for ${newRecord.id}:`, err?.message || err);
      }),
      new Promise((res) => setTimeout(res, 1500))
    ]);

    addAuditLog(`Attendance Saved (${newRecord.employeeName})`, 'Attendance', `${newRecord.date} | In: ${newRecord.punchIn || '--'} | Out: ${newRecord.punchOut || '--'}`);
    return newRecord;
  };

  const updateAttendanceRecord = async (id, fields) => {
    const sanitizedFields = { ...fields, updatedAt: new Date().toISOString() };
    if (sanitizedFields.punchIn) sanitizedFields.punchIn = formatToIndian12Hr(sanitizedFields.punchIn);
    if (sanitizedFields.punchOut) sanitizedFields.punchOut = formatToIndian12Hr(sanitizedFields.punchOut);

    const refList = attendanceRef.current || [];
    const refIdx = refList.findIndex((a) => a.id === id);
    let updatedRec = null;
    if (refIdx >= 0) {
      updatedRec = { ...refList[refIdx], ...sanitizedFields };
      const copy = [...refList];
      copy[refIdx] = updatedRec;
      attendanceRef.current = sanitizeAttendance(copy);
    }

    setData((prev) => {
      const nextAttendance = prev.attendance.map((a) => {
        if (a.id !== id) return a;
        const merged = { ...a, ...sanitizedFields };
        updatedRec = merged;
        return merged;
      });
      return {
        ...prev,
        attendance: nextAttendance,
      };
    });

    if (updatedRec) {
      realtimeSync.publishAttendance(updatedRec);
    }

    await Promise.race([
      updateDocument(COLLECTIONS.ATTENDANCE, id, sanitizeForFirestore(sanitizedFields)).catch((err) => {
        console.warn(`Attendance update Firestore sync notice for ${id}:`, err?.message || err);
      }),
      new Promise((res) => setTimeout(res, 1500))
    ]);

    addAuditLog(`Updated Attendance (${id})`, 'Attendance', `Record parameters updated`);
    return updatedRec;
  };

  const clearEmployeeRouteStops = async (employeeId, { stopNo = null, clearAll = false, keepPunchIn = false, date = null } = {}) => {
    if (!employeeId) return null;
    const targetDate = date || getLocalIstDateStr();
    const canonicalEmpId = resolveCanonicalEmployeeId(employeeId);
    const list = attendanceRef.current || data.attendance || [];
    const targetRec = list.find((a) => {
      const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
      return aDate === targetDate && attendanceMatchesEmployee(a, canonicalEmpId);
    });

    const resetTs = Date.now();
    if (clearAll || stopNo === null || stopNo === undefined) {
      deleteEmployeeRouteHistory(canonicalEmpId);
      if (employeeId && String(employeeId).toUpperCase() !== canonicalEmpId) {
        deleteEmployeeRouteHistory(String(employeeId));
      }
      try { nativeTracking.clearLocalTrail(canonicalEmpId); } catch {}
    }

    if (!targetRec) return null;

    const existingTrail = Array.isArray(targetRec.routeTrail) ? [...targetRec.routeTrail] : [];
    let nextTrail = [];
    if (!clearAll && stopNo !== null && stopNo !== undefined) {
      const filtered = existingTrail.filter((s, idx) => (s.stopNo ?? idx + 1) !== stopNo);
      let cumulativeMeters = 0;
      let prev = null;
      nextTrail = filtered.map((stop, idx) => {
        const lat = Number(stop.lat);
        const lng = Number(stop.lng);
        if (prev && Number.isFinite(lat) && Number.isFinite(lng)) {
          cumulativeMeters += calculateDistanceMeters(prev.lat, prev.lng, lat, lng);
        }
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          prev = { lat, lng };
        }
        return {
          ...stop,
          stopNo: idx + 1,
          distanceKm: Number((cumulativeMeters / 1000).toFixed(2)),
        };
      });
    } else if (keepPunchIn) {
      const punchInStop = existingTrail.find((s) => s && (s.category === 'Punch-In Location' || s.category === 'Punch In' || s.status === 'Punch-In Station'));
      nextTrail = punchInStop ? [{ ...punchInStop, stopNo: 1, distanceKm: 0.0 }] : [];
    }

    const nextDistanceKm = nextTrail.length >= 2 ? Number(calculateAccurateRouteDistanceKm(nextTrail).toFixed(2)) : 0.0;
    return updateAttendanceRecord(targetRec.id, {
      routeTrail: nextTrail,
      totalDistanceKm: nextDistanceKm,
      routeResetAt: resetTs,
    });
  };

  const deleteAttendanceRecord = async (id) => {
    const existingList = attendanceRef.current || data.attendance || [];
    const targetRec = existingList.find((a) => a.id === id);
    const canonicalEmpId = targetRec ? resolveCanonicalEmployeeId(targetRec.employeeId || targetRec.id) : null;

    try {
      await removeDocument(COLLECTIONS.ATTENDANCE, id);
    } catch (err) {
      console.error(`Error deleting attendance record ${id}:`, err);
    }

    if (canonicalEmpId) {
      await removeDocument(COLLECTIONS.LIVE_LOCATIONS, canonicalEmpId).catch(() => {});
      if (targetRec?.employeeId && targetRec.employeeId !== canonicalEmpId) {
        await removeDocument(COLLECTIONS.LIVE_LOCATIONS, targetRec.employeeId).catch(() => {});
      }
      deleteEmployeeRouteHistory(canonicalEmpId);
      if (targetRec?.employeeId && targetRec.employeeId !== canonicalEmpId) {
        deleteEmployeeRouteHistory(targetRec.employeeId);
      }
      try { nativeTracking.clearLocalTrail(canonicalEmpId); } catch {}
    }

    attendanceRef.current = (attendanceRef.current || []).filter((a) => a.id !== id);

    setData((prev) => {
      const nextAttendance = prev.attendance.filter((a) => a.id !== id);
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.attendance = nextAttendance;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {
        console.error('Failed to update local storage on attendance delete:', err);
      }
      return {
        ...prev,
        attendance: nextAttendance,
      };
    });
    addAuditLog(`Deleted Attendance (${id})`, 'Attendance', `Record, live location & route history removed`);
  };

  /**
   * Continuous real-time location update for clocked-in personnel
   * Keeps lastKnownLocation updating up to 150m accuracy; ONLY appends to routeTrail when accuracy <= 45m and dist >= max(50, accuracy * 1.5)
   */
  const updateLiveEmployeeLocation = async (employeeId, locationData, options = {}) => {
    if (!employeeId || !locationData || !locationData.lat || !locationData.lng) return;
    const canonicalEmpId = resolveCanonicalEmployeeId(employeeId);

    const accMeters = Number(locationData.accuracy);
    const effectiveAcc = Number.isFinite(accMeters) ? accMeters : 20;
    // Reject ultra-coarse fixes (> 150m) even for live pin so indoor cell/Wi-Fi spikes don't teleport pin
    if (effectiveAcc > 150) return;

    // Broadcast moving telemetry immediately across network (<50ms)
    if (!options.skipBroadcast) {
      realtimeSync.publishLocation(canonicalEmpId, locationData);
    }

    const today = getLocalIstDateStr();
    const currentList = attendanceRef.current || [];
    const matchIdx = currentList.findIndex((a) => {
      const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
      return aDate === today && attendanceMatchesEmployee(a, canonicalEmpId);
    });
    if (matchIdx < 0) return;

    const target = currentList[matchIdx];
    // Only track if employee has manually punched in AND has not punched out yet
    if (!target.punchIn || target.punchOut) return;

    const existingTrail = Array.isArray(target.routeTrail) ? [...target.routeTrail] : [];
    const lastStop = existingTrail[existingTrail.length - 1];
    const dist = lastStop ? calculateDistanceMeters(lastStop.lat, lastStop.lng, locationData.lat, locationData.lng) : 999;
    const nowMs = locationData.timestamp ? (Date.parse(locationData.timestamp) || Date.now()) : Date.now();
    const routeResetAtMs = parseFlexibleTimestampMs(target.routeResetAt);
    const isPreResetPoint = routeResetAtMs > 0 && nowMs <= routeResetAtMs;
    const isAccurateForTrail = effectiveAcc <= 45;
    const minMovementMeters = Math.max(50, effectiveAcc * 1.5);
    const lastTs = lastStop ? resolveStopTimestampMs(lastStop, target.date || today) : 0;
    const secsSinceLast = lastTs > 0 ? Math.abs(nowMs - lastTs) / 1000 : 0;
    const isImpossibleJump = lastStop && (dist > 30000 || (dist > 500 && secsSinceLast > 0 && (dist / secsSinceLast) * 3.6 > 140));

    let newTrail = existingTrail;
    let trailChanged = false;
    // ONLY append to routeTrail when accuracy <= 45m and dist >= max(50, accuracy * 1.5) (or initial empty trail)
    if (!isPreResetPoint && isAccurateForTrail && !isImpossibleJump && (dist >= minMovementMeters || existingTrail.length === 0)) {
      const timeNow = getNowIndian12Hr(false);
      const prevKm = lastStop?.distanceKm || 0;
      const addKm = lastStop ? Number((dist / 1000).toFixed(2)) : 0;
      const newStop = {
        stopNo: existingTrail.length + 1,
        title: locationData.landmarkName || 'Live Position',
        category: existingTrail.length === 0 ? 'Punch In' : 'En Route',
        address: locationData.address || `${Number(locationData.lat).toFixed(5)}°N, ${Number(locationData.lng).toFixed(5)}°E`,
        time: timeNow,
        ts: nowMs,
        timestamp: locationData.timestamp || new Date(nowMs).toISOString(),
        lat: Number(locationData.lat),
        lng: Number(locationData.lng),
        accuracy: effectiveAcc,
        status: 'Live',
        distanceKm: Number((prevKm + addKm).toFixed(2)),
        notes: 'Real-time GPS telemetry'
      };
      newTrail = [...existingTrail, newStop];
      trailChanged = true;
    }

    const nowIso = new Date().toISOString();
    const nextLastKnown = {
      lat: Number(locationData.lat),
      lng: Number(locationData.lng),
      accuracy: locationData.accuracy || 20,
      timestamp: nowIso,
      address: locationData.address || target.lastKnownLocation?.address || 'Live Telemetry',
      landmarkName: locationData.landmarkName || target.lastKnownLocation?.landmarkName || 'Live Position'
    };
    const nextGeofenceStatus = locationData.landmarkName || locationData.address || target.geofenceStatus || 'Live Telemetry Active';

    // Keep state updater pure (no Firestore I/O inside setData)
    setData((prev) => {
      const prevList = prev.attendance || [];
      const pIdx = prevList.findIndex((a) => {
        const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
        return aDate === today && attendanceMatchesEmployee(a, canonicalEmpId);
      });
      if (pIdx < 0) return prev;
      const prevTarget = prevList[pIdx];
      if (!prevTarget.punchIn || prevTarget.punchOut) return prev;

      const updatedRecord = {
        ...prevTarget,
        geofenceStatus: nextGeofenceStatus,
        lastKnownLocation: nextLastKnown,
        routeTrail: newTrail.length >= (prevTarget.routeTrail?.length || 0) ? newTrail : prevTarget.routeTrail,
        updatedAt: nowIso,
      };
      const updatedList = [...prevList];
      updatedList[pIdx] = updatedRecord;
      return { ...prev, attendance: updatedList };
    });

    const now = Date.now();
    const lastWriteTime = locationFirestoreThrottleMap.get(canonicalEmpId) || 0;
    const prevCloudCoords = lastFirestoreCoordsMap.get(canonicalEmpId);
    const movedMetersFromCloud = prevCloudCoords
      ? calculateDistanceMeters(prevCloudCoords.lat, prevCloudCoords.lng, Number(locationData.lat), Number(locationData.lng))
      : 999;
    const requiredIntervalMs = movedMetersFromCloud >= 50
      ? MIN_FIRESTORE_WRITE_INTERVAL_MS
      : MIN_STATIONARY_HEARTBEAT_MS;

    if ((now - lastWriteTime) >= requiredIntervalMs) {
      locationFirestoreThrottleMap.set(canonicalEmpId, now);
      lastFirestoreCoordsMap.set(canonicalEmpId, {
        lat: Number(locationData.lat),
        lng: Number(locationData.lng),
      });
      const resolvedUid = auth.currentUser?.uid || userRef.current?.uid || target.userId || null;

      // 1. Write lightweight compact doc to dedicated liveLocations_<companyId>/<canonicalEmpId>
      const livePayload = sanitizeForFirestore({
        id: canonicalEmpId,
        employeeId: canonicalEmpId,
        userId: resolvedUid,
        employeeName: target.employeeName || canonicalEmpId,
        role: target.role || 'Staff',
        companyId: activeCompanyId,
        date: target.date || today,
        attendanceId: target.id,
        isOnDuty: true,
        lat: Number(locationData.lat),
        lng: Number(locationData.lng),
        accuracy: locationData.accuracy || 20,
        address: nextLastKnown.address,
        landmarkName: nextLastKnown.landmarkName,
        timestamp: nowIso,
        updatedAt: nowIso,
      });
      updateDocument(COLLECTIONS.LIVE_LOCATIONS, canonicalEmpId, livePayload).catch(() => {});

      // 2. Sync attendance_<companyId>/<target.id> ONLY when a new route waypoint was recorded & >= 3 min elapsed
      const lastTrailTime = locationRouteTrailThrottleMap.get(canonicalEmpId) || 0;
      const shouldSyncTrail = trailChanged && (now - lastTrailTime) >= MIN_ROUTETRAIL_WRITE_INTERVAL_MS;
      if (shouldSyncTrail) {
        locationRouteTrailThrottleMap.set(canonicalEmpId, now);
        const attendancePayload = {
          id: target.id,
          employeeId: canonicalEmpId,
          userId: resolvedUid,
          employeeName: target.employeeName || canonicalEmpId,
          companyId: activeCompanyId,
          role: target.role || 'Staff',
          date: target.date || today,
          status: target.status || 'Present',
          punchIn: target.punchIn || null,
          geofenceStatus: nextGeofenceStatus,
          lastKnownLocation: nextLastKnown,
          routeTrail: newTrail,
          updatedAt: nowIso,
        };
        updateDocument(COLLECTIONS.ATTENDANCE, target.id, attendancePayload).catch((err) => {
          console.warn(`[ATTENDANCE_LIVE_LOCATION_ERR] Failed updating location for ${target.id}:`, err?.message || err);
        });
      }
    }
  };
  updateLiveLocationRef.current = updateLiveEmployeeLocation;

  /**
   * Records a visited location / site visit after punch-in for an employee
   */
  const recordVisitedLocation = async (employeeId, stopData) => {
    if (!employeeId || !stopData) return;
    const today = getLocalIstDateStr();
    const canonicalEmpId = resolveCanonicalEmployeeId(employeeId);

    // 1. Sync to routeTrackingService store
    addEmployeeVisitedStop(canonicalEmpId, stopData);

    // 2. Sync to attendance record state & Firestore
    setData((prev) => {
      const prevList = prev.attendance || [];
      const pIdx = prevList.findIndex((a) => {
        const aDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
        return aDate === today && attendanceMatchesEmployee(a, canonicalEmpId);
      });

      if (pIdx < 0) return prev;
      const target = prevList[pIdx];
      const existingTrail = Array.isArray(target.routeTrail) ? [...target.routeTrail] : [];

      const lastStop = existingTrail[existingTrail.length - 1];
      const dist = (lastStop && stopData.lat && stopData.lng) 
        ? calculateDistanceMeters(lastStop.lat, lastStop.lng, stopData.lat, stopData.lng) 
        : 0;

      const prevKm = lastStop?.distanceKm || 0;
      const addKm = Number((dist / 1000).toFixed(1));
      const visitTs = Date.now();
      const newStop = {
        stopNo: existingTrail.length + 1,
        title: stopData.title || 'Visited Site',
        category: stopData.category || 'Site Visit',
        address: stopData.address || `${Number(stopData.lat).toFixed(4)}°N, ${Number(stopData.lng).toFixed(4)}°E`,
        time: stopData.time || getNowIndian12Hr(false),
        ts: visitTs,
        timestamp: new Date(visitTs).toISOString(),
        stayMinutes: stopData.stayMinutes ? Number(stopData.stayMinutes) : 30,
        lat: Number(stopData.lat),
        lng: Number(stopData.lng),
        status: 'Visited Site',
        distanceKm: Number((prevKm + addKm).toFixed(1)),
        notes: stopData.notes || 'Verified site visit after punch-in'
      };

      const updatedRecord = {
        ...target,
        lastKnownLocation: {
          lat: Number(stopData.lat),
          lng: Number(stopData.lng),
          accuracy: 15,
          timestamp: new Date().toISOString(),
          address: stopData.address,
          landmarkName: stopData.title
        },
        routeTrail: [...existingTrail, newStop],
        updatedAt: new Date().toISOString()
      };

      const updatedList = [...prevList];
      updatedList[pIdx] = updatedRecord;

      // OPTIMIZATION: Zero unwanted route trail writes during active duty!
      // While on duty, update only `lastKnownLocation` and `updatedAt` throttled to at most once per 20 seconds.
      // Route trail is kept in local memory until shift punch-out.
      const now = Date.now();
      const lastWriteTime = locationFirestoreThrottleMap.get(canonicalEmpId) || 0;

      if ((now - lastWriteTime) >= MIN_FIRESTORE_WRITE_INTERVAL_MS) {
        locationFirestoreThrottleMap.set(canonicalEmpId, now);
        // Ensure required fields are included so if the document is missing in Firebase,
        // setDoc(..., { merge: true }) creates a complete document instead of failing.
        const attendancePayload = {
          id: target.id,
          employeeId: canonicalEmpId,
          employeeName: target.employeeName || canonicalEmpId,
          companyId: activeCompanyId,
          role: target.role || 'Staff',
          date: target.date || today,
          status: target.status || 'Present',
          punchIn: target.punchIn || null,
          lastKnownLocation: updatedRecord.lastKnownLocation,
          updatedAt: updatedRecord.updatedAt,
        };
        updateDocument(COLLECTIONS.ATTENDANCE, target.id, attendancePayload).catch((err) => {
          console.warn(`[ATTENDANCE_LIVE_LOCATION_ERR] Failed updating location for ${target.id}:`, err?.message || err);
        });
      }

      return { ...prev, attendance: updatedList };
    });

    addAuditLog(`Visited Location Logged (${stopData.title})`, 'Tracking', `Staff: ${canonicalEmpId} | Site: ${stopData.title} | Time: ${stopData.time || '--'}`);
  };


  const requestAttendanceCorrection = ({ employeeId, date, reason, requestedIn, requestedOut }) => {
    const emp = data.employees.find((e) => e.id === employeeId);
    const correctionRequest = {
      id: `CORR-${Date.now()}`,
      employeeId,
      employeeName: emp?.name || employeeId,
      date,
      reason,
      requestedIn,
      requestedOut,
      status: 'Pending',
      submittedAt: new Date().toISOString(),
    };

    // Store in approvals list
    addAuditLog(`Requested Attendance Correction`, 'Attendance', `${emp?.name} for ${date}: In ${requestedIn}, Out ${requestedOut}`);
    addNotification({
      title: 'Attendance Correction Requested',
      desc: `${emp?.name} requested attendance correction for ${date}.`,
      type: 'warning',
      category: 'attendance',
    });

    return correctionRequest;
  };

  /* -------------------------------------------------------------
   * 4. DAILY WORK
   * ------------------------------------------------------------- */
  const submitDailyWork = async (workData) => {
    const emp = resolveEmployeeProfile(workData.employeeId);
    const targetDate = workData.date || getLocalIstDateStr();
    const canonicalEmpId = resolveCanonicalEmployeeId(emp?.employeeId || emp?.id || workData.employeeId || '');
    const docId = `WRK-${targetDate.replace(/-/g, '')}-${canonicalEmpId.replace(/[^A-Z0-9_-]/g, '')}`;

    const existingIndex = (data.dailyWork || []).findIndex((w) => {
      const wDate = w.date;
      const wEmpId = resolveCanonicalEmployeeId(w.employeeId || '');
      return (w.id === docId) || (wDate === targetDate && wEmpId === canonicalEmpId);
    });

    const newWork = {
      ...(existingIndex >= 0 ? data.dailyWork[existingIndex] : {}),
      id: existingIndex >= 0 ? (data.dailyWork[existingIndex].id || docId) : docId,
      employeeId: canonicalEmpId || workData.employeeId,
      userId: user?.uid || user?.id || null,
      companyId: activeCompanyId,
      employeeName: emp?.name || workData.employeeName || workData.employeeId,
      date: targetDate,
      workDescription: workData.workDescription,
      tasksCompleted: workData.tasksCompleted || workData.workDescription || '',
      pendingNotes: workData.pendingNotes || '',
      equipmentStatus: workData.equipmentStatus || 'Normal / All Clear',
      attachmentUrl: workData.attachmentUrl || null,
      attachmentName: workData.attachmentName || null,
      breakMinutes: Number(workData.breakMinutes || 0),
      vehicleNo: workData.vehicleNo ?? (existingIndex >= 0 ? data.dailyWork[existingIndex].vehicleNo : null),
      tripsCount: workData.tripsCount ?? (existingIndex >= 0 ? data.dailyWork[existingIndex].tripsCount : null),
      deliveredM3: workData.deliveredM3 ?? (existingIndex >= 0 ? data.dailyWork[existingIndex].deliveredM3 : null),
      department: emp?.department || workData.department || 'Operations',
      workType: workData.workType || 'Operational Duty',
      hoursWorked: workData.hoursWorked !== undefined ? Number(workData.hoursWorked) : 8,
      remarks: workData.remarks || '',
      status: workData.status || (existingIndex >= 0 ? data.dailyWork[existingIndex].status : 'Submitted'),
      supervisorRemarks: existingIndex >= 0 ? data.dailyWork[existingIndex].supervisorRemarks : null,
      reviewedBy: existingIndex >= 0 ? data.dailyWork[existingIndex].reviewedBy : null,
      createdAt: existingIndex >= 0 ? (data.dailyWork[existingIndex].createdAt || new Date().toISOString()) : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // Authoritative Cloud Firestore persistence with bounded race
    await Promise.race([
      saveDocumentWithId(COLLECTIONS.DAILY_WORK, newWork.id, sanitizeForFirestore(newWork)).catch((fsErr) => {
        console.warn('Firestore daily work sync notice (persisting locally):', fsErr.message);
      }),
      new Promise((res) => setTimeout(res, 1200))
    ]);

    setData((prev) => {
      const prevList = prev.dailyWork || [];
      const pIdx = prevList.findIndex((w) => {
        const wDate = w.date;
        const wEmpId = resolveCanonicalEmployeeId(w.employeeId || '');
        return (w.id === newWork.id) || (wDate === targetDate && wEmpId === canonicalEmpId);
      });
      let updated;
      if (pIdx >= 0) {
        updated = [...prevList];
        updated[pIdx] = { ...prevList[pIdx], ...newWork };
      } else {
        updated = [newWork, ...prevList];
      }
      return {
        ...prev,
        dailyWork: sanitizeDailyWork(updated),
      };
    });

    addAuditLog(`Submitted Daily Work Log`, 'Daily Work', `${emp?.name || newWork.employeeName} (${newWork.workType})`);
    addNotification({
      title: 'Daily Work Submitted',
      desc: `${emp?.name || newWork.employeeName} submitted daily log: "${newWork.workDescription.substring(0, 40)}..."`,
      type: 'info',
      category: 'work',
    });

    return newWork;
  };

  const reviewDailyWork = (id, status, supervisorRemarks = '', reviewerUser = null) => {
    const reviewerName = reviewerUser ? `${reviewerUser.name} (${reviewerUser.role})` : user?.name || 'Supervisor';
    updateDocument(COLLECTIONS.DAILY_WORK, id, { status, supervisorRemarks, reviewedBy: reviewerName }).catch(() => {});

    setData((prev) => ({
      ...prev,
      dailyWork: prev.dailyWork.map((w) =>
        w.id === id ? { ...w, status, supervisorRemarks, reviewedBy: reviewerName } : w
      ),
    }));

    addAuditLog(`Reviewed Daily Work (${id})`, 'Daily Work', `Decision: ${status} by ${reviewerName}`);
  };

  const updateDailyWork = (id, fields) => {
    updateDocument(COLLECTIONS.DAILY_WORK, id, fields).catch(() => {});

    setData((prev) => ({
      ...prev,
      dailyWork: prev.dailyWork.map((w) => (w.id === id ? { ...w, ...fields } : w)),
    }));
    addAuditLog(`Updated Daily Work (${id})`, 'Daily Work', `Parameters modified.`);
  };

  const deleteDailyWork = async (id) => {
    try {
      await removeDocument(COLLECTIONS.DAILY_WORK, id);
    } catch (err) {
      console.error(`Error deleting daily work ${id}:`, err);
    }

    setData((prev) => {
      const nextWork = prev.dailyWork.filter((w) => w.id !== id);
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.dailyWork = nextWork;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {
        console.error('Failed to update local storage on daily work delete:', err);
      }
      return {
        ...prev,
        dailyWork: nextWork,
      };
    });
    addAuditLog(`Deleted Daily Work (${id})`, 'Daily Work', `Record removed.`);
  };

  /* -------------------------------------------------------------
   * 5. LEAVE MANAGEMENT
   * ------------------------------------------------------------- */
  const applyLeave = (leaveData) => {
    const emp = data.employees.find((e) => e.id === leaveData.employeeId);
    const newLeave = {
      id: `LEV-${Date.now()}`,
      employeeId: leaveData.employeeId,
      employeeName: emp?.name || leaveData.employeeName,
      role: emp?.role || 'Staff',
      plant: emp?.plant || 'Main Plant Unit #01',
      leaveType: leaveData.leaveType || 'Casual Leave',
      fromDate: leaveData.fromDate,
      toDate: leaveData.toDate,
      days: Number(leaveData.days) || 1,
      reason: leaveData.reason,
      status: 'Pending',
      appliedDate: getLocalIstDateStr(),
      reviewedBy: null,
      reviewerRemarks: null,
    };

    saveDocumentWithId(COLLECTIONS.LEAVES, newLeave.id, newLeave).catch(() => {});

    setData((prev) => ({
      ...prev,
      leaves: [newLeave, ...prev.leaves],
    }));

    addAuditLog(`Applied for Leave (${newLeave.id})`, 'Leave Management', `${emp?.name} - ${newLeave.days} Days (${newLeave.leaveType})`);
    addNotification({
      title: 'New Leave Request',
      desc: `${emp?.name} requested ${newLeave.days} days ${newLeave.leaveType} (${newLeave.fromDate} to ${newLeave.toDate}).`,
      type: 'warning',
      category: 'leave',
    });

    return newLeave;
  };

  const reviewLeave = (id, status, reviewerRemarks = '', reviewerUser = null) => {
    const reviewerName = reviewerUser ? `${reviewerUser.name} (${reviewerUser.role})` : user?.name || 'Manager';
    const targetLeave = data.leaves.find((l) => l.id === id);

    updateDocument(COLLECTIONS.LEAVES, id, { status, reviewerRemarks, reviewedBy: reviewerName }).catch(() => {});

    setData((prev) => {
      const updatedLeaves = prev.leaves.map((l) =>
        l.id === id ? { ...l, status, reviewerRemarks, reviewedBy: reviewerName } : l
      );

      // If approved, dynamically reflect the leave in the attendance record for the dates!
      let updatedAttendance = [...prev.attendance];
      if (status === 'Approved' && targetLeave) {
        // Mark today or leave dates as Leave in attendance
        const leaveDate = targetLeave.fromDate;
        const existingAtt = updatedAttendance.find((a) => a.date === leaveDate && a.employeeId === targetLeave.employeeId);
        if (existingAtt) {
          updatedAttendance = updatedAttendance.map((a) =>
            a.id === existingAtt.id ? { ...a, status: 'Leave', remarks: `Approved ${targetLeave.leaveType}` } : a
          );
        } else {
          const newLeaveAtt = {
            id: `ATT-${leaveDate.replace(/-/g, '')}-${targetLeave.employeeId}`,
            date: leaveDate,
            employeeId: targetLeave.employeeId,
            employeeName: targetLeave.employeeName,
            role: targetLeave.role,
            plant: targetLeave.plant,
            punchIn: null,
            punchOut: null,
            workingHours: 0,
            status: 'Leave',
            lateStatus: false,
            lateMinutes: 0,
            overtimeHours: 0,
            remarks: `Approved ${targetLeave.leaveType}`,
            selfieUrl: null,
            gpsLocation: null,
            geofenceStatus: 'N/A',
          };
          saveDocumentWithId(COLLECTIONS.ATTENDANCE, newLeaveAtt.id, newLeaveAtt).catch(() => {});
          updatedAttendance.unshift(newLeaveAtt);
        }
      }

      return {
        ...prev,
        leaves: updatedLeaves,
        attendance: updatedAttendance,
      };
    });

    addAuditLog(`Reviewed Leave Application (${id})`, 'Leave Management', `Decision: ${status} by ${reviewerName}`);
    addNotification({
      title: `Leave ${status}`,
      desc: `Leave application for ${targetLeave?.employeeName} was ${status.toLowerCase()}.`,
      type: status === 'Approved' ? 'success' : 'urgent',
      category: 'leave',
    });
  };

  const updateLeave = (id, fields) => {
    updateDocument(COLLECTIONS.LEAVES, id, fields).catch(() => {});

    setData((prev) => ({
      ...prev,
      leaves: prev.leaves.map((l) => (l.id === id ? { ...l, ...fields } : l)),
    }));
    addAuditLog(`Updated Leave (${id})`, 'Leave Management', `Parameters updated.`);
  };

  const deleteLeave = async (id) => {
    try {
      await removeDocument(COLLECTIONS.LEAVES, id);
    } catch (err) {
      console.error(`Error deleting leave ${id}:`, err);
    }

    setData((prev) => {
      const nextLeaves = prev.leaves.filter((l) => l.id !== id);
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.leaves = nextLeaves;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {
        console.error('Failed to update local storage on leave delete:', err);
      }
      return {
        ...prev,
        leaves: nextLeaves,
      };
    });
    addAuditLog(`Deleted Leave (${id})`, 'Leave Management', `Record removed.`);
  };

  /* -------------------------------------------------------------
   * 6. ADVANCE MANAGEMENT
   * ------------------------------------------------------------- */
  const recordAdvance = (advData) => {
    const emp = data.employees.find((e) => e.id === advData.employeeId);
    const amount = Number(advData.advanceAmount);
    if (!amount || amount <= 0) throw new Error('Please enter a valid advance amount (greater than 0).');
    if (!advData.employeeId) throw new Error('Please select an employee.');

    const advDate = advData.date || advData.requestDate || getLocalIstDateStr();
    const initialStatus = advData.status || 'Approved';
    const approvedAmt = initialStatus === 'Approved' ? amount : (advData.approvedAmount ? Number(advData.approvedAmount) : 0);
    const initialBalance = approvedAmt > 0 ? approvedAmt : amount;

    const newAdvance = {
      id: advData.id || `ADV-${Date.now()}`,
      employeeId: advData.employeeId,
      employeeName: emp?.name || advData.employeeName || advData.employeeId,
      role: emp?.role || advData.role || 'Staff',
      plant: emp?.plant || advData.plant || 'Main Plant Unit #01',
      advanceAmount: amount,
      approvedAmount: approvedAmt,
      recoveredAmount: Number(advData.recoveredAmount) || 0,
      balance: initialBalance,
      date: advDate,
      requestDate: advDate,
      reason: advData.reason || advData.description || 'Employee salary advance',
      monthlyDeduction: Number(advData.monthlyDeduction) > 0 ? Number(advData.monthlyDeduction) : initialBalance,
      status: initialStatus,
      repaymentHistory: Array.isArray(advData.repaymentHistory) ? advData.repaymentHistory : [],
      remarks: advData.remarks || `Advance recorded by ${user?.name || 'Authorized Staff'}`,
      reviewedBy: user?.name ? `${user.name} (${user.role})` : 'Authorized Staff',
    };

    saveDocumentWithId(COLLECTIONS.ADVANCES, newAdvance.id, newAdvance).catch((err) => {
      console.warn('Firestore advance record notice:', err.message);
    });

    setData((prev) => {
      const nextAdvances = [newAdvance, ...prev.advances];
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.advances = nextAdvances;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {
        console.error('Failed to update local storage on advance save:', err);
      }
      return {
        ...prev,
        advances: nextAdvances,
      };
    });

    addAuditLog(`Recorded Salary Advance`, 'Advance Management', `${newAdvance.employeeName} - ₹ ${amount.toLocaleString('en-IN')}`);
    addNotification({
      title: 'Salary Advance Recorded',
      desc: `Salary advance of ₹ ${amount.toLocaleString('en-IN')} recorded for ${newAdvance.employeeName}.`,
      type: 'info',
      category: 'advance',
    });

    return newAdvance;
  };

  const requestAdvance = (advData) => {
    // If called by an authorized user without status specified, record as Approved directly
    const isAuthUser = user?.role === 'Admin' || user?.role === 'Accountant' || user?.role === 'Plant Manager' || user?.role === 'Owner / Director';
    return recordAdvance({
      ...advData,
      status: advData.status || (isAuthUser ? 'Approved' : 'Pending'),
    });
  };

  const reviewAdvance = (id, status, approvedAmount = null, reviewerUser = null) => {
    const reviewerName = reviewerUser ? `${reviewerUser.name} (${reviewerUser.role})` : user?.name || 'Accountant';
    const targetAdv = data.advances.find((a) => a.id === id);
    const appAmt = status === 'Approved' ? (approvedAmount !== null ? Number(approvedAmount) : (targetAdv?.advanceAmount || 0)) : 0;

    const updatedFields = {
      status,
      approvedAmount: appAmt,
      balance: Math.max(0, appAmt - (Number(targetAdv?.recoveredAmount) || 0)),
      remarks: status === 'Approved' ? `Approved for payroll deduction by ${reviewerName}` : 'Rejected',
      reviewedBy: reviewerName,
    };

    updateDocument(COLLECTIONS.ADVANCES, id, updatedFields).catch(() => {});

    setData((prev) => {
      const nextAdvances = prev.advances.map((a) => (a.id === id ? { ...a, ...updatedFields } : a));
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.advances = nextAdvances;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {}
      return {
        ...prev,
        advances: nextAdvances,
      };
    });

    addAuditLog(`Reviewed Advance (${id})`, 'Advance Management', `Decision: ${status} (₹ ${appAmt}) by ${reviewerName}`);
    addNotification({
      title: `Advance Request ${status}`,
      desc: `Advance request of ${targetAdv?.employeeName} was ${status.toLowerCase()} for ₹ ${appAmt.toLocaleString('en-IN')}.`,
      type: status === 'Approved' ? 'success' : 'urgent',
      category: 'advance',
    });
  };

  const updateAdvance = (id, fields) => {
    const target = data.advances.find((a) => a.id === id);
    const totalAmt = fields.approvedAmount !== undefined ? Number(fields.approvedAmount) : (fields.advanceAmount !== undefined ? Number(fields.advanceAmount) : (target?.approvedAmount || target?.advanceAmount || 0));
    const recAmt = fields.recoveredAmount !== undefined ? Number(fields.recoveredAmount) : (target?.recoveredAmount || 0);
    const newBal = Math.max(0, totalAmt - recAmt);
    const newStatus = fields.status || (newBal === 0 && recAmt > 0 ? 'Fully Recovered' : (recAmt > 0 ? 'Partially Recovered' : (target?.status || 'Approved')));

    const finalFields = {
      ...fields,
      balance: newBal,
      status: newStatus,
    };

    updateDocument(COLLECTIONS.ADVANCES, id, finalFields).catch(() => {});

    setData((prev) => {
      const nextAdvances = prev.advances.map((a) => (a.id === id ? { ...a, ...finalFields } : a));
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.advances = nextAdvances;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {}
      return {
        ...prev,
        advances: nextAdvances,
      };
    });
    addAuditLog(`Updated Advance (${id})`, 'Advance Management', `Parameters updated.`);
  };

  const deleteAdvance = async (id) => {
    try {
      await removeDocument(COLLECTIONS.ADVANCES, id);
    } catch (err) {
      console.error(`Error deleting advance ${id}:`, err);
    }

    setData((prev) => {
      const nextAdvances = prev.advances.filter((a) => a.id !== id);
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.advances = nextAdvances;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {
        console.error('Failed to update local storage on advance delete:', err);
      }
      return {
        ...prev,
        advances: nextAdvances,
      };
    });
    addAuditLog(`Deleted Advance (${id})`, 'Advance Management', `Record removed.`);
  };

  /* -------------------------------------------------------------
   * 7. LOAN MANAGEMENT
   * ------------------------------------------------------------- */
  const recordLoan = (loanData) => {
    const emp = data.employees.find((e) => e.id === loanData.employeeId);
    const loanAmount = Number(loanData.loanAmount);
    if (!loanAmount || loanAmount <= 0) throw new Error('Please enter a valid loan amount (greater than 0).');
    if (!loanData.employeeId) throw new Error('Please select an employee.');

    let emiAmount = Number(loanData.monthlyEmi || loanData.emiAmount);
    let totalEmis = Number(loanData.totalEmis);

    if (emiAmount > 0) {
      totalEmis = totalEmis || Math.max(1, Math.ceil(loanAmount / emiAmount));
    } else if (totalEmis > 0) {
      emiAmount = Math.round(loanAmount / totalEmis);
    } else {
      totalEmis = 10;
      emiAmount = Math.round(loanAmount / 10);
    }

    // EMI must not exceed total loan amount
    emiAmount = Math.min(loanAmount, emiAmount);

    const startDate = loanData.startDate || loanData.loanDate || getLocalIstDateStr();
    const initialStatus = loanData.status || 'Active';

    const newLoan = {
      id: loanData.id || `LON-${Date.now()}`,
      employeeId: loanData.employeeId,
      employeeName: emp?.name || loanData.employeeName || loanData.employeeId,
      role: emp?.role || loanData.role || 'Staff',
      plant: emp?.plant || loanData.plant || 'Main Plant Unit #01',
      loanAmount,
      emiAmount,
      totalEmis,
      paidEmis: Number(loanData.paidEmis) || 0,
      remainingEmis: Number(loanData.remainingEmis) ?? totalEmis,
      amountRepaid: Number(loanData.amountRepaid) || 0,
      outstandingBalance: Number(loanData.outstandingBalance) ?? loanAmount,
      startDate,
      loanDate: startDate,
      reason: loanData.reason || loanData.description || 'Employee company loan assistance',
      status: initialStatus,
      repaymentHistory: Array.isArray(loanData.repaymentHistory) ? loanData.repaymentHistory : [],
      approvedBy: user?.name ? `${user.name} (${user.role})` : 'Authorized Staff',
    };

    saveDocumentWithId(COLLECTIONS.LOANS, newLoan.id, newLoan).catch((err) => {
      console.warn('Firestore loan record notice:', err.message);
    });

    setData((prev) => {
      const nextLoans = [newLoan, ...prev.loans];
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.loans = nextLoans;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {
        console.error('Failed to update local storage on loan save:', err);
      }
      return {
        ...prev,
        loans: nextLoans,
      };
    });

    addAuditLog(`Recorded Company Loan`, 'Loan Management', `${newLoan.employeeName} - ₹ ${loanAmount.toLocaleString('en-IN')}`);
    addNotification({
      title: 'Employee Loan Recorded',
      desc: `Company loan of ₹ ${loanAmount.toLocaleString('en-IN')} assigned to ${newLoan.employeeName} (EMI: ₹ ${emiAmount.toLocaleString('en-IN')}/mo).`,
      type: 'info',
      category: 'loan',
    });

    return newLoan;
  };

  const requestLoan = (loanData) => {
    const isAuthUser = user?.role === 'Admin' || user?.role === 'Accountant' || user?.role === 'Plant Manager' || user?.role === 'Owner / Director';
    return recordLoan({
      ...loanData,
      status: loanData.status || (isAuthUser ? 'Active' : 'Pending'),
    });
  };

  const reviewLoan = (id, status, reviewerUser = null) => {
    const reviewerName = reviewerUser ? `${reviewerUser.name} (${reviewerUser.role})` : user?.name || 'Director';
    const newStatus = status === 'Approved' ? 'Active' : 'Rejected';

    updateDocument(COLLECTIONS.LOANS, id, { status: newStatus, approvedBy: reviewerName }).catch(() => {});

    setData((prev) => {
      const nextLoans = prev.loans.map((l) => (l.id === id ? { ...l, status: newStatus, approvedBy: reviewerName } : l));
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.loans = nextLoans;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {}
      return {
        ...prev,
        loans: nextLoans,
      };
    });

    addAuditLog(`Reviewed Employee Loan (${id})`, 'Loan Management', `Status set to ${status} by ${reviewerName}`);
  };

  const updateLoan = (id, fields) => {
    const target = data.loans.find((l) => l.id === id);
    const loanAmt = fields.loanAmount !== undefined ? Number(fields.loanAmount) : (target?.loanAmount || 0);
    const emiAmt = fields.emiAmount !== undefined ? Number(fields.emiAmount) : (target?.emiAmount || 0);
    const totalEmis = fields.totalEmis !== undefined ? Number(fields.totalEmis) : (target?.totalEmis || 1);
    const paidEmis = fields.paidEmis !== undefined ? Number(fields.paidEmis) : (target?.paidEmis || 0);
    const amountRepaid = fields.amountRepaid !== undefined ? Number(fields.amountRepaid) : (paidEmis * emiAmt);
    const outBal = Math.max(0, loanAmt - amountRepaid);
    const remEmis = Math.max(0, totalEmis - paidEmis);
    const newStatus = fields.status || (outBal === 0 ? 'Closed' : 'Active');

    const finalFields = {
      ...fields,
      loanAmount: loanAmt,
      emiAmount: emiAmt,
      totalEmis,
      paidEmis,
      remainingEmis: remEmis,
      amountRepaid,
      outstandingBalance: outBal,
      status: newStatus,
    };

    updateDocument(COLLECTIONS.LOANS, id, finalFields).catch(() => {});

    setData((prev) => {
      const nextLoans = prev.loans.map((l) => (l.id === id ? { ...l, ...finalFields } : l));
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.loans = nextLoans;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {}
      return {
        ...prev,
        loans: nextLoans,
      };
    });
    addAuditLog(`Updated Loan (${id})`, 'Loan Management', `Parameters updated.`);
  };

  const deleteLoan = async (id) => {
    try {
      await removeDocument(COLLECTIONS.LOANS, id);
    } catch (err) {
      console.error(`Error deleting loan ${id}:`, err);
    }

    setData((prev) => {
      const nextLoans = prev.loans.filter((l) => l.id !== id);
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.loans = nextLoans;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {
        console.error('Failed to update local storage on loan delete:', err);
      }
      return {
        ...prev,
        loans: nextLoans,
      };
    });
    addAuditLog(`Deleted Loan (${id})`, 'Loan Management', `Record removed.`);
  };

  /* -------------------------------------------------------------
   * 8. PAYROLL PREPARATION ENGINE
   * Pure operational computation without mock seeds.
   * ------------------------------------------------------------- */
  const generatePayroll = (monthYear = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' })) => {
    const workingDaysStandard = data.hrSettings.monthlyWorkingDays || 26;
    const standardHours = data.hrSettings.standardWorkingHours || 8;
    const otMultiplier = data.hrSettings.otMultiplier || 1.5;

    const computedRecords = data.employees
      .filter((e) => e.status !== 'Resigned')
      .map((emp) => {
        // Actual attendance stats without dummy seeds
        const empAtt = data.attendance.filter((a) => a.employeeId === emp.id);
        const presentCount = empAtt.filter((a) => a.status === 'Present').length;
        const halfDayCount = empAtt.filter((a) => a.status === 'Half Day').length;
        const presentDays = presentCount + halfDayCount * 0.5;
        const leaveDays = data.leaves
          .filter((l) => l.employeeId === emp.id && l.status === 'Approved')
          .reduce((sum, l) => sum + (Number(l.days) || 0), 0);

        const absentDays = Math.max(0, workingDaysStandard - (presentDays + leaveDays));

        // Actual recorded overtime without fake seed
        const overtimeHours = empAtt.reduce((sum, a) => sum + (Number(a.overtimeHours) || 0), 0);

        // Daily & Hourly Rates
        const basicSalary = Number(emp.salary) || 0;
        const dailyRate = workingDaysStandard > 0 ? basicSalary / workingDaysStandard : 0;
        const hourlyRate = standardHours > 0 ? dailyRate / standardHours : 0;
        const otAmount = Math.round(overtimeHours * hourlyRate * otMultiplier);

        // Earned Basic
        const payableDays = Math.min(workingDaysStandard, presentDays + leaveDays);
        const earnedBasic = Math.round(dailyRate * payableDays);

        // 1. Fetch employee's outstanding advance balance & scheduled deduction
        const empAdvances = (data.advances || []).filter(
          (a) => a.employeeId === emp.id &&
                 (a.status === 'Approved' || a.status === 'Partially Recovered' || a.status === 'Active') &&
                 Number(a.balance) > 0
        );
        let scheduledAdvanceDeduction = 0;
        empAdvances.forEach((adv) => {
          const bal = Number(adv.balance) || 0;
          const monthlyDed = Number(adv.monthlyDeduction) > 0 ? Number(adv.monthlyDeduction) : bal;
          scheduledAdvanceDeduction += Math.min(bal, monthlyDed);
        });

        // 2. Fetch employee's scheduled monthly loan EMI
        const empLoans = (data.loans || []).filter(
          (l) => l.employeeId === emp.id &&
                 (l.status === 'Active' || l.status === 'Approved') &&
                 Number(l.outstandingBalance) > 0
        );
        let scheduledLoanEmi = 0;
        empLoans.forEach((loan) => {
          const outBal = Number(loan.outstandingBalance) || 0;
          const emi = Number(loan.emiAmount) || 0;
          scheduledLoanEmi += Math.min(outBal, emi);
        });

        // 3. Gross Earnings and Available Salary
        const allowances = 0;
        const otherDeductions = 0;
        const grossSalary = earnedBasic + otAmount + allowances;
        const availableSalary = Math.max(0, grossSalary - otherDeductions);
        const totalDesiredDeductions = scheduledAdvanceDeduction + scheduledLoanEmi;

        let advanceDeduction = scheduledAdvanceDeduction;
        let loanEmi = scheduledLoanEmi;
        let insufficientSalary = false;
        let insufficientSalaryWarning = '';

        // Safeguard: Check if salary is insufficient to cover advance & loan deductions
        if (totalDesiredDeductions > availableSalary) {
          insufficientSalary = true;
          insufficientSalaryWarning = `Employee gross earnings (₹ ${grossSalary.toLocaleString('en-IN')}) are insufficient for full deductions (Advance: ₹ ${scheduledAdvanceDeduction.toLocaleString('en-IN')}, Loan EMI: ₹ ${scheduledLoanEmi.toLocaleString('en-IN')}). Deductions capped to prevent negative salary.`;
          if (availableSalary <= 0) {
            advanceDeduction = 0;
            loanEmi = 0;
          } else {
            advanceDeduction = Math.min(scheduledAdvanceDeduction, availableSalary);
            loanEmi = Math.min(scheduledLoanEmi, Math.max(0, availableSalary - advanceDeduction));
          }
        }

        // 4. Formula: Total Deduction = Advance Deduction + Loan EMI
        // Net Salary = Gross Salary - Total Deduction - Other Existing Deductions
        const totalDeductions = advanceDeduction + loanEmi + otherDeductions;
        const netPayable = Math.max(0, grossSalary - totalDeductions);

        // Check if an existing record for this month already exists to preserve approved status/id
        const existingRecord = (data.payrollRecords || []).find(
          (p) => p.monthYear === monthYear && p.employeeId === emp.id
        );

        return {
          id: existingRecord?.id || `PAY-${monthYear.replace(/\s+/g, '')}-${emp.id}`,
          monthYear,
          employeeId: emp.id,
          employeeName: emp.name,
          role: emp.role,
          department: emp.department,
          plant: emp.plant,
          basicSalary,
          workingDays: workingDaysStandard,
          presentDays,
          leaveDays,
          absentDays,
          overtimeHours,
          overtimeRate: Math.round(hourlyRate * otMultiplier),
          otAmount,
          allowances,
          advanceDeduction,
          loanEmi,
          otherDeductions,
          totalDeductions,
          earnedBasic,
          grossSalary,
          netPayable,
          insufficientSalary,
          insufficientSalaryWarning,
          deductionsApplied: existingRecord?.deductionsApplied || false,
          status: existingRecord?.status || 'Calculated',
          approvedBy: existingRecord?.approvedBy || null,
          approvedAt: existingRecord?.approvedAt || null,
        };
      });

    setData((prev) => {
      const otherMonthRecords = (prev.payrollRecords || []).filter((p) => p.monthYear !== monthYear);
      const nextPayroll = [...computedRecords, ...otherMonthRecords];
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.payrollRecords = nextPayroll;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {}
      return {
        ...prev,
        payrollRecords: nextPayroll,
      };
    });

    addAuditLog(`Calculated Payroll Sheet`, 'Payroll Preparation', `Generated ${computedRecords.length} payslips for ${monthYear}`);
    addNotification({
      title: 'Payroll Preparation Computed',
      desc: `Payroll calculated for ${computedRecords.length} active employees (${monthYear}). Ready for review.`,
      type: 'info',
      category: 'payroll',
    });

    return computedRecords;
  };

  const addPayrollRecord = (recordData) => {
    const basicSalary = Number(recordData.basicSalary) || 0;
    const workingDays = Number(recordData.workingDays) || 26;
    const presentDays = Number(recordData.presentDays) || 0;
    const leaveDays = Number(recordData.leaveDays) || 0;
    const overtimeHours = Number(recordData.overtimeHours) || 0;
    const hourlyRate = workingDays > 0 ? (basicSalary / workingDays) / 8 : 0;
    const overtimeRate = Number(recordData.overtimeRate) || Math.round(hourlyRate * 1.5);
    const otAmount = recordData.otAmount !== undefined ? Number(recordData.otAmount) : Math.round(overtimeHours * overtimeRate);
    const allowances = Number(recordData.allowances) || 0;
    const earnedBasic = recordData.earnedBasic !== undefined ? Number(recordData.earnedBasic) : Math.round((basicSalary / (workingDays || 1)) * Math.min(workingDays, presentDays + leaveDays));
    const grossSalary = recordData.grossSalary !== undefined ? Number(recordData.grossSalary) : (earnedBasic + otAmount + allowances);
    const advanceDeduction = Number(recordData.advanceDeduction) || 0;
    const loanEmi = Number(recordData.loanEmi) || 0;
    const otherDeductions = Number(recordData.otherDeductions) || 0;
    const totalDeductions = advanceDeduction + loanEmi + otherDeductions;
    const netPayable = recordData.netPayable !== undefined ? Number(recordData.netPayable) : Math.max(0, grossSalary - totalDeductions);

    const emp = data.employees.find((e) => e.id === recordData.employeeId);

    const newRecord = {
      id: recordData.id || `PAY-${(recordData.monthYear || 'Current').replace(/\s+/g, '')}-${recordData.employeeId}`,
      monthYear: recordData.monthYear || new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
      employeeId: recordData.employeeId,
      employeeName: emp?.name || recordData.employeeName || recordData.employeeId,
      role: emp?.role || recordData.role || 'Staff',
      department: emp?.department || recordData.department || 'Operations',
      plant: emp?.plant || recordData.plant || (data.plants && data.plants[0]?.name) || 'Central Plant',
      basicSalary,
      workingDays,
      presentDays,
      leaveDays,
      absentDays: Math.max(0, workingDays - (presentDays + leaveDays)),
      overtimeHours,
      overtimeRate,
      otAmount,
      allowances,
      advanceDeduction,
      loanEmi,
      otherDeductions,
      totalDeductions,
      earnedBasic,
      grossSalary,
      netPayable,
      insufficientSalary: totalDeductions > grossSalary,
      deductionsApplied: recordData.deductionsApplied || false,
      status: recordData.status || 'Calculated',
      approvedBy: recordData.approvedBy || null,
      approvedAt: recordData.approvedAt || null,
      remarks: recordData.remarks || '',
    };

    saveDocumentWithId(COLLECTIONS.PAYROLL, newRecord.id, newRecord).catch(() => {});

    setData((prev) => {
      const nextPayroll = [newRecord, ...prev.payrollRecords.filter((p) => p.id !== newRecord.id)];
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.payrollRecords = nextPayroll;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {}
      return {
        ...prev,
        payrollRecords: nextPayroll,
      };
    });

    addAuditLog(`Added Payroll Record`, 'Payroll Preparation', `Record for ${newRecord.employeeName} (${newRecord.monthYear})`);
    return newRecord;
  };

  const updatePayrollRecord = (id, fields) => {
    setData((prev) => {
      const nextPayroll = prev.payrollRecords.map((p) => {
        if (p.id !== id) return p;
        const merged = { ...p, ...fields };
        const basicSalary = Number(merged.basicSalary) || 0;
        const workingDays = Number(merged.workingDays) || 26;
        const presentDays = Number(merged.presentDays) || 0;
        const leaveDays = Number(merged.leaveDays) || 0;
        const overtimeHours = Number(merged.overtimeHours) || 0;
        const hourlyRate = workingDays > 0 ? (basicSalary / workingDays) / 8 : 0;
        const overtimeRate = Number(merged.overtimeRate) || Math.round(hourlyRate * 1.5);
        const otAmount = fields.otAmount !== undefined ? Number(fields.otAmount) : Math.round(overtimeHours * overtimeRate);
        const allowances = Number(merged.allowances) || 0;
        const earnedBasic = fields.earnedBasic !== undefined ? Number(fields.earnedBasic) : Math.round((basicSalary / (workingDays || 1)) * Math.min(workingDays, presentDays + leaveDays));
        const grossSalary = fields.grossSalary !== undefined ? Number(fields.grossSalary) : (earnedBasic + otAmount + allowances);
        const advanceDeduction = Number(merged.advanceDeduction) || 0;
        const loanEmi = Number(merged.loanEmi) || 0;
        const otherDeductions = Number(merged.otherDeductions) || 0;
        const totalDeductions = advanceDeduction + loanEmi + otherDeductions;
        const netPayable = fields.netPayable !== undefined ? Number(fields.netPayable) : Math.max(0, grossSalary - totalDeductions);

        const updated = {
          ...merged,
          basicSalary,
          workingDays,
          presentDays,
          leaveDays,
          absentDays: Math.max(0, workingDays - (presentDays + leaveDays)),
          overtimeHours,
          overtimeRate,
          otAmount,
          allowances,
          advanceDeduction,
          loanEmi,
          otherDeductions,
          totalDeductions,
          earnedBasic,
          grossSalary,
          netPayable,
          insufficientSalary: totalDeductions > grossSalary,
        };

        updateDocument(COLLECTIONS.PAYROLL, id, updated).catch(() => {});
        return updated;
      });

      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.payrollRecords = nextPayroll;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {}

      return {
        ...prev,
        payrollRecords: nextPayroll,
      };
    });

    addAuditLog(`Updated Payroll Record (${id})`, 'Payroll Preparation', `Record parameters updated`);
  };

  const deletePayrollRecord = async (id) => {
    try {
      await removeDocument(COLLECTIONS.PAYROLL, id);
    } catch (err) {
      console.warn(`Firestore payroll record delete notice:`, err.message);
    }

    setData((prev) => {
      const targetRecord = prev.payrollRecords.find((p) => p.id === id);
      let updatedAdvances = [...prev.advances];
      let updatedLoans = [...prev.loans];

      // If the deleted record had deductions already applied, reverse them safely!
      if (targetRecord && targetRecord.deductionsApplied) {
        if (targetRecord.advanceDeduction > 0) {
          updatedAdvances = updatedAdvances.map((adv) => {
            if (adv.employeeId === targetRecord.employeeId) {
              const histEntry = (adv.repaymentHistory || []).find((h) => h.payrollId === id || h.monthYear === targetRecord.monthYear);
              if (histEntry) {
                const restoredAmt = Number(histEntry.amount) || 0;
                const newRec = Math.max(0, (Number(adv.recoveredAmount) || 0) - restoredAmt);
                const newBal = (Number(adv.balance) || 0) + restoredAmt;
                const newHist = (adv.repaymentHistory || []).filter((h) => h !== histEntry);
                const updatedAdv = {
                  ...adv,
                  recoveredAmount: newRec,
                  balance: newBal,
                  status: newRec === 0 ? 'Approved' : 'Partially Recovered',
                  repaymentHistory: newHist,
                };
                updateDocument(COLLECTIONS.ADVANCES, adv.id, updatedAdv).catch(() => {});
                return updatedAdv;
              }
            }
            return adv;
          });
        }

        if (targetRecord.loanEmi > 0) {
          updatedLoans = updatedLoans.map((l) => {
            if (l.employeeId === targetRecord.employeeId) {
              const histEntry = (l.repaymentHistory || []).find((h) => h.payrollId === id || h.monthYear === targetRecord.monthYear);
              if (histEntry) {
                const restoredAmt = Number(histEntry.amount) || 0;
                const newRepaid = Math.max(0, (Number(l.amountRepaid) || 0) - restoredAmt);
                const newPaidEmis = Math.max(0, (Number(l.paidEmis) || 1) - 1);
                const newRemaining = Math.min(Number(l.totalEmis) || 1, (Number(l.remainingEmis) || 0) + 1);
                const newBal = (Number(l.outstandingBalance) || 0) + restoredAmt;
                const newHist = (l.repaymentHistory || []).filter((h) => h !== histEntry);
                const updatedLoan = {
                  ...l,
                  amountRepaid: newRepaid,
                  paidEmis: newPaidEmis,
                  remainingEmis: newRemaining,
                  outstandingBalance: newBal,
                  status: 'Active',
                  repaymentHistory: newHist,
                };
                updateDocument(COLLECTIONS.LOANS, l.id, updatedLoan).catch(() => {});
                return updatedLoan;
              }
            }
            return l;
          });
        }
      }

      const nextPayroll = prev.payrollRecords.filter((p) => p.id !== id);
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.payrollRecords = nextPayroll;
        stored.advances = updatedAdvances;
        stored.loans = updatedLoans;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {
        console.error('Failed to update local storage on payroll delete:', err);
      }
      return {
        ...prev,
        payrollRecords: nextPayroll,
        advances: updatedAdvances,
        loans: updatedLoans,
      };
    });
    addAuditLog(`Deleted Payroll Record (${id})`, 'Payroll Preparation', `Record removed.`);
  };

  const approvePayroll = (monthYear, approverUser = null) => {
    const approverName = approverUser ? `${approverUser.name} (${approverUser.role})` : user?.name || 'Accountant';

    setData((prev) => {
      let updatedAdvances = [...prev.advances];
      let updatedLoans = [...prev.loans];

      // Mark payroll approved and apply deductions strictly only to unapplied records
      const updatedPayroll = prev.payrollRecords.map((p) => {
        if (p.monthYear !== monthYear) return p;

        // Prevent duplicate repayments if the same payroll is processed again
        if (p.deductionsApplied) {
          return {
            ...p,
            status: 'Approved',
            approvedBy: approverName,
            approvedAt: p.approvedAt || new Date().toISOString(),
          };
        }

        // Apply advance deduction to employee's active advances
        if (Number(p.advanceDeduction) > 0) {
          let remDeduct = Number(p.advanceDeduction);
          updatedAdvances = updatedAdvances.map((adv) => {
            if (adv.employeeId === p.employeeId && Number(adv.balance) > 0 && remDeduct > 0) {
              const deductThis = Math.min(Number(adv.balance), remDeduct);
              remDeduct -= deductThis;
              const newRecovered = (Number(adv.recoveredAmount) || 0) + deductThis;
              const newBalance = Math.max(0, (Number(adv.balance) || 0) - deductThis);
              const historyEntry = {
                id: `REPAY-ADV-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
                date: getLocalIstDateStr(),
                payrollId: p.id,
                monthYear,
                amount: deductThis,
                balanceAfter: newBalance,
                type: 'Payroll Deduction',
                notes: `Advance deduction for ${monthYear}`,
              };
              const updatedAdv = {
                ...adv,
                recoveredAmount: newRecovered,
                balance: newBalance,
                status: newBalance === 0 ? 'Fully Recovered' : 'Partially Recovered',
                repaymentHistory: [historyEntry, ...(adv.repaymentHistory || [])],
              };
              updateDocument(COLLECTIONS.ADVANCES, adv.id, updatedAdv).catch(() => {});
              return updatedAdv;
            }
            return adv;
          });
        }

        // Apply loan EMI to employee's active loans
        if (Number(p.loanEmi) > 0) {
          let remEmiDeduct = Number(p.loanEmi);
          updatedLoans = updatedLoans.map((l) => {
            if (l.employeeId === p.employeeId && (l.status === 'Active' || l.status === 'Approved') && Number(l.outstandingBalance) > 0 && remEmiDeduct > 0) {
              const deductThis = Math.min(Number(l.outstandingBalance), remEmiDeduct);
              remEmiDeduct -= deductThis;
              const newPaid = (Number(l.paidEmis) || 0) + 1;
              const newRemaining = Math.max(0, (Number(l.totalEmis) || 1) - newPaid);
              const newAmountRepaid = (Number(l.amountRepaid) || 0) + deductThis;
              const newBalance = Math.max(0, (Number(l.outstandingBalance) || 0) - deductThis);
              const historyEntry = {
                id: `REPAY-LON-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
                date: getLocalIstDateStr(),
                payrollId: p.id,
                monthYear,
                amount: deductThis,
                balanceAfter: newBalance,
                emiNumber: newPaid,
                type: 'Payroll EMI',
                notes: `EMI #${newPaid} deducted via payroll for ${monthYear}`,
              };
              const updatedLoan = {
                ...l,
                paidEmis: newPaid,
                remainingEmis: newRemaining,
                amountRepaid: newAmountRepaid,
                outstandingBalance: newBalance,
                status: newBalance === 0 ? 'Closed' : 'Active',
                repaymentHistory: [historyEntry, ...(l.repaymentHistory || [])],
              };
              updateDocument(COLLECTIONS.LOANS, l.id, updatedLoan).catch(() => {});
              return updatedLoan;
            }
            return l;
          });
        }

        const approvedRecord = {
          ...p,
          status: 'Approved',
          deductionsApplied: true,
          approvedBy: approverName,
          approvedAt: new Date().toISOString(),
        };

        saveDocumentWithId(COLLECTIONS.PAYROLL, p.id, approvedRecord).catch(() => {});
        return approvedRecord;
      });

      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.payrollRecords = updatedPayroll;
        stored.advances = updatedAdvances;
        stored.loans = updatedLoans;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {}

      return {
        ...prev,
        payrollRecords: updatedPayroll,
        advances: updatedAdvances,
        loans: updatedLoans,
      };
    });

    addAuditLog(`Approved Consolidated Payroll`, 'Payroll Preparation', `${monthYear} finalized and locked by ${approverName}`);
    addNotification({
      title: 'Payroll Approved & Locked',
      desc: `Consolidated payroll for ${monthYear} was approved by ${approverName}. Ledger deductions and repayments recorded.`,
      type: 'success',
      category: 'payroll',
    });
  };

  const reversePayroll = (monthYear, reverserUser = null) => {
    const reverserName = reverserUser ? `${reverserUser.name} (${reverserUser.role})` : user?.name || 'Accountant';

    setData((prev) => {
      let updatedAdvances = [...prev.advances];
      let updatedLoans = [...prev.loans];

      // Revert advance and loan deductions for records of this monthYear
      const updatedPayroll = prev.payrollRecords.map((p) => {
        if (p.monthYear !== monthYear) return p;

        if (p.deductionsApplied) {
          // Revert advance deduction
          if (Number(p.advanceDeduction) > 0) {
            updatedAdvances = updatedAdvances.map((adv) => {
              if (adv.employeeId === p.employeeId) {
                const histEntry = (adv.repaymentHistory || []).find((h) => h.payrollId === p.id || h.monthYear === monthYear);
                if (histEntry) {
                  const restoredAmt = Number(histEntry.amount) || 0;
                  const newRec = Math.max(0, (Number(adv.recoveredAmount) || 0) - restoredAmt);
                  const newBal = (Number(adv.balance) || 0) + restoredAmt;
                  const newHist = (adv.repaymentHistory || []).filter((h) => h !== histEntry);
                  const updatedAdv = {
                    ...adv,
                    recoveredAmount: newRec,
                    balance: newBal,
                    status: newRec === 0 ? 'Approved' : 'Partially Recovered',
                    repaymentHistory: newHist,
                  };
                  updateDocument(COLLECTIONS.ADVANCES, adv.id, updatedAdv).catch(() => {});
                  return updatedAdv;
                }
              }
              return adv;
            });
          }

          // Revert loan deduction
          if (Number(p.loanEmi) > 0) {
            updatedLoans = updatedLoans.map((l) => {
              if (l.employeeId === p.employeeId) {
                const histEntry = (l.repaymentHistory || []).find((h) => h.payrollId === p.id || h.monthYear === monthYear);
                if (histEntry) {
                  const restoredAmt = Number(histEntry.amount) || 0;
                  const newRepaid = Math.max(0, (Number(l.amountRepaid) || 0) - restoredAmt);
                  const newPaidEmis = Math.max(0, (Number(l.paidEmis) || 1) - 1);
                  const newRemaining = Math.min(Number(l.totalEmis) || 1, (Number(l.remainingEmis) || 0) + 1);
                  const newBal = (Number(l.outstandingBalance) || 0) + restoredAmt;
                  const newHist = (l.repaymentHistory || []).filter((h) => h !== histEntry);
                  const updatedLoan = {
                    ...l,
                    amountRepaid: newRepaid,
                    paidEmis: newPaidEmis,
                    remainingEmis: newRemaining,
                    outstandingBalance: newBal,
                    status: 'Active',
                    repaymentHistory: newHist,
                  };
                  updateDocument(COLLECTIONS.LOANS, l.id, updatedLoan).catch(() => {});
                  return updatedLoan;
                }
              }
              return l;
            });
          }
        }

        const reversedRecord = {
          ...p,
          status: 'Calculated',
          deductionsApplied: false,
          approvedBy: null,
          approvedAt: null,
        };
        updateDocument(COLLECTIONS.PAYROLL, p.id, reversedRecord).catch(() => {});
        return reversedRecord;
      });

      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.payrollRecords = updatedPayroll;
        stored.advances = updatedAdvances;
        stored.loans = updatedLoans;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {}

      return {
        ...prev,
        payrollRecords: updatedPayroll,
        advances: updatedAdvances,
        loans: updatedLoans,
      };
    });

    addAuditLog(`Reversed Consolidated Payroll`, 'Payroll Preparation', `${monthYear} unlocked and deductions rolled back by ${reverserName}`);
    addNotification({
      title: 'Payroll Reversed & Unlocked',
      desc: `Payroll for ${monthYear} was unlocked by ${reverserName}. Deductions and repayment balances restored.`,
      type: 'warning',
      category: 'payroll',
    });
  };

  /* -------------------------------------------------------------
   * 9. UNIVERSAL APPROVALS HUB
   * ------------------------------------------------------------- */
  const pendingApprovals = useMemo(() => {
    const map = new Map();

    const addItem = (item, dedupeKey) => {
      if (!map.has(dedupeKey)) {
        map.set(dedupeKey, item);
      } else {
        const existing = map.get(dedupeKey);
        map.set(dedupeKey, { ...existing, ...item });
      }
    };

    // Leaves
    (data.leaves || [])
      .filter((l) => l.status === 'Pending')
      .forEach((l) => {
        const empId = (l.employeeId || '').toString().trim().toUpperCase();
        const key = l.id || `leave_${empId}_${l.fromDate}_${l.toDate}`;
        addItem({
          id: l.id,
          type: 'Leave Application',
          requester: l.employeeName,
          employeeId: l.employeeId,
          date: l.appliedDate,
          details: `${l.leaveType} (${l.days} Days: ${l.fromDate} to ${l.toDate}) - ${l.reason}`,
          status: 'Pending',
          category: 'leave',
        }, key);
      });

    // Advances
    (data.advances || [])
      .filter((a) => a.status === 'Pending')
      .forEach((a) => {
        const empId = (a.employeeId || '').toString().trim().toUpperCase();
        const aDate = a.requestDate || a.date;
        const key = a.id || `advance_${empId}_${aDate}_${a.advanceAmount}`;
        addItem({
          id: a.id,
          type: 'Salary Advance',
          requester: a.employeeName,
          employeeId: a.employeeId,
          date: aDate,
          details: `Requested: ₹ ${Number(a.advanceAmount).toLocaleString('en-IN')} - ${a.reason}`,
          status: 'Pending',
          category: 'advance',
        }, key);
      });

    // Daily Work
    (data.dailyWork || [])
      .filter((w) => w.status === 'Submitted')
      .forEach((w) => {
        const empId = (w.employeeId || '').toString().trim().toUpperCase();
        const key = `work_${empId}_${w.date}`;
        addItem({
          id: w.id,
          type: 'Daily Work Log',
          requester: w.employeeName,
          employeeId: w.employeeId,
          date: w.date,
          details: `${w.workType} (${w.hoursWorked} hrs) - ${w.workDescription}`,
          status: 'Pending',
          category: 'work',
        }, key);
      });

    // Loans
    (data.loans || [])
      .filter((l) => l.status === 'Pending')
      .forEach((l) => {
        const empId = (l.employeeId || '').toString().trim().toUpperCase();
        const key = l.id || `loan_${empId}_${l.loanDate}_${l.loanAmount}`;
        addItem({
          id: l.id,
          type: 'Company Loan',
          requester: l.employeeName,
          employeeId: l.employeeId,
          date: l.loanDate,
          details: `Loan: ₹ ${Number(l.loanAmount).toLocaleString('en-IN')} (${l.totalEmis} EMIs of ₹ ${Number(l.emiAmount).toLocaleString('en-IN')}) - ${l.reason}`,
          status: 'Pending',
          category: 'loan',
        }, key);
      });

    // Employee Registrations awaiting Admin verification
    (data.employees || [])
      .filter((e) => e.status === EMPLOYEE_STATUS.PENDING_APPROVAL)
      .forEach((e) => {
        const empKey = (e.employeeId || e.id || e.email || e.mobile || e.name || '').toString().trim().toUpperCase();
        const key = `registration_${empKey}`;
        addItem({
          id: e.id,
          type: 'Employee Verification',
          requester: e.name,
          employeeId: e.id,
          date: e.registeredAt ? getLocalIstDateStr(e.registeredAt) : getLocalIstDateStr(),
          details: `Role: ${e.role} | Plant: ${e.plant || 'Unassigned'} | Mobile: ${e.mobile || e.registeredMobile} | Email: ${e.email || e.registeredEmail}`,
          status: 'Pending Approval',
          category: 'registration',
          employee: e,
        }, key);
      });

    return Array.from(map.values());
  }, [data.leaves, data.advances, data.dailyWork, data.loans, data.employees]);

  const approveRequest = (category, id, action, remarks = '') => {
    if (category === 'registration') {
      if (action === 'Approved') {
        approveEmployeeRegistration(id);
      } else {
        rejectEmployeeRegistration(id, remarks || 'Verification rejected by Admin');
      }
    } else if (category === 'leave') {
      reviewLeave(id, action, remarks, user);
    } else if (category === 'advance') {
      reviewAdvance(id, action, null, user);
    } else if (category === 'work') {
      reviewDailyWork(id, action, remarks, user);
    } else if (category === 'loan') {
      reviewLoan(id, action, user);
    }
  };

  /* -------------------------------------------------------------
   * 10. EMPLOYEE DOCUMENTS
   * ------------------------------------------------------------- */
  const addDocument = async (docData) => {
    const emp = (data.employees || []).find((e) => e.id === docData.employeeId);
    const newDoc = {
      id: docData.id || `DOC-${Date.now()}`,
      employeeId: docData.employeeId,
      employeeName: emp?.name || docData.employeeName || 'Staff Member',
      documentType: docData.documentType,
      documentNumber: docData.documentNumber || 'N/A',
      uploadDate: getLocalIstDateStr(),
      expiryDate: docData.expiryDate || null,
      status: docData.status || 'Available',
      fileSize: docData.fileSize || 'Unknown Size',
      storagePath: docData.storagePath || null,
      downloadUrl: docData.downloadUrl || null,
      originalFileName: docData.originalFileName || null,
    };

    try {
      await saveDocumentWithId(COLLECTIONS.DOCUMENTS, newDoc.id, newDoc);
    } catch (err) {
      console.error('Firestore document metadata write failed:', err);
      throw new Error(`Failed to save document metadata in database: ${err.message}`);
    }

    setData((prev) => ({
      ...prev,
      documents: [newDoc, ...prev.documents],
    }));
    addAuditLog(`Uploaded Employee Document`, 'Employee Documents', `${emp?.name || docData.employeeId}: ${newDoc.documentType}`);
    return newDoc;
  };

  const deleteDocument = async (id) => {
    const targetDoc = (data.documents || []).find((d) => d.id === id);
    if (!targetDoc) {
      throw new Error(`Document record "${id}" was not found.`);
    }

    // Role check: Only Admin, Director, or HR Manager/Executive can delete confidential personnel documents
    const currentUserRole = user?.role || '';
    const isAuthorized = 
      currentUserRole === 'Admin' ||
      currentUserRole === 'Owner / Director' ||
      currentUserRole === 'HR Manager' ||
      currentUserRole === 'HR Executive' ||
      user?.email === 'smconcretech@gmail.com';

    if (!isAuthorized) {
      throw new Error('Permission denied. Only Administrators and HR personnel are authorized to delete employee documents.');
    }

    // 1. Delete binary from Firebase Cloud Storage
    if (targetDoc.storagePath) {
      try {
        await deleteEmployeeDocumentFile(targetDoc.storagePath);
      } catch (storageErr) {
        if (storageErr.code === 'storage/unauthorized') {
          throw new Error('Permission denied by Cloud Storage. You are not authorized to delete this file.');
        }
        throw new Error(`Cloud Storage file deletion failed: ${storageErr.message}`);
      }
    }

    // 2. Delete metadata record from Firestore
    try {
      await removeDocument(COLLECTIONS.DOCUMENTS, id);
    } catch (firestoreErr) {
      throw new Error(`Database record deletion failed: ${firestoreErr.message}`);
    }

    // 3. Update local state ONLY after backend operations succeed
    setData((prev) => {
      const nextDocs = prev.documents.filter((d) => d.id !== id);
      try {
        const key = `${STORAGE_WORKFORCE_KEY}_${activeCompanyId}`;
        const stored = JSON.parse(localStorage.getItem(key) || '{}');
        stored.documents = nextDocs;
        localStorage.setItem(key, JSON.stringify(stored));
      } catch (err) {
        console.error('Failed to update local storage on document delete:', err);
      }
      return {
        ...prev,
        documents: nextDocs,
      };
    });

    // 4. Record audit log on verified success
    addAuditLog(`Deleted Document (${id})`, 'Employee Documents', `Record "${targetDoc.documentType}" (${targetDoc.employeeName || targetDoc.employeeId}) removed.`);

    return { success: true };
  };

  /* -------------------------------------------------------------
   * 11. HR SETTINGS
   * ------------------------------------------------------------- */
  const updateHrSettings = (newSettings) => {
    saveDocumentWithId(COLLECTIONS.HR_SETTINGS, 'config', newSettings).catch(() => {});

    setData((prev) => ({
      ...prev,
      hrSettings: { ...prev.hrSettings, ...newSettings },
    }));
    addAuditLog(`Updated HR Parameters`, 'Settings', 'Workforce & Attendance configuration updated');
  };

  /* -------------------------------------------------------------
   * 12. 9-HOUR MISSED PUNCH-OUT & PAST-DAY INCOMPLETE MONITOR
   * ------------------------------------------------------------- */
  const notifiedMissedPunchIdsRef = useRef(new Set());

  useEffect(() => {
    const checkOverdueShifts = () => {
      const list = attendanceRef.current || [];
      if (list.length === 0) return;

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const todayStr = getLocalIstDateStr(nowMs);
      let notifiedStorage = {};
      try {
        notifiedStorage = JSON.parse(localStorage.getItem('rmc_missed_punch_notified_v1') || '{}');
      } catch {}

      const updatesToApply = [];

      list.forEach((rec) => {
        if (!rec || !rec.id || !rec.punchIn || rec.punchOut || rec.verifiedByAdmin) return;
        const recDate = rec.date || (rec.createdAt ? getLocalIstDateStr(rec.createdAt) : '');
        const isPastDate = Boolean(recDate && recDate < todayStr);
        const punchInMs = resolveAttendancePunchInMs(rec);
        const elapsedMs = punchInMs > 0 ? Math.max(0, nowMs - punchInMs) : 0;
        const isNineHoursElapsed = elapsedMs >= 9 * 3600 * 1000;

        if (!isPastDate && !isNineHoursElapsed) return;

        const targetStatus = isPastDate ? 'Incomplete' : (rec.status || 'Present');
        const targetCompletion = isPastDate
          ? 'Incomplete - Missed Punch Out'
          : '9h+ Elapsed — Punch-Out Pending';

        const needsFlagUpdate =
          !rec.incompleteFlag ||
          !rec.isIncomplete ||
          !rec.needsAdminVerification ||
          (isPastDate && rec.status !== 'Incomplete');

        if (needsFlagUpdate) {
          const patch = {
            incompleteFlag: true,
            isIncomplete: true,
            needsAdminVerification: true,
            missedPunchOutAt: rec.missedPunchOutAt || nowIso,
            reminderTriggeredAt: rec.reminderTriggeredAt || nowIso,
            status: targetStatus,
            completionStatus: targetCompletion,
            ...(isPastDate ? { workingHours: rec.workingHours ?? 0 } : {}),
            updatedAt: nowIso,
          };
          updatesToApply.push({ id: rec.id, patch, rec });
        }

        const notifKey = `${rec.id}_${isPastDate ? 'past' : '9h'}`;
        if (!notifiedMissedPunchIdsRef.current.has(notifKey) && !notifiedStorage[notifKey]) {
          notifiedMissedPunchIdsRef.current.add(notifKey);
          notifiedStorage[notifKey] = nowIso;
          try {
            localStorage.setItem('rmc_missed_punch_notified_v1', JSON.stringify(notifiedStorage));
          } catch {}

          addNotification({
            title: isPastDate ? 'Incomplete Shift — Missing Punch-Out' : '9-Hour Punch-Out Reminder & Flag',
            desc: `${rec.employeeName || rec.employeeId} (${rec.employeeId}) punched in on ${recDate || todayStr} at ${formatToIndian12Hr(rec.punchIn)} without punching out. Admin verification & manual punch-out needed.`,
            type: 'warning',
            category: 'attendance',
          });
        }
      });

      if (updatesToApply.length > 0) {
        const patchById = new Map(updatesToApply.map((u) => [u.id, u.patch]));
        attendanceRef.current = (attendanceRef.current || []).map((a) =>
          patchById.has(a.id) ? { ...a, ...patchById.get(a.id) } : a
        );
        setData((prev) => ({
          ...prev,
          attendance: (prev.attendance || []).map((a) =>
            patchById.has(a.id) ? { ...a, ...patchById.get(a.id) } : a
          ),
        }));
        updatesToApply.forEach(({ id, patch }) => {
          updateDocument(COLLECTIONS.ATTENDANCE, id, sanitizeForFirestore(patch)).catch(() => {});
        });
      }
    };

    checkOverdueShifts();
    const timer = setInterval(checkOverdueShifts, 60000);
    return () => clearInterval(timer);
  }, [data.attendance?.length, activeCompanyId]);

  const value = {
    // State
    companies,
    activeCompany,
    activeCompanyId,
    switchCompany,
    addCompany,
    updateCompany,
    updateCompanyLogo,
    removeCompany,
    employees: sanitizeEmployees(data.employees),
    shifts: data.shifts,
    plants: data.plants || MOCK_PLANTS,
    attendance: sanitizeAttendance(data.attendance),
    dailyWork: sanitizeDailyWork(data.dailyWork),
    leaves: sanitizeLeaves(data.leaves),
    advances: sanitizeAdvances(data.advances),
    loans: sanitizeLoans(data.loans),
    payrollRecords: data.payrollRecords,
    documents: data.documents,
    auditLogs: data.auditLogs,
    hrSettings: data.hrSettings,
    notifications: data.notifications,
    trips: data.trips || [],
    orders: data.orders || [],
    pendingApprovals,
    EMPLOYEE_STATUS,

    // Employee Actions & Registration Verification
    addEmployee,
    updateEmployee,
    setEmployeeStatus,
    deleteEmployee,
    registerEmployeeAccount,
    approveEmployeeRegistration,
    rejectEmployeeRegistration,

    // Driver Trips & Logistics (Task-Level Isolation)
    addTrip,
    updateTripMilestone,
    getDriverTrips,

    // Concrete Orders & Plant Scheduling
    createOrder,
    updateOrder,
    cancelOrder,

    // Plant Actions
    addPlant,
    updatePlant,
    deletePlant,

    // Shift Actions
    createShift,
    updateShift,
    deleteShift,
    assignShift,

    // Attendance Actions
    checkIn,
    checkOut,
    startBreak,
    resumeDuty,
    endBreak,
    verifyAndManualPunchOut,
    resetTodayAttendance,
    addAttendanceRecord,
    updateAttendanceRecord,
    deleteAttendanceRecord,
    clearEmployeeRouteStops,
    requestAttendanceCorrection,
    updateLiveEmployeeLocation,
    recordVisitedLocation,

    // Daily Work Actions
    submitDailyWork,
    updateDailyWork,
    deleteDailyWork,
    reviewDailyWork,

    // Leave Actions
    applyLeave,
    updateLeave,
    deleteLeave,
    reviewLeave,

    // Advance Actions
    recordAdvance,
    requestAdvance,
    updateAdvance,
    deleteAdvance,
    reviewAdvance,

    // Loan Actions
    recordLoan,
    requestLoan,
    updateLoan,
    deleteLoan,
    reviewLoan,

    // Payroll Actions
    generatePayroll,
    addPayrollRecord,
    updatePayrollRecord,
    deletePayrollRecord,
    approvePayroll,
    reversePayroll,

    // Approvals
    approveRequest,

    // Documents
    addDocument,
    deleteDocument,

    // Notifications & Logs
    markNotificationRead,
    clearNotifications,
    addAuditLog,
    addNotification,

    // Settings
    updateHrSettings,
  };

  return <WorkforceContext.Provider value={value}>{children}</WorkforceContext.Provider>;
};

export const useWorkforce = () => {
  const context = useContext(WorkforceContext);
  if (!context) {
    throw new Error('useWorkforce must be used within a WorkforceProvider');
  }
  return context;
};
