import React, { useState, useMemo } from 'react';
import { FileBarChart, Fuel, Layers, FileText, PackageCheck, Wrench } from 'lucide-react';
import { getLocalIstDateStr } from '../../utils/shiftUtils';
import { filterPmRecordsByDate } from '../../utils/plantManagerUtils';
import { PmDateFilterBar } from './PmSharedUi';

export default function PmDailyReportsView({ stores }) {
  const {
    dieselEntries,
    actualConcrete,
    onSlipConcrete,
    materialPurchases,
    maintenanceLogs,
  } = stores;

  const [selectedDate, setSelectedDate] = useState(() => getLocalIstDateStr());
  const [activeSection, setActiveSection] = useState('all'); // 'all' | 'diesel' | 'actual' | 'onslip' | 'material' | 'maintenance'

  const filtered = useMemo(
    () => ({
      diesel: filterPmRecordsByDate(dieselEntries, selectedDate),
      actual: filterPmRecordsByDate(actualConcrete, selectedDate),
      onSlip: filterPmRecordsByDate(onSlipConcrete, selectedDate),
      material: filterPmRecordsByDate(materialPurchases, selectedDate),
      maintenance: filterPmRecordsByDate(maintenanceLogs, selectedDate),
    }),
    [dieselEntries, actualConcrete, onSlipConcrete, materialPurchases, maintenanceLogs, selectedDate]
  );

  const sections = [
    { id: 'all', label: 'All Categories' },
    { id: 'diesel', label: `Diesel (${filtered.diesel.length})` },
    { id: 'actual', label: `Actual Concrete (${filtered.actual.length})` },
    { id: 'onslip', label: `On Slip Concrete (${filtered.onSlip.length})` },
    { id: 'material', label: `Material Purchase (${filtered.material.length})` },
    { id: 'maintenance', label: `Maintenance (${filtered.maintenance.length})` },
  ];

  const showSection = (id) => activeSection === 'all' || activeSection === id;

  return (
    <div className="space-y-3.5">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl px-4 py-3 shadow-2xs flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-800 flex items-center justify-center">
            <FileBarChart className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">Daily Reports</h2>
            <p className="text-xs text-slate-500">
              Combined view of saved Diesel, Actual Concrete, On Slip Concrete, Material Purchase &amp; Maintenance records
            </p>
          </div>
        </div>
      </div>

      {/* Date & Category Filters */}
      <PmDateFilterBar
        selectedDate={selectedDate}
        onChangeDate={setSelectedDate}
        label="Report Date"
        extraRight={
          <div className="flex flex-wrap items-center gap-1.5">
            {sections.map((sec) => (
              <button
                key={sec.id}
                type="button"
                onClick={() => setActiveSection(sec.id)}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer transition ${
                  activeSection === sec.id
                    ? 'bg-[#136dec] text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {sec.label}
              </button>
            ))}
          </div>
        }
      />

      {/* 1. Diesel Records */}
      {showSection('diesel') && (
        <section className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
          <div className="px-4 py-2.5 bg-amber-50/70 border-b border-amber-200 flex items-center justify-between">
            <span className="text-xs font-bold text-amber-950 flex items-center gap-1.5">
              <Fuel className="w-4 h-4 text-amber-700" />
              <span>1. Diesel Records</span>
            </span>
            <span className="text-xs font-mono font-bold text-amber-900">{filtered.diesel.length} entries</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-100 text-slate-700 font-mono text-[11px] uppercase">
                <tr>
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-4">Vehicle/Machine</th>
                  <th className="py-2.5 px-4">Vehicle Number</th>
                  <th className="py-2.5 px-4 text-right">Diesel Qty (L)</th>
                  <th className="py-2.5 px-4 text-right">Day Out Diesel (L)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.diesel.length === 0 ? (
                  <tr>
                    <td colSpan="5" className="py-5 text-center text-slate-400">
                      No diesel records for {selectedDate || 'selected filter'}.
                    </td>
                  </tr>
                ) : (
                  filtered.diesel.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2.5 px-4 font-mono">{r.date}</td>
                      <td className="py-2.5 px-4 font-semibold">{r.vehicleType}</td>
                      <td className="py-2.5 px-4 font-mono font-bold">{r.vehicleNo}</td>
                      <td className="py-2.5 px-4 text-right font-mono font-bold">{r.dieselQty} L</td>
                      <td className="py-2.5 px-4 text-right font-mono">{r.dayOutDiesel ?? 0} L</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 2. Actual Concrete Records */}
      {showSection('actual') && (
        <section className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
          <div className="px-4 py-2.5 bg-blue-50/70 border-b border-blue-200 flex items-center justify-between">
            <span className="text-xs font-bold text-blue-950 flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-blue-700" />
              <span>2. Actual Concrete Records</span>
            </span>
            <span className="text-xs font-mono font-bold text-blue-900">{filtered.actual.length} entries</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-100 text-slate-700 font-mono text-[11px] uppercase">
                <tr>
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Party / Customer</th>
                  <th className="py-2.5 px-3">Grade</th>
                  <th className="py-2.5 px-3 text-right">Cement (kg)</th>
                  <th className="py-2.5 px-3 text-right">Fly Ash (kg)</th>
                  <th className="py-2.5 px-3 text-right">Water (L)</th>
                  <th className="py-2.5 px-3 text-right">Add.</th>
                  <th className="py-2.5 px-3 text-right">Concrete (m³)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.actual.length === 0 ? (
                  <tr>
                    <td colSpan="8" className="py-5 text-center text-slate-400">
                      No Actual Concrete records for {selectedDate || 'selected filter'}.
                    </td>
                  </tr>
                ) : (
                  filtered.actual.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2.5 px-3 font-mono">{r.date}</td>
                      <td className="py-2.5 px-3 font-semibold">{r.partyName || 'General / Plant'}</td>
                      <td className="py-2.5 px-3 font-mono font-bold text-blue-700">{r.concreteGrade}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{r.cementQty}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{r.flyAshQty}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{r.waterQty}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{r.admixtureQty}</td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold">{r.concreteQty} m³</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 3. On Slip Concrete Records */}
      {showSection('onslip') && (
        <section className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
          <div className="px-4 py-2.5 bg-purple-50/70 border-b border-purple-200 flex items-center justify-between">
            <span className="text-xs font-bold text-purple-950 flex items-center gap-1.5">
              <FileText className="w-4 h-4 text-purple-700" />
              <span>3. On Slip Concrete Records</span>
            </span>
            <span className="text-xs font-mono font-bold text-purple-900">{filtered.onSlip.length} entries</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-100 text-slate-700 font-mono text-[11px] uppercase">
                <tr>
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-4">Party / Customer</th>
                  <th className="py-2.5 px-4">Grade</th>
                  <th className="py-2.5 px-4 text-right">Cement (kg)</th>
                  <th className="py-2.5 px-4 text-right">Concrete (m³)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.onSlip.length === 0 ? (
                  <tr>
                    <td colSpan="5" className="py-5 text-center text-slate-400">
                      No On Slip Concrete records for {selectedDate || 'selected filter'}.
                    </td>
                  </tr>
                ) : (
                  filtered.onSlip.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2.5 px-4 font-mono">{r.date}</td>
                      <td className="py-2.5 px-4 font-semibold">{r.partyName || 'General / Plant'}</td>
                      <td className="py-2.5 px-4 font-mono font-bold text-purple-800">{r.concreteGrade}</td>
                      <td className="py-2.5 px-4 text-right font-mono">{r.cementQty} kg</td>
                      <td className="py-2.5 px-4 text-right font-mono font-bold">{r.concreteQty} m³</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 4. Material Purchase Records */}
      {showSection('material') && (
        <section className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
          <div className="px-4 py-2.5 bg-emerald-50/70 border-b border-emerald-200 flex items-center justify-between">
            <span className="text-xs font-bold text-emerald-950 flex items-center gap-1.5">
              <PackageCheck className="w-4 h-4 text-emerald-700" />
              <span>4. Material Purchase Records</span>
            </span>
            <span className="text-xs font-mono font-bold text-emerald-900">{filtered.material.length} entries</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-100 text-slate-700 font-mono text-[11px] uppercase">
                <tr>
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-4">Material Name</th>
                  <th className="py-2.5 px-4">Vendor Name</th>
                  <th className="py-2.5 px-4 text-right">Quantity</th>
                  <th className="py-2.5 px-4">Unit</th>
                  <th className="py-2.5 px-4">Bill / Receipt #</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.material.length === 0 ? (
                  <tr>
                    <td colSpan="6" className="py-5 text-center text-slate-400">
                      No material purchase records for {selectedDate || 'selected filter'}.
                    </td>
                  </tr>
                ) : (
                  filtered.material.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2.5 px-4 font-mono">{r.date}</td>
                      <td className="py-2.5 px-4 font-bold">{r.materialName}</td>
                      <td className="py-2.5 px-4">{r.vendorName}</td>
                      <td className="py-2.5 px-4 text-right font-mono font-bold">{r.receivedQty}</td>
                      <td className="py-2.5 px-4">{r.unit}</td>
                      <td className="py-2.5 px-4 font-mono">{r.billNo}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 5. Maintenance Records */}
      {showSection('maintenance') && (
        <section className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
          <div className="px-4 py-2.5 bg-rose-50/70 border-b border-rose-200 flex items-center justify-between">
            <span className="text-xs font-bold text-rose-950 flex items-center gap-1.5">
              <Wrench className="w-4 h-4 text-rose-700" />
              <span>5. Maintenance Records</span>
            </span>
            <span className="text-xs font-mono font-bold text-rose-900">{filtered.maintenance.length} entries</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-100 text-slate-700 font-mono text-[11px] uppercase">
                <tr>
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-4">Machine Name</th>
                  <th className="py-2.5 px-4">Problem</th>
                  <th className="py-2.5 px-4">Maintenance Work</th>
                  <th className="py-2.5 px-4 text-right">Expense (₹)</th>
                  <th className="py-2.5 px-4 text-center">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.maintenance.length === 0 ? (
                  <tr>
                    <td colSpan="6" className="py-5 text-center text-slate-400">
                      No maintenance records for {selectedDate || 'selected filter'}.
                    </td>
                  </tr>
                ) : (
                  filtered.maintenance.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2.5 px-4 font-mono">{r.date}</td>
                      <td className="py-2.5 px-4 font-bold">{r.machineName}</td>
                      <td className="py-2.5 px-4">{r.problemDescription}</td>
                      <td className="py-2.5 px-4">{r.maintenanceWork}</td>
                      <td className="py-2.5 px-4 text-right font-mono font-bold">
                        ₹{Number(r.expense || 0).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-4 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            r.status === 'Completed'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {r.status}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
