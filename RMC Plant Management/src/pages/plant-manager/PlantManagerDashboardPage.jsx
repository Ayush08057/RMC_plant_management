import React, { useState, useEffect } from 'react';
import {
  LayoutDashboard,
  Fuel,
  Layers,
  PackageCheck,
  Wrench,
  FileBarChart,
  Clock,
} from 'lucide-react';
import AppLayout from '../../components/dashboard/AppLayout';
import Toast from '../../components/dashboard/Toast';
import { useLanguage } from '../../context/LanguageContext';
import { usePlantManagerStores } from '../../services/plantManagerService';
import PlantManagerOverview from '../../components/plant-manager/PlantManagerOverview';
import PmDieselPlanningView from '../../components/plant-manager/PmDieselPlanningView';
import PmConcretePlanningView from '../../components/plant-manager/PmConcretePlanningView';
import PmMaterialPurchaseView from '../../components/plant-manager/PmMaterialPurchaseView';
import PmMaintenanceView from '../../components/plant-manager/PmMaintenanceView';
import PmDailyReportsView from '../../components/plant-manager/PmDailyReportsView';
import RolePersonalAttendanceView from '../../components/workforce/RolePersonalAttendanceView';

const PM_NAV_ITEMS = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'pm-diesel', label: 'Diesel Planning', icon: Fuel },
  { id: 'pm-concrete', label: 'Concrete Planning', icon: Layers },
  { id: 'pm-material', label: 'Material Purchase', icon: PackageCheck },
  { id: 'pm-maintenance', label: 'Maintenance', icon: Wrench },
  { id: 'pm-reports', label: 'Daily Reports', icon: FileBarChart },
  { id: 'attendance', label: 'Attendance', icon: Clock },
];

const VALID_PM_TABS = new Set(PM_NAV_ITEMS.map((item) => item.id));

function resolveInitialPmTab() {
  try {
    const urlParams = new window.URLSearchParams(window.location.search);
    const urlTab = urlParams.get('tab');
    if (urlTab && VALID_PM_TABS.has(urlTab)) return urlTab;
    const saved = sessionStorage.getItem('rmc_plant_manager_active_tab');
    if (saved && VALID_PM_TABS.has(saved)) return saved;
  } catch {}
  return 'dashboard';
}

export default function PlantManagerDashboardPage() {
  const { t } = useLanguage();
  const stores = usePlantManagerStores();
  const [activeTab, setActiveTabState] = useState(resolveInitialPmTab);
  const [toastMessage, setToastMessage] = useState(null);

  const setActiveTab = (tab) => {
    const safeTab = VALID_PM_TABS.has(tab) ? tab : 'dashboard';
    setActiveTabState(safeTab);
    try {
      sessionStorage.setItem('rmc_plant_manager_active_tab', safeTab);
      const url = new URL(window.location.href);
      if (safeTab === 'dashboard') {
        url.searchParams.delete('tab');
      } else {
        url.searchParams.set('tab', safeTab);
      }
      window.history.replaceState({}, '', url.toString());
    } catch {}
  };

  useEffect(() => {
    const handlePopState = () => {
      const nextTab = resolveInitialPmTab();
      setActiveTabState(nextTab);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const currentTab = VALID_PM_TABS.has(activeTab) ? activeTab : 'dashboard';

  return (
    <AppLayout
      title={t('Plant Manager')}
      badge={t('MAIN PLANT #01')}
      activeTab={currentTab}
      onSelectTab={setActiveTab}
    >
      <div className="space-y-3.5 max-w-6xl mx-auto w-full">
        {/* Simple 6-Item Module Navigation Bar */}
        <nav
          aria-label="Plant Manager Modules"
          className="bg-white border border-slate-200 rounded-2xl p-1.5 shadow-2xs flex flex-wrap items-center gap-1.5"
        >
          {PM_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = currentTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  isActive
                    ? 'bg-[#136dec] text-white shadow-2xs'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Active Module Content */}
        {currentTab === 'dashboard' && (
          <PlantManagerOverview stores={stores} onNavigateTab={setActiveTab} />
        )}
        {currentTab === 'pm-diesel' && (
          <PmDieselPlanningView stores={stores} onNotify={setToastMessage} />
        )}
        {currentTab === 'pm-concrete' && (
          <PmConcretePlanningView stores={stores} onNotify={setToastMessage} />
        )}
        {currentTab === 'pm-material' && (
          <PmMaterialPurchaseView stores={stores} onNotify={setToastMessage} />
        )}
        {currentTab === 'pm-maintenance' && (
          <PmMaintenanceView stores={stores} onNotify={setToastMessage} />
        )}
        {currentTab === 'pm-reports' && (
          <PmDailyReportsView stores={stores} />
        )}
        {currentTab === 'attendance' && (
          <RolePersonalAttendanceView
            defaultRole="Plant Manager"
            defaultEmpId="PM-001"
            defaultDepartment="Operations Management"
            onPunched={() => setToastMessage('Plant Manager daily attendance synced successfully!')}
          />
        )}
      </div>

      <Toast message={toastMessage} onClose={() => setToastMessage(null)} />
    </AppLayout>
  );
}
