/**
 * Employee & Vehicle Route Travel Tracking Service
 * Tracks exact visited waypoints, route paths, timestamps, and locations traveled
 */

import { calculateDistanceMeters, resolveSangliLandmark } from '../utils/sangliGeofence.js';
import { filterGeographicOutliers, cleanRawRoutePipeline } from '../utils/routeCleanUtils.js';
import { getLocalIstDateStr } from '../utils/shiftUtils.js';
import { subscribeCloudStore, pushCloudStore } from './cloudSyncService.js';

export const ROUTE_HISTORY_STORAGE_KEY = 'rmc_employee_route_history_v2';

// Baseline Visited Route Waypoints (Clean operational state - strictly live GPS tracking)
export const DEFAULT_ROUTE_TRAILS = {
  driver: [],
  supervisor: [],
  qc: [],
  dispatcher: [],
  accountant: [],
  manager: [],
  default: []
};

/**
 * Retrieves all stored route histories (purges any legacy simulated stops)
 */
export function getAllRouteHistories() {
  try {
    const raw = localStorage.getItem(ROUTE_HISTORY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      let hasLegacyMocks = false;
      const cleaned = {};
      Object.keys(parsed).forEach((k) => {
        const isDis = k.toUpperCase().includes('DIS') || k.toUpperCase().includes('DISPATCH');
        const isSup = k.toUpperCase().includes('SS') || k.toUpperCase().includes('SUPERVISOR');
        const isAcc = k.toUpperCase().includes('ACC') || k.toUpperCase().includes('ACCOUNT');
        const list = parsed[k];
        if (Array.isArray(list)) {
          let filtered = list.filter((s) => {
            if (!s) return false;
            return (
              s.notes !== 'Formwork & reinforcement check' &&
              s.notes !== 'Batching 6.0 m³ M25 concrete loaded' &&
              s.title !== 'Plant HQ (Loading Bay)' &&
              s.title !== 'Godrej Green Acres Pier Site' &&
              !s.title?.includes('Sangli Plant Operational Zone') &&
              !s.title?.includes('Effotel')
            );
          });
          if (filtered.length !== list.length) {
            hasLegacyMocks = true;
          }
          if (filtered.length > 1) {
            const beforeOutlier = filtered.length;
            filtered = filterGeographicOutliers(filtered, 40000);
            if (filtered.length !== beforeOutlier) {
              hasLegacyMocks = true;
            }
          }
          if (filtered.length > 0) {
            cleaned[k] = filtered;
          }
        }
      });
      if (hasLegacyMocks) {
        localStorage.setItem(ROUTE_HISTORY_STORAGE_KEY, JSON.stringify(cleaned));
      }
      return cleaned;
    }
  } catch (err) {
    console.warn('Failed reading route history:', err);
  }
  return {};
}

/**
 * Saves all route histories (immediate local write + quota-safe debounced cloud sync)
 */
export function saveAllRouteHistories(data, immediate = false) {
  try {
    localStorage.setItem(ROUTE_HISTORY_STORAGE_KEY, JSON.stringify(data));
    // Breadcrumbs coalesce to at most 1 Firestore write every 120s instead of every 100m
    pushCloudStore(
      'cloud_employee_routes',
      ROUTE_HISTORY_STORAGE_KEY,
      data,
      immediate ? { immediate: true } : { debounceMs: 120000 }
    );
  } catch (err) {
    console.warn('Failed writing route history:', err);
  }
}

/**
 * Deletes all recorded route history for a given employee
 */
export function deleteEmployeeRouteHistory(empId) {
  if (!empId) return;
  const key = empId.toUpperCase();
  const allHistories = getAllRouteHistories();
  if (allHistories[key]) {
    delete allHistories[key];
    saveAllRouteHistories(allHistories, true);
  }
}

/**
 * Returns visited route waypoints, total km, and polyline points for an employee
 * Strictly real GPS data only — zero simulated dummy routes!
 */
export function getEmployeeRouteDetails(employee, liveGps = null) {
  if (!employee) return null;

  const empId = (employee.employeeId || employee.id || 'EMP-01').toUpperCase();
  const empRole = (employee.role || '').toLowerCase();
  const empName = (employee.name || '').toLowerCase();
  const isDis = empId.includes('DIS') || empRole.includes('dispatch') || empName.includes('dispatch');
  const isAcc = empId.includes('ACC') || empRole.includes('account') || empName.includes('accountant');
  const isQc = empId.includes('QC') || empRole.includes('qc') || empRole.includes('quality') || empName.includes('quality');

  const allHistories = getAllRouteHistories();

  let stops = [];

  // 1. If employee has recorded routeTrail in attendance record
  const attTrail = employee.routeTrail || employee.record?.routeTrail || [];
  const shiftDate = employee.record?.date || employee.date || getLocalIstDateStr();
  const rawResetAt = employee.routeResetAt || employee.record?.routeResetAt || null;
  const resetAtMs = typeof rawResetAt === 'number'
    ? rawResetAt
    : (rawResetAt ? Date.parse(rawResetAt) : 0);
  const isAfterReset = (pt) => {
    if (!Number.isFinite(resetAtMs) || resetAtMs <= 0) return true;
    const isPunchIn = pt && (pt.category === 'Punch-In Location' || pt.category === 'Punch In' || pt.status === 'Punch-In Station');
    if (isPunchIn) return true;
    const ptMs = typeof pt?.ts === 'number' && pt.ts > 0 ? pt.ts : (pt?.timestamp ? Date.parse(pt.timestamp) : 0);
    if (!Number.isFinite(ptMs) || ptMs <= 0) return true;
    return ptMs > resetAtMs;
  };

  if (Array.isArray(attTrail) && attTrail.length > 0) {
    stops = attTrail.filter(isAfterReset).map((s, idx) => ({ ...s, stopNo: idx + 1 }));
  } else if (allHistories[empId] && Array.isArray(allHistories[empId]) && allHistories[empId].length > 0) {
    stops = allHistories[empId].filter((s) => (!s?.date || s.date === shiftDate) && isAfterReset(s));
  }

  // 2. Identify punch-in coordinates
  const punchInGps = employee.gpsLocation || employee.record?.gpsLocation || null;
  // 2. Identify punch-in coordinates:
  // HIGHEST PRIORITY: If employee has actual punch-in GPS coordinates, ALWAYS use them!
  const hasRealPunchIn = punchInGps && punchInGps.lat && punchInGps.lng;
  const punchInTime = employee.punchIn || employee.record?.punchIn || '09:00 AM';

  if (hasRealPunchIn) {
    const pLat = Number(punchInGps.lat);
    const pLng = Number(punchInGps.lng);
    const landmark = resolveSangliLandmark(pLat, pLng);
    const resolvedTitle = punchInGps.landmarkName || landmark.landmarkName || 'Punch-In Station';
    const resolvedAddress = punchInGps.address || landmark.address || `${pLat.toFixed(4)}°N, ${pLng.toFixed(4)}°E`;

    // Purge stale cross-shift history from other locations (> 15 km from punch-in without intermediate continuity)
    if (stops.length > 1 && (!Array.isArray(attTrail) || attTrail.length === 0)) {
      const firstStopDist = calculateDistanceMeters(pLat, pLng, stops[0].lat, stops[0].lng);
      if (firstStopDist > 15000) {
        stops = [];
      }
    }

    if (stops.length === 0) {
      stops.push({
        stopNo: 1,
        title: resolvedTitle.startsWith('Punch-In') ? resolvedTitle : `Punch-In: ${resolvedTitle}`,
        category: 'Punch-In Location',
        address: resolvedAddress,
        time: punchInTime,
        lat: pLat,
        lng: pLng,
        status: 'Punch-In Station',
        distanceKm: 0.0,
        stayMinutes: null,
        notes: 'Verified biometric punch-in'
      });
    } else {
      stops[0] = {
        ...stops[0],
        title: resolvedTitle.startsWith('Punch-In') ? resolvedTitle : `Punch-In: ${resolvedTitle}`,
        category: stops[0].category || 'Punch-In Location',
        address: resolvedAddress,
        lat: pLat,
        lng: pLng,
        status: 'Punch-In Station'
      };
    }
  } else if (stops.length > 0 && stops[0].lat && stops[0].lng) {
    // Keep first recorded stop from route history
    stops[0].title = stops[0].title || 'Punch-In Station';
    stops[0].status = 'Punch-In Station';
  }

  // 3. Identify exit / current coordinates
  const exitGps = employee.exitGpsLocation || employee.record?.exitGpsLocation || (employee.punchOut && employee.lat && employee.lng ? { lat: employee.lat, lng: employee.lng, landmarkName: employee.geofenceStatus } : null);
  const punchOutTime = employee.punchOut || employee.record?.punchOut || null;

  if (exitGps && exitGps.lat && exitGps.lng) {
    let eLat = Number(exitGps.lat);
    let eLng = Number(exitGps.lng);
    const eLandmark = resolveSangliLandmark(eLat, eLng);
    const lastStop = stops[stops.length - 1];
    const distToLast = lastStop ? calculateDistanceMeters(lastStop.lat, lastStop.lng, eLat, eLng) : 999;

    if (distToLast > 10 || stops.length === 1) {
      stops.push({
        stopNo: stops.length + 1,
        title: exitGps.landmarkName || eLandmark.landmarkName || 'Punch-Out Station',
        category: 'Punch-Out Location',
        address: exitGps.address || eLandmark.address || `${eLat.toFixed(4)}°N, ${eLng.toFixed(4)}°E`,
        time: punchOutTime || 'Shift End',
        lat: eLat,
        lng: eLng,
        status: 'Punch-Out Station',
        distanceKm: 0.0,
        stayMinutes: null,
        notes: 'Verified punch-out location'
      });
    }
  } else {
    // Current live / last known position — only add if employee is STILL punched in (no punchOut)
    const isPunchedOut = Boolean(employee.punchOut || employee.record?.punchOut);
    if (!isPunchedOut) {
      // Strictly isolate viewer device GPS: only use liveGps if target is the active device user
      const useDeviceGps = Boolean(employee.isCurrentUser && liveGps?.active && liveGps?.lat && liveGps?.lng);
      const rawLat = useDeviceGps ? liveGps.lat : (employee.lat || employee.lastKnownLocation?.lat || employee.record?.lastKnownLocation?.lat);
      const rawLng = useDeviceGps ? liveGps.lng : (employee.lng || employee.lastKnownLocation?.lng || employee.record?.lastKnownLocation?.lng);

      // Only append a live stop if we have a REAL coordinate (not null/undefined)
      if (rawLat !== null && rawLat !== undefined && rawLng !== null && rawLng !== undefined) {
        const cLat = Number(rawLat);
        const cLng = Number(rawLng);
        if (!isNaN(cLat) && !isNaN(cLng) && cLat !== 0 && cLng !== 0) {
          const landmark = resolveSangliLandmark(cLat, cLng);
          const timeNow = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

          if (stops.length === 0) {
            stops.push({
              stopNo: 1,
              title: landmark.landmarkName || 'Current Location',
              category: 'Live Position',
              address: landmark.address || `${cLat.toFixed(4)}°N, ${cLng.toFixed(4)}°E`,
              time: timeNow,
              lat: cLat,
              lng: cLng,
              status: 'Current Location',
              distanceKm: 0.0,
              stayMinutes: null,
              notes: 'Real-time GPS coordinate fix'
            });
          } else {
            const lastStop = stops[stops.length - 1];
            const distToLast = lastStop ? calculateDistanceMeters(lastStop.lat, lastStop.lng, cLat, cLng) : 999;

            if (distToLast > 25) {
              stops.push({
                stopNo: stops.length + 1,
                title: landmark.landmarkName || 'Live GPS Location',
                category: 'Current Location',
                address: landmark.address || `${cLat.toFixed(4)}°N, ${cLng.toFixed(4)}°E`,
                time: timeNow,
                lat: cLat,
                lng: cLng,
                status: 'Current Stop',
                distanceKm: 0.0,
                stayMinutes: null,
                notes: 'Real-time GNSS coordinate fix'
              });
            }
          }
        }
      }
    }
  }

  // Fallback: If stops is still empty AND employee has a real GPS coordinate, nothing to show.
  // Do NOT insert a fake station-based stop — this was causing the 202 KM Pune route bug.
  // Only insert a "No GPS" placeholder, not a fake geographic point.
  if (stops.length === 0) {
    // Return empty route — the admin panel will show "No location data" instead of a fake route
    return {
      employeeId: empId,
      employeeName: employee.name,
      role: employee.role,
      stops: [],
      polylineCoords: [],
      totalDistanceKm: 0.0,
      visitedStopsCount: 0,
      currentLocation: null,
      googleMapsFullRouteUrl: null,
    };
  }

  // 4. Run full anti-spider, GPS spike filter, and stationary building dwell collapse pipeline
  if (stops.length > 1) {
    stops = cleanRawRoutePipeline(stops, { outlierMeters: 40000 });
  }

  // 5. Calculate accurate cumulative kilometer distances across all cleaned stops
  let cumulativeDist = 0.0;
  for (let i = 0; i < stops.length; i++) {
    stops[i].stopNo = i + 1;
    if (i === 0) {
      stops[i].distanceKm = 0.0;
      stops[i].legKm = 0.0;
    } else {
      const prev = stops[i - 1];
      const legDistMeters = calculateDistanceMeters(prev.lat, prev.lng, stops[i].lat, stops[i].lng);
      const legKm = Number((legDistMeters / 1000).toFixed(1));
      cumulativeDist += legDistMeters / 1000;
      stops[i].legKm = legKm;
      stops[i].distanceKm = Number(cumulativeDist.toFixed(1));
    }
  }

  // If stationary points collapsed to <= 2 building endpoints within 65m (never left building radius), treat as 0.0 km
  if (stops.length === 2) {
    const spanMeters = calculateDistanceMeters(stops[0].lat, stops[0].lng, stops[1].lat, stops[1].lng);
    if (spanMeters <= 65) {
      cumulativeDist = 0.0;
      stops[1].legKm = 0.0;
      stops[1].distanceKm = 0.0;
    }
  }

  const polylineCoords = stops.length >= 2 ? stops.map((s) => [Number(s.lat), Number(s.lng)]) : [];
  const cleanCumulativeKm = Number(cumulativeDist.toFixed(1));
  // Never fall back to stale raw recordedDistance when stationary points collapse to <= 1 stop or cleanCumulativeKm === 0
  const totalDistanceKm = (stops.length <= 1 || cleanCumulativeKm === 0)
    ? 0.0
    : cleanCumulativeKm;
  const visitedStopsCount = stops.filter((s) => s.status !== 'Current Stop' && s.status !== 'Current Location').length;

  return {
    employeeId: empId,
    employeeName: employee.name,
    role: employee.role,
    stops,
    polylineCoords,
    totalDistanceKm,
    visitedStopsCount,
    currentLocation: stops[stops.length - 1] || null,
    googleMapsFullRouteUrl: polylineCoords.length > 1
      ? `https://www.google.com/maps/dir/${polylineCoords.map(p => `${p[0]},${p[1]}`).join('/')}`
      : (stops.length > 0 ? `https://www.google.com/maps/search/?api=1&query=${stops[0].lat},${stops[0].lng}` : null)
  };
}

/**
 * Records a new coordinate breadcrumb for an employee
 */
export function recordEmployeeBreadcrumb(empId, lat, lng, optionalTitle = null) {
  if (!empId || !lat || !lng) return;
  const key = empId.toUpperCase();
  const todayStr = getLocalIstDateStr();
  const allHistories = getAllRouteHistories();
  // Scope local history strictly to the active date so yesterday's stops never bleed into today
  const existing = (allHistories[key] || []).filter((s) => !s?.date || s.date === todayStr);

  const nowMs = Date.now();
  const last = existing[existing.length - 1];
  if (last) {
    const dist = calculateDistanceMeters(last.lat, last.lng, lat, lng);
    if (dist < 150) {
      // Too close to last reading, ignore jitter
      return;
    }
    const lastTs = last.ts || (last.timestamp ? Date.parse(last.timestamp) : 0);
    if (dist > 30000) return;
    if (dist > 500 && lastTs > 0) {
      const secs = Math.abs(nowMs - lastTs) / 1000;
      if (secs > 0 && (dist / secs) * 3.6 > 140) return;
    }
  }

  const landmark = resolveSangliLandmark(lat, lng);
  const timeNow = new Date(nowMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const prevKm = last ? last.distanceKm : 0;
  const addKm = last ? Number((calculateDistanceMeters(last.lat, last.lng, lat, lng) / 1000).toFixed(1)) : 0;

  const newStop = {
    stopNo: existing.length + 1,
    date: todayStr,
    ts: nowMs,
    timestamp: new Date(nowMs).toISOString(),
    title: optionalTitle || landmark.landmarkName || 'Recorded Waypoint',
    category: existing.length === 0 ? 'Shift Start' : 'Transit Point',
    address: landmark.address || `${Number(lat).toFixed(4)}°N, ${Number(lng).toFixed(4)}°E`,
    time: timeNow,
    lat: Number(lat),
    lng: Number(lng),
    status: 'Visited',
    distanceKm: Number((prevKm + addKm).toFixed(1)),
    stayMinutes: null,
    notes: 'GPS telemetry verified'
  };

  allHistories[key] = [...existing, newStop];
  saveAllRouteHistories(allHistories);
}

/**
 * Appends a verified visited location after punch-in for an employee
 */
export function addEmployeeVisitedStop(empId, stopData) {
  if (!empId || !stopData) return null;
  const key = empId.toUpperCase();
  const allHistories = getAllRouteHistories();
  const existing = allHistories[key] || [];

  const timeNow = stopData.time || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const lat = Number(stopData.lat);
  const lng = Number(stopData.lng);
  const landmark = resolveSangliLandmark(lat, lng);

  const last = existing[existing.length - 1];
  const prevKm = last ? (last.distanceKm || 0) : 0;
  const addKm = (last && lat && lng)
    ? Number((calculateDistanceMeters(last.lat, last.lng, lat, lng) / 1000).toFixed(1))
    : 0.0;

  const newStop = {
    stopNo: existing.length + 1,
    title: stopData.title || landmark.landmarkName || 'Visited Checkpoint',
    category: stopData.category || 'Site Visit',
    address: stopData.address || landmark.address || `${lat.toFixed(4)}°N, ${lng.toFixed(4)}°E`,
    time: timeNow,
    stayMinutes: stopData.stayMinutes ? Number(stopData.stayMinutes) : 30,
    lat,
    lng,
    status: 'Visited Site',
    distanceKm: Number((prevKm + addKm).toFixed(1)),
    legKm: addKm,
    notes: stopData.notes || 'Verified site visit after punch-in'
  };

  allHistories[key] = [...existing, newStop];
  saveAllRouteHistories(allHistories, true);
  return newStop;
}

/**
 * Removes a visited location for an employee (matches by stopNo, timestamp, or coordinates)
 */
export function removeEmployeeVisitedStop(empId, stopNoOrObj) {
  if (!empId || !stopNoOrObj) return;
  const key = empId.toUpperCase();
  const allHistories = getAllRouteHistories();
  if (allHistories[key]) {
    const targetStopNo = typeof stopNoOrObj === 'object' ? stopNoOrObj.stopNo : stopNoOrObj;
    const targetLat = typeof stopNoOrObj === 'object' ? Number(stopNoOrObj.lat) : NaN;
    const targetLng = typeof stopNoOrObj === 'object' ? Number(stopNoOrObj.lng) : NaN;
    const targetTs = typeof stopNoOrObj === 'object' ? (stopNoOrObj.ts || stopNoOrObj.timestamp || null) : null;
    const hasIdentityFields = Boolean(
      typeof stopNoOrObj === 'object' &&
      (targetTs || (Number.isFinite(targetLat) && Number.isFinite(targetLng)))
    );

    allHistories[key] = allHistories[key]
      .filter((s) => {
        if (!s) return false;
        if (hasIdentityFields) {
          if (targetTs && (s.ts === targetTs || s.timestamp === targetTs)) return false;
          if (Number.isFinite(targetLat) && Number.isFinite(targetLng) && s.lat != null && s.lng != null) {
            const d = calculateDistanceMeters(targetLat, targetLng, Number(s.lat), Number(s.lng));
            if (d <= 25 && (!stopNoOrObj.title || s.title === stopNoOrObj.title)) return false;
          }
          return true;
        }
        if (targetStopNo != null && s.stopNo === targetStopNo) return false;
        return true;
      })
      .map((s, idx) => ({ ...s, stopNo: idx + 1 }));
    saveAllRouteHistories(allHistories, true);
  }
}
