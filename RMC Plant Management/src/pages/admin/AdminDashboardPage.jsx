import React, { useState, useMemo, useEffect } from 'react';
import AppLayout from '../../components/dashboard/AppLayout';
import KPICard from '../../components/dashboard/KPICard';
import DataTable from '../../components/dashboard/DataTable';
import StatusBadge from '../../components/dashboard/StatusBadge';
import QuickAction from '../../components/dashboard/QuickAction';
import AlertCard from '../../components/dashboard/AlertCard';
import ActivityTimeline from '../../components/dashboard/ActivityTimeline';
import Modal from '../../components/dashboard/Modal';
import Toast from '../../components/dashboard/Toast';
import { 
  Users, 
  ShieldCheck, 
  Building2, 
  KeyRound, 
  Activity, 
  FileText, 
  Plus, 
  UserPlus, 
  Trash2, 
  Edit3,
  CheckCircle2, 
  Check,
  FolderTree,
  Download,
  Upload,
  AlertTriangle,
  Lock,
  Radio,
  MapPin,
  Navigation,
  Truck,
  ExternalLink,
  Smartphone,
  UserCheck,
  Clock,
  ArrowRight,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Factory,
  XCircle,
  Calendar,
  History,
  Search,
  X,
  Coffee
} from 'lucide-react';
import { MOCK_ADMIN_DATA } from '../../data/mockDashboardData';
import { ROLES, OFFICIAL_ROLE_ACCOUNTS } from '../../data/mockUsers';
import { useWorkforce, isDummyEmployee, resolveAttendancePunchInMs } from '../../context/WorkforceContext';
import { useLanguage } from '../../context/LanguageContext';
import { formatToIndian12Hr, getLocalIstDateStr, convertTo24Hr, parseTimeToMinutes } from '../../utils/shiftUtils';

// Phase 1 Workforce Views
import EmployeeManagementView from '../../components/workforce/EmployeeManagementView';
import AttendanceManagementView from '../../components/workforce/AttendanceManagementView';
import ShiftManagementView from '../../components/workforce/ShiftManagementView';
import ApprovalsView from '../../components/workforce/ApprovalsView';
import PayrollPreparationView from '../../components/workforce/PayrollPreparationView';
import HrReportsView from '../../components/workforce/HrReportsView';
import EmployeeDocumentsView from '../../components/workforce/EmployeeDocumentsView';
import AuditLogsView from '../../components/workforce/AuditLogsView';
import HrSettingsView from '../../components/workforce/HrSettingsView';
import BillingManagementView from '../../components/billing/BillingManagementView';
import AdvanceManagementView from '../../components/workforce/AdvanceManagementView';
import LiveEmployeeLocationRadar from '../../components/workforce/LiveEmployeeLocationRadar';
import CleanEmployeeLiveTracking from '../../components/workforce/CleanEmployeeLiveTracking';

export default function AdminDashboardPage() {
  const { t } = useLanguage();
  const [activeTab, setActiveTabState] = useState(() => {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const urlTab = urlParams.get('tab');
      if (urlTab) return urlTab;
      const saved = sessionStorage.getItem('rmc_admin_active_tab');
      if (saved) return saved;
    } catch {}
    return 'dashboard';
  });

  const setActiveTab = (tab) => {
    setActiveTabState(tab);
    try {
      sessionStorage.setItem('rmc_admin_active_tab', tab);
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
        sessionStorage.setItem('rmc_admin_active_tab', urlTab);
      } catch {}
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);
  const [triggerMarkAttendance, setTriggerMarkAttendance] = useState(false);
  const [triggerMobileAttendance, setTriggerMobileAttendance] = useState(false);
  const [activeKpiModal, setActiveKpiModal] = useState(null);
  const [kpisReduced, setKpisReduced] = useState(false);
  const { 
    employees, 
    plants,
    companies,
    activeCompany,
    activeCompanyId,
    switchCompany,
    addCompany,
    attendance, 
    pendingApprovals, 
    payrollRecords, 
    addEmployee, 
    updateEmployee,
    setEmployeeStatus,
    deleteEmployee,
    addPlant,
    updatePlant,
    deletePlant,
    approveRequest,
    verifyAndManualPunchOut,
  } = useWorkforce();

  const handleMobileAttendanceClick = () => {
    setActiveTab('attendance');
    setTriggerMobileAttendance(true);
  };

  const handleMarkAttendanceClick = () => {
    setActiveTab('attendance');
    setTriggerMarkAttendance(true);
  };

  const [showAddEmpModal, setShowAddEmpModal] = useState(false);
  const [showEditEmpModal, setShowEditEmpModal] = useState(false);
  const [showAddPlantModal, setShowAddPlantModal] = useState(false);
  const [showEditPlantModal, setShowEditPlantModal] = useState(false);
  const [editingEmp, setEditingEmp] = useState(null);
  const [editingPlant, setEditingPlant] = useState(null);
  const [toastMessage, setToastMessage] = useState(null);

  // Attendance Register: Today vs Previous Days State
  const [attendanceViewTab, setAttendanceViewTab] = useState('TODAY'); // 'TODAY' | 'PREVIOUS'
  const [selectedHistoryDate, setSelectedHistoryDate] = useState('');
  const [attendanceSearchQuery, setAttendanceSearchQuery] = useState('');
  const [previewAttendancePhoto, setPreviewAttendancePhoto] = useState(null);

  // Today's local IST date string YYYY-MM-DD
  const todayLocalDateStr = getLocalIstDateStr();

  // Admin Verification & Manual Punch-Out Modal State
  const [verifyModalTarget, setVerifyModalTarget] = useState(null);
  const [verifyForm, setVerifyForm] = useState({
    punchOutTime: '18:00',
    breakDeductionMins: 0,
    status: 'Auto',
    verificationNotes: '',
  });
  const [verifySubmitting, setVerifySubmitting] = useState(false);

  const handleOpenVerifyModal = (rec) => {
    if (!rec || !rec.punchIn) return;
    setVerifyModalTarget(rec);
    setVerifyForm({
      punchOutTime: rec.punchOut ? convertTo24Hr(rec.punchOut) : '18:00',
      breakDeductionMins: Number(rec.totalBreakMinutes || 0),
      status: 'Auto',
      verificationNotes: rec.adminVerificationNotes || 'Verified by Admin',
    });
  };

  const handleSubmitVerifyModal = async (e) => {
    e.preventDefault();
    if (!verifyModalTarget || !verifyForm.verificationNotes.trim()) {
      setToastMessage('Please enter verification notes.');
      return;
    }
    setVerifySubmitting(true);
    try {
      const updated = await verifyAndManualPunchOut(verifyModalTarget.id, {
        punchOutTime: verifyForm.punchOutTime,
        date: verifyModalTarget.date,
        breakDeductionMins: Number(verifyForm.breakDeductionMins || 0),
        status: verifyForm.status === 'Auto' ? undefined : verifyForm.status,
        verificationNotes: verifyForm.verificationNotes.trim(),
      });
      setVerifyModalTarget(null);
      setToastMessage(`Verified & closed shift for ${updated.employeeName} (${updated.date}) • Net: ${updated.workingHours}h`);
    } catch (err) {
      setToastMessage(err.message || 'Verification failed');
    } finally {
      setVerifySubmitting(false);
    }
  };

  // Records flagged as Incomplete / 9h+ Missed Punch-Out needing Admin verification
  const pendingVerificationRecords = useMemo(() => {
    return (attendance || []).filter((a) => {
      if (!a || !a.punchIn || a.punchOut || a.verifiedByAdmin) return false;
      const isSysAdmin =
        (a.role || '').toLowerCase() === 'admin' ||
        a.employeeId === 'ADM-001' ||
        a.employeeId === 'USR-ADMIN-001';
      if (isSysAdmin) return false;
      const recDate = a.date || (a.createdAt ? getLocalIstDateStr(a.createdAt) : '');
      const isPast = Boolean(recDate && recDate < todayLocalDateStr);
      const punchInMs = resolveAttendancePunchInMs(a);
      const elapsedHrs = punchInMs > 0 ? (Date.now() - punchInMs) / 3600000 : 0;
      return Boolean(a.isIncomplete || a.incompleteFlag || a.needsAdminVerification || a.status === 'Incomplete' || isPast || elapsedHrs >= 9.0);
    });
  }, [attendance, todayLocalDateStr]);

  // Partition attendance records: Today's live records vs Previous days' records (strictly deduplicated per employee)
  const { todayAttendanceRecords, previousAttendanceByDate, previousDatesList } = useMemo(() => {
    const todayMap = new Map();
    const prevMap = {};

    (attendance || []).forEach((a) => {
      const isSysAdmin = 
        (a.role || '').toLowerCase() === 'admin' ||
        a.employeeId === 'ADM-001' ||
        a.employeeId === 'USR-ADMIN-001' ||
        (a.employeeName || '').toLowerCase().includes('system admin');
      if (isSysAdmin) return;

      let recDate = a.date;
      if (!recDate && a.createdAt) {
        try {
          recDate = getLocalIstDateStr(a.createdAt);
        } catch {}
      }
      if (!recDate && a.id && a.id.startsWith('ATT-')) {
        const match = a.id.match(/ATT-(\d{4})(\d{2})(\d{2})/);
        if (match) recDate = `${match[1]}-${match[2]}-${match[3]}`;
      }

      // Canonical employee key to guarantee strictly 1 record per staff member
      let empKey = (a.employeeId || a.id || a.userId || '').toString().trim().toUpperCase();
      const aRoleLower = (a.role || '').toLowerCase();
      const aNameLower = (a.employeeName || a.name || '').toLowerCase();
      if (empKey.includes('SS-001') || empKey.includes('SS001') || empKey.includes('SUP') || aRoleLower.includes('supervisor') || aNameLower.includes('supervisor')) empKey = 'SS-001';
      else if (empKey.includes('DIS-001') || empKey.includes('DIS001') || empKey.includes('DISP') || aRoleLower.includes('dispatch') || aNameLower.includes('dispatch')) empKey = 'DIS-001';
      else if (empKey.includes('PM-001') || empKey.includes('PM001') || aRoleLower.includes('plant manager') || aNameLower.includes('plant manager')) empKey = 'PM-001';
      else if (empKey.includes('ACC-001') || empKey.includes('ACC001') || aRoleLower.includes('account') || aNameLower.includes('account')) empKey = 'ACC-001';
      else if (empKey.includes('QC-001') || empKey.includes('QC001') || aRoleLower.includes('qc') || aNameLower.includes('quality')) empKey = 'QC-001';
      else if (empKey.includes('DRV-001') || empKey.includes('DV-001') || empKey.includes('DRIVER') || aRoleLower.includes('driver') || aNameLower.includes('driver')) empKey = 'DRV-001';
      if (!empKey) return;

      const isToday = (recDate === todayLocalDateStr || (a.createdAt && getLocalIstDateStr(a.createdAt) === todayLocalDateStr) || (a.id && a.id.includes(todayLocalDateStr.replace(/-/g, ''))));

      if (isToday) {
        if (!todayMap.has(empKey)) {
          todayMap.set(empKey, { ...a, employeeId: empKey });
        } else {
          // Merge duplicates if already present, keeping the most complete punch
          const existing = todayMap.get(empKey);
          todayMap.set(empKey, {
            ...existing,
            ...a,
            employeeId: empKey,
            punchIn: existing.punchIn || a.punchIn,
            punchOut: existing.punchOut || a.punchOut,
            workingHours: (existing.workingHours !== null && existing.workingHours !== undefined) ? existing.workingHours : a.workingHours,
            gpsLocation: a.gpsLocation || existing.gpsLocation,
            geofenceStatus: a.geofenceStatus || existing.geofenceStatus,
            selfieUrl: existing.selfieUrl || a.selfieUrl,
            status: (existing.status === 'Incomplete' || a.status === 'Incomplete')
              ? 'Incomplete'
              : ((existing.status === 'Present' || a.status === 'Present' || Boolean(existing.punchIn || a.punchIn)) ? 'Present' : (a.status || existing.status)),
          });
        }
      } else {
        const dKey = recDate || 'Previous Dates';
        if (!prevMap[dKey]) prevMap[dKey] = new Map();
        if (!prevMap[dKey].has(empKey)) {
          prevMap[dKey].set(empKey, a);
        } else {
          const existing = prevMap[dKey].get(empKey);
          prevMap[dKey].set(empKey, {
            ...existing,
            ...a,
            punchIn: existing.punchIn || a.punchIn,
            punchOut: existing.punchOut || a.punchOut,
            workingHours: (existing.workingHours !== null && existing.workingHours !== undefined) ? existing.workingHours : a.workingHours,
            status: (existing.status === 'Incomplete' || a.status === 'Incomplete')
              ? 'Incomplete'
              : ((existing.status === 'Present' || a.status === 'Present') ? 'Present' : (a.status || existing.status)),
          });
        }
      }
    });

    const todayList = Array.from(todayMap.values());
    const finalPrevMap = {};
    Object.keys(prevMap).forEach((dKey) => {
      finalPrevMap[dKey] = Array.from(prevMap[dKey].values());
    });
    const datesList = Object.keys(finalPrevMap).sort((a, b) => b.localeCompare(a));

    return {
      todayAttendanceRecords: todayList,
      previousAttendanceByDate: finalPrevMap,
      previousDatesList: datesList,
    };
  }, [attendance, todayLocalDateStr]);

  // Active historical date selected
  const activeHistoryDate = selectedHistoryDate && previousAttendanceByDate[selectedHistoryDate]
    ? selectedHistoryDate
    : (previousDatesList[0] || '');

  // Formatted date string helper
  const formatFriendlyDate = (dateStr) => {
    if (!dateStr) return '';
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return dateStr;
      return d.toLocaleDateString('en-US', {
        weekday: 'short',
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      });
    } catch {
      return dateStr;
    }
  };

  // New Employee Form
  const [empForm, setEmpForm] = useState({
    id: `EMP-${Math.floor(100 + Math.random() * 900)}`,
    name: '',
    role: ROLES.PLANT_MANAGER,
    department: 'Batching & Operations',
    plant: plants[0]?.name || 'Main Plant Unit #01',
    salary: 35000,
    email: '',
    mobile: '',
    status: 'Pending Registration',
  });

  // Plant Form
  const [plantForm, setPlantForm] = useState({
    name: '',
    code: '',
    capacity: '120 m³/hr',
    location: '',
    status: 'Online',
  });


  // Master consolidated list of all workforce personnel (official operational accounts + registered staff)
  const allWorkforceList = useMemo(() => {
    const map = new Map();

    // 1. Official operational accounts (Plant Manager, Accountant, Dispatcher, Driver, QC Engineer, Site Supervisor)
    (OFFICIAL_ROLE_ACCOUNTS || []).forEach((acc) => {
      let id = (acc.employeeId || acc.id || '').toUpperCase();
      if (!id || id === 'ADM-001' || id === 'USR-ADMIN-001') return;
      if (id === 'USR-SS-001') id = 'SS-001';
      if (id === 'USR-DIS-001') id = 'DIS-001';
      if (id === 'USR-PM-001') id = 'PM-001';
      if (id === 'USR-ACC-001') id = 'ACC-001';
      if (id === 'USR-QC-001') id = 'QC-001';
      if (id === 'USR-DV-001') id = 'DRV-001';

      map.set(id, {
        id,
        employeeId: id,
        name: acc.name,
        role: acc.role,
        department: acc.department || 'Operations',
        plant: acc.plantLocation || (plants && plants[0]?.name) || 'Main Plant HQ',
        status: 'Active',
        salary: acc.salary || 35000,
        mobile: acc.phone || '+91 98200 00000',
        email: acc.email || '',
      });
    });

    // 2. Custom enterprise registered employees
    (employees || []).forEach((e) => {
      let id = (e.employeeId || e.id || '').toUpperCase();
      if (!id || isDummyEmployee(e)) return;
      if (id === 'USR-SS-001') id = 'SS-001';
      if (id === 'USR-DIS-001') id = 'DIS-001';
      if (id === 'USR-PM-001') id = 'PM-001';
      if (id === 'USR-ACC-001') id = 'ACC-001';
      if (id === 'USR-QC-001') id = 'QC-001';
      if (id === 'USR-DV-001') id = 'DRV-001';

      if (map.has(id)) {
        map.set(id, { ...map.get(id), ...e, id, employeeId: id });
      } else {
        map.set(id, { ...e, id, employeeId: id });
      }
    });

    // 3. Fallback: Any staff present in today's attendance
    (todayAttendanceRecords || []).forEach((att) => {
      let id = (att.employeeId || att.id || '').toUpperCase();
      if (!id || id === 'ADM-001' || id === 'USR-ADMIN-001') return;
      if (id === 'USR-SS-001') id = 'SS-001';
      if (id === 'USR-DIS-001') id = 'DIS-001';
      if (id === 'USR-PM-001') id = 'PM-001';
      if (id === 'USR-ACC-001') id = 'ACC-001';
      if (id === 'USR-QC-001') id = 'QC-001';
      if (id === 'USR-DV-001') id = 'DRV-001';

      if (!map.has(id)) {
        map.set(id, {
          id,
          employeeId: id,
          name: att.employeeName || att.name || id,
          role: att.role || 'Staff',
          department: att.department || 'Operations',
          plant: att.plant || (plants && plants[0]?.name) || 'Main Plant HQ',
          status: 'Active',
          salary: 35000,
          mobile: att.mobile || '+91 98200 00000',
          email: att.email || '',
        });
      }
    });

    return Array.from(map.values());
  }, [employees, plants, todayAttendanceRecords]);

  const handleOpenAddEmp = () => {
    const rand = Math.floor(100 + Math.random() * 900);
    setEmpForm({
      id: `EMP-${rand}`,
      name: '',
      username: `emp${rand}`,
      password: '',
      role: ROLES.PLANT_MANAGER,
      department: 'Batching & Operations',
      plant: plants[0]?.name || 'Main Plant Unit #01',
      salary: 35000,
      email: '',
      mobile: '',
      status: 'Active',
    });
    setShowAddEmpModal(true);
  };

  const handleOpenEditEmp = (emp) => {
    setEditingEmp(emp);
    setEmpForm({
      id: emp.id,
      name: emp.name,
      username: emp.username || emp.id?.toLowerCase() || '',
      password: '',
      role: emp.role,
      department: emp.department || 'Operations',
      plant: emp.plant || (plants[0]?.name || 'Central Plant'),
      salary: emp.salary || 30000,
      email: emp.email || '',
      mobile: (emp.mobile || '').replace(/\D/g, '').slice(-10),
      status: emp.status || 'Active',
    });
    setShowEditEmpModal(true);
  };

  const handleAddEmployee = async (e) => {
    e.preventDefault();
    if (!empForm.name.trim()) return;

    const cleanMobile = (empForm.mobile || '').replace(/\D/g, '').slice(-10);
    if (cleanMobile.length !== 10) {
      alert('Please enter a valid 10-digit mobile number.');
      return;
    }

    const cleanUsername = (empForm.username || empForm.id || '').trim().toLowerCase().replace(/\s+/g, '').replace(/^@+/, '');
    const assignedPassword = (empForm.password || '').trim();
    if (empForm.status === 'Active' && assignedPassword.length < 6) {
      alert('Please enter a login password with at least 6 characters.');
      return;
    }

    try {
      const newEmp = await addEmployee({
        id: empForm.id.trim().toUpperCase(),
        name: empForm.name,
        username: cleanUsername,
        password: assignedPassword,
        role: empForm.role,
        department: empForm.department,
        plant: empForm.plant,
        status: empForm.status,
        salary: Number(empForm.salary) || 30000,
        mobile: `+91 ${cleanMobile}`,
        email: empForm.email?.trim() || `${cleanUsername || empForm.name.toLowerCase().replace(/\s+/g, '.')}@smconcretech.com`,
      });
      setShowAddEmpModal(false);
      setToastMessage(`Employee ${newEmp.name} (${newEmp.id}) added! Username: @${newEmp.username}`);
    } catch (err) {
      alert(err.message);
    }
  };

  const handleSaveEditEmp = async (e) => {
    e.preventDefault();
    if (!editingEmp) return;

    const cleanMobile = (empForm.mobile || '').replace(/\D/g, '').slice(-10);
    if (cleanMobile.length !== 10) {
      alert('Please enter a valid 10-digit mobile number.');
      return;
    }

    const nextPassword = (empForm.password || '').trim();
    if (nextPassword && nextPassword.length < 6) {
      alert('New password must be at least 6 characters long.');
      return;
    }

    const cleanUsername = (empForm.username || editingEmp.username || editingEmp.id).trim().toLowerCase().replace(/\s+/g, '').replace(/^@+/, '');

    try {
      await updateEmployee(editingEmp.id, {
        name: empForm.name,
        username: cleanUsername,
        ...(nextPassword ? { password: nextPassword } : {}),
        role: empForm.role,
        department: empForm.department,
        plant: empForm.plant,
        status: empForm.status,
        salary: Number(empForm.salary) || 30000,
        mobile: `+91 ${cleanMobile}`,
        email: empForm.email,
      });
      setShowEditEmpModal(false);
      setToastMessage(
        nextPassword
          ? `Employee ${editingEmp.id} updated & new password activated.`
          : `Employee ${editingEmp.id} profile updated.`
      );
    } catch (err) {
      alert(err.message);
    }
  };

  const handleDeleteEmployee = async (id) => {
    if (window.confirm(`Permanently remove employee ${id} from enterprise directory?`)) {
      try {
        await deleteEmployee(id);
        setToastMessage(`Employee ${id} deleted permanently.`);
      } catch (err) {
        console.error('Failed to delete employee:', err);
        setToastMessage(`Failed to delete employee: ${err.message}`);
      }
    }
  };

  // Plant Actions
  const handleOpenAddPlant = () => {
    setPlantForm({
      name: '',
      code: '',
      capacity: '90 m³/hr',
      location: '',
      status: 'Online',
    });
    setShowAddPlantModal(true);
  };

  const handleOpenEditPlant = (plt) => {
    setEditingPlant(plt);
    setPlantForm({
      name: plt.name,
      code: plt.code,
      capacity: plt.capacity,
      location: plt.location || '',
      status: plt.status || 'Online',
    });
    setShowEditPlantModal(true);
  };

  const handleSaveAddPlant = (e) => {
    e.preventDefault();
    const name = plantForm.name.trim();
    const capacity = plantForm.capacity.trim();
    const code = (plantForm.code.trim() || name.replace(/[^a-z0-9]/gi, '').slice(0, 3) || 'PLT').toUpperCase();

    if (!name || !capacity) {
      setToastMessage('Enter a plant name and concrete capacity.');
      return;
    }

    const duplicate = plants.some((plant) =>
      (plant.name || '').trim().toLowerCase() === name.toLowerCase() ||
      (plant.code || '').trim().toLowerCase() === code.toLowerCase()
    );
    if (duplicate) {
      setToastMessage('A plant with this name or node code already exists.');
      return;
    }

    try {
      addPlant({
        name,
        code,
        capacity,
        location: plantForm.location.trim(),
        status: plantForm.status,
      });
      setShowAddPlantModal(false);
      setToastMessage(`Plant "${name}" registered successfully.`);
      setPlantForm({ name: '', code: '', capacity: '90 m³/hr', location: '', status: 'Online' });
    } catch (error) {
      console.error('Failed to register plant:', error);
      setToastMessage(`Could not register plant: ${error.message}`);
    }
  };

  const handleSaveEditPlant = (e) => {
    e.preventDefault();
    if (!editingPlant) return;

    updatePlant(editingPlant.id, {
      name: plantForm.name,
      code: plantForm.code,
      capacity: plantForm.capacity,
      location: plantForm.location,
      status: plantForm.status,
    });
    setShowEditPlantModal(false);
    setToastMessage(`Plant "${plantForm.name}" updated successfully.`);
  };

  const handleDeletePlant = async (id, name) => {
    if (window.confirm(`De-register concrete plant "${name}"?`)) {
      try {
        await deletePlant(id);
        setToastMessage(`Plant "${name}" de-registered.`);
      } catch (err) {
        console.error('Failed to delete plant:', err);
        setToastMessage(`Failed to delete plant: ${err.message}`);
      }
    }
  };

  const plantColumns = [
    {
      header: 'Node Code',
      accessor: 'code',
      width: '12%',
      render: (row) => (
        <span className="font-mono text-xs font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-200/60">
          {row.code || 'PLT'}
        </span>
      ),
    },
    {
      header: 'Plant Facility Name',
      accessor: 'name',
      width: '38%',
      render: (row) => (
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center shrink-0">
            <Factory className="w-3.5 h-3.5" />
          </div>
          <div>
            <span className="font-bold text-slate-900 text-xs block">{row.name}</span>
            {row.location && (
              <span className="text-[11px] text-slate-500 flex items-center gap-1">
                <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                <span>{row.location}</span>
              </span>
            )}
          </div>
        </div>
      ),
    },
    {
      header: 'Hourly Capacity',
      accessor: 'capacity',
      width: '20%',
      render: (row) => (
        <span className="font-mono font-bold text-slate-800 text-xs">{row.capacity}</span>
      ),
    },
    {
      header: 'Operating Status',
      accessor: 'status',
      width: '18%',
      render: (row) => <StatusBadge status={row.status || 'Online'} />,
    },
    {
      header: 'Actions',
      accessor: 'id',
      width: '12%',
      align: 'right',
      render: (row) => (
        <div className="flex items-center gap-1.5 justify-end">
          <button
            type="button"
            onClick={() => handleOpenEditPlant(row)}
            className="p-1.5 rounded-lg text-blue-600 bg-blue-50 hover:bg-blue-100 border border-blue-200/80 transition-colors cursor-pointer shrink-0 shadow-2xs"
            title={`Edit ${row.name}`}
            aria-label={`Edit ${row.name}`}
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => handleDeletePlant(row.id, row.name)}
            className="p-1.5 rounded-lg text-rose-600 bg-rose-50 hover:bg-rose-100 border border-rose-200/80 transition-colors cursor-pointer shrink-0 shadow-2xs"
            title={`Delete ${row.name}`}
            aria-label={`Delete ${row.name}`}
          >
            <Trash2 className="w-3.5 h-3.5 text-black" />
          </button>
        </div>
      ),
    },
  ];

  const columns = [
    {
      header: 'Employee ID',
      accessor: 'id',
      width: '10%',
      render: (row) => <span className="font-mono text-amber-600 font-bold text-xs whitespace-nowrap block">{row.id}</span>,
    },
    {
      header: 'Staff Name',
      accessor: 'name',
      width: '18%',
      render: (row) => (
        <div className="min-w-0">
          <div className="font-semibold text-slate-800 text-xs truncate leading-snug">{row.name}</div>
          <div className="text-[10px] text-slate-400 font-mono truncate leading-none mt-0.5">{row.email}</div>
        </div>
      ),
    },
    {
      header: 'Assigned Role',
      accessor: 'role',
      width: '12%',
      render: (row) => (
        <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-50 border border-amber-200 text-amber-800 whitespace-nowrap inline-block leading-none">
          {row.role}
        </span>
      ),
    },
    {
      header: 'Department',
      accessor: 'department',
      width: '14%',
      render: (row) => (
        <span className="text-xs text-slate-700 leading-snug block">{row.department}</span>
      ),
    },
    {
      header: 'Plant Location',
      accessor: 'plant',
      width: '13%',
      render: (row) => (
        <span className="text-xs text-slate-600 leading-snug block">{row.plant}</span>
      ),
    },
    {
      header: 'Monthly Wage',
      accessor: 'salary',
      width: '13%',
      render: (row) => (
        <span className="font-mono text-xs text-slate-800 font-semibold whitespace-nowrap block">
          ₹ {Number(row.salary || 30000).toLocaleString('en-IN')}
        </span>
      ),
    },
    {
      header: 'Status',
      accessor: 'status',
      type: 'status',
      width: '8%',
    },
    {
      header: 'Actions',
      align: 'right',
      width: '12%',
      render: (row) => (
        <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleOpenEditEmp(row);
            }}
            className="p-1.5 rounded-lg text-slate-500 hover:text-amber-600 hover:bg-amber-50 transition-colors cursor-pointer shrink-0"
            title="Edit Employee"
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleDeleteEmployee(row.id);
            }}
            className="p-1.5 rounded-lg text-rose-600 bg-rose-50 hover:bg-rose-100 border border-rose-200/80 transition-colors cursor-pointer shrink-0 shadow-2xs"
            title="Delete Employee"
            aria-label="Delete Employee"
          >
            <Trash2 className="w-3.5 h-3.5 text-black" />
          </button>
        </div>
      ),
    },
  ];

  const TAB_HEADER_MAP = {
    dashboard: {
      title: 'System Administration',
      badge: 'ROOT CONTROL',
    },
    employees: {
      title: 'Employee Directory Records',
      badge: 'STAFF',
    },
    attendance: {
      title: 'Attendance & Live Duty',
      badge: 'LIVE TERMINAL',
    },
    'live-tracking': {
      title: 'Employee Live GPS Locations',
      badge: 'LIVE GPS',
    },
    shifts: {
      title: 'Shifts & Roster Management',
      badge: 'ROSTER',
    },
    billing: {
      title: 'Cash Memos & Billing',
      badge: 'FINANCE',
    },
    approvals: {
      title: 'Approvals Hub',
      badge: 'CLEARANCE',
    },
    payroll: {
      title: 'Payroll Preparation',
      badge: 'PAYROLL',
    },
    advances: {
      title: 'Salary Advance Management',
      badge: 'ADVANCES',
    },
    reports: {
      title: 'HR & Operational Reports',
      badge: 'REPORTS',
    },
    documents: {
      title: 'Employee Documents',
      badge: 'VAULT',
    },
    audit: {
      title: 'Security & Audit Logs',
      badge: 'AUDIT',
    },
    settings: {
      title: 'System Configuration',
      badge: 'CONFIG',
    },
  };

  const activeHeader = TAB_HEADER_MAP[activeTab] || TAB_HEADER_MAP.dashboard;

  return (
    <AppLayout
      title={activeHeader.title}
      subtitle={activeHeader.subtitle}
      badge={activeHeader.badge}
      activeTab={activeTab}
      onSelectTab={setActiveTab}
    >
      {activeTab === 'employees' && <EmployeeManagementView />}
      {activeTab === 'attendance' && (
        <AttendanceManagementView 
          triggerMarkAttendance={triggerMarkAttendance}
          triggerMobileAttendance={triggerMobileAttendance}
          onMarkAttendanceReset={() => setTriggerMarkAttendance(false)}
          onMobileAttendanceReset={() => setTriggerMobileAttendance(false)}
        />
      )}
      {activeTab === 'live-tracking' && <CleanEmployeeLiveTracking />}
      {activeTab === 'shifts' && <ShiftManagementView />}
      {activeTab === 'billing' && <BillingManagementView />}
      {activeTab === 'approvals' && <ApprovalsView />}
      {activeTab === 'payroll' && <PayrollPreparationView />}
      {activeTab === 'advances' && <AdvanceManagementView />}
      {activeTab === 'reports' && <HrReportsView />}
      {activeTab === 'documents' && <EmployeeDocumentsView />}
      {activeTab === 'audit' && <AuditLogsView />}
      {activeTab === 'settings' && <HrSettingsView />}

      {(![
        'employees', 'attendance', 'live-tracking', 'shifts', 'billing', 'approvals',
        'payroll', 'advances', 'reports', 'documents', 'audit', 'settings'
      ].includes(activeTab) || activeTab === 'dashboard') && (
        <div className="w-full flex-1 flex flex-col space-y-4 pb-6">
          {/* Quick Action Ribbon: Live Employee GPS Tracker - Compact & Space-Utilized */}
          {(() => {
            const livePunchedIn = todayAttendanceRecords.filter((a) => a.status === 'Present').length;
            const liveDrivers = employees.filter((e) => (e.role || '').toLowerCase().includes('driver')).length;
            const liveField = employees.filter((e) => (e.role || '').toLowerCase().includes('supervisor') || (e.role || '').toLowerCase().includes('field')).length;
            const liveInPlant = Math.max(0, employees.length - liveDrivers - liveField);

            return (
              <div className="bg-white/70 backdrop-blur-xl bg-gradient-to-r from-blue-50/50 via-white/80 to-indigo-50/40 rounded-2xl px-4 py-3 text-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 border border-white/80 ring-1 ring-blue-500/[0.08] shadow-[0_8px_30px_rgb(0,0,0,0.04)]">
                {/* Left: Title & Badge */}
                <div className="flex items-center gap-2.5 shrink-0">
                  <div className="w-8 h-8 rounded-xl bg-blue-50/90 border border-blue-200/70 flex items-center justify-center text-blue-600 shrink-0 shadow-2xs">
                    <MapPin className="w-4 h-4 text-emerald-500 animate-pulse" />
                  </div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-xs font-bold tracking-tight text-slate-900 whitespace-nowrap">Live Fleet Radar</h3>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/70 text-[10px] font-semibold font-mono tracking-wide">
                      {livePunchedIn} ON DUTY
                    </span>
                  </div>
                </div>

                {/* Center: Live Workforce Telemetry Metrics (Utilizing the Empty Space) */}
                <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 text-[11px] text-slate-600 font-medium py-0.5">
                  <div className="flex items-center gap-1.5 whitespace-nowrap bg-white/80 backdrop-blur-sm px-2.5 py-1 rounded-xl border border-white/80 shadow-2xs">
                    <Truck className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                    <span className="text-slate-500">Drivers:</span>
                    <strong className="text-slate-900 font-mono">{liveDrivers} Transit</strong>
                  </div>
                  <div className="flex items-center gap-1.5 whitespace-nowrap bg-white/80 backdrop-blur-sm px-2.5 py-1 rounded-xl border border-white/80 shadow-2xs">
                    <Factory className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    <span className="text-slate-500">Plant Staff:</span>
                    <strong className="text-slate-900 font-mono">{liveInPlant} In-Plant</strong>
                  </div>
                  <div className="flex items-center gap-1.5 whitespace-nowrap bg-white/80 backdrop-blur-sm px-2.5 py-1 rounded-xl border border-white/80 shadow-2xs">
                    <Users className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    <span className="text-slate-500">Field Sites:</span>
                    <strong className="text-slate-900 font-mono">{liveField} Active</strong>
                  </div>
                  <div className="hidden lg:flex items-center gap-1 text-[10px] text-emerald-600 font-mono font-semibold whitespace-nowrap bg-emerald-50/80 px-2 py-1 rounded-xl border border-emerald-200/60">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping" />
                    <span>GNSS Telemetry Live</span>
                  </div>
                </div>

                {/* Right: Soft Gradient Action Button */}
                <button
                  type="button"
                  onClick={() => setActiveTab('live-tracking')}
                  className="px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-semibold text-xs flex items-center justify-center gap-1.5 shadow-sm hover:shadow-md transition-all cursor-pointer shrink-0 active:scale-95"
                >
                  <Navigation className="w-3.5 h-3.5" />
                  <span>Track Live Locations</span>
                </button>
              </div>
            );
          })()}

          {/* 4 Primary Phase 1 KPI Cards — Reducible / Collapsible */}
          {kpisReduced ? (
            <div className="bg-white/75 backdrop-blur-xl rounded-2xl border border-white/80 ring-1 ring-slate-900/[0.04] p-2.5 px-4 shadow-[0_8px_30px_rgb(0,0,0,0.03)] flex items-center justify-between text-xs shrink-0">
              <div className="flex items-center gap-3.5 flex-wrap">
                <span className="flex items-center gap-1.5 text-indigo-900 font-bold">
                  <Users className="w-3.5 h-3.5 text-indigo-600" />
                  <span>Workforce:</span>
                  <span className="font-mono">{employees.length}</span>
                </span>
                <span className="text-slate-300">•</span>
                <span className="flex items-center gap-1.5 text-emerald-900 font-bold">
                  <Building2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Attendance:</span>
                  <span className="font-mono">{todayAttendanceRecords.filter((a) => a.status === 'Present').length} Present</span>
                </span>
                <span className="text-slate-300">•</span>
                <span className="flex items-center gap-1.5 text-amber-900 font-bold">
                  <ShieldCheck className="w-3.5 h-3.5 text-amber-600" />
                  <span>Pending:</span>
                  <span className="font-mono">{pendingApprovals.length} Requests</span>
                </span>
                <span className="text-slate-300">•</span>
                <span className="flex items-center gap-1.5 text-purple-900 font-bold">
                  <KeyRound className="w-3.5 h-3.5 text-purple-600" />
                  <span>Payroll:</span>
                  <span className="font-mono">{payrollRecords.length > 0 ? `${payrollRecords.length} Slips` : 'Draft'}</span>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setKpisReduced(false)}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 hover:text-blue-700 cursor-pointer shrink-0"
                title="Expand KPI metrics"
              >
                <span>Expand Metrics</span>
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <section className="space-y-1 shrink-0">
              <div className="flex items-center justify-end px-1">
                <button
                  type="button"
                  onClick={() => setKpisReduced(true)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400 hover:text-slate-700 cursor-pointer"
                  title="Reduce KPI cards"
                >
                  <span>Reduce Metrics</span>
                  <ChevronUp className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                <KPICard
                  title="Total Workforce"
                  value={allWorkforceList.length}
                  subtext={`${allWorkforceList.filter((e) => e.status !== 'Inactive').length} Active Duty`}
                  trend={`${allWorkforceList.length} Enrolled`}
                  trendType="up"
                  color="indigo"
                  icon={Users}
                  onClick={() => setActiveKpiModal('workforce')}
                />
                <KPICard
                  title="Today's Attendance"
                  value={`${todayAttendanceRecords.filter((a) => a.status === 'Present').length} Present`}
                  subtext={
                    todayAttendanceRecords.length > 0
                      ? `${todayAttendanceRecords.filter((a) => a.lateStatus).length} Late Arrivals Today`
                      : previousDatesList.length > 0
                        ? `0 marked today • ${previousDatesList.length} past dates`
                        : 'Awaiting shift clock-ins'
                  }
                  trend="Biometric Sync"
                  trendType="up"
                  color="emerald"
                  icon={Building2}
                  onClick={() => {
                    setAttendanceViewTab(todayAttendanceRecords.length > 0 ? 'TODAY' : (previousDatesList.length > 0 ? 'PREVIOUS' : 'TODAY'));
                    setActiveKpiModal('attendance');
                  }}
                />
                <KPICard
                  title="Pending Approvals"
                  value={`${pendingApprovals.length} Requests`}
                  subtext="Leaves, advances & work"
                  trend="Action Needed"
                  trendType={pendingApprovals.length > 0 ? 'down' : 'up'}
                  color="amber"
                  icon={ShieldCheck}
                  onClick={() => setActiveKpiModal('approvals')}
                />
                <KPICard
                  title="Payroll Status"
                  value={payrollRecords.length > 0 ? `${payrollRecords.length} Slips` : 'Draft'}
                  subtext={`${new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' })} Ready`}
                  trend="Audited"
                  trendType="up"
                  color="purple"
                  icon={KeyRound}
                  onClick={() => setActiveKpiModal('payroll')}
                />
              </div>
            </section>
          )}

          {/* Missed Punch-Out / 9h+ Admin Verification Alert Banner */}
          {pendingVerificationRecords.length > 0 && (
            <section className="p-3.5 rounded-2xl bg-gradient-to-r from-amber-50 via-rose-50/70 to-amber-50 border border-amber-300 shadow-xs space-y-2.5 shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-rose-100 border border-rose-300 text-rose-700 flex items-center justify-center shrink-0">
                    <AlertTriangle className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-xs font-black text-slate-900">
                      {pendingVerificationRecords.length} Missed Punch-Out / 9h+ Incomplete {pendingVerificationRecords.length === 1 ? 'Shift' : 'Shifts'} Requiring Admin Verification
                    </h4>
                    <p className="text-[11px] text-slate-600">
                      Verify employee shift end time and manually close open sessions.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('attendance')}
                  className="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 font-bold text-[11px] cursor-pointer"
                >
                  Open Attendance Register
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {pendingVerificationRecords.map((rec) => (
                  <div
                    key={rec.id}
                    className="flex items-center gap-2.5 px-3 py-1.5 rounded-xl bg-white border border-amber-200 shadow-2xs text-xs"
                  >
                    <span className="font-bold text-slate-900">{rec.employeeName || rec.employeeId}</span>
                    <span className="font-mono text-[11px] text-slate-600">
                      {rec.date} • In: {formatToIndian12Hr(rec.punchIn)}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleOpenVerifyModal(rec)}
                      className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-[11px] flex items-center gap-1 cursor-pointer transition-colors"
                    >
                      <ShieldCheck className="w-3 h-3" />
                      <span>Verify & Close</span>
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Primary Operations Table: Plant Facilities Network */}
          <section>
            <DataTable
              title="Registered Plant Network & Facilities"
              icon={Factory}
              columns={plantColumns}
              data={plants}
              compact={true}
              searchPlaceholder="Search plant node, facility name, location..."
              actions={
                <button
                  type="button"
                  onClick={handleOpenAddPlant}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white shadow-2xs hover:bg-blue-700 transition-colors cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Plant Node</span>
                </button>
              }
              renderMobileCard={(plant) => (
                <div className="w-full max-w-full overflow-hidden min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs font-bold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200/60">{plant.code}</span>
                        <h4 className="text-sm font-bold text-slate-900 truncate">{plant.name}</h4>
                      </div>
                      <div className="text-xs text-slate-500 flex items-center gap-1 mt-1 truncate">
                        <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                        <span className="truncate">{plant.location || 'Industrial Estate'}</span>
                      </div>
                    </div>
                    <div className="shrink-0">
                      <StatusBadge status={plant.status || 'Online'} />
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2.5 mt-2.5 border-t border-slate-200 text-xs">
                    <div>
                      <span className="text-[10px] text-slate-400 uppercase font-bold block">Capacity:</span>
                      <span className="font-mono font-bold text-slate-900">{plant.capacity}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleOpenEditPlant(plant)}
                        className="px-2.5 py-1 text-xs font-bold rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 cursor-pointer"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeletePlant(plant.id, plant.name)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200/80 cursor-pointer shadow-2xs"
                      >
                        <Trash2 className="w-3.5 h-3.5 text-black" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            />
          </section>
        </div>
      )}

      {/* Modal: Add Employee — Compact High-Density Grid */}
      <Modal
        isOpen={showAddEmpModal}
        onClose={() => setShowAddEmpModal(false)}
        title="Register New Plant Employee"
        subtitle="Add a personnel profile with role-based access clearance."
        icon={UserPlus}
        maxWidth="max-w-4xl"
      >
        <form onSubmit={handleAddEmployee} className="space-y-2 sm:space-y-2.5 text-xs">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <div>
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Employee ID *
              </label>
              <div className="flex gap-1">
                <input
                  type="text"
                  required
                  value={empForm.id}
                  onChange={(e) => setEmpForm({ ...empForm, id: e.target.value })}
                  placeholder="e.g. EMP-DRI-001"
                  className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono font-bold text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
                />
                <button
                  type="button"
                  onClick={() => setEmpForm({ ...empForm, id: `EMP-${Math.floor(100 + Math.random() * 900)}` })}
                  className="px-2 py-1 text-[10px] font-bold bg-blue-50 hover:bg-blue-100 text-blue-700 rounded-lg border border-blue-200 transition-colors cursor-pointer shrink-0"
                  title="Generate ID"
                >
                  Auto
                </button>
              </div>
            </div>

            <div className="md:col-span-2">
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Full Employee Name *
              </label>
              <input
                type="text"
                required
                value={empForm.name}
                onChange={(e) => setEmpForm({ ...empForm, name: e.target.value })}
                placeholder="e.g. Ramesh Patil"
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-medium text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Designated Role *
              </label>
              <select
                value={empForm.role}
                onChange={(e) => setEmpForm({ ...empForm, role: e.target.value })}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-medium text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20 cursor-pointer"
              >
                {Object.values(ROLES).map((role) => (
                  <option key={role} value={role}>{role}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Operational Plant *
              </label>
              <select
                value={empForm.plant}
                onChange={(e) => setEmpForm({ ...empForm, plant: e.target.value })}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-medium text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20 cursor-pointer"
              >
                {plants.map((p) => (
                  <option key={p.id} value={p.name}>{p.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Basic Monthly Wage (₹) *
              </label>
              <input
                type="number"
                value={empForm.salary}
                onChange={(e) => setEmpForm({ ...empForm, salary: e.target.value })}
                required
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono font-bold text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Department
              </label>
              <input
                type="text"
                value={empForm.department}
                onChange={(e) => setEmpForm({ ...empForm, department: e.target.value })}
                placeholder="e.g. Batching, Quality, Fleet"
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-medium text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Account Status
              </label>
              <select
                value={empForm.status}
                onChange={(e) => setEmpForm({ ...empForm, status: e.target.value })}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-medium text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20 cursor-pointer"
              >
                <option value="Pending Registration">Pending Registration</option>
                <option value="Pending Approval">Pending Approval</option>
                <option value="Active">Active Duty</option>
                <option value="Rejected">Rejected</option>
                <option value="On Leave">On Leave</option>
                <option value="Suspended">Suspended</option>
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Mobile Number (10 Digits) *
              </label>
              <div className="relative flex items-center">
                <span className="absolute left-2.5 text-xs font-mono font-bold text-slate-500 select-none">
                  +91
                </span>
                <input
                  type="tel"
                  required
                  maxLength={10}
                  pattern="[0-9]{10}"
                  placeholder="9820044001"
                  value={empForm.mobile}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, '').slice(0, 10);
                    setEmpForm({ ...empForm, mobile: digits });
                  }}
                  className="w-full pl-11 pr-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono font-bold text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
                />
              </div>
            </div>

            <div className="md:col-span-2">
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Work Email Address
              </label>
              <input
                type="email"
                value={empForm.email}
                onChange={(e) => setEmpForm({ ...empForm, email: e.target.value })}
                placeholder="e.g. ramesh@smconcretech.com"
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-medium text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Login Username *
              </label>
              <input
                type="text"
                required
                value={empForm.username || ''}
                onChange={(e) => setEmpForm({ ...empForm, username: e.target.value.toLowerCase().replace(/\s+/g, '') })}
                placeholder="e.g. ramesh_driver"
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono font-bold text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Login Password (Min 6 chars) {empForm.status === 'Active' ? '*' : ''}
              </label>
              <input
                type="password"
                required={empForm.status === 'Active'}
                minLength={6}
                value={empForm.password || ''}
                onChange={(e) => setEmpForm({ ...empForm, password: e.target.value })}
                placeholder="Assign login password"
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono font-bold text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
              />
            </div>
          </div>

          <div className="pt-2 flex justify-end gap-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setShowAddEmpModal(false)}
              className="px-3.5 py-1.5 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors shadow-2xs cursor-pointer"
            >
              Save Employee
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Edit Employee — Compact High-Density Grid */}
      <Modal
        isOpen={showEditEmpModal}
        onClose={() => setShowEditEmpModal(false)}
        title="Edit Employee Information"
        subtitle={`Update dossier parameters for ${editingEmp?.name} (${editingEmp?.id})`}
        icon={Edit3}
        maxWidth="max-w-4xl"
      >
        <form onSubmit={handleSaveEditEmp} className="space-y-2 sm:space-y-2.5 text-xs">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <div>
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Employee ID (Read Only)
              </label>
              <input
                type="text"
                disabled
                value={empForm.id}
                className="w-full px-2.5 py-1.5 bg-slate-100 border border-slate-200 rounded-lg text-blue-700 font-mono font-bold text-xs cursor-not-allowed"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Full Employee Name *
              </label>
              <input
                type="text"
                required
                value={empForm.name}
                onChange={(e) => setEmpForm({ ...empForm, name: e.target.value })}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-medium text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Designated Role *
              </label>
              <select
                value={empForm.role}
                onChange={(e) => setEmpForm({ ...empForm, role: e.target.value })}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-medium text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20 cursor-pointer"
              >
                {Object.values(ROLES).map((role) => (
                  <option key={role} value={role}>{role}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Operational Plant *
              </label>
              <select
                value={empForm.plant}
                onChange={(e) => setEmpForm({ ...empForm, plant: e.target.value })}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-medium text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20 cursor-pointer"
              >
                {plants.map((p) => (
                  <option key={p.id} value={p.name}>{p.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Basic Monthly Wage (₹) *
              </label>
              <input
                type="number"
                value={empForm.salary}
                onChange={(e) => setEmpForm({ ...empForm, salary: e.target.value })}
                required
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono font-bold text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Department
              </label>
              <input
                type="text"
                value={empForm.department}
                onChange={(e) => setEmpForm({ ...empForm, department: e.target.value })}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-medium text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Account Status
              </label>
              <select
                value={empForm.status}
                onChange={(e) => setEmpForm({ ...empForm, status: e.target.value })}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-medium text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20 cursor-pointer"
              >
                <option value="Active">Active Duty</option>
                <option value="On Leave">On Leave</option>
                <option value="Suspended">Suspended</option>
                <option value="Resigned">Resigned</option>
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Mobile Number (10 Digits) *
              </label>
              <div className="relative flex items-center">
                <span className="absolute left-2.5 text-xs font-mono font-bold text-slate-500 select-none">
                  +91
                </span>
                <input
                  type="tel"
                  required
                  maxLength={10}
                  pattern="[0-9]{10}"
                  placeholder="9820044001"
                  value={empForm.mobile}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, '').slice(0, 10);
                    setEmpForm({ ...empForm, mobile: digits });
                  }}
                  className="w-full pl-11 pr-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono font-bold text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
                />
              </div>
            </div>

            <div className="md:col-span-2">
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Work Email Address
              </label>
              <input
                type="email"
                value={empForm.email}
                onChange={(e) => setEmpForm({ ...empForm, email: e.target.value })}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-medium text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                Login Username *
              </label>
              <input
                type="text"
                required
                value={empForm.username || ''}
                onChange={(e) => setEmpForm({ ...empForm, username: e.target.value.toLowerCase().replace(/\s+/g, '') })}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono font-bold text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-slate-700 font-bold mb-0.5 text-[11px]">
                New Login Password (Optional)
              </label>
              <input
                type="password"
                value={empForm.password || ''}
                onChange={(e) => setEmpForm({ ...empForm, password: e.target.value })}
                placeholder="Leave blank to keep current password"
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-mono font-bold text-xs focus:bg-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20"
              />
            </div>
          </div>

          <div className="pt-2 flex justify-end gap-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setShowEditEmpModal(false)}
              className="px-3.5 py-1.5 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors shadow-2xs cursor-pointer"
            >
              Save Changes
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Add Plant */}
      <Modal
        isOpen={showAddPlantModal}
        onClose={() => setShowAddPlantModal(false)}
        title="Register New Concrete Plant Node"
        subtitle="Connect telemetry and SCADA dispatch network."
        icon={Building2}
      >
        <form onSubmit={handleSaveAddPlant} className="space-y-3.5 p-4 rounded-xl border border-slate-200 bg-white text-xs">
          <div className="rounded-xl border border-blue-100 bg-white/65 px-3.5 py-3 text-xs leading-relaxed text-slate-700 shadow-sm backdrop-blur-md">
            Add the plant’s operating details. Leave the node code blank to generate it from the plant name.
          </div>
          <div>
            <label className="block text-slate-700 font-bold mb-1.5">
              Plant Name *
            </label>
            <input
              type="text"
              required
              value={plantForm.name}
              onChange={(e) => setPlantForm({ ...plantForm, name: e.target.value })}
              placeholder="e.g. Highway Hub #04 (Kalyan)"
              className="w-full rounded-xl border border-blue-200 bg-white/80 px-3.5 py-2.5 font-medium text-slate-950 shadow-sm outline-none transition placeholder:text-slate-500 focus:border-blue-500 focus:bg-white focus:ring-4 focus:ring-blue-500/15"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-700 font-bold mb-1.5">
                Node Code
              </label>
              <input
                type="text"
                value={plantForm.code}
                onChange={(e) => setPlantForm({ ...plantForm, code: e.target.value.toUpperCase() })}
                placeholder="e.g. KLN"
                className="w-full rounded-xl border border-blue-200 bg-white/80 px-3.5 py-2.5 font-mono font-bold text-slate-950 shadow-sm outline-none transition placeholder:text-slate-500 focus:border-blue-500 focus:bg-white focus:ring-4 focus:ring-blue-500/15"
              />
            </div>
            <div>
              <label className="block text-slate-700 font-bold mb-1.5">
                Concrete Capacity *
              </label>
              <input
                type="text"
                required
                value={plantForm.capacity}
                onChange={(e) => setPlantForm({ ...plantForm, capacity: e.target.value })}
                placeholder="e.g. 120 m³/hr"
                className="w-full rounded-xl border border-blue-200 bg-white/80 px-3.5 py-2.5 font-medium text-slate-950 shadow-sm outline-none transition placeholder:text-slate-500 focus:border-blue-500 focus:bg-white focus:ring-4 focus:ring-blue-500/15"
              />
            </div>
          </div>

          <div>
            <label className="block text-slate-700 font-bold mb-1.5">
              Physical Location / Address
            </label>
            <input
              type="text"
              value={plantForm.location}
              onChange={(e) => setPlantForm({ ...plantForm, location: e.target.value })}
              placeholder="e.g. MIDC Phase 2, Industrial Road"
              className="w-full rounded-xl border border-blue-200 bg-white/80 px-3.5 py-2.5 font-medium text-slate-950 shadow-sm outline-none transition placeholder:text-slate-500 focus:border-blue-500 focus:bg-white focus:ring-4 focus:ring-blue-500/15"
            />
          </div>

          <div>
            <label className="block text-slate-700 font-bold mb-1.5">
              Operational Status
            </label>
            <select
              value={plantForm.status}
              onChange={(e) => setPlantForm({ ...plantForm, status: e.target.value })}
              className="w-full cursor-pointer rounded-xl border border-blue-200 bg-white/80 px-3.5 py-2.5 font-medium text-slate-950 shadow-sm outline-none transition focus:border-blue-500 focus:bg-white focus:ring-4 focus:ring-blue-500/15"
            >
              <option value="Online">Online • Broadcasting Telemetry</option>
              <option value="Standby">Standby • Available for Routing</option>
              <option value="Maintenance">Maintenance • Calibration</option>
            </select>
          </div>

          <div className="flex justify-end gap-2.5 border-t border-blue-200/80 pt-3">
            <button
              type="button"
              onClick={() => setShowAddPlantModal(false)}
              className="rounded-xl border border-blue-100 bg-white/70 px-4 py-2.5 font-semibold text-slate-700 transition hover:bg-blue-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-blue-700 cursor-pointer"
            >
              Save Plant Node
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Edit Plant */}
      <Modal
        isOpen={showEditPlantModal}
        onClose={() => setShowEditPlantModal(false)}
        title="Edit Concrete Plant Node"
        subtitle={`Update configuration for ${editingPlant?.name} (${editingPlant?.code})`}
        icon={Edit3}
      >
        <form onSubmit={handleSaveEditPlant} className="space-y-4 text-xs">
          <div>
            <label className="block text-slate-700 font-bold mb-1.5">
              Plant Name *
            </label>
            <input
              type="text"
              required
              value={plantForm.name}
              onChange={(e) => setPlantForm({ ...plantForm, name: e.target.value })}
              className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 font-medium focus:bg-white focus:outline-none focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-700 font-bold mb-1.5">
                Node Code *
              </label>
              <input
                type="text"
                required
                value={plantForm.code}
                onChange={(e) => setPlantForm({ ...plantForm, code: e.target.value.toUpperCase() })}
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 font-mono font-bold focus:bg-white focus:outline-none focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20"
              />
            </div>
            <div>
              <label className="block text-slate-700 font-bold mb-1.5">
                Concrete Capacity *
              </label>
              <input
                type="text"
                required
                value={plantForm.capacity}
                onChange={(e) => setPlantForm({ ...plantForm, capacity: e.target.value })}
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 font-medium focus:bg-white focus:outline-none focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20"
              />
            </div>
          </div>

          <div>
            <label className="block text-slate-700 font-bold mb-1.5">
              Physical Location / Address
            </label>
            <input
              type="text"
              value={plantForm.location}
              onChange={(e) => setPlantForm({ ...plantForm, location: e.target.value })}
              className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 font-medium focus:bg-white focus:outline-none focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20"
            />
          </div>

          <div>
            <label className="block text-slate-700 font-bold mb-1.5">
              Operational Status
            </label>
            <select
              value={plantForm.status}
              onChange={(e) => setPlantForm({ ...plantForm, status: e.target.value })}
              className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 font-medium focus:bg-white focus:outline-none focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 cursor-pointer"
            >
              <option value="Online">Online • Broadcasting Telemetry</option>
              <option value="Standby">Standby • Available for Routing</option>
              <option value="Maintenance">Maintenance • Calibration</option>
            </select>
          </div>

          <div className="pt-3 flex justify-end gap-2.5 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setShowEditPlantModal(false)}
              className="px-4 py-2.5 rounded-xl font-semibold text-slate-600 hover:bg-slate-100 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors shadow-2xs cursor-pointer"
            >
              Update Plant Node
            </button>
          </div>
        </form>
      </Modal>

      {/* KPI Detail Modal: Total Workforce */}
      <Modal
        isOpen={activeKpiModal === 'workforce'}
        onClose={() => setActiveKpiModal(null)}
        title="Total Workforce Directory & Roster"
        subtitle={`${allWorkforceList.length} personnel enrolled across batching, transport, lab, and operational units`}
        icon={Users}
        maxWidth="max-w-4xl"
      >
        <div className="space-y-4">
          {/* Enrolled Staff Roster List */}
          <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
            <div className="bg-slate-100/80 px-4 py-2.5 border-b border-slate-200 font-bold text-xs text-slate-800 flex items-center justify-between">
              <span>Enrolled Workforce Personnel</span>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-mono font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                  {allWorkforceList.filter(e => e.status !== 'Inactive').length} Active Duty
                </span>
                <span className="text-[11px] font-mono text-slate-500 font-normal">{allWorkforceList.length} records</span>
              </div>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
              {allWorkforceList.length > 0 ? (
                allWorkforceList.map((emp) => (
                  <div key={emp.id} className="p-3 hover:bg-slate-50/80 flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-700 shrink-0">
                        {emp.id}
                      </span>
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 truncate">{emp.name}</div>
                        <div className="text-[10px] text-slate-500 truncate">{emp.role} • {emp.plant} • {emp.mobile}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <StatusBadge status={emp.status} size="xs" />
                      <button
                        type="button"
                        onClick={() => {
                          setActiveKpiModal(null);
                          handleOpenEditEmp(emp);
                        }}
                        className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors cursor-pointer"
                        title="Edit Employee"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="py-12 px-6 text-center flex flex-col items-center justify-center">
                  <div className="w-12 h-12 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-500 mb-3 shadow-xs">
                    <Users className="w-6 h-6" />
                  </div>
                  <h4 className="text-xs font-bold text-slate-800 mb-1">No Workforce Personnel Enrolled</h4>
                  <p className="text-[11px] text-slate-500 max-w-xs mb-4">
                    The enterprise employee directory is clean. Add your operational staff, batching plant engineers, or drivers to begin managing workforce.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveKpiModal(null);
                      handleOpenAddEmp();
                    }}
                    className="px-3.5 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs flex items-center gap-1.5 transition-all cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>Enroll First Employee</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Modal Footer */}
          <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
            <button
              type="button"
              onClick={() => {
                setActiveKpiModal(null);
                handleOpenAddEmp();
              }}
              className="px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300/80 flex items-center gap-1.5 transition-all cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Add Employee</span>
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setActiveKpiModal(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveKpiModal(null);
                  setActiveTab('employees');
                }}
                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white flex items-center gap-1.5 transition-colors shadow-2xs cursor-pointer"
              >
                <span>Open Full Directory</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </Modal>

      {/* KPI Detail Modal: Attendance Register & Biometric Logs (Today vs Previous Days Date-Wise) */}
      <Modal
        isOpen={activeKpiModal === 'attendance'}
        onClose={() => setActiveKpiModal(null)}
        title="Attendance Register & Biometric Logs"
        subtitle="Live biometric punch logs and date-wise historical attendance records"
        icon={Building2}
        maxWidth="max-w-4xl"
      >
        <div className="space-y-4">
          {/* Top Tab Bar: Today's Attendance vs Previous Days' History */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2 border-b border-slate-200">
            <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-100 border border-slate-200 text-xs">
              <button
                type="button"
                onClick={() => setAttendanceViewTab('TODAY')}
                className={`px-3 py-1.5 rounded-lg font-bold transition-all flex items-center gap-2 cursor-pointer ${
                  attendanceViewTab === 'TODAY'
                    ? 'bg-white text-blue-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                <span>Today's Attendance</span>
                <span className="px-2 py-0.5 rounded-full bg-blue-100 text-[11px] font-mono font-bold text-blue-800 border border-blue-200">
                  {todayAttendanceRecords.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setAttendanceViewTab('PREVIOUS')}
                className={`px-3 py-1.5 rounded-lg font-bold transition-all flex items-center gap-2 cursor-pointer ${
                  attendanceViewTab === 'PREVIOUS'
                    ? 'bg-white text-blue-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Calendar className="w-3.5 h-3.5 text-slate-500" />
                <span>Previous Days' History</span>
                <span className="px-2 py-0.5 rounded-full bg-slate-200 text-[11px] font-mono font-bold text-slate-700 border border-slate-300">
                  {previousDatesList.length} dates
                </span>
              </button>
            </div>

            {/* Quick Staff Search */}
            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={attendanceSearchQuery}
                onChange={(e) => setAttendanceSearchQuery(e.target.value)}
                placeholder="Search employee name or ID..."
                className="w-full pl-8 pr-7 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-blue-500 transition-colors"
              />
              {attendanceSearchQuery && (
                <button
                  type="button"
                  onClick={() => setAttendanceSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded-full hover:bg-slate-200 text-slate-400 hover:text-slate-600"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {/* ======================================================== */}
          {/* TAB 1: TODAY'S ATTENDANCE                                */}
          {/* ======================================================== */}
          {attendanceViewTab === 'TODAY' && (
            <div className="space-y-3.5">
              {/* Date Header Badge */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-blue-50/50 border border-blue-200/60 px-3.5 py-2.5 rounded-xl text-xs">
                <div className="flex items-center gap-2 text-blue-900 font-bold">
                  <Calendar className="w-4 h-4 text-blue-600" />
                  <span>Current Live Date: <strong className="font-mono text-blue-950">{todayLocalDateStr}</strong> ({formatFriendlyDate(todayLocalDateStr)})</span>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] font-semibold text-blue-800 bg-white px-2.5 py-0.5 rounded-md border border-blue-200 shadow-2xs font-mono">
                    {todayAttendanceRecords.filter(a => a.status === 'Present').length} Present
                  </span>
                  {todayAttendanceRecords.filter(a => a.lateStatus).length > 0 && (
                    <span className="text-[11px] font-semibold text-amber-800 bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200 shadow-2xs font-mono">
                      {todayAttendanceRecords.filter(a => a.lateStatus).length} Late
                    </span>
                  )}
                  {todayAttendanceRecords.filter(a => a.status === 'On Leave' || a.status === 'Leave').length > 0 && (
                    <span className="text-[11px] font-semibold text-purple-800 bg-purple-50 px-2 py-0.5 rounded-md border border-purple-200 shadow-2xs font-mono">
                      {todayAttendanceRecords.filter(a => a.status === 'On Leave' || a.status === 'Leave').length} Leave
                    </span>
                  )}
                  {todayAttendanceRecords.filter(a => a.status === 'Absent').length > 0 && (
                    <span className="text-[11px] font-semibold text-rose-800 bg-rose-50 px-2 py-0.5 rounded-md border border-rose-200 shadow-2xs font-mono">
                      {todayAttendanceRecords.filter(a => a.status === 'Absent').length} Absent
                    </span>
                  )}
                </div>
              </div>

              {/* Today's Punch Roster */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
                <div className="bg-slate-100/80 px-4 py-2.5 border-b border-slate-200 font-bold text-xs text-slate-800 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-[#1D5FA7]" />
                    <span>Today's Biometric Punch Logs ({todayLocalDateStr})</span>
                  </span>
                  <span className="text-[11px] font-mono text-slate-500 font-normal">
                    {todayAttendanceRecords.length} records today
                  </span>
                </div>

                <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                  {(() => {
                    const filtered = todayAttendanceRecords.filter((rec) => {
                      if (!attendanceSearchQuery.trim()) return true;
                      const q = attendanceSearchQuery.toLowerCase();
                      const name = (rec.employeeName || rec.name || '').toLowerCase();
                      const id = (rec.employeeId || rec.id || '').toLowerCase();
                      return name.includes(q) || id.includes(q);
                    });

                    if (filtered.length > 0) {
                      return filtered.map((rec, idx) => {
                        const hasGps = Boolean(rec.gpsLocation?.lat && rec.gpsLocation?.lng);
                        return (
                          <div key={rec.id || idx} className="p-3 hover:bg-slate-50/80 flex items-center justify-between gap-3 text-xs flex-wrap sm:flex-nowrap">
                            <div className="flex items-center gap-3 min-w-0">
                              {(rec.selfieUrl || rec.photoUrl) ? (
                                <div 
                                  onClick={() => setPreviewAttendancePhoto({
                                    url: rec.selfieUrl || rec.photoUrl,
                                    name: rec.employeeName || rec.name || 'Staff',
                                    id: rec.employeeId || rec.id,
                                    time: rec.punchIn || rec.checkIn || rec.inTime,
                                    date: rec.date || todayLocalDateStr
                                  })}
                                  className="relative shrink-0 cursor-pointer group"
                                  title="Click to view Punch-In Biometric Selfie"
                                >
                                  <img 
                                    src={rec.selfieUrl || rec.photoUrl} 
                                    alt={rec.employeeName || rec.name} 
                                    className="w-10 h-10 rounded-xl object-cover border-2 border-emerald-400 shadow-2xs group-hover:scale-105 transition-transform" 
                                  />
                                  <span className="absolute -bottom-1 -right-1 px-1 py-0.2 bg-emerald-600 text-white text-[8px] font-bold rounded shadow-2xs">
                                    IN
                                  </span>
                                </div>
                              ) : (
                                <div className="w-10 h-10 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 font-bold text-xs flex items-center justify-center shrink-0">
                                  {((rec.employeeName || rec.name || 'EM').substring(0, 2)).toUpperCase()}
                                </div>
                              )}
                              <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 shrink-0">
                                {rec.employeeId || rec.id}
                              </span>
                              <div className="min-w-0">
                                <div className="font-bold text-slate-900 truncate flex items-center gap-1.5">
                                  <span>{rec.employeeName || rec.name}</span>
                                  {rec.role && <span className="text-[10px] font-semibold text-slate-500">({rec.role})</span>}
                                </div>
                                <div className="text-[10px] text-slate-500 truncate flex items-center gap-1.5 mt-0.5 flex-wrap">
                                  <span className="flex items-center gap-1">
                                    <Clock className="w-3 h-3 text-slate-400" />
                                    <span>In: {formatToIndian12Hr(rec.punchIn || rec.checkIn || rec.inTime) || '--:--'}</span>
                                  </span>
                                  <span>• Out: {formatToIndian12Hr(rec.punchOut || rec.checkOut || rec.outTime) || 'On Duty'}</span>
                                  {Number(rec.totalBreakMinutes || 0) > 0 && (
                                    <span className="text-amber-700 font-semibold">• Break: {rec.totalBreakMinutes}m</span>
                                  )}
                                  {rec.plant && <span>• {rec.plant}</span>}
                                </div>
                                {hasGps && (
                                  <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                                    <a
                                      href={`https://www.google.com/maps?q=${rec.gpsLocation.lat},${rec.gpsLocation.lng}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 hover:text-blue-900 bg-blue-50 hover:bg-blue-100 border border-blue-200 px-2 py-0.5 rounded-md transition-colors"
                                      title="Open live punch location on Google Maps"
                                    >
                                      <MapPin className="w-3 h-3 text-rose-500 shrink-0" />
                                      <span>GPS: {rec.gpsLocation.lat.toFixed(4)}, {rec.gpsLocation.lng.toFixed(4)}</span>
                                      <ExternalLink className="w-2.5 h-2.5 ml-0.5 opacity-70" />
                                    </a>
                                    {rec.geofenceStatus && (
                                      <span className="text-[9.5px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                                        {rec.geofenceStatus}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {rec.isOnBreak && (
                                <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full font-bold bg-amber-100 text-amber-800 border border-amber-300">
                                  <Coffee className="w-3 h-3" />
                                  <span>On Break</span>
                                </span>
                              )}
                              {rec.lateStatus && (
                                <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-amber-50 text-amber-700 border border-amber-200">
                                  Late Arrival
                                </span>
                              )}
                              {(rec.isIncomplete || rec.incompleteFlag || rec.status === 'Incomplete') && !rec.punchOut ? (
                                <>
                                  <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-rose-100 text-rose-800 border border-rose-300">
                                    Incomplete
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleOpenVerifyModal(rec)}
                                    className="px-2 py-0.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-[10px] cursor-pointer"
                                  >
                                    Verify & Out
                                  </button>
                                </>
                              ) : (
                                <StatusBadge status={rec.status || 'Present'} size="xs" />
                              )}
                            </div>
                          </div>
                        );
                      });
                    }

                    if (todayAttendanceRecords.length === 0) {
                      return (
                        <div className="p-8 text-center space-y-3">
                          <div className="w-12 h-12 rounded-2xl bg-blue-50 border border-blue-200 text-[#1D5FA7] flex items-center justify-center mx-auto shadow-2xs">
                            <Clock className="w-6 h-6" />
                          </div>
                          <div>
                            <div className="text-sm font-bold text-slate-900">
                              No Biometric Punch Logs Marked for Today Yet ({todayLocalDateStr})
                            </div>
                            <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                              Staff biometric clock-ins will appear here as they register on plant biometric terminals or mobile punch.
                            </p>
                          </div>
                          <div className="flex items-center justify-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => {
                                setActiveKpiModal(null);
                                handleMarkAttendanceClick();
                              }}
                              className="px-3.5 py-2 rounded-xl text-xs font-bold bg-[#1D5FA7] hover:bg-[#123B6D] text-white flex items-center gap-1.5 shadow-xs cursor-pointer transition-all"
                            >
                              <UserCheck className="w-3.5 h-3.5" />
                              <span>Mark Attendance Now</span>
                            </button>
                            {previousDatesList.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setAttendanceViewTab('PREVIOUS')}
                                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 flex items-center gap-1.5 cursor-pointer transition-all shadow-2xs"
                              >
                                <History className="w-3.5 h-3.5 text-slate-500" />
                                <span>View Previous Days ({previousDatesList.length} dates)</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div className="p-6 text-center text-xs text-slate-500">
                        No staff members found matching "{attendanceSearchQuery}" in today's attendance.
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          )}

          {/* ======================================================== */}
          {/* TAB 2: PREVIOUS DAYS' ATTENDANCE (DATE-WISE)             */}
          {/* ======================================================== */}
          {attendanceViewTab === 'PREVIOUS' && (
            <div className="space-y-3.5">
              {/* Date-Wise Selector Ribbon */}
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                    <Calendar className="w-4 h-4 text-[#1D5FA7]" />
                    <span>Select Previous Date:</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-slate-500">Pick date:</span>
                    <input
                      type="date"
                      value={activeHistoryDate}
                      max={todayLocalDateStr}
                      onChange={(e) => setSelectedHistoryDate(e.target.value)}
                      className="px-2.5 py-1 bg-white border border-slate-200 rounded-lg text-xs font-mono font-bold text-slate-900 focus:outline-none focus:border-blue-500 cursor-pointer shadow-2xs"
                    />
                  </div>
                </div>

                {/* Quick Date Pills */}
                {previousDatesList.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-200/80">
                    <span className="text-[10px] uppercase font-bold text-slate-500 tracking-wider mr-1">
                      Recorded Dates:
                    </span>
                    {previousDatesList.map((dStr) => {
                      const count = previousAttendanceByDate[dStr]?.length || 0;
                      const isSelected = activeHistoryDate === dStr;
                      return (
                        <button
                          key={dStr}
                          type="button"
                          onClick={() => setSelectedHistoryDate(dStr)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                            isSelected
                              ? 'bg-[#1D5FA7] text-white shadow-xs'
                              : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100 shadow-2xs'
                          }`}
                        >
                          <span>{dStr}</span>
                          <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${isSelected ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600 border border-slate-200'}`}>
                            {count}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="text-xs text-slate-500 italic pt-1">
                    No historical dates recorded prior to today.
                  </div>
                )}
              </div>

              {/* Selected Date Punch Roster */}
              {(() => {
                const targetRecords = previousAttendanceByDate[activeHistoryDate] || [];
                const presentCount = targetRecords.filter(a => a.status === 'Present').length;
                return (
                  <>
                    {/* Historical Punch Roster for Selected Date */}
                    <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
                      <div className="bg-slate-100/80 px-4 py-2.5 border-b border-slate-200 font-bold text-xs text-slate-800 flex items-center justify-between">
                        <span className="flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 text-[#1D5FA7]" />
                          <span>Punch Logs for {activeHistoryDate || 'Selected Date'} ({formatFriendlyDate(activeHistoryDate)})</span>
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-mono text-blue-700 font-semibold bg-white px-2 py-0.5 rounded-md border border-blue-200 shadow-2xs">
                            {presentCount} Present
                          </span>
                          <span className="text-[11px] font-mono text-slate-500 font-normal">
                            {targetRecords.length} records
                          </span>
                        </div>
                      </div>

                      <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                        {(() => {
                          const filtered = targetRecords.filter((rec) => {
                            if (!attendanceSearchQuery.trim()) return true;
                            const q = attendanceSearchQuery.toLowerCase();
                            const name = (rec.employeeName || rec.name || '').toLowerCase();
                            const id = (rec.employeeId || rec.id || '').toLowerCase();
                            return name.includes(q) || id.includes(q);
                          });

                          if (filtered.length > 0) {
                            return filtered.map((rec, idx) => (
                              <div key={rec.id || idx} className="p-3 hover:bg-slate-50/80 flex items-center justify-between gap-3 text-xs">
                                <div className="flex items-center gap-3 min-w-0">
                                  {(rec.selfieUrl || rec.photoUrl) ? (
                                    <div 
                                      onClick={() => setPreviewAttendancePhoto({
                                        url: rec.selfieUrl || rec.photoUrl,
                                        name: rec.employeeName || rec.name || 'Staff',
                                        id: rec.employeeId || rec.id,
                                        time: rec.punchIn || rec.checkIn || rec.inTime,
                                        date: rec.date || activeHistoryDate
                                      })}
                                      className="relative shrink-0 cursor-pointer group"
                                      title="Click to view Punch-In Biometric Selfie"
                                    >
                                      <img 
                                        src={rec.selfieUrl || rec.photoUrl} 
                                        alt={rec.employeeName || rec.name} 
                                        className="w-10 h-10 rounded-xl object-cover border-2 border-emerald-400 shadow-2xs group-hover:scale-105 transition-transform" 
                                      />
                                      <span className="absolute -bottom-1 -right-1 px-1 py-0.2 bg-emerald-600 text-white text-[8px] font-bold rounded shadow-2xs">
                                        IN
                                      </span>
                                    </div>
                                  ) : (
                                    <div className="w-10 h-10 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 font-bold text-xs flex items-center justify-center shrink-0">
                                      {((rec.employeeName || rec.name || 'EM').substring(0, 2)).toUpperCase()}
                                    </div>
                                  )}
                                  <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 shrink-0">
                                    {rec.employeeId || rec.id}
                                  </span>
                                  <div className="min-w-0">
                                    <div className="font-bold text-slate-900 truncate">{rec.employeeName || rec.name}</div>
                                    <div className="text-[10px] text-slate-500 truncate flex items-center gap-1.5 mt-0.5">
                                      <Clock className="w-3 h-3 text-slate-400" />
                                      <span>In: {formatToIndian12Hr(rec.punchIn || rec.checkIn || rec.inTime) || '--:--'}</span>
                                      <span>• Out: {formatToIndian12Hr(rec.punchOut || rec.checkOut || rec.outTime) || 'Missing Out'}</span>
                                      {rec.plant && <span>• {rec.plant}</span>}
                                      <span className="font-mono text-slate-400">({rec.date || activeHistoryDate})</span>
                                    </div>
                                  </div>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  {rec.lateStatus && (
                                    <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-amber-50 text-amber-700 border border-amber-200">
                                      Late Arrival
                                    </span>
                                  )}
                                  {(rec.status === 'Incomplete' || rec.isIncomplete || rec.incompleteFlag || (!rec.punchOut && rec.punchIn)) ? (
                                    <>
                                      <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-rose-100 text-rose-800 border border-rose-300">
                                        Incomplete
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => handleOpenVerifyModal(rec)}
                                        className="px-2 py-0.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-[10px] cursor-pointer"
                                      >
                                        Verify & Out
                                      </button>
                                    </>
                                  ) : (
                                    <StatusBadge status={rec.status || 'Present'} size="xs" />
                                  )}
                                </div>
                              </div>
                            ));
                          }

                          if (targetRecords.length === 0) {
                            return (
                              <div className="p-8 text-center text-xs text-slate-400">
                                No attendance records found for {activeHistoryDate}.
                              </div>
                            );
                          }

                          return (
                            <div className="p-6 text-center text-xs text-slate-500">
                              No staff members found matching "{attendanceSearchQuery}" for this date.
                            </div>
                          );
                        })()}
                      </div>
                    </div>
                  </>
                );
              })()}
            </div>
          )}

          {/* Modal Footer */}
          <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
            <button
              type="button"
              onClick={() => {
                setActiveKpiModal(null);
                handleMarkAttendanceClick();
              }}
              className="px-3.5 py-2 rounded-xl text-xs font-bold bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200 flex items-center gap-1.5 transition-all cursor-pointer"
            >
              <UserCheck className="w-3.5 h-3.5" />
              <span>Mark Attendance</span>
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setActiveKpiModal(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveKpiModal(null);
                  setActiveTab('attendance');
                }}
                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white flex items-center gap-1.5 transition-colors shadow-2xs cursor-pointer"
              >
                <span>Open Attendance Module</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </Modal>

      {/* KPI Detail Modal: Pending Approvals */}
      <Modal
        isOpen={activeKpiModal === 'approvals'}
        onClose={() => setActiveKpiModal(null)}
        title="Pending Enterprise Approvals"
        subtitle={`${pendingApprovals.length} requests awaiting managerial or root authorization`}
        icon={ShieldCheck}
        maxWidth="max-w-4xl"
      >
        <div className="space-y-4">
          {/* Pending Action Items Queue */}
          <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
            <div className="bg-slate-100/80 px-4 py-2.5 border-b border-slate-200 font-bold text-xs text-slate-800 flex items-center justify-between">
              <span>Approval Action Queue</span>
              <span className="text-[11px] font-mono text-amber-800 bg-amber-50 px-2.5 py-0.5 rounded-md border border-amber-200 font-bold">{pendingApprovals.length} pending items</span>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
              {pendingApprovals.length > 0 ? (
                pendingApprovals.map((req) => (
                  <div key={req.id} className="p-3.5 hover:bg-slate-50/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] font-bold px-2 py-0.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 shrink-0 uppercase">
                          {req.category || 'Request'}
                        </span>
                        <span className="font-bold text-slate-900 truncate">{req.requester || req.name}</span>
                        <span className="text-[11px] text-slate-400 font-mono">({req.employeeId || req.empId})</span>
                      </div>
                      <div className="text-[11px] text-slate-600 mt-1 font-medium">
                        {req.reason || req.description || req.details || req.type}
                      </div>
                      {req.date && <div className="text-[10px] text-slate-400 mt-0.5">{req.date}</div>}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          approveRequest(req.category, req.id, 'Approved', 'Approved via quick review');
                          setToastMessage(`Request for ${req.requester || req.name} approved.`);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-300 font-bold text-xs flex items-center gap-1 transition-colors cursor-pointer shadow-2xs"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Approve</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          approveRequest(req.category, req.id, 'Rejected', 'Rejected via quick review');
                          setToastMessage(`Request for ${req.requester || req.name} rejected.`);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-300 font-bold text-xs flex items-center gap-1 transition-colors cursor-pointer shadow-2xs"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Reject</span>
                      </button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="p-8 text-center text-xs text-slate-400 flex flex-col items-center justify-center gap-2">
                  <CheckCircle2 className="w-8 h-8 text-emerald-500" />
                  <span className="font-semibold text-slate-700">All Caught Up!</span>
                  <span>No pending approval requests currently require administrative review.</span>
                </div>
              )}
            </div>
          </div>

          {/* Modal Footer */}
          <div className="pt-3 border-t border-slate-200 flex items-center justify-between">
            <button
              type="button"
              onClick={() => setActiveKpiModal(null)}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveKpiModal(null);
                setActiveTab('approvals');
              }}
              className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white flex items-center gap-1.5 transition-colors shadow-2xs cursor-pointer"
            >
              <span>Open Approvals Hub</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </Modal>

      {/* KPI Detail Modal: Payroll Status */}
      <Modal
        isOpen={activeKpiModal === 'payroll'}
        onClose={() => setActiveKpiModal(null)}
        title="Payroll Status & Wage Summary"
        subtitle={`${new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' })} Monthly Wage Cycle and Payment Disbursements`}
        icon={KeyRound}
        maxWidth="max-w-4xl"
      >
        <div className="space-y-4">
          {/* Wage Breakdown */}
          <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
            <div className="bg-slate-100/80 px-4 py-2.5 border-b border-slate-200 font-bold text-xs text-slate-800 flex items-center justify-between">
              <span>Employee Wage Breakdown</span>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-mono text-emerald-700 font-bold bg-emerald-50 px-2.5 py-0.5 rounded-md border border-emerald-200">
                  Est. Outflow: ₹ {employees.reduce((acc, e) => acc + Number(e.salary || 30000), 0).toLocaleString('en-IN')}
                </span>
                <span className="text-[11px] font-mono text-slate-500 font-normal">{employees.length} employees</span>
              </div>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
              {allWorkforceList.length > 0 ? (
                allWorkforceList.map((emp) => (
                  <div key={emp.id} className="p-3 hover:bg-slate-50/80 flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 shrink-0">
                        {emp.id}
                      </span>
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 truncate">{emp.name}</div>
                        <div className="text-[10px] text-slate-500 truncate">{emp.role} • {emp.plant}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <div className="text-right">
                        <span className="font-mono font-bold text-slate-900 text-xs block">
                          ₹ {Number(emp.salary || 30000).toLocaleString('en-IN')}
                        </span>
                        <span className="text-[10px] text-emerald-600 font-medium">Standard Wage</span>
                      </div>
                      <StatusBadge status="Optimal" size="xs" />
                    </div>
                  </div>
                ))
              ) : (
                <div className="py-12 px-6 text-center flex flex-col items-center justify-center">
                  <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600 mb-3 shadow-xs">
                    <FileText className="w-6 h-6" />
                  </div>
                  <h4 className="text-xs font-bold text-slate-800 mb-1">No Active Wage Records</h4>
                  <p className="text-[11px] text-slate-500 max-w-xs">
                    Payroll wage projections will calculate dynamically once employees and salary profiles are registered.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Modal Footer */}
          <div className="pt-3 border-t border-slate-200 flex items-center justify-between">
            <button
              type="button"
              onClick={() => setActiveKpiModal(null)}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveKpiModal(null);
                setActiveTab('payroll');
              }}
              className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white flex items-center gap-1.5 transition-colors shadow-2xs cursor-pointer"
            >
              <span>Open Payroll Module</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </Modal>

      {/* Admin Verification & Manual Punch-Out Modal */}
      <Modal
        isOpen={Boolean(verifyModalTarget)}
        onClose={() => setVerifyModalTarget(null)}
        title="Admin Verification & Manual Punch-Out"
        subtitle={`Verify & close missed/9h+ shift for ${verifyModalTarget?.employeeName || ''} (${verifyModalTarget?.date || ''})`}
        icon={ShieldCheck}
      >
        {verifyModalTarget && (() => {
          const inMins = parseTimeToMinutes(verifyModalTarget.punchIn);
          const outMins = parseTimeToMinutes(verifyForm.punchOutTime);
          let gross = outMins - inMins;
          if (gross < 0) gross += 1440;
          const netMins = Math.max(0, gross - (Number(verifyForm.breakDeductionMins) || 0));
          const netHours = Number((netMins / 60).toFixed(2));
          const autoStatus = netMins >= 510 ? 'Present' : 'Half Day';
          return (
            <form onSubmit={handleSubmitVerifyModal} className="space-y-4 text-xs">
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 space-y-1">
                <div className="font-bold text-slate-900">{verifyModalTarget.employeeName} ({verifyModalTarget.employeeId})</div>
                <div className="text-[11px] text-slate-700 font-mono">
                  Date: <strong>{verifyModalTarget.date}</strong> • Punch-In: <strong>{formatToIndian12Hr(verifyModalTarget.punchIn)}</strong>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-slate-700 font-bold block mb-1">Punch-Out Time *</label>
                  <input
                    type="time"
                    required
                    value={verifyForm.punchOutTime}
                    onChange={(e) => setVerifyForm({ ...verifyForm, punchOutTime: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 font-mono font-bold text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-slate-700 font-bold block mb-1">Break Deduction (mins)</label>
                  <input
                    type="number"
                    min={0}
                    max={240}
                    value={verifyForm.breakDeductionMins}
                    onChange={(e) => setVerifyForm({ ...verifyForm, breakDeductionMins: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 font-mono font-bold text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-slate-700 font-bold block mb-1">Final Status</label>
                  <select
                    value={verifyForm.status}
                    onChange={(e) => setVerifyForm({ ...verifyForm, status: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 font-semibold text-slate-900"
                  >
                    <option value="Auto">Auto ({autoStatus})</option>
                    <option value="Present">Present</option>
                    <option value="Half Day">Half Day</option>
                  </select>
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-[11px]">
                <span className="text-slate-600 font-semibold">Net Duty Hours:</span>
                <span className="font-mono font-bold text-emerald-700">{netHours} hrs</span>
              </div>
              <div>
                <label className="text-slate-700 font-bold block mb-1">Admin Verification Notes *</label>
                <textarea
                  rows={2}
                  required
                  value={verifyForm.verificationNotes}
                  onChange={(e) => setVerifyForm({ ...verifyForm, verificationNotes: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-slate-900"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setVerifyModalTarget(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-slate-700 font-bold hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={verifySubmitting}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>{verifySubmitting ? 'Closing...' : 'Verify & Close Shift'}</span>
                </button>
              </div>
            </form>
          );
        })()}
      </Modal>

      {/* Toast Notification */}
      <Toast
        message={toastMessage}
        onClose={() => setToastMessage(null)}
      />
    </AppLayout>
  );
}
