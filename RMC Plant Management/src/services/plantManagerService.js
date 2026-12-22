import { useState, useEffect, useCallback } from 'react';
import { subscribeCloudStore, pushCloudStore, markItemAsDeleted } from './cloudSyncService.js';
import {
  PM_STORES,
  DEFAULT_VENDOR_OPTIONS,
  CONCRETE_GRADES,
  createPmRecordId,
  sortPmRecordsDesc,
} from '../utils/plantManagerUtils.js';

function readLocalArray(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveStoreArray(storeConfig, items) {
  const sorted = sortPmRecordsDesc(items);
  try {
    localStorage.setItem(storeConfig.localKey, JSON.stringify(sorted));
  } catch {}
  pushCloudStore(storeConfig.docKey, storeConfig.localKey, sorted);
  return sorted;
}

/**
 * Shared Plant Manager store hook synchronized with Firestore (plantSync_<companyId>)
 * and localStorage without touching existing SCADA / billing / dispatch / stock stores.
 */
export function usePlantManagerStores() {
  const [dieselEntries, setDieselEntries] = useState(() => sortPmRecordsDesc(readLocalArray(PM_STORES.DIESEL.localKey)));
  const [actualConcrete, setActualConcrete] = useState(() => sortPmRecordsDesc(readLocalArray(PM_STORES.CONCRETE_ACTUAL.localKey)));
  const [onSlipConcrete, setOnSlipConcrete] = useState(() => sortPmRecordsDesc(readLocalArray(PM_STORES.CONCRETE_ONSLIP.localKey)));
  const [materialPurchases, setMaterialPurchases] = useState(() => sortPmRecordsDesc(readLocalArray(PM_STORES.MATERIAL.localKey)));
  const [maintenanceLogs, setMaintenanceLogs] = useState(() => sortPmRecordsDesc(readLocalArray(PM_STORES.MAINTENANCE.localKey)));

  useEffect(() => {
    const unsubs = [
      subscribeCloudStore(PM_STORES.DIESEL.docKey, PM_STORES.DIESEL.localKey, [], (items) => {
        if (Array.isArray(items)) setDieselEntries(sortPmRecordsDesc(items));
      }),
      subscribeCloudStore(PM_STORES.CONCRETE_ACTUAL.docKey, PM_STORES.CONCRETE_ACTUAL.localKey, [], (items) => {
        if (Array.isArray(items)) setActualConcrete(sortPmRecordsDesc(items));
      }),
      subscribeCloudStore(PM_STORES.CONCRETE_ONSLIP.docKey, PM_STORES.CONCRETE_ONSLIP.localKey, [], (items) => {
        if (Array.isArray(items)) setOnSlipConcrete(sortPmRecordsDesc(items));
      }),
      subscribeCloudStore(PM_STORES.MATERIAL.docKey, PM_STORES.MATERIAL.localKey, [], (items) => {
        if (Array.isArray(items)) setMaterialPurchases(sortPmRecordsDesc(items));
      }),
      subscribeCloudStore(PM_STORES.MAINTENANCE.docKey, PM_STORES.MAINTENANCE.localKey, [], (items) => {
        if (Array.isArray(items)) setMaintenanceLogs(sortPmRecordsDesc(items));
      }),
    ];

    return () => {
      unsubs.forEach((fn) => {
        if (typeof fn === 'function') fn();
      });
    };
  }, []);

  const makeCrudHandlers = useCallback((storeConfig, setter) => ({
    upsert: (payload, existingId = null) => {
      const nowIso = new Date().toISOString();
      setter((current) => {
        let updated;
        if (existingId) {
          updated = current.map((item) =>
            item.id === existingId ? { ...item, ...payload, id: existingId, updatedAt: nowIso } : item
          );
        } else {
          const record = {
            id: createPmRecordId(storeConfig.prefix),
            ...payload,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          updated = [record, ...current];
        }
        return saveStoreArray(storeConfig, updated);
      });
    },
    remove: (id) => {
      if (!id) return;
      markItemAsDeleted(storeConfig.localKey, id);
      setter((current) => {
        const updated = current.filter((item) => item.id !== id);
        return saveStoreArray(storeConfig, updated);
      });
    },
  }), []);

  const dieselOps = makeCrudHandlers(PM_STORES.DIESEL, setDieselEntries);
  const actualConcreteOps = makeCrudHandlers(PM_STORES.CONCRETE_ACTUAL, setActualConcrete);
  const onSlipConcreteOps = makeCrudHandlers(PM_STORES.CONCRETE_ONSLIP, setOnSlipConcrete);
  const materialOps = makeCrudHandlers(PM_STORES.MATERIAL, setMaterialPurchases);
  const maintenanceOps = makeCrudHandlers(PM_STORES.MAINTENANCE, setMaintenanceLogs);

  return {
    dieselEntries,
    actualConcrete,
    onSlipConcrete,
    materialPurchases,
    maintenanceLogs,
    saveDieselEntry: dieselOps.upsert,
    deleteDieselEntry: dieselOps.remove,
    saveActualConcrete: actualConcreteOps.upsert,
    deleteActualConcrete: actualConcreteOps.remove,
    saveOnSlipConcrete: onSlipConcreteOps.upsert,
    deleteOnSlipConcrete: onSlipConcreteOps.remove,
    saveMaterialPurchase: materialOps.upsert,
    deleteMaterialPurchase: materialOps.remove,
    saveMaintenanceLog: maintenanceOps.upsert,
    deleteMaintenanceLog: maintenanceOps.remove,
  };
}

/**
 * Read-only lookups from existing fleet, mix design, and customer stores (never mutates them).
 */
export function getReadOnlyPlantLookups(orders = []) {
  const vehicleNumbers = new Set();
  readLocalArray('rmc_plant_vehicles_v2').forEach((v) => {
    if (v?.vehicleNo) vehicleNumbers.add(String(v.vehicleNo).trim().toUpperCase());
  });

  const grades = new Set(CONCRETE_GRADES);
  readLocalArray('rmc_mix_designs_v2').forEach((d) => {
    if (d?.grade) grades.add(String(d.grade).trim().toUpperCase());
  });

  const parties = new Set();
  (orders || []).forEach((o) => {
    const name = o?.client || o?.customer || o?.customerName;
    if (name && String(name).trim()) parties.add(String(name).trim());
  });
  readLocalArray('rmc_billing_records_v3').forEach((b) => {
    if (b?.customerName) parties.add(String(b.customerName).trim());
  });

  const vendors = new Set(DEFAULT_VENDOR_OPTIONS);
  readLocalArray('rmc_material_inward_v2').forEach((m) => {
    if (m?.supplier) vendors.add(String(m.supplier).trim());
  });

  return {
    vehicleNumbers: Array.from(vehicleNumbers),
    grades: Array.from(grades),
    parties: Array.from(parties).sort((a, b) => a.localeCompare(b)),
    vendors: Array.from(vendors),
  };
}
