import React, { useState, useMemo } from 'react';
import { Wrench, Plus, Save, X, AlertCircle, CheckCircle2, Clock } from 'lucide-react';
import { getLocalIstDateStr } from '../../utils/shiftUtils';
import {
  MAINTENANCE_MACHINES,
  MAINTENANCE_STATUSES,
  filterPmRecordsByDate,
  validateMaintenanceEntry,
  toSafeNumber,
} from '../../utils/plantManagerUtils';
import { PmDateFilterBar, PmRowActions, PmConfirmDeleteModal, PmDetailModal } from './PmSharedUi';

function createInitialForm() {
  return {
    date: getLocalIstDateStr(),
    machineName: MAINTENANCE_MACHINES[0],
    problemDescription: '',
    maintenanceWork: '',
    expense: '',
    status: 'Pending',
  };
}

export default function PmMaintenanceView({ stores, onNotify }) {
  const { maintenanceLogs, saveMaintenanceLog, deleteMaintenanceLog } = stores;

  const [selectedDate, setSelectedDate] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(createInitialForm);
  const [formError, setFormError] = useState('');
  const [viewingItem, setViewingItem] = useState(null);
  const [deletingItem, setDeletingItem] = useState(null);

  const visibleLogs = useMemo(() => {
    const byDate = filterPmRecordsByDate(maintenanceLogs, selectedDate);
    if (statusFilter === 'ALL') return byDate;
    return byDate.filter((m) => m.status === statusFilter);
  }, [maintenanceLogs, selectedDate, statusFilter]);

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
      machineName: entry.machineName || MAINTENANCE_MACHINES[0],
      problemDescription: entry.problemDescription || '',
      maintenanceWork: entry.maintenanceWork || '',
      expense: entry.expense ?? '',
      status: entry.status || 'Pending',
    });
    setFormError('');
    setShowForm(true);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const err = validateMaintenanceEntry(form);
    if (err) {
      setFormError(err);
      return;
    }

    saveMaintenanceLog(
      {
        date: form.date,
        machineName: form.machineName.trim(),
        problemDescription: form.problemDescription.trim(),
        maintenanceWork: form.maintenanceWork.trim(),
        expense: toSafeNumber(form.expense, 2),
        status: form.status,
      },
      editingId
    );

    setShowForm(false);
    setEditingId(null);
    setFormError('');
    onNotify?.(editingId ? 'Maintenance record updated.' : 'Maintenance record saved.');
  };

  const toggleStatus = (row) => {
    const nextStatus = row.status === 'Completed' ? 'Pending' : 'Completed';
    saveMaintenanceLog({ status: nextStatus }, row.id);
    onNotify?.(`Status updated to ${nextStatus}.`);
  };

  const confirmDelete = () => {
    if (!deletingItem) return;
    deleteMaintenanceLog(deletingItem.id);
    setDeletingItem(null);
    onNotify?.('Maintenance record deleted.');
  };

  return (
    <div className="space-y-3.5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-2xl px-4 py-3 shadow-2xs">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center">
            <Wrench className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">Maintenance</h2>
            <p className="text-xs text-slate-500">Daily plant machinery &amp; equipment maintenance logs</p>
          </div>
        </div>
        <button
          type="button"
          onClick={openAdd}
          className="px-3.5 py-2 rounded-xl text-xs font-bold bg-[#136dec] hover:bg-[#1258bd] text-white flex items-center gap-1.5 cursor-pointer shadow-2xs"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add Maintenance</span>
        </button>
      </div>

      {/* Add / Edit Form */}
      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="bg-white border-2 border-rose-200 rounded-2xl p-4 shadow-sm space-y-3"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-rose-900">
              {editingId ? 'Edit Maintenance Record' : 'New Maintenance Entry'}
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
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Machine Name *</label>
              <input
                type="text"
                list="pm-maintenance-machines"
                value={form.machineName}
                onChange={(e) => setForm({ ...form, machineName: e.target.value })}
                placeholder="Select or enter machine"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold"
                required
              />
              <datalist id="pm-maintenance-machines">
                {MAINTENANCE_MACHINES.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Maintenance Expense (₹) *</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={form.expense}
                onChange={(e) => setForm({ ...form, expense: e.target.value })}
                placeholder="e.g. 1500"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono font-bold"
                required
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Status *</label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-bold"
                required
              >
                {MAINTENANCE_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Problem Description *</label>
              <input
                type="text"
                value={form.problemDescription}
                onChange={(e) => setForm({ ...form, problemDescription: e.target.value })}
                placeholder="Describe machine issue or breakdown"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs"
                required
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Maintenance Work Details *</label>
              <input
                type="text"
                value={form.maintenanceWork}
                onChange={(e) => setForm({ ...form, maintenanceWork: e.target.value })}
                placeholder="Describe repair, parts replaced, or servicing performed"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs"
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
              className="px-4 py-2 rounded-xl text-xs font-bold bg-[#136dec] hover:bg-[#1258bd] text-white cursor-pointer flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{editingId ? 'Update Maintenance' : 'Save Maintenance'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Filters */}
      <PmDateFilterBar
        selectedDate={selectedDate}
        onChangeDate={setSelectedDate}
        extraRight={
          <div className="flex items-center gap-1.5">
            {['ALL', 'Pending', 'Completed'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition ${
                  statusFilter === st
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {st === 'ALL' ? 'All Status' : st}
              </button>
            ))}
          </div>
        }
      />

      {/* History Table */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#123B6D] text-white font-mono text-[11px] uppercase tracking-wider">
              <tr>
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Machine Name</th>
                <th className="py-3 px-4">Problem</th>
                <th className="py-3 px-4">Maintenance Work</th>
                <th className="py-3 px-4 text-right">Expense</th>
                <th className="py-3 px-4 text-center">Status</th>
                <th className="py-3 px-4 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleLogs.length === 0 ? (
                <tr>
                  <td colSpan="7" className="py-8 text-center text-slate-500">
                    No maintenance records found. Click &quot;Add Maintenance&quot; to log an entry.
                  </td>
                </tr>
              ) : (
                visibleLogs.map((row) => {
                  const isDone = row.status === 'Completed';
                  return (
                    <tr key={row.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-mono text-slate-700 whitespace-nowrap">{row.date}</td>
                      <td className="py-3 px-4 font-bold text-slate-900">{row.machineName}</td>
                      <td className="py-3 px-4 text-slate-700 max-w-xs truncate">{row.problemDescription}</td>
                      <td className="py-3 px-4 text-slate-700 max-w-xs truncate">{row.maintenanceWork}</td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">
                        ₹{Number(row.expense || 0).toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <button
                          type="button"
                          onClick={() => toggleStatus(row)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold cursor-pointer transition ${
                            isDone
                              ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                              : 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                          }`}
                          title="Click to toggle Pending / Completed"
                        >
                          {isDone ? <CheckCircle2 className="w-3 h-3" /> : <Clock className="w-3 h-3" />}
                          <span>{row.status}</span>
                        </button>
                      </td>
                      <td className="py-3 px-4">
                        <PmRowActions
                          onView={() => setViewingItem(row)}
                          onEdit={() => openEdit(row)}
                          onDelete={() => setDeletingItem(row)}
                        />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* View Modal */}
      {viewingItem && (
        <PmDetailModal
          title="Maintenance Record Details"
          subtitle={`${viewingItem.machineName} • ${viewingItem.date}`}
          fields={[
            { label: 'Date', value: viewingItem.date },
            { label: 'Machine Name', value: viewingItem.machineName },
            { label: 'Expense', value: `₹${Number(viewingItem.expense || 0).toLocaleString()}` },
            { label: 'Status', value: viewingItem.status },
            { label: 'Problem Description', value: viewingItem.problemDescription, full: true },
            { label: 'Maintenance Work Details', value: viewingItem.maintenanceWork, full: true },
          ]}
          onClose={() => setViewingItem(null)}
        />
      )}

      {/* Delete Confirmation */}
      <PmConfirmDeleteModal
        itemLabel={deletingItem ? `${deletingItem.machineName} (${deletingItem.date})` : ''}
        onCancel={() => setDeletingItem(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
