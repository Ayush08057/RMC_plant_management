import React from 'react';
import { Calendar, Eye, Edit3, Trash2, AlertTriangle, X, Check } from 'lucide-react';
import Modal from '../dashboard/Modal';

export function PmDateFilterBar({ selectedDate, onChangeDate, extraRight = null, label = 'Filter by Date' }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 shadow-2xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold text-slate-600 flex items-center gap-1.5">
          <Calendar className="w-3.5 h-3.5 text-blue-600" />
          <span>{label}:</span>
        </span>
        <input
          type="date"
          value={selectedDate}
          onChange={(e) => onChangeDate(e.target.value)}
          className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        {selectedDate && (
          <button
            type="button"
            onClick={() => onChangeDate('')}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer flex items-center gap-1"
          >
            <X className="w-3 h-3" />
            <span>Show All Dates</span>
          </button>
        )}
      </div>
      {extraRight && <div className="flex flex-wrap items-center gap-2">{extraRight}</div>}
    </div>
  );
}

export function PmRowActions({ onView, onEdit, onDelete, extraButton = null }) {
  return (
    <div className="flex items-center justify-center gap-1">
      {extraButton}
      {onView && (
        <button
          type="button"
          onClick={onView}
          className="p-1.5 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 transition cursor-pointer"
          title="View Entry"
        >
          <Eye className="w-3.5 h-3.5" />
        </button>
      )}
      {onEdit && (
        <button
          type="button"
          onClick={onEdit}
          className="p-1.5 rounded-lg text-slate-500 hover:text-amber-700 hover:bg-amber-50 transition cursor-pointer"
          title="Edit Entry"
        >
          <Edit3 className="w-3.5 h-3.5" />
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 transition cursor-pointer"
          title="Delete Entry"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}

export function PmConfirmDeleteModal({ itemLabel, onCancel, onConfirm }) {
  if (!itemLabel) return null;
  return (
    <Modal
      isOpen={Boolean(itemLabel)}
      onClose={onCancel}
      title="Confirm Delete"
      subtitle="This action cannot be undone."
      icon={AlertTriangle}
      maxWidth="max-w-sm"
    >
      <div className="space-y-4 text-xs text-slate-700">
        <p className="leading-relaxed">
          Are you sure you want to delete <strong className="text-slate-900">{itemLabel}</strong>?
        </p>
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white cursor-pointer flex items-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function PmDetailModal({ title, subtitle, fields = [], onClose }) {
  if (!fields || fields.length === 0) return null;
  return (
    <Modal
      isOpen={true}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      icon={Eye}
      maxWidth="max-w-md"
    >
      <div className="space-y-2.5 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-slate-50 border border-slate-200 rounded-xl p-3">
          {fields.map((f) => (
            <div key={f.label} className={f.full ? 'sm:col-span-2' : ''}>
              <span className="text-[10px] font-bold uppercase text-slate-500 block">{f.label}</span>
              <span className="text-xs font-semibold text-slate-900 break-words mt-0.5 block">
                {f.value ?? '--'}
              </span>
            </div>
          ))}
        </div>
        <div className="flex justify-end pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white cursor-pointer flex items-center gap-1.5"
          >
            <Check className="w-3.5 h-3.5" />
            <span>Close</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}
