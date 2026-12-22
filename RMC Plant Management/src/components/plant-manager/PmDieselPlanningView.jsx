import React, { useState, useMemo } from 'react';
import { Fuel, Plus, Save, X, AlertCircle } from 'lucide-react';
import { getLocalIstDateStr } from '../../utils/shiftUtils';
import {
  VEHICLE_MACHINE_OPTIONS,
  filterPmRecordsByDate,
  validateDieselEntry,
  toSafeNumber,
} from '../../utils/plantManagerUtils';
import { getReadOnlyPlantLookups } from '../../services/plantManagerService';
import { PmDateFilterBar, PmRowActions, PmConfirmDeleteModal, PmDetailModal } from './PmSharedUi';

function createInitialForm() {
  return {
    date: getLocalIstDateStr(),
    vehicleType: VEHICLE_MACHINE_OPTIONS[0],
    vehicleNo: '',
    dieselQty: '',
    dayOutDiesel: '',
  };
}

export default function PmDieselPlanningView({ stores, onNotify }) {
  const { dieselEntries, saveDieselEntry, deleteDieselEntry } = stores;
  const { vehicleNumbers } = useMemo(() => getReadOnlyPlantLookups(), []);

  const [selectedDate, setSelectedDate] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(createInitialForm);
  const [formError, setFormError] = useState('');
  const [viewingItem, setViewingItem] = useState(null);
  const [deletingItem, setDeletingItem] = useState(null);

  const visibleEntries = useMemo(
    () => filterPmRecordsByDate(dieselEntries, selectedDate),
    [dieselEntries, selectedDate]
  );

  const openAdd = () => {
    setEditingId(null);
    setForm(createInitialForm());
    setFormError('');
    setShowForm(true);
  };

  const openEdit = (entry) => {
    setEditingId(entry.id);
    setForm({
      date: entry.date || getLocalIstDateStr(),
      vehicleType: entry.vehicleType || VEHICLE_MACHINE_OPTIONS[0],
      vehicleNo: entry.vehicleNo || '',
      dieselQty: entry.dieselQty ?? '',
      dayOutDiesel: entry.dayOutDiesel ?? '',
    });
    setFormError('');
    setShowForm(true);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const err = validateDieselEntry(form);
    if (err) {
      setFormError(err);
      return;
    }

    saveDieselEntry(
      {
        date: form.date,
        vehicleType: form.vehicleType.trim(),
        vehicleNo: form.vehicleNo.trim().toUpperCase(),
        dieselQty: toSafeNumber(form.dieselQty, 2),
        dayOutDiesel: form.dayOutDiesel === '' ? 0 : toSafeNumber(form.dayOutDiesel, 2),
      },
      editingId
    );

    setShowForm(false);
    setEditingId(null);
    setFormError('');
    onNotify?.(editingId ? 'Diesel entry updated successfully.' : 'Diesel entry saved successfully.');
  };

  const confirmDelete = () => {
    if (!deletingItem) return;
    deleteDieselEntry(deletingItem.id);
    setDeletingItem(null);
    onNotify?.('Diesel entry deleted.');
  };

  return (
    <div className="space-y-3.5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-2xl px-4 py-3 shadow-2xs">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center">
            <Fuel className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">Diesel Planning</h2>
            <p className="text-xs text-slate-500">Daily diesel entries for plant vehicles &amp; machinery</p>
          </div>
        </div>
        <button
          type="button"
          onClick={openAdd}
          className="px-3.5 py-2 rounded-xl text-xs font-bold bg-[#136dec] hover:bg-[#1258bd] text-white flex items-center gap-1.5 cursor-pointer shadow-2xs"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add Diesel Entry</span>
        </button>
      </div>

      {/* Add / Edit Form */}
      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="bg-white border-2 border-blue-200 rounded-2xl p-4 shadow-sm space-y-3"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
              {editingId ? 'Edit Diesel Entry' : 'New Diesel Entry'}
            </h3>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {formError && (
            <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Date *</label>
              <input
                type="date"
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-900"
                required
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Vehicle / Machine *</label>
              <select
                value={form.vehicleType}
                onChange={(e) => setForm({ ...form, vehicleType: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-900"
                required
              >
                {VEHICLE_MACHINE_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Vehicle Number *</label>
              <input
                type="text"
                list="pm-vehicle-numbers"
                value={form.vehicleNo}
                onChange={(e) => setForm({ ...form, vehicleNo: e.target.value.toUpperCase() })}
                placeholder="e.g. MH-10-CR-1212"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono font-bold text-slate-900 uppercase"
                required
              />
              <datalist id="pm-vehicle-numbers">
                {vehicleNumbers.map((vn) => (
                  <option key={vn} value={vn} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Diesel Quantity (Litres) *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={form.dieselQty}
                onChange={(e) => setForm({ ...form, dieselQty: e.target.value })}
                placeholder="e.g. 60"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono font-bold text-slate-900"
                required
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Day Out Diesel (Litres)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={form.dayOutDiesel}
                onChange={(e) => setForm({ ...form, dayOutDiesel: e.target.value })}
                placeholder="e.g. 45"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono font-bold text-slate-900"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl text-xs font-bold bg-[#136dec] hover:bg-[#1258bd] text-white cursor-pointer flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{editingId ? 'Update Entry' : 'Save Entry'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Date Filter */}
      <PmDateFilterBar
        selectedDate={selectedDate}
        onChangeDate={setSelectedDate}
        extraRight={
          <span className="text-xs font-bold text-slate-600">
            {visibleEntries.length} {visibleEntries.length === 1 ? 'Entry' : 'Entries'}
          </span>
        }
      />

      {/* History Table */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#123B6D] text-white font-mono text-[11px] uppercase tracking-wider">
              <tr>
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Vehicle/Machine</th>
                <th className="py-3 px-4">Vehicle Number</th>
                <th className="py-3 px-4 text-right">Diesel Quantity</th>
                <th className="py-3 px-4 text-right">Day Out Diesel</th>
                <th className="py-3 px-4 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleEntries.length === 0 ? (
                <tr>
                  <td colSpan="6" className="py-8 text-center text-slate-500">
                    No diesel entries found. Click &quot;Add Diesel Entry&quot; to record a new entry.
                  </td>
                </tr>
              ) : (
                visibleEntries.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-3 px-4 font-mono text-slate-700">{row.date}</td>
                    <td className="py-3 px-4 font-semibold text-slate-900">{row.vehicleType}</td>
                    <td className="py-3 px-4 font-mono font-bold text-slate-900">{row.vehicleNo}</td>
                    <td className="py-3 px-4 text-right font-mono font-bold text-amber-800">{row.dieselQty} L</td>
                    <td className="py-3 px-4 text-right font-mono font-semibold text-slate-700">
                      {row.dayOutDiesel ?? 0} L
                    </td>
                    <td className="py-3 px-4">
                      <PmRowActions
                        onView={() => setViewingItem(row)}
                        onEdit={() => openEdit(row)}
                        onDelete={() => setDeletingItem(row)}
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* View Modal */}
      {viewingItem && (
        <PmDetailModal
          title="Diesel Entry Details"
          subtitle={viewingItem.vehicleNo}
          fields={[
            { label: 'Date', value: viewingItem.date },
            { label: 'Vehicle / Machine', value: viewingItem.vehicleType },
            { label: 'Vehicle Number', value: viewingItem.vehicleNo },
            { label: 'Diesel Quantity', value: `${viewingItem.dieselQty} Litres` },
            { label: 'Day Out Diesel', value: `${viewingItem.dayOutDiesel ?? 0} Litres` },
          ]}
          onClose={() => setViewingItem(null)}
        />
      )}

      {/* Delete Confirmation */}
      <PmConfirmDeleteModal
        itemLabel={deletingItem ? `${deletingItem.vehicleNo} (${deletingItem.date})` : ''}
        onCancel={() => setDeletingItem(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
