import { getLocalIstDateStr } from './shiftUtils.js';

export const PM_STORES = {
  DIESEL: { docKey: 'cloud_pm_diesel_entries', localKey: 'rmc_pm_diesel_entries_v1', prefix: 'PM-DSL' },
  CONCRETE_ACTUAL: { docKey: 'cloud_pm_concrete_actual', localKey: 'rmc_pm_concrete_actual_v1', prefix: 'PM-ACT' },
  CONCRETE_ONSLIP: { docKey: 'cloud_pm_concrete_onslip', localKey: 'rmc_pm_concrete_onslip_v1', prefix: 'PM-SLP' },
  MATERIAL: { docKey: 'cloud_pm_material_purchases', localKey: 'rmc_pm_material_purchases_v1', prefix: 'PM-MAT' },
  MAINTENANCE: { docKey: 'cloud_pm_maintenance_logs', localKey: 'rmc_pm_maintenance_logs_v1', prefix: 'PM-MNT' },
};

export const VEHICLE_MACHINE_OPTIONS = [
  'Transit Mixer',
  'Wheel Loader',
  'DG Set / Generator',
  'Concrete Boom Pump',
  'Batching Plant',
  'JCB / Excavator',
  'Other Machine',
];

export const CONCRETE_GRADES = ['M10', 'M15', 'M20', 'M25', 'M30', 'M35', 'M40', 'M45', 'M50'];

export const MATERIAL_OPTIONS = [
  'Cement',
  'Fly Ash',
  'Sand',
  'Aggregate (20mm)',
  'Aggregate (10mm)',
  'Admixture',
  'Other Material',
];

export const MATERIAL_UNITS = ['MT', 'KG', 'Bags', 'Litres', 'm³', 'Units'];

export const DEFAULT_VENDOR_OPTIONS = [
  'UltraTech Cement Ltd',
  'Ambuja Cements Ltd',
  'Dirk Pozzocrete India',
  'Krishna Valley Stone Quarry',
  'Sangli Sand Suppliers',
  'Fosroc Chemicals India',
  'Sika Chemicals India',
];

export const MAINTENANCE_MACHINES = [
  'Batching Mixer Unit',
  'Transit Mixer',
  'Wheel Loader',
  'DG Set / Generator',
  'Cement Silo & Screw Conveyor',
  'Aggregate Conveyor Belt',
  'Weighbridge Scale',
  'Water Pump & Compressor',
  'Concrete Boom Pump',
  'Other Equipment',
];

export const MAINTENANCE_STATUSES = ['Pending', 'Completed'];

export function createPmRecordId(prefix = 'PM') {
  const stamp = Date.now().toString(36).toUpperCase();
  const rand = Math.floor(100 + Math.random() * 900);
  return `${prefix}-${stamp}-${rand}`;
}

export function normalizePmDate(val) {
  if (!val) return getLocalIstDateStr();
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return getLocalIstDateStr(s) || s.slice(0, 10);
}

export function toSafeNumber(val, decimals = 2) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Number(n.toFixed(decimals));
}

export function sortPmRecordsDesc(items = []) {
  if (!Array.isArray(items)) return [];
  return [...items].sort((a, b) => {
    const dateA = normalizePmDate(a?.date || a?.createdAt);
    const dateB = normalizePmDate(b?.date || b?.createdAt);
    if (dateA !== dateB) return dateB.localeCompare(dateA);
    const tsA = new Date(a?.updatedAt || a?.createdAt || 0).getTime() || 0;
    const tsB = new Date(b?.updatedAt || b?.createdAt || 0).getTime() || 0;
    return tsB - tsA;
  });
}

export function filterPmRecordsByDate(items = [], selectedDate = '') {
  const sorted = sortPmRecordsDesc(items);
  if (!selectedDate) return sorted;
  const target = normalizePmDate(selectedDate);
  return sorted.filter((item) => normalizePmDate(item?.date || item?.createdAt) === target);
}

export function computePmDashboardMetrics({
  dieselEntries = [],
  actualConcrete = [],
  onSlipConcrete = [],
  materialPurchases = [],
  maintenanceLogs = [],
  targetDate = getLocalIstDateStr(),
}) {
  const today = normalizePmDate(targetDate);

  const todayDiesel = filterPmRecordsByDate(dieselEntries, today);
  const todayActual = filterPmRecordsByDate(actualConcrete, today);
  const todayOnSlip = filterPmRecordsByDate(onSlipConcrete, today);
  const todayMaterials = filterPmRecordsByDate(materialPurchases, today);

  const todayDieselLitres = toSafeNumber(
    todayDiesel.reduce((sum, item) => sum + (Number(item?.dieselQty) || 0), 0),
    2
  );
  const todayDayOutLitres = toSafeNumber(
    todayDiesel.reduce((sum, item) => sum + (Number(item?.dayOutDiesel) || 0), 0),
    2
  );
  const todayActualM3 = toSafeNumber(
    todayActual.reduce((sum, item) => sum + (Number(item?.concreteQty) || 0), 0),
    2
  );
  const todayOnSlipM3 = toSafeNumber(
    todayOnSlip.reduce((sum, item) => sum + (Number(item?.concreteQty) || 0), 0),
    2
  );

  const unitTotalsMap = new Map();
  todayMaterials.forEach((m) => {
    const unit = String(m?.unit || 'MT').trim();
    unitTotalsMap.set(unit, toSafeNumber((unitTotalsMap.get(unit) || 0) + (Number(m?.receivedQty) || 0), 2));
  });
  const materialUnitSummary = Array.from(unitTotalsMap.entries())
    .map(([unit, qty]) => `${qty} ${unit}`)
    .join(' • ');

  const pendingMaintenanceCount = (maintenanceLogs || []).filter(
    (m) => String(m?.status || 'Pending').toLowerCase() === 'pending'
  ).length;

  return {
    today,
    todayDieselLitres,
    todayDayOutLitres,
    todayDieselCount: todayDiesel.length,
    todayActualM3,
    todayOnSlipM3,
    todayActualCount: todayActual.length,
    todayOnSlipCount: todayOnSlip.length,
    todayMaterialCount: todayMaterials.length,
    materialUnitSummary: materialUnitSummary || '0 Entries',
    pendingMaintenanceCount,
    totalMaintenanceCount: (maintenanceLogs || []).length,
  };
}

export function buildDailyConcreteReport({
  actualEntries = [],
  onSlipEntries = [],
  selectedDate = '',
  gradeFilter = 'ALL',
  partyFilter = '',
}) {
  const actList = selectedDate ? filterPmRecordsByDate(actualEntries, selectedDate) : sortPmRecordsDesc(actualEntries);
  const slpList = selectedDate ? filterPmRecordsByDate(onSlipEntries, selectedDate) : sortPmRecordsDesc(onSlipEntries);

  const cleanGradeFilter = String(gradeFilter || 'ALL').trim().toUpperCase();
  const cleanPartyFilter = String(partyFilter || '').trim().toLowerCase();

  const matchesFilters = (entry) => {
    const g = String(entry?.concreteGrade || '').trim().toUpperCase();
    const p = String(entry?.partyName || 'General / Plant Stock').trim().toLowerCase();
    if (cleanGradeFilter && cleanGradeFilter !== 'ALL' && g !== cleanGradeFilter) return false;
    if (cleanPartyFilter && !p.includes(cleanPartyFilter)) return false;
    return true;
  };

  const rowMap = new Map();
  const gradeMap = new Map();
  const partyMap = new Map();

  const addBucket = (entry, type) => {
    if (!matchesFilters(entry)) return;
    const date = normalizePmDate(entry?.date || entry?.createdAt);
    const partyName = String(entry?.partyName || '').trim() || 'General / Plant';
    const concreteGrade = String(entry?.concreteGrade || 'M25').trim().toUpperCase();
    const qty = toSafeNumber(entry?.concreteQty, 2);

    const rowKey = `${date}__${partyName.toLowerCase()}__${concreteGrade}`;
    const prevRow = rowMap.get(rowKey) || {
      key: rowKey,
      date,
      partyName,
      concreteGrade,
      actualQty: 0,
      onSlipQty: 0,
      actualEntries: 0,
      onSlipEntries: 0,
    };
    if (type === 'actual') {
      prevRow.actualQty = toSafeNumber(prevRow.actualQty + qty, 2);
      prevRow.actualEntries += 1;
    } else {
      prevRow.onSlipQty = toSafeNumber(prevRow.onSlipQty + qty, 2);
      prevRow.onSlipEntries += 1;
    }
    rowMap.set(rowKey, prevRow);

    const prevGrade = gradeMap.get(concreteGrade) || {
      concreteGrade,
      actualQty: 0,
      onSlipQty: 0,
    };
    if (type === 'actual') prevGrade.actualQty = toSafeNumber(prevGrade.actualQty + qty, 2);
    else prevGrade.onSlipQty = toSafeNumber(prevGrade.onSlipQty + qty, 2);
    gradeMap.set(concreteGrade, prevGrade);

    const partyKey = partyName.toLowerCase();
    const prevParty = partyMap.get(partyKey) || {
      partyName,
      actualQty: 0,
      onSlipQty: 0,
    };
    if (type === 'actual') prevParty.actualQty = toSafeNumber(prevParty.actualQty + qty, 2);
    else prevParty.onSlipQty = toSafeNumber(prevParty.onSlipQty + qty, 2);
    partyMap.set(partyKey, prevParty);
  };

  actList.forEach((e) => addBucket(e, 'actual'));
  slpList.forEach((e) => addBucket(e, 'onslip'));

  const rows = Array.from(rowMap.values()).sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    const pCmp = a.partyName.localeCompare(b.partyName);
    if (pCmp !== 0) return pCmp;
    return a.concreteGrade.localeCompare(b.concreteGrade);
  });

  const gradeSummary = Array.from(gradeMap.values()).sort((a, b) => a.concreteGrade.localeCompare(b.concreteGrade));
  const partySummary = Array.from(partyMap.values()).sort((a, b) => b.actualQty + b.onSlipQty - (a.actualQty + a.onSlipQty));

  const totalActualM3 = toSafeNumber(rows.reduce((s, r) => s + r.actualQty, 0), 2);
  const totalOnSlipM3 = toSafeNumber(rows.reduce((s, r) => s + r.onSlipQty, 0), 2);

  return {
    rows,
    gradeSummary,
    partySummary,
    totalActualM3,
    totalOnSlipM3,
  };
}

export function validateDieselEntry(form) {
  if (!form?.date) return 'Please select a date.';
  if (!String(form?.vehicleType || '').trim()) return 'Please select vehicle or machine.';
  if (!String(form?.vehicleNo || '').trim()) return 'Please enter or select vehicle number.';
  const dieselQty = Number(form?.dieselQty);
  const dayOutDiesel = Number(form?.dayOutDiesel);
  if (!Number.isFinite(dieselQty) || dieselQty <= 0) return 'Please enter a valid Diesel Quantity (Litres > 0).';
  if (form?.dayOutDiesel !== '' && (!Number.isFinite(dayOutDiesel) || dayOutDiesel < 0)) {
    return 'Day Out Diesel cannot be negative.';
  }
  return null;
}

export function validateActualConcreteEntry(form) {
  if (!form?.date) return 'Please select a date.';
  if (!String(form?.concreteGrade || '').trim()) return 'Please select concrete grade.';
  const nums = [
    ['Cement Quantity', form?.cementQty, false],
    ['Fly Ash Quantity', form?.flyAshQty, true],
    ['Water Quantity', form?.waterQty, false],
    ['Admixture Quantity', form?.admixtureQty, true],
    ['Concrete Quantity', form?.concreteQty, false],
  ];
  for (const [label, rawVal, allowZero] of nums) {
    const n = Number(rawVal);
    if (rawVal === '' || rawVal === null || rawVal === undefined || !Number.isFinite(n)) {
      return `Please enter a valid ${label}.`;
    }
    if (allowZero ? n < 0 : n <= 0) {
      return `${label} must be ${allowZero ? '0 or greater' : 'greater than 0'}.`;
    }
  }
  return null;
}

export function validateOnSlipConcreteEntry(form) {
  if (!form?.date) return 'Please select a date.';
  if (!String(form?.concreteGrade || '').trim()) return 'Please select concrete grade.';
  const cementQty = Number(form?.cementQty);
  const concreteQty = Number(form?.concreteQty);
  if (form?.cementQty === '' || !Number.isFinite(cementQty) || cementQty <= 0) {
    return 'Please enter a valid Cement Quantity (> 0).';
  }
  if (form?.concreteQty === '' || !Number.isFinite(concreteQty) || concreteQty <= 0) {
    return 'Please enter a valid Concrete Quantity (> 0).';
  }
  return null;
}

export function validateMaterialPurchaseEntry(form) {
  if (!form?.date) return 'Please select a date.';
  if (!String(form?.materialName || '').trim()) return 'Please select or enter Material Name.';
  if (!String(form?.vendorName || '').trim()) return 'Please select or enter Vendor/Supplier Name.';
  const receivedQty = Number(form?.receivedQty);
  if (form?.receivedQty === '' || !Number.isFinite(receivedQty) || receivedQty <= 0) {
    return 'Please enter a valid Received Quantity (> 0).';
  }
  if (!String(form?.unit || '').trim()) return 'Please select a Unit.';
  if (!String(form?.billNo || '').trim()) return 'Please enter Bill / Receipt Number.';
  return null;
}

export function validateMaintenanceEntry(form) {
  if (!form?.date) return 'Please select a date.';
  if (!String(form?.machineName || '').trim()) return 'Please select or enter Machine Name.';
  if (!String(form?.problemDescription || '').trim()) return 'Please enter Problem Description.';
  if (!String(form?.maintenanceWork || '').trim()) return 'Please enter Maintenance Work Details.';
  const expense = Number(form?.expense);
  if (form?.expense === '' || !Number.isFinite(expense) || expense < 0) {
    return 'Please enter a valid Maintenance Expense (0 or more).';
  }
  if (!['Pending', 'Completed'].includes(form?.status)) {
    return 'Status must be Pending or Completed.';
  }
  return null;
}
