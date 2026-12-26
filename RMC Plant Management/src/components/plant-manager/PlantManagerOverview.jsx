import React from 'react';
import {
  Fuel,
  Layers,
  PackageCheck,
  Wrench,
  FileBarChart,
  ArrowRight,
  Clock,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { computePmDashboardMetrics, sortPmRecordsDesc } from '../../utils/plantManagerUtils';

export default function PlantManagerOverview({ stores, onNavigateTab }) {
  const {
    dieselEntries,
    actualConcrete,
    onSlipConcrete,
    materialPurchases,
    maintenanceLogs,
  } = stores;

  const metrics = computePmDashboardMetrics({
    dieselEntries,
    actualConcrete,
    onSlipConcrete,
    materialPurchases,
    maintenanceLogs,
  });

  const recentDiesel = sortPmRecordsDesc(dieselEntries).slice(0, 4);
  const recentConcrete = sortPmRecordsDesc([
    ...actualConcrete.map((c) => ({ ...c, _kind: 'Actual' })),
    ...onSlipConcrete.map((c) => ({ ...c, _kind: 'On Slip' })),
  ]).slice(0, 4);
  const recentMaterials = sortPmRecordsDesc(materialPurchases).slice(0, 4);
  const recentMaintenance = sortPmRecordsDesc(maintenanceLogs).slice(0, 4);

  const summaryCards = [
    {
      id: 'pm-diesel',
      title: "Today's Diesel Usage",
      value: `${metrics.todayDieselLitres} L`,
      sub: `Day Out: ${metrics.todayDayOutLitres} L • ${metrics.todayDieselCount} entries`,
      icon: Fuel,
      accent: 'border-slate-200 bg-white hover:border-blue-400',
      iconBg: 'bg-amber-100 text-amber-700',
    },
    {
      id: 'pm-concrete',
      title: "Today's Concrete Production",
      value: `${metrics.todayActualM3} m³`,
      sub: `Actual • On Slip: ${metrics.todayOnSlipM3} m³`,
      icon: Layers,
      accent: 'border-slate-200 bg-white hover:border-blue-400',
      iconBg: 'bg-blue-100 text-blue-700',
    },
    {
      id: 'pm-material',
      title: "Today's Material Received",
      value: `${metrics.todayMaterialCount} Entries`,
      sub: metrics.materialUnitSummary,
      icon: PackageCheck,
      accent: 'border-slate-200 bg-white hover:border-blue-400',
      iconBg: 'bg-emerald-100 text-emerald-700',
    },
    {
      id: 'pm-maintenance',
      title: 'Pending Maintenance',
      value: `${metrics.pendingMaintenanceCount} Tasks`,
      sub: `${metrics.totalMaintenanceCount} total logged`,
      icon: Wrench,
      accent: 'border-slate-200 bg-white hover:border-blue-400',
      iconBg: 'bg-rose-100 text-rose-700',
    },
  ];

  return (
    <div className="space-y-4">
      {/* Quick Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-2xl px-4 py-3 shadow-2xs">
        <div>
          <h2 className="text-sm sm:text-base font-bold text-slate-900">Plant Manager Workspace</h2>
          <p className="text-xs text-slate-500">
            Select a module below to record today&apos;s entries or review history ({metrics.today}).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigateTab('attendance')}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 flex items-center gap-1.5 shadow-2xs cursor-pointer"
          >
            <Clock className="w-3.5 h-3.5 text-[#136dec]" />
            <span>My Attendance</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigateTab('pm-reports')}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-[#136dec] hover:bg-[#1258bd] text-white flex items-center gap-1.5 shadow-2xs cursor-pointer"
          >
            <FileBarChart className="w-3.5 h-3.5" />
            <span>Open Daily Reports</span>
          </button>
        </div>
      </div>

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {summaryCards.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.id}
              type="button"
              onClick={() => onNavigateTab(card.id)}
              className={`text-left p-4 rounded-2xl border-2 ${card.accent} hover:shadow-md transition-all cursor-pointer flex flex-col justify-between group`}
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-bold text-slate-600">{card.title}</span>
                <span className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${card.iconBg}`}>
                  <Icon className="w-4 h-4" />
                </span>
              </div>
              <div className="mt-3">
                <div className="text-xl font-black font-mono text-slate-900">{card.value}</div>
                <div className="text-[11px] text-slate-600 mt-1 flex items-center justify-between gap-1">
                  <span className="truncate">{card.sub}</span>
                  <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:translate-x-0.5 transition-transform shrink-0" />
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* 4 Recent Activity Sections */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        {/* Recent Diesel Entries */}
        <section className="bg-white border border-slate-200 rounded-2xl p-4 shadow-2xs">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2.5 mb-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
              <Fuel className="w-4 h-4 text-amber-600" />
              <span>Recent Diesel Entries</span>
            </h3>
            <button
              type="button"
              onClick={() => onNavigateTab('pm-diesel')}
              className="text-[11px] font-bold text-blue-600 hover:underline cursor-pointer"
            >
              Manage →
            </button>
          </div>
          {recentDiesel.length === 0 ? (
            <p className="text-xs text-slate-400 py-4 text-center">No diesel entries recorded yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {recentDiesel.map((d) => (
                <div key={d.id} className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 truncate">
                      {d.vehicleNo} <span className="font-normal text-slate-500">• {d.vehicleType}</span>
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">{d.date}</div>
                  </div>
                  <div className="text-right shrink-0 font-mono">
                    <div className="font-bold text-amber-800">{d.dieselQty} L</div>
                    <div className="text-[10px] text-slate-500">Day Out: {d.dayOutDiesel ?? 0} L</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Recent Concrete Entries */}
        <section className="bg-white border border-slate-200 rounded-2xl p-4 shadow-2xs">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2.5 mb-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-blue-600" />
              <span>Recent Concrete Entries</span>
            </h3>
            <button
              type="button"
              onClick={() => onNavigateTab('pm-concrete')}
              className="text-[11px] font-bold text-blue-600 hover:underline cursor-pointer"
            >
              Manage →
            </button>
          </div>
          {recentConcrete.length === 0 ? (
            <p className="text-xs text-slate-400 py-4 text-center">No concrete entries recorded yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {recentConcrete.map((c) => (
                <div key={c.id} className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 flex items-center gap-1.5 truncate">
                      <span>{c.concreteGrade}</span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${
                          c._kind === 'Actual'
                            ? 'bg-blue-100 text-blue-800'
                            : 'bg-purple-100 text-purple-800'
                        }`}
                      >
                        {c._kind}
                      </span>
                      {c.partyName && <span className="text-slate-600 font-medium truncate">• {c.partyName}</span>}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      {c.date} • Cement: {c.cementQty} kg
                    </div>
                  </div>
                  <div className="font-mono font-bold text-slate-900 shrink-0">{c.concreteQty} m³</div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Recent Material Purchases */}
        <section className="bg-white border border-slate-200 rounded-2xl p-4 shadow-2xs">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2.5 mb-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
              <PackageCheck className="w-4 h-4 text-emerald-600" />
              <span>Recent Material Purchases</span>
            </h3>
            <button
              type="button"
              onClick={() => onNavigateTab('pm-material')}
              className="text-[11px] font-bold text-blue-600 hover:underline cursor-pointer"
            >
              Manage →
            </button>
          </div>
          {recentMaterials.length === 0 ? (
            <p className="text-xs text-slate-400 py-4 text-center">No material purchases recorded yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {recentMaterials.map((m) => (
                <div key={m.id} className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 truncate">{m.materialName}</div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {m.date} • {m.vendorName} • Bill #{m.billNo}
                    </div>
                  </div>
                  <div className="font-mono font-bold text-emerald-700 shrink-0">
                    {m.receivedQty} {m.unit}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Recent Maintenance Activities */}
        <section className="bg-white border border-slate-200 rounded-2xl p-4 shadow-2xs">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2.5 mb-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
              <Wrench className="w-4 h-4 text-rose-600" />
              <span>Recent Maintenance Activities</span>
            </h3>
            <button
              type="button"
              onClick={() => onNavigateTab('pm-maintenance')}
              className="text-[11px] font-bold text-blue-600 hover:underline cursor-pointer"
            >
              Manage →
            </button>
          </div>
          {recentMaintenance.length === 0 ? (
            <p className="text-xs text-slate-400 py-4 text-center">No maintenance records logged yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {recentMaintenance.map((m) => {
                const isDone = m.status === 'Completed';
                return (
                  <div key={m.id} className="py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 truncate">{m.machineName}</div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {m.date} • {m.problemDescription}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          isDone
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {isDone ? <CheckCircle2 className="w-3 h-3" /> : <Clock className="w-3 h-3" />}
                        <span>{m.status}</span>
                      </span>
                      <div className="text-[11px] font-mono text-slate-600 mt-0.5">₹{Number(m.expense || 0).toLocaleString()}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
