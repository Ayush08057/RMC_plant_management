import React, { useState, useMemo } from 'react';
import { PackageCheck, Plus, Save, X, AlertCircle } from 'lucide-react';
import { getLocalIstDateStr } from '../../utils/shiftUtils';
import {
  MATERIAL_OPTIONS,
  MATERIAL_UNITS,
  DEFAULT_VENDOR_OPTIONS,
  filterPmRecordsByDate,
  validateMaterialPurchaseEntry,
  toSafeNumber,
} from '../../utils/plantManagerUtils';
import { getReadOnlyPlantLookups } from '../../services/plantManagerService';
import { PmDateFilterBar, PmRowActions, PmConfirmDeleteModal, PmDetailModal } from './PmSharedUi';

function createInitialForm() {
  return {
    date: getLocalIstDateStr(),
    materialName: MATERIAL_OPTIONS[0],
    vendorName: '',
    receivedQty: '',
    unit: 'MT',
    billNo: '',
  };
}

export default function PmMaterialPurchaseView({ stores, onNotify }) {
  const { materialPurchases, saveMaterialPurchase, deleteMaterialPurchase } = stores;
  const { vendors } = useMemo(() => getReadOnlyPlantLookups(), []);
  const vendorOptions = vendors.length > 0 ? vendors : DEFAULT_VENDOR_OPTIONS;

  const [selectedDate, setSelectedDate] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(createInitialForm);
  const [formError, setFormError] = useState('');
  const [viewingItem, setViewingItem] = useState(null);
  const [deletingItem, setDeletingItem] = useState(null);

  const visiblePurchases = useMemo(
    () => filterPmRecordsByDate(materialPurchases, selectedDate),
    [materialPurchases, selectedDate]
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
      materialName: entry.materialName || MATERIAL_OPTIONS[0],
      vendorName: entry.vendorName || '',
      receivedQty: entry.receivedQty ?? '',
      unit: entry.unit || 'MT',
      billNo: entry.billNo || '',
    });
    setFormError('');
    setShowForm(true);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const err = validateMaterialPurchaseEntry(form);
    if (err) {
      setFormError(err);
      return;
    }

    saveMaterialPurchase(
      {
        date: form.date,
        materialName: form.materialName.trim(),
        vendorName: form.vendorName.trim(),
        receivedQty: toSafeNumber(form.receivedQty, 2),
        unit: form.unit.trim(),
        billNo: form.billNo.trim(),
      },
      editingId
    );

    setShowForm(false);
    setEditingId(null);
    setFormError('');
    onNotify?.(editingId ? 'Material purchase updated.' : 'Material purchase saved.');
  };

  const confirmDelete = () => {
    if (!deletingItem) return;
    deleteMaterialPurchase(deletingItem.id);
    setDeletingItem(null);
    onNotify?.('Material purchase entry deleted.');
  };

  return (
    <div className="space-y-3.5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-2xl px-4 py-3 shadow-2xs">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
            <PackageCheck className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">Material Purchase</h2>
            <p className="text-xs text-slate-500">Record incoming raw materials and bill/receipt numbers</p>
          </div>
        </div>
        <button
          type="button"
          onClick={openAdd}
          className="px-3.5 py-2 rounded-xl text-xs font-bold bg-[#136dec] hover:bg-[#1258bd] text-white flex items-center gap-1.5 cursor-pointer shadow-2xs"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add Material Purchase</span>
        </button>
      </div>

      {/* Add / Edit Form */}
      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="bg-white border-2 border-emerald-200 rounded-2xl p-4 shadow-sm space-y-3"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-900">
              {editingId ? 'Edit Material Purchase' : 'New Material Purchase'}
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

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Date *</label>
              <input
                type="date"
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold"
                required
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Material Name *</label>
              <input
                type="text"
                list="pm-material-names"
                value={form.materialName}
                onChange={(e) => setForm({ ...form, materialName: e.target.value })}
                placeholder="Select or type material"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold"
                required
              />
              <datalist id="pm-material-names">
                {MATERIAL_OPTIONS.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Vendor / Supplier Name *</label>
              <input
                type="text"
                list="pm-vendor-names"
                value={form.vendorName}
                onChange={(e) => setForm({ ...form, vendorName: e.target.value })}
                placeholder="Select or enter vendor"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold"
                required
              />
              <datalist id="pm-vendor-names">
                {vendorOptions.map((v) => (
                  <option key={v} value={v} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Received Quantity *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={form.receivedQty}
                onChange={(e) => setForm({ ...form, receivedQty: e.target.value })}
                placeholder="e.g. 25"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono font-bold"
                required
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Unit *</label>
              <select
                value={form.unit}
                onChange={(e) => setForm({ ...form, unit: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold"
                required
              >
                {MATERIAL_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Bill / Receipt Number *</label>
              <input
                type="text"
                value={form.billNo}
                onChange={(e) => setForm({ ...form, billNo: e.target.value })}
                placeholder="e.g. BILL-2026-104"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono font-semibold"
                required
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
              className="px-4 py-2 rounded-xl text-xs font-bold bg-emerald-700 hover:bg-emerald-800 text-white cursor-pointer flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{editingId ? 'Update Purchase' : 'Save Purchase'}</span>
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
            {visiblePurchases.length} {visiblePurchases.length === 1 ? 'Purchase' : 'Purchases'}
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
                <th className="py-3 px-4">Material Name</th>
                <th className="py-3 px-4">Vendor Name</th>
                <th className="py-3 px-4 text-right">Quantity</th>
                <th className="py-3 px-4">Unit</th>
                <th className="py-3 px-4">Bill / Receipt Number</th>
                <th className="py-3 px-4 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visiblePurchases.length === 0 ? (
                <tr>
                  <td colSpan="7" className="py-8 text-center text-slate-500">
                    No material purchase entries found. Click &quot;Add Material Purchase&quot; to log an entry.
                  </td>
                </tr>
              ) : (
                visiblePurchases.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-mono text-slate-700">{row.date}</td>
                    <td className="py-3 px-4 font-bold text-slate-900">{row.materialName}</td>
                    <td className="py-3 px-4 text-slate-700">{row.vendorName}</td>
                    <td className="py-3 px-4 text-right font-mono font-bold text-emerald-800">{row.receivedQty}</td>
                    <td className="py-3 px-4 font-semibold text-slate-700">{row.unit}</td>
                    <td className="py-3 px-4 font-mono font-semibold text-slate-800">{row.billNo}</td>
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
          title="Material Purchase Details"
          subtitle={`Bill #${viewingItem.billNo}`}
          fields={[
            { label: 'Date', value: viewingItem.date },
            { label: 'Material Name', value: viewingItem.materialName },
            { label: 'Vendor / Supplier Name', value: viewingItem.vendorName },
            { label: 'Received Quantity', value: `${viewingItem.receivedQty} ${viewingItem.unit}` },
            { label: 'Bill / Receipt Number', value: viewingItem.billNo },
          ]}
          onClose={() => setViewingItem(null)}
        />
      )}

      {/* Delete Confirmation */}
      <PmConfirmDeleteModal
        itemLabel={deletingItem ? `${deletingItem.materialName} — Bill #${deletingItem.billNo}` : ''}
        onCancel={() => setDeletingItem(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
