import React, { useState, useMemo } from 'react';
import { Layers, Plus, Save, X, AlertCircle, FileText, ClipboardCheck } from 'lucide-react';
import { useWorkforce } from '../../context/WorkforceContext';
import { getLocalIstDateStr } from '../../utils/shiftUtils';
import {
  CONCRETE_GRADES,
  filterPmRecordsByDate,
  buildDailyConcreteReport,
  validateActualConcreteEntry,
  validateOnSlipConcreteEntry,
  toSafeNumber,
} from '../../utils/plantManagerUtils';
import { getReadOnlyPlantLookups } from '../../services/plantManagerService';
import { PmDateFilterBar, PmRowActions, PmConfirmDeleteModal, PmDetailModal } from './PmSharedUi';

function createInitialActualForm() {
  return {
    date: getLocalIstDateStr(),
    partyName: '',
    concreteGrade: 'M25',
    cementQty: '',
    flyAshQty: '',
    waterQty: '',
    admixtureQty: '',
    concreteQty: '',
  };
}

function createInitialOnSlipForm() {
  return {
    date: getLocalIstDateStr(),
    partyName: '',
    concreteGrade: 'M25',
    cementQty: '',
    concreteQty: '',
  };
}

export default function PmConcretePlanningView({ stores, onNotify }) {
  const { orders = [] } = useWorkforce();
  const {
    actualConcrete,
    onSlipConcrete,
    saveActualConcrete,
    deleteActualConcrete,
    saveOnSlipConcrete,
    deleteOnSlipConcrete,
  } = stores;

  const { grades, parties } = useMemo(() => getReadOnlyPlantLookups(orders), [orders]);
  const gradeOptions = grades.length > 0 ? grades : CONCRETE_GRADES;

  const [subTab, setSubTab] = useState('actual'); // 'actual' | 'onslip' | 'report'
  const [selectedDate, setSelectedDate] = useState('');
  const [gradeFilter, setGradeFilter] = useState('ALL');
  const [partyFilter, setPartyFilter] = useState('');

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [actualForm, setActualForm] = useState(createInitialActualForm);
  const [onSlipForm, setOnSlipForm] = useState(createInitialOnSlipForm);
  const [formError, setFormError] = useState('');
  const [viewingItem, setViewingItem] = useState(null);
  const [deletingTarget, setDeletingTarget] = useState(null); // { type: 'actual'|'onslip', item }

  const visibleActual = useMemo(
    () => filterPmRecordsByDate(actualConcrete, selectedDate),
    [actualConcrete, selectedDate]
  );

  const visibleOnSlip = useMemo(
    () => filterPmRecordsByDate(onSlipConcrete, selectedDate),
    [onSlipConcrete, selectedDate]
  );

  const reportData = useMemo(
    () =>
      buildDailyConcreteReport({
        actualEntries: actualConcrete,
        onSlipEntries: onSlipConcrete,
        selectedDate,
        gradeFilter,
        partyFilter,
      }),
    [actualConcrete, onSlipConcrete, selectedDate, gradeFilter, partyFilter]
  );

  const switchSubTab = (tab) => {
    setSubTab(tab);
    setShowForm(false);
    setEditingId(null);
    setFormError('');
  };

  const openAddForm = () => {
    setEditingId(null);
    setFormError('');
    if (subTab === 'actual') setActualForm(createInitialActualForm());
    else setOnSlipForm(createInitialOnSlipForm());
    setShowForm(true);
  };

  const openEditActual = (item) => {
    setSubTab('actual');
    setEditingId(item.id);
    setFormError('');
    setActualForm({
      date: item.date || getLocalIstDateStr(),
      partyName: item.partyName || '',
      concreteGrade: item.concreteGrade || 'M25',
      cementQty: item.cementQty ?? '',
      flyAshQty: item.flyAshQty ?? '',
      waterQty: item.waterQty ?? '',
      admixtureQty: item.admixtureQty ?? '',
      concreteQty: item.concreteQty ?? '',
    });
    setShowForm(true);
  };

  const openEditOnSlip = (item) => {
    setSubTab('onslip');
    setEditingId(item.id);
    setFormError('');
    setOnSlipForm({
      date: item.date || getLocalIstDateStr(),
      partyName: item.partyName || '',
      concreteGrade: item.concreteGrade || 'M25',
      cementQty: item.cementQty ?? '',
      concreteQty: item.concreteQty ?? '',
    });
    setShowForm(true);
  };

  const handleSaveActual = (e) => {
    e.preventDefault();
    const err = validateActualConcreteEntry(actualForm);
    if (err) {
      setFormError(err);
      return;
    }
    saveActualConcrete(
      {
        date: actualForm.date,
        partyName: actualForm.partyName.trim(),
        concreteGrade: actualForm.concreteGrade.trim().toUpperCase(),
        cementQty: toSafeNumber(actualForm.cementQty, 2),
        flyAshQty: toSafeNumber(actualForm.flyAshQty, 2),
        waterQty: toSafeNumber(actualForm.waterQty, 2),
        admixtureQty: toSafeNumber(actualForm.admixtureQty, 2),
        concreteQty: toSafeNumber(actualForm.concreteQty, 2),
      },
      editingId
    );
    setShowForm(false);
    setEditingId(null);
    setFormError('');
    onNotify?.(editingId ? 'Actual Concrete entry updated.' : 'Actual Concrete entry saved.');
  };

  const handleSaveOnSlip = (e) => {
    e.preventDefault();
    const err = validateOnSlipConcreteEntry(onSlipForm);
    if (err) {
      setFormError(err);
      return;
    }
    saveOnSlipConcrete(
      {
        date: onSlipForm.date,
        partyName: onSlipForm.partyName.trim(),
        concreteGrade: onSlipForm.concreteGrade.trim().toUpperCase(),
        cementQty: toSafeNumber(onSlipForm.cementQty, 2),
        concreteQty: toSafeNumber(onSlipForm.concreteQty, 2),
      },
      editingId
    );
    setShowForm(false);
    setEditingId(null);
    setFormError('');
    onNotify?.(editingId ? 'On Slip Concrete entry updated.' : 'On Slip Concrete entry saved.');
  };

  const confirmDelete = () => {
    if (!deletingTarget) return;
    if (deletingTarget.type === 'actual') {
      deleteActualConcrete(deletingTarget.item.id);
      onNotify?.('Actual Concrete entry deleted.');
    } else {
      deleteOnSlipConcrete(deletingTarget.item.id);
      onNotify?.('On Slip Concrete entry deleted.');
    }
    setDeletingTarget(null);
  };

  return (
    <div className="space-y-3.5">
      {/* Header & Sub-Section Tabs */}
      <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-2xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-100 text-blue-700 flex items-center justify-center">
              <Layers className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">Concrete Planning</h2>
              <p className="text-xs text-slate-500">
                Record Actual Concrete and On Slip Concrete separately with Daily Concrete Report
              </p>
            </div>
          </div>

          {subTab !== 'report' && (
            <button
              type="button"
              onClick={openAddForm}
              className="px-3.5 py-2 rounded-xl text-xs font-bold bg-[#136dec] hover:bg-[#1258bd] text-white flex items-center gap-1.5 cursor-pointer shadow-2xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{subTab === 'actual' ? 'Add Actual Concrete' : 'Add On Slip Concrete'}</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100">
          <button
            type="button"
            onClick={() => switchSubTab('actual')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition ${
              subTab === 'actual'
                ? 'bg-[#136dec] text-white shadow-2xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Actual Concrete ({actualConcrete.length})</span>
          </button>

          <button
            type="button"
            onClick={() => switchSubTab('onslip')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition ${
              subTab === 'onslip'
                ? 'bg-purple-700 text-white shadow-2xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>On Slip Concrete ({onSlipConcrete.length})</span>
          </button>

          <button
            type="button"
            onClick={() => switchSubTab('report')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition ${
              subTab === 'report'
                ? 'bg-emerald-700 text-white shadow-2xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <ClipboardCheck className="w-3.5 h-3.5" />
            <span>Daily Concrete Report</span>
          </button>
        </div>
      </div>

      {/* SECTION A FORM: ACTUAL CONCRETE */}
      {showForm && subTab === 'actual' && (
        <form
          onSubmit={handleSaveActual}
          className="bg-white border-2 border-blue-200 rounded-2xl p-4 shadow-sm space-y-3"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-blue-900">
              {editingId ? 'Edit Actual Concrete' : 'New Actual Concrete Record'}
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

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Date *</label>
              <input
                type="date"
                value={actualForm.date}
                onChange={(e) => setActualForm({ ...actualForm, date: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold"
                required
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Party / Customer Name</label>
              <input
                type="text"
                list="pm-party-names"
                value={actualForm.partyName}
                onChange={(e) => setActualForm({ ...actualForm, partyName: e.target.value })}
                placeholder="e.g. Kulkarni Builders"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Concrete Grade *</label>
              <select
                value={actualForm.concreteGrade}
                onChange={(e) => setActualForm({ ...actualForm, concreteGrade: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-bold"
                required
              >
                {gradeOptions.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Concrete Quantity (m³) *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={actualForm.concreteQty}
                onChange={(e) => setActualForm({ ...actualForm, concreteQty: e.target.value })}
                placeholder="e.g. 6.0"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono font-bold"
                required
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Cement Quantity (kg) *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={actualForm.cementQty}
                onChange={(e) => setActualForm({ ...actualForm, cementQty: e.target.value })}
                placeholder="e.g. 2160"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono font-bold"
                required
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Fly Ash Quantity (kg) *</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={actualForm.flyAshQty}
                onChange={(e) => setActualForm({ ...actualForm, flyAshQty: e.target.value })}
                placeholder="e.g. 360"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono font-bold"
                required
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Water Quantity (Litres) *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={actualForm.waterQty}
                onChange={(e) => setActualForm({ ...actualForm, waterQty: e.target.value })}
                placeholder="e.g. 990"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono font-bold"
                required
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Add (Admixture) Qty (Litres/kg) *</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={actualForm.admixtureQty}
                onChange={(e) => setActualForm({ ...actualForm, admixtureQty: e.target.value })}
                placeholder="e.g. 18.0"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono font-bold"
                required
              />
            </div>
          </div>

          <datalist id="pm-party-names">
            {parties.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>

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
              <span>{editingId ? 'Update Actual Concrete' : 'Save Actual Concrete'}</span>
            </button>
          </div>
        </form>
      )}

      {/* SECTION B FORM: ON SLIP CONCRETE */}
      {showForm && subTab === 'onslip' && (
        <form
          onSubmit={handleSaveOnSlip}
          className="bg-white border-2 border-purple-200 rounded-2xl p-4 shadow-sm space-y-3"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-purple-900">
              {editingId ? 'Edit On Slip Concrete' : 'New On Slip Concrete Record'}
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
                value={onSlipForm.date}
                onChange={(e) => setOnSlipForm({ ...onSlipForm, date: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold"
                required
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Party / Customer Name</label>
              <input
                type="text"
                list="pm-party-names"
                value={onSlipForm.partyName}
                onChange={(e) => setOnSlipForm({ ...onSlipForm, partyName: e.target.value })}
                placeholder="e.g. Kulkarni Builders"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Concrete Grade *</label>
              <select
                value={onSlipForm.concreteGrade}
                onChange={(e) => setOnSlipForm({ ...onSlipForm, concreteGrade: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-bold"
                required
              >
                {gradeOptions.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Cement Quantity (kg) *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={onSlipForm.cementQty}
                onChange={(e) => setOnSlipForm({ ...onSlipForm, cementQty: e.target.value })}
                placeholder="e.g. 2200"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono font-bold"
                required
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Concrete Quantity (m³) *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={onSlipForm.concreteQty}
                onChange={(e) => setOnSlipForm({ ...onSlipForm, concreteQty: e.target.value })}
                placeholder="e.g. 6.0"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono font-bold"
                required
              />
            </div>
          </div>

          <datalist id="pm-party-names">
            {parties.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>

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
              className="px-4 py-2 rounded-xl text-xs font-bold bg-purple-700 hover:bg-purple-800 text-white cursor-pointer flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{editingId ? 'Update On Slip Concrete' : 'Save On Slip Concrete'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Date Filter & Report Filters */}
      <PmDateFilterBar
        selectedDate={selectedDate}
        onChangeDate={setSelectedDate}
        extraRight={
          subTab === 'report' ? (
            <>
              <select
                value={gradeFilter}
                onChange={(e) => setGradeFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-800"
              >
                <option value="ALL">All Grades</option>
                {gradeOptions.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={partyFilter}
                onChange={(e) => setPartyFilter(e.target.value)}
                placeholder="Filter by Party name..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-50 text-xs text-slate-800 w-44"
              />
            </>
          ) : null
        }
      />

      {/* SECTION A TABLE: ACTUAL CONCRETE */}
      {subTab === 'actual' && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#123B6D] text-white font-mono text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="py-3 px-3">Date</th>
                  <th className="py-3 px-3">Party / Customer</th>
                  <th className="py-3 px-3">Grade</th>
                  <th className="py-3 px-3 text-right">Cement (kg)</th>
                  <th className="py-3 px-3 text-right">Fly Ash (kg)</th>
                  <th className="py-3 px-3 text-right">Water (L)</th>
                  <th className="py-3 px-3 text-right">Add.</th>
                  <th className="py-3 px-3 text-right">Concrete (m³)</th>
                  <th className="py-3 px-3 text-center">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleActual.length === 0 ? (
                  <tr>
                    <td colSpan="9" className="py-8 text-center text-slate-500">
                      No Actual Concrete records found. Click &quot;Add Actual Concrete&quot; to record production.
                    </td>
                  </tr>
                ) : (
                  visibleActual.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50">
                      <td className="py-3 px-3 font-mono text-slate-700">{row.date}</td>
                      <td className="py-3 px-3 font-semibold text-slate-900">{row.partyName || 'General / Plant'}</td>
                      <td className="py-3 px-3 font-mono font-bold text-blue-700">{row.concreteGrade}</td>
                      <td className="py-3 px-3 text-right font-mono">{row.cementQty}</td>
                      <td className="py-3 px-3 text-right font-mono">{row.flyAshQty}</td>
                      <td className="py-3 px-3 text-right font-mono">{row.waterQty}</td>
                      <td className="py-3 px-3 text-right font-mono">{row.admixtureQty}</td>
                      <td className="py-3 px-3 text-right font-mono font-bold text-slate-900">{row.concreteQty} m³</td>
                      <td className="py-3 px-3">
                        <PmRowActions
                          onView={() => setViewingItem({ kind: 'Actual Concrete', row })}
                          onEdit={() => openEditActual(row)}
                          onDelete={() => setDeletingTarget({ type: 'actual', item: row })}
                        />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SECTION B TABLE: ON SLIP CONCRETE */}
      {subTab === 'onslip' && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-purple-900 text-white font-mono text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Party / Customer</th>
                  <th className="py-3 px-4">Concrete Grade</th>
                  <th className="py-3 px-4 text-right">Cement Quantity (kg)</th>
                  <th className="py-3 px-4 text-right">Concrete Quantity (m³)</th>
                  <th className="py-3 px-4 text-center">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleOnSlip.length === 0 ? (
                  <tr>
                    <td colSpan="6" className="py-8 text-center text-slate-500">
                      No On Slip Concrete records found. Click &quot;Add On Slip Concrete&quot; to record a slip entry.
                    </td>
                  </tr>
                ) : (
                  visibleOnSlip.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-mono text-slate-700">{row.date}</td>
                      <td className="py-3 px-4 font-semibold text-slate-900">{row.partyName || 'General / Plant'}</td>
                      <td className="py-3 px-4 font-mono font-bold text-purple-800">{row.concreteGrade}</td>
                      <td className="py-3 px-4 text-right font-mono">{row.cementQty} kg</td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">{row.concreteQty} m³</td>
                      <td className="py-3 px-4">
                        <PmRowActions
                          onView={() => setViewingItem({ kind: 'On Slip Concrete', row })}
                          onEdit={() => openEditOnSlip(row)}
                          onDelete={() => setDeletingTarget({ type: 'onslip', item: row })}
                        />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SECTION C: DAILY CONCRETE REPORT */}
      {subTab === 'report' && (
        <div className="space-y-3.5">
          {/* Totals */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="bg-blue-50/70 border border-blue-200 rounded-2xl p-4">
              <span className="text-xs font-bold text-blue-800">Total Actual Concrete Production</span>
              <div className="text-2xl font-black font-mono text-blue-950 mt-1">{reportData.totalActualM3} m³</div>
            </div>
            <div className="bg-purple-50/70 border border-purple-200 rounded-2xl p-4">
              <span className="text-xs font-bold text-purple-800">Total On Slip Concrete Quantity</span>
              <div className="text-2xl font-black font-mono text-purple-950 mt-1">{reportData.totalOnSlipM3} m³</div>
            </div>
          </div>

          {/* Main Report Table: Date, Party/Customer Name, Concrete Grade, Actual Qty, On Slip Qty */}
          <div className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-800">
              Daily Concrete Summary (Actual vs On Slip)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#123B6D] text-white font-mono text-[11px] uppercase tracking-wider">
                  <tr>
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Party / Customer Name</th>
                    <th className="py-3 px-4">Concrete Grade</th>
                    <th className="py-3 px-4 text-right">Actual Concrete Quantity</th>
                    <th className="py-3 px-4 text-right">On Slip Concrete Quantity</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {reportData.rows.length === 0 ? (
                    <tr>
                      <td colSpan="5" className="py-8 text-center text-slate-500">
                        No concrete records match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    reportData.rows.map((r) => (
                      <tr key={r.key} className="hover:bg-slate-50">
                        <td className="py-3 px-4 font-mono text-slate-700">{r.date}</td>
                        <td className="py-3 px-4 font-semibold text-slate-900">{r.partyName}</td>
                        <td className="py-3 px-4 font-mono font-bold text-blue-700">{r.concreteGrade}</td>
                        <td className="py-3 px-4 text-right font-mono font-bold text-blue-900">{r.actualQty} m³</td>
                        <td className="py-3 px-4 text-right font-mono font-bold text-purple-900">{r.onSlipQty} m³</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Grade-wise & Party-wise Breakdowns */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            <div className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-800">
                Grade-wise Production
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-100 text-slate-700 font-mono text-[11px] uppercase">
                    <tr>
                      <th className="py-2.5 px-4">Grade</th>
                      <th className="py-2.5 px-4 text-right">Actual (m³)</th>
                      <th className="py-2.5 px-4 text-right">On Slip (m³)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {reportData.gradeSummary.length === 0 ? (
                      <tr>
                        <td colSpan="3" className="py-5 text-center text-slate-400">
                          No data
                        </td>
                      </tr>
                    ) : (
                      reportData.gradeSummary.map((g) => (
                        <tr key={g.concreteGrade}>
                          <td className="py-2.5 px-4 font-mono font-bold text-slate-900">{g.concreteGrade}</td>
                          <td className="py-2.5 px-4 text-right font-mono font-bold text-blue-800">{g.actualQty} m³</td>
                          <td className="py-2.5 px-4 text-right font-mono font-bold text-purple-800">{g.onSlipQty} m³</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-800">
                Party-wise Production
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-100 text-slate-700 font-mono text-[11px] uppercase">
                    <tr>
                      <th className="py-2.5 px-4">Party / Customer</th>
                      <th className="py-2.5 px-4 text-right">Actual (m³)</th>
                      <th className="py-2.5 px-4 text-right">On Slip (m³)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {reportData.partySummary.length === 0 ? (
                      <tr>
                        <td colSpan="3" className="py-5 text-center text-slate-400">
                          No data
                        </td>
                      </tr>
                    ) : (
                      reportData.partySummary.map((p) => (
                        <tr key={p.partyName}>
                          <td className="py-2.5 px-4 font-semibold text-slate-900">{p.partyName}</td>
                          <td className="py-2.5 px-4 text-right font-mono font-bold text-blue-800">{p.actualQty} m³</td>
                          <td className="py-2.5 px-4 text-right font-mono font-bold text-purple-800">{p.onSlipQty} m³</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* View Modal */}
      {viewingItem && (
        <PmDetailModal
          title={`${viewingItem.kind} Details`}
          subtitle={`${viewingItem.row.concreteGrade} • ${viewingItem.row.date}`}
          fields={
            viewingItem.kind === 'Actual Concrete'
              ? [
                  { label: 'Date', value: viewingItem.row.date },
                  { label: 'Party / Customer', value: viewingItem.row.partyName || 'General / Plant' },
                  { label: 'Concrete Grade', value: viewingItem.row.concreteGrade },
                  { label: 'Concrete Quantity', value: `${viewingItem.row.concreteQty} m³` },
                  { label: 'Cement Quantity', value: `${viewingItem.row.cementQty} kg` },
                  { label: 'Fly Ash Quantity', value: `${viewingItem.row.flyAshQty} kg` },
                  { label: 'Water Quantity', value: `${viewingItem.row.waterQty} Litres` },
                  { label: 'Admixture Quantity', value: `${viewingItem.row.admixtureQty}` },
                ]
              : [
                  { label: 'Date', value: viewingItem.row.date },
                  { label: 'Party / Customer', value: viewingItem.row.partyName || 'General / Plant' },
                  { label: 'Concrete Grade', value: viewingItem.row.concreteGrade },
                  { label: 'Cement Quantity', value: `${viewingItem.row.cementQty} kg` },
                  { label: 'Concrete Quantity', value: `${viewingItem.row.concreteQty} m³` },
                ]
          }
          onClose={() => setViewingItem(null)}
        />
      )}

      {/* Delete Confirmation */}
      <PmConfirmDeleteModal
        itemLabel={
          deletingTarget
            ? `${deletingTarget.type === 'actual' ? 'Actual' : 'On Slip'} ${deletingTarget.item.concreteGrade} (${deletingTarget.item.date})`
            : ''
        }
        onCancel={() => setDeletingTarget(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
