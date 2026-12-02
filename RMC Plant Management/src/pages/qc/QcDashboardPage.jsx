import React, { useState, useEffect } from 'react';
import AppLayout from '../../components/dashboard/AppLayout';
import KPICard from '../../components/dashboard/KPICard';
import DataTable from '../../components/dashboard/DataTable';
import StatusBadge from '../../components/dashboard/StatusBadge';
import QuickAction from '../../components/dashboard/QuickAction';
import AlertCard from '../../components/dashboard/AlertCard';
import Modal from '../../components/dashboard/Modal';
import Toast from '../../components/dashboard/Toast';
import {
  FlaskConical,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  FileText,
  Plus,
  Sliders,
  Layers,
  Thermometer,
  Download,
  Clock,
  Trash2
} from 'lucide-react';
import { MOCK_QC_DATA } from '../../data/mockDashboardData';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import AttendanceManagementView from '../../components/workforce/AttendanceManagementView';
import DailyWorkView from '../../components/workforce/DailyWorkView';
import LeaveManagementView from '../../components/workforce/LeaveManagementView';
import EmployeeDocumentsView from '../../components/workforce/EmployeeDocumentsView';
import HrReportsView from '../../components/workforce/HrReportsView';
import RolePersonalAttendanceView from '../../components/workforce/RolePersonalAttendanceView';
import QcCubeTestingView from '../../components/operations/QcCubeTestingView';

export default function QcDashboardPage() {
  const { user } = useAuth();
  const { language } = useLanguage();
  const [activeTab, setActiveTabState] = useState(() => {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const urlTab = urlParams.get('tab');
      if (urlTab) return urlTab;
      const saved = sessionStorage.getItem('rmc_qc_active_tab');
      if (saved) return saved;
    } catch {}
    return 'dashboard';
  });

  const setActiveTab = (tab) => {
    setActiveTabState(tab);
    try {
      sessionStorage.setItem('rmc_qc_active_tab', tab);
      const url = new URL(window.location.href);
      if (tab === 'dashboard') {
        url.searchParams.delete('tab');
      } else {
        url.searchParams.set('tab', tab);
      }
      window.history.replaceState({}, '', url.toString());
    } catch {}
  };

  useEffect(() => {
    const handlePopState = () => {
      try {
        const urlParams = new URLSearchParams(window.location.search);
        const urlTab = urlParams.get('tab') || 'dashboard';
        setActiveTabState(urlTab);
        sessionStorage.setItem('rmc_qc_active_tab', urlTab);
      } catch {}
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);
  const [qcSubTab, setQcSubTab] = useState('cubes'); // 'cubes' or 'slump'
  const [toastMessage, setToastMessage] = useState(null);
  const [showTestModal, setShowTestModal] = useState(false);
  const [showCertModal, setShowCertModal] = useState(false);

  const [qcTests, setQcTests] = useState(MOCK_QC_DATA.tests);
  const { kpis, cubeSchedule, failedBatches } = MOCK_QC_DATA;

  // New QC Test Form
  const [testForm, setTestForm] = useState({
    batchId: '',
    mixGrade: '',
    site: '',
    qty: '',
    testType: 'Slump Cone & Temperature',
    slumpResult: '',
    status: 'Passed',
  });

  const handleCreateTest = (e) => {
    e.preventDefault();
    const newTest = {
      batchId: testForm.batchId,
      mixGrade: testForm.mixGrade,
      site: testForm.site,
      qty: testForm.qty,
      testType: testForm.testType,
      result: `${testForm.slumpResult} (Spec: 120-150 mm)`,
      qcEngineer: user?.name || 'QC Engineer',
      status: testForm.status,
      timestamp: 'Just Now',
    };
    setQcTests([newTest, ...qcTests]);
    setShowTestModal(false);
    setToastMessage(`QC Test logged for Batch ${newTest.batchId} (${newTest.status})`);
  };

  const handleDeleteTest = (batchId) => {
    if (window.confirm(`Delete QC test record for Batch ${batchId}?`)) {
      setQcTests(prev => prev.filter(t => t.batchId !== batchId));
      setToastMessage(`QC test record for ${batchId} deleted`);
    }
  };

  const columns = [
    {
      header: 'Batch ID',
      accessor: 'batchId',
      render: (row) => <span className="font-mono text-cyan-700 font-bold">{row.batchId}</span>
    },
    {
      header: 'Mix Grade / Formula',
      accessor: 'mixGrade',
      render: (row) => (
        <div>
          <span className="font-semibold text-slate-900 block">{row.mixGrade}</span>
          <span className="text-[10px] text-slate-500 font-mono">IS 10262 Mix Code</span>
        </div>
      )
    },
    { header: 'Pouring Site', accessor: 'site' },
    { header: 'Volume', accessor: 'qty', className: 'font-mono text-slate-900 font-bold' },
    {
      header: 'Test Type & Param',
      accessor: 'testType',
      render: (row) => (
        <div>
          <div className="font-medium text-slate-800">{row.testType}</div>
          <div className="text-[11px] font-mono text-slate-500">{row.result}</div>
        </div>
      )
    },
    { header: 'Engineer', accessor: 'qcEngineer', className: 'text-slate-700' },
    {
      header: 'QC Result',
      accessor: 'status',
      render: (row) => (
        <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-bold border ${row.status === 'Passed'
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
            : row.status === 'Pending'
              ? 'bg-amber-50 text-amber-700 border-amber-200'
              : 'bg-rose-50 text-rose-700 border-rose-200'
          }`}>
          <span className={`w-1.5 h-1.5 rounded-full ${row.status === 'Passed' ? 'bg-emerald-500' : row.status === 'Pending' ? 'bg-amber-500' : 'bg-rose-500'
            }`} />
          <span>{row.status}</span>
        </span>
      )
    },
    {
      header: 'Actions',
      align: 'right',
      render: (row) => (
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => setToastMessage(`Certificate for ${row.batchId} generated`)}
            className="px-2 py-1 rounded text-[11px] bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 shadow-2xs font-semibold"
          >
            QC Cert
          </button>
          <button
            type="button"
            onClick={() => handleDeleteTest(row.batchId)}
            className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
            title="Delete Test"
          >
            <Trash2 size={13} />
          </button>
        </div>
      ),
    },
  ];

  return (
    <AppLayout
      title="Quality Control & Testing"
      badge="QC LAB #01"
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      actions={
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveTab('attendance')}
            className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-white hover:bg-[#EAF3FF] text-[#123B6D] border border-[#D4E4F7] shadow-2xs flex items-center gap-1.5 transition-colors cursor-pointer"
            title="Mark or View Daily Attendance"
          >
            <Clock className="w-3.5 h-3.5 text-[#1D5FA7]" />
            <span>Daily Attendance</span>
          </button>
          <button
            type="button"
            onClick={() => setShowTestModal(true)}
            className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-[#1D5FA7] hover:bg-[#123B6D] text-white flex items-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add QC Test</span>
          </button>
          <button
            type="button"
            onClick={() => setShowCertModal(true)}
            className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-white hover:bg-[#EAF3FF] text-[#123B6D] border border-[#D4E4F7] shadow-2xs flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5 text-[#1D5FA7]" />
            <span>Mix Compliance</span>
          </button>
        </div>
      }
    >
      {activeTab === 'attendance' && (
        <RolePersonalAttendanceView
          defaultRole="QC Engineer"
          defaultEmpId="QC-001"
          defaultDepartment="Quality Control Lab"
          onPunched={() => setToastMessage('QC Engineer daily attendance verified and recorded!')}
        />
      )}
      {activeTab === 'daily-work' && <DailyWorkView />}
      {activeTab === 'leaves' && <LeaveManagementView />}
      {activeTab === 'documents' && <EmployeeDocumentsView />}
      {activeTab === 'reports' && <HrReportsView />}

      {(!['attendance', 'daily-work', 'leaves', 'documents', 'reports'].includes(activeTab) || activeTab === 'dashboard') && (
        <div className="w-full flex-1 flex flex-col space-y-4 pb-6 min-w-0">
          {/* Sub-Navigation Bar for QC */}
          <div className="bg-white border border-[#D4E4F7] rounded-xl p-1.5 shadow-2xs flex items-center justify-between gap-2 overflow-x-auto">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={() => setQcSubTab('cubes')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  qcSubTab === 'cubes'
                    ? 'bg-[#1D5FA7] text-white shadow-xs'
                    : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border border-slate-200'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>{language === 'mr' ? 'क्युब चाचणी व ऑटो रिमाइंडर्स' : 'Cube Testing & Schedule'}</span>
              </button>
              <button
                type="button"
                onClick={() => setQcSubTab('slump')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  qcSubTab === 'slump'
                    ? 'bg-[#1D5FA7] text-white shadow-xs'
                    : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border border-slate-200'
                }`}
              >
                <FlaskConical className="w-3.5 h-3.5" />
                <span>{language === 'mr' ? 'स्लम व ऑन-साईट टेस्ट्स' : 'Daily Slump Tests'}</span>
              </button>
            </div>
          </div>

          {/* TAB 1: CUBE TESTING & SCHEDULE */}
          {qcSubTab === 'cubes' && <QcCubeTestingView />}

          {/* TAB 2: DAILY SLUMP & FLOW TESTS */}
          {qcSubTab === 'slump' && (
            <div className="space-y-4">
          {/* 4 Primary KPI Cards */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-2.5">
            <KPICard
              title="Tests Completed Today"
              value={kpis.testsToday}
              subtext={`${kpis.passedTests} Passed • ${kpis.pendingTests} Pending • ${kpis.failedTests} Failed`}
              trend={kpis.testsToday > 0 ? `${Math.round((kpis.passedTests / kpis.testsToday) * 100)}% Pass Rate` : "Standby"}
              trendType="up"
              color="cyan"
              icon={FlaskConical}
            />
            <KPICard
              title="Active Batch Lots"
              value={kpis.activeBatches}
              subtext="Tested prior to gate release"
              trend={kpis.activeBatches > 0 ? "100% Inspected" : "Standby"}
              trendType="up"
              color="emerald"
              icon={CheckCircle2}
            />
            <KPICard
              title="Rejected Batches"
              value={kpis.rejectedBatches}
              subtext={kpis.rejectedBatches > 0 ? "Stopped at yard gate" : "Zero rejected batches"}
              trend={kpis.rejectedBatches > 0 ? "Action Documented" : "Normal"}
              trendType={kpis.rejectedBatches > 0 ? "down" : "up"}
              color="rose"
              icon={AlertTriangle}
            />
            <KPICard
              title="IS 456 Standards Audit"
              value="Certified"
              subtext="Lab calibrated load cell"
              trend="Compliant"
              trendType="neutral"
              color="purple"
              icon={ShieldCheck}
            />
          </section>

          {/* Primary Operations Table: Today's QC Tests Table */}
          <section>
            <DataTable
              title="Today's Concrete Quality Control Tests"
              subtitle="Real-time slump, temperature, flow and sampling logs before mixer release"
              icon={FlaskConical}
              columns={columns}
              data={qcTests}
              searchPlaceholder="Search batch ID, mix grade, pour site..."
              renderMobileCard={(t) => (
                <div className="w-full max-w-full overflow-hidden min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <span className="font-mono text-xs font-bold text-cyan-700 truncate block">{t.batchId}</span>
                      <div className="text-sm font-bold text-slate-900 mt-0.5 truncate">{t.mixGrade}</div>
                      <div className="text-xs text-slate-500 truncate">{t.site}</div>
                    </div>
                    <div className="shrink-0">
                      <StatusBadge
                        status={t.status === 'Passed' ? 'success' : t.status === 'Pending' ? 'warning' : 'danger'}
                        text={t.status}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2.5 mt-2.5 border-t border-slate-200 text-[11px]">
                    <div>
                      <span className="text-[10px] text-slate-400 font-bold uppercase block">Test Type:</span>
                      <span className="font-semibold text-slate-800">{t.testType}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 font-bold uppercase block">Result:</span>
                      <span className="font-mono font-bold text-amber-700">{t.result}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 font-bold uppercase block">Volume:</span>
                      <span className="font-mono font-bold text-slate-900">{t.qty}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 font-bold uppercase block">Timestamp:</span>
                      <span className="font-mono text-slate-600">{t.timestamp}</span>
                    </div>
                  </div>

                  <div className="mt-3 pt-2 border-t border-slate-200 flex justify-end">
                    <button
                      type="button"
                      onClick={() => setToastMessage(`Certificate for ${t.batchId} downloaded`)}
                      className="px-3 py-1 text-xs font-semibold bg-slate-100 text-slate-800 border border-slate-200 rounded"
                    >
                      Download Cert
                    </button>
                  </div>
                </div>
              )}
            />
          </section>

          {/* Operational Actions */}
          <section>
            <div className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2.5">
              Quality Control Quick Commands
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <QuickAction
                icon={FlaskConical}
                title="Log QC Sample"
                desc="Enter slump & flow result"
                color="cyan"
                onClick={() => setShowTestModal(true)}
              />
              <QuickAction
                icon={CheckCircle2}
                title="Cube Crushing"
                desc="Record 7d / 28d compressive"
                color="emerald"
                onClick={() => setQcSubTab('cubes')}
              />
              <QuickAction
                icon={Sliders}
                title="Mix Designs"
                desc="Inspect M20 to M50 recipes"
                color="purple"
                onClick={() => setToastMessage('Mix design library (14 certified grades loaded).')}
              />
              <QuickAction
                icon={Download}
                title="Generate QC Cert"
                desc="Export customer test sheet"
                color="blue"
                onClick={() => setQcSubTab('cubes')}
              />
            </div>
          </section>

          {/* Cube Crushing Schedule & Failed Batches Section */}
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-2.5 sm:gap-3">
            {/* Cube Crushing Schedule */}
            <div className="p-2.5 sm:p-3 rounded-lg bg-white border border-slate-200/90 shadow-2xs">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-blue-600" />
                  <span>Compressive Cube Crushing Schedule (IS 516)</span>
                </h3>
                <span className="text-[9px] font-mono text-emerald-700 font-semibold px-1.5 py-0.2 rounded bg-emerald-50 border border-emerald-200">
                  100% PASS
                </span>
              </div>

              <div className="space-y-1.5">
                {cubeSchedule.length > 0 ? (
                  cubeSchedule.map((cube, idx) => (
                    <div key={idx} className="p-2 rounded-md bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
                      <div>
                        <div className="font-bold text-slate-900 font-mono text-xs">{cube.lot} • {cube.mix}</div>
                        <div className="text-[9.5px] text-slate-500 mt-0.5">
                          Cast: {cube.castingDate} ({cube.ageDays}-Day Target: {cube.targetMpa} MPa)
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-bold text-emerald-700 font-mono text-xs">{cube.achievedMpa} MPa</div>
                        <span className="text-[8.5px] font-semibold text-emerald-700">{cube.status}</span>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="py-3 text-center text-xs text-slate-400 font-medium">
                    No compressive cube test schedules logged for today.
                  </div>
                )}
              </div>
            </div>

            {/* Failed Batch Logs & Root Cause Analysis */}
            <div className="p-2.5 sm:p-3 rounded-lg bg-white border border-slate-200/90 shadow-2xs">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                  <span>Failed Batch Quarantine & Root Cause</span>
                </h3>
                <span className="text-[9px] font-mono text-rose-700 font-semibold px-1.5 py-0.2 rounded bg-rose-50 border border-rose-200">
                  ZERO RELEASED
                </span>
              </div>

              <div className="space-y-3">
                {failedBatches.length > 0 ? (
                  failedBatches.map((fb, idx) => (
                    <div key={idx} className="p-4 rounded-2xl bg-rose-50/80 border border-rose-200/80 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-rose-700 text-xs">{fb.batchId} • Grade: {fb.grade}</span>
                        <span className="text-[10px] font-mono text-slate-500">{fb.timestamp}</span>
                      </div>
                      <p className="text-xs text-slate-700 leading-relaxed font-medium">
                        <strong>Defect:</strong> {fb.reason}
                      </p>
                      <div className="p-2.5 rounded-xl bg-white border border-rose-200 text-[11px] text-emerald-800 font-medium shadow-2xs">
                        <strong>Corrective Action:</strong> {fb.actionTaken}
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="py-6 text-center text-xs text-slate-400 font-medium">
                    No failed or quarantined batches logged. All batches meet specifications.
                  </div>
                )}
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  )}

      {/* Modals */}
      <Modal
        isOpen={showTestModal}
        onClose={() => setShowTestModal(false)}
        title="Record New Concrete QC Test"
        subtitle="Log on-site slump cone and laboratory specimen data."
        icon={FlaskConical}
      >
        <form onSubmit={handleCreateTest} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1">
                Batch ID *
              </label>
              <input
                type="text"
                required
                value={testForm.batchId}
                onChange={(e) => setTestForm({ ...testForm, batchId: e.target.value })}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-900 font-mono focus:bg-white focus:border-cyan-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1">
                Concrete Mix Grade
              </label>
              <input
                type="text"
                value={testForm.mixGrade}
                onChange={(e) => setTestForm({ ...testForm, mixGrade: e.target.value })}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-900 focus:bg-white focus:border-cyan-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1">
              Pouring Project Site
            </label>
            <input
              type="text"
              value={testForm.site}
              onChange={(e) => setTestForm({ ...testForm, site: e.target.value })}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-900 focus:bg-white focus:border-cyan-500"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1">
                Measured Slump (mm)
              </label>
              <input
                type="text"
                value={testForm.slumpResult}
                onChange={(e) => setTestForm({ ...testForm, slumpResult: e.target.value })}
                placeholder="e.g. 135 mm"
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-900 font-mono focus:bg-white focus:border-cyan-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1">
                QC Decision
              </label>
              <select
                value={testForm.status}
                onChange={(e) => setTestForm({ ...testForm, status: e.target.value })}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-900 focus:bg-white focus:border-cyan-500"
              >
                <option value="Passed">Passed (Approved)</option>
                <option value="Pending">Pending Lab Test</option>
                <option value="Failed">Failed (Reject Batch)</option>
              </select>
            </div>
          </div>

          <div className="pt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowTestModal(false)}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-100 border border-slate-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-xl text-xs font-bold bg-[#1D5FA7] hover:bg-[#123B6D] text-white cursor-pointer"
            >
              Save QC Record
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={showCertModal}
        onClose={() => setShowCertModal(false)}
        title="IS 456 / IS 10262 Compliance Standards"
        subtitle="Standard technical parameters and tolerances for plant mix formulations."
        icon={ShieldCheck}
      >
        <div className="space-y-3 text-xs text-slate-700">
          <p className="text-slate-600">
            Water-cement ratio (w/c) is maintained between 0.38 and 0.45. Minimum cementitious content for RCC works meets 360 kg/m³ with flyash substitution capped at 25%.
          </p>
          <div className="p-3 rounded-xl bg-cyan-50/80 border border-cyan-200/90 font-mono text-cyan-800">
            IS 10262 Target Mean Strength Formula: f'ck = fck + 1.65 × s
          </div>
          <div className="flex justify-end pt-2">
            <button
              type="button"
              onClick={() => setShowCertModal(false)}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-900 border border-slate-300"
            >
              Close
            </button>
          </div>
        </div>
      </Modal>

      <Toast message={toastMessage} onClose={() => setToastMessage(null)} />
    </AppLayout>
  );
}
