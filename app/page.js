'use client';

import { useEffect, useRef, useState } from 'react';
import {
  getAppliances,
  getUsageRecords,
  getRecharges,
  getMeterReadings,
  getSettings,
  getStateEvents,
} from '../lib/dataService.js';
import {
  estimateBalance,
  estimateLoad,
  averageDailyEnergy,
  estimateDuration,
  projectDepletionDate,
  costPerKwh,
  estimatedDailyCost,
  alertStatus,
  formatDuration,
  formatNaira,
  estimateLiveConsumption,
  applyLiveRechargeSegments,
  estimateLiveDurationDays,
  estimateLiveDailyCost,
  estimateTimeToDepletion,
} from '../lib/calculations.js';
import {
  AlertTriangle,
  CheckCircle,
  AlertOctagon,
  BatteryCharging,
  TrendingUp,
  Clock,
  Calendar,
  Zap,
  Coins,
  ArrowRight,
  X,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Cell,
  LabelList,
} from 'recharts';
import Link from 'next/link';

export default function Dashboard() {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Live clock: re-render every second so the balance visibly depletes.
  // Accuracy does not depend on this interval: the live figures are a pure
  // function of the recorded switch timestamps and the current time, so a
  // 1-second tick gives exactly the value a 30-second tick would give at
  // the same moment, just sooner. The tick is pure arithmetic on data
  // already loaded; the database is only re-read on the slower refresh
  // below (e.g. a switch flipped on the Appliances page in another tab).
  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    const refresh = setInterval(() => loadDashboardData(true), 60000);
    return () => {
      clearInterval(tick);
      clearInterval(refresh);
    };
  }, []);

  const loadDashboardData = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [appliances, usageRecords, recharges, meterReadings, settings, stateEvents] = await Promise.all([
        getAppliances(),
        getUsageRecords(),
        getRecharges(),
        getMeterReadings(),
        getSettings(),
        getStateEvents(),
      ]);

      const latestMeterReading = meterReadings.length > 0 ? meterReadings[0] : null;
      const latestRecharge = recharges.length > 0 ? recharges[0] : null;

      // 1. Estimated Balance (Eq 3.4)
      const balResult = estimateBalance(recharges, usageRecords, latestMeterReading);

      // 1b. Live base balance: Eq 3.4 over records dated BEFORE today.
      // Today's consumption is tracked live from appliance state events,
      // so today's manual usage records (if any) are excluded here to
      // avoid counting the same energy twice.
      const nowD = new Date();
      const todayStr = `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, '0')}-${String(
        nowD.getDate()
      ).padStart(2, '0')}`;
      const todayStartMs = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate()).getTime();
      const usageBeforeToday = usageRecords.filter((u) => !u.usage_date || u.usage_date < todayStr);
      // Today's recharges enter the live balance only from the moment
      // they were recorded, so the base excludes them and the tick
      // applies them in time order. Legacy rows without recorded_at
      // count from midnight, as before.
      const cutoff = latestMeterReading?.reading_date || null;
      const todayRecharges = recharges
        .filter((r) => r.recharge_date === todayStr && (!cutoff || r.recharge_date > cutoff))
        .map((r) => ({
          units: Number(r.units_kwh) || 0,
          atMs: r.recorded_at ? new Date(r.recorded_at).getTime() : todayStartMs,
        }))
        .filter((r) => !isNaN(r.atMs))
        .sort((a, b) => a.atMs - b.atMs);
      const rechargesBeforeToday = recharges.filter((r) => r.recharge_date !== todayStr);
      const baseBalResult = estimateBalance(rechargesBeforeToday, usageBeforeToday, latestMeterReading);

      // 2. Estimated Load of ON appliances (Eq 3.3)
      const loadKw = estimateLoad(appliances);
      const onAppliancesCount = appliances.filter((a) => (a.state || 'ON').toUpperCase() === 'ON').length;

      // 3. Average Daily Consumption (Eq 3.5)
      const avgResult = averageDailyEnergy(usageRecords, settings.averaging_days || 7, appliances);

      // 4. Recharge Duration & Depletion Date (Eq 3.6)
      const duration = estimateDuration(balResult.balance, avgResult.average);
      const depletionDate = projectDepletionDate(balResult.asAtDate, duration);

      // 5. Cost per kWh & Estimated Daily Cost (Eq 3.7 & 3.8)
      const kwhCost = latestRecharge ? costPerKwh(latestRecharge.amount_naira, latestRecharge.units_kwh) : 0;
      const dailyCost = estimateLiveDailyCost(loadKw, avgResult.average, kwhCost);

      // 6. Alert Status (Table 3.8)
      const status = alertStatus(balResult.balance, duration, settings.alert_days || 3);

      // 7. Last 7 recorded days for the bar chart
      // Group all usage by date
      const groupedUsage = {};
      usageRecords.forEach((u) => {
        if (!u.usage_date) return;
        groupedUsage[u.usage_date] = (groupedUsage[u.usage_date] || 0) + Number(u.energy_kwh);
      });
      const sortedDates = Object.keys(groupedUsage).sort();
      const last7Dates = sortedDates.slice(-7);
      const chartData = last7Dates.map((dateStr) => {
        const d = new Date(dateStr);
        const dayLabel = isNaN(d.getTime())
          ? dateStr
          : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
        return {
          date: dateStr,
          displayDate: dayLabel,
          energy: Number(groupedUsage[dateStr].toFixed(1)),
        };
      });

      setData({
        appliances,
        usageRecords,
        recharges,
        settings,
        latestMeterReading,
        latestRecharge,
        balance: balResult.balance,
        balanceDate: balResult.asAtDate,
        baseBalance: baseBalResult.balance,
        todayRecharges,
        stateEvents,
        todayStartMs,
        todayStr,
        loadKw,
        onAppliancesCount,
        averageEnergy: avgResult.average,
        isApplianceEstimate: avgResult.isEstimate,
        duration,
        depletionDate,
        kwhCost,
        dailyCost,
        status,
        chartData,
      });
    } catch (err) {
      console.error('Failed to load dashboard:', err);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    loadDashboardData();
  }, []);

  // Post-login alert summary: greet the caretaker once per sign-in session
  // when the energy status is Low or Critical (mirrors the salary project's
  // overdue summary). Sign-out re-arms it (see Navbar).
  const [alertModal, setAlertModal] = useState(null);
  const [alertModalClosing, setAlertModalClosing] = useState(false);
  const alertModalCheckedRef = useRef(false);

  const closeAlertModal = () => {
    setAlertModalClosing(true);
    setTimeout(() => {
      setAlertModal(null);
      setAlertModalClosing(false);
    }, 180);
  };

  useEffect(() => {
    if (!data || alertModalCheckedRef.current) return;
    alertModalCheckedRef.current = true;
    const liveBal = computeLiveBalance(data, Date.now());
    const liveDur = estimateLiveDurationDays(liveBal, data.loadKw, data.averageEnergy);
    const liveStat = alertStatus(liveBal, liveDur, data.settings?.alert_days || 3);
    if (liveStat !== 'Low' && liveStat !== 'Critical') return;
    try {
      if (sessionStorage.getItem('energyAlertModalShown') === '1') return;
      sessionStorage.setItem('energyAlertModalShown', '1');
    } catch (e) {}
    setAlertModal({
      status: liveStat,
      balance: liveBal,
      duration: liveDur,
      depletionDate: projectDepletionDate(data.todayStr, liveDur),
      average: data.averageEnergy,
      loadKw: data.loadKw,
    });
  }, [data]);

  useEffect(() => {
    if (!alertModal) return;
    const onKey = (e) => {
      if (e.key === 'Escape') closeAlertModal();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [alertModal]);

  // Live balance with today's recharges applied at their recorded
  // times: consumption before a recharge floors the old balance at
  // zero and never eats into units bought later.
  const computeLiveBalance = (d, atMs) => {
    const points = (d.todayRecharges || []).filter((r) => r.atMs <= atMs);
    const segments = [];
    let from = d.todayStartMs;
    for (const r of points) {
      segments.push({
        consumptionKwh: estimateLiveConsumption(d.appliances, d.stateEvents, from, r.atMs).totalKwh,
        rechargeUnits: r.units,
      });
      from = Math.max(from, r.atMs);
    }
    segments.push({
      consumptionKwh: estimateLiveConsumption(d.appliances, d.stateEvents, from, atMs).totalKwh,
      rechargeUnits: 0,
    });
    return applyLiveRechargeSegments(d.baseBalance, segments);
  };

  // Live alert reporting: when the live status changes, tell the server so
  // it can email the caretaker (once per episode and level; a return to
  // Normal re-arms). The server holds the marker, so this ref only avoids
  // repeat posts from this page — the guarantee does not depend on it.
  const reportedLiveStatusRef = useRef(null);
  useEffect(() => {
    if (!data) return;
    const balance = computeLiveBalance(data, nowMs);
    const duration = estimateLiveDurationDays(balance, data.loadKw, data.averageEnergy);
    const status = alertStatus(balance, duration, data.settings?.alert_days || 3);
    if (status === reportedLiveStatusRef.current) return;
    reportedLiveStatusRef.current = status;
    fetch('/api/alerts/live', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status,
        balanceKwh: balance,
        durationDays: duration,
        depletionDate: projectDepletionDate(data.todayStr, duration),
        averageDailyKwh: data.averageEnergy,
      }),
    }).catch(() => {});
  }, [data, nowMs]);

  const formatDateDisplay = (dateStr) => {
    if (!dateStr) return 'Not recorded';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center py-20 text-slate-500 dark:text-slate-400">
        <div className="flex items-center space-x-2 text-sm">
          <div className="w-5 h-5 border-2 border-amber-500 border-t-transparent rounded-full animate-spin"></div>
          <span>Loading dashboard estimates...</span>
        </div>
      </div>
    );
  }

  if (!data) return null;

  // Live figures, recomputed on every tick from the appliance switching
  // history: how much has been consumed today so far, the balance left
  // right now, and how long it lasts at the current load.
  const liveConsumption = estimateLiveConsumption(
    data.appliances,
    data.stateEvents,
    data.todayStartMs,
    nowMs
  );
  const liveBalance = computeLiveBalance(data, nowMs);
  const depleted = liveBalance <= 0;
  const liveDuration = estimateLiveDurationDays(liveBalance, data.loadKw, data.averageEnergy);
  const liveStatus = alertStatus(liveBalance, liveDuration, data.settings?.alert_days || 3);
  const liveDepletionDate = projectDepletionDate(data.todayStr, liveDuration);
  const ttd = estimateTimeToDepletion(liveBalance, data.loadKw, nowMs);
  const ttdTimeLabel = ttd.depletionTimestamp
    ? new Date(ttd.depletionTimestamp).toLocaleString('en-GB', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;

  return (
    <div className="space-y-6">
      {/* Post-login alert summary modal */}
      {alertModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div
            className={`absolute inset-0 bg-slate-950/60 backdrop-blur-sm ${alertModalClosing ? 'animate-fade-out' : 'animate-fade-in'}`}
            onClick={closeAlertModal}
          ></div>
          <div
            className={`relative w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl shadow-2xl overflow-hidden ${
              alertModalClosing ? 'animate-pop-out' : 'animate-pop-in'
            }`}
          >
            <div
              className={`h-1.5 ${
                alertModal.status === 'Critical'
                  ? 'bg-gradient-to-r from-red-500 via-rose-500 to-amber-500'
                  : 'bg-gradient-to-r from-amber-400 via-amber-500 to-orange-500'
              }`}
            ></div>
            <button
              type="button"
              onClick={closeAlertModal}
              aria-label="Dismiss"
              className="absolute top-3.5 right-3.5 flex h-8 w-8 items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 transition hover:bg-slate-200 dark:hover:bg-slate-700"
            >
              <X className="h-4.5 w-4.5" />
            </button>
            <div className="p-6 sm:p-7">
              <div
                className={`flex h-12 w-12 items-center justify-center rounded-2xl ${
                  alertModal.status === 'Critical'
                    ? 'bg-red-100 dark:bg-red-950/70 text-red-600 dark:text-red-400'
                    : 'bg-amber-100 dark:bg-amber-950/70 text-amber-600 dark:text-amber-400'
                }`}
              >
                {alertModal.status === 'Critical' ? (
                  <AlertOctagon className="h-6 w-6" />
                ) : (
                  <AlertTriangle className="h-6 w-6" />
                )}
              </div>
              <h2 className="mt-4 text-xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
                {alertModal.balance <= 0
                  ? 'Energy has run out'
                  : alertModal.status === 'Critical'
                  ? 'Energy is nearly out'
                  : 'Energy is running low'}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                {alertModal.balance <= 0 ? (
                  'Goodness Lodge has used up its prepaid energy. Please recharge as soon as possible so power can be restored.'
                ) : (
                  <>
                    Goodness Lodge has <strong className="text-slate-900 dark:text-slate-50">{alertModal.balance.toFixed(2)} kWh</strong> left,
                    about <strong className="text-slate-900 dark:text-slate-50">{alertModal.duration.toFixed(1)} days</strong> at the current load of{' '}
                    {(alertModal.loadKw || 0).toFixed(2)} kW. It is projected to run out on{' '}
                    <strong className="text-slate-900 dark:text-slate-50">{formatDateDisplay(alertModal.depletionDate)}</strong>.
                  </>
                )}
              </p>
              <div className="mt-6 flex gap-3">
                <Link
                  href="/recharges"
                  className="flex-1 rounded-xl bg-amber-500 px-4 py-2.5 text-center text-sm font-semibold text-slate-950 shadow-sm transition hover:bg-amber-400"
                >
                  Add a Recharge
                </Link>
                <button
                  type="button"
                  onClick={closeAlertModal}
                  className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-700 dark:text-slate-200 transition hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Okay
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Page Title & Scope Alert */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50">Dashboard</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Goodness Lodge · Ikot Ekpene
          </p>
        </div>
        <div className="flex items-center space-x-2">
          <Link
            href="/usage"
            className="inline-flex items-center space-x-1.5 text-xs bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold px-3 py-1.5 rounded-lg shadow-sm transition"
          >
            <span>Record Today's Usage</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </div>

      {/* 1. Alert Status Banner (Matching Figure 3.12 & Table 3.8) */}
      <div
        className={`rounded-xl border p-4 shadow-sm flex items-start space-x-3.5 transition ${
          liveStatus === 'Critical'
            ? 'bg-red-50 dark:bg-red-950/60 border-red-300 dark:border-red-800 text-red-900 dark:text-red-200'
            : liveStatus === 'Low'
            ? 'bg-amber-50 dark:bg-amber-950/60 border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200'
            : 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
        }`}
      >
        <div className="flex-shrink-0 mt-0.5">
          {liveStatus === 'Critical' ? (
            <AlertOctagon className="h-6 w-6 text-red-600 dark:text-red-400 animate-pulse" />
          ) : liveStatus === 'Low' ? (
            <AlertTriangle className="h-6 w-6 text-amber-600 dark:text-amber-400" />
          ) : (
            <CheckCircle className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
          )}
        </div>
        <div className="flex-1">
          <div className="font-bold text-sm tracking-wide uppercase">
            Alert status: {liveStatus}
          </div>
          <p className="text-xs mt-0.5 font-medium">
            {liveStatus === 'Critical' &&
              (depleted
                ? 'The energy balance has run out. Recharge immediately.'
                : 'Less than a day of energy remains. Recharge immediately.')}
            {liveStatus === 'Low' &&
              `About ${liveDuration.toFixed(1)} days of energy left at the current load. A recharge should be bought soon.`}
            {liveStatus === 'Normal' &&
              `Energy is expected to last about ${liveDuration.toFixed(1)} days at the current load. No recharge is needed yet.`}
          </p>
        </div>
      </div>

      {/* 2. Six Output Metric Cards (Matching Figure 3.12) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {/* Card 1: Live Balance (depletes in real time from appliance states) */}
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider flex items-center space-x-1.5">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </span>
              <span>Live balance</span>
              {depleted && (
                <span className="text-[10px] font-bold uppercase tracking-wider bg-red-500/15 text-red-600 dark:text-red-400 border border-red-500/40 px-2 py-0.5 rounded-full">
                  Depleted
                </span>
              )}
            </span>
            <BatteryCharging className={`h-4 w-4 ${depleted ? 'text-red-500' : 'text-amber-500'}`} />
          </div>
          <div className={`text-3xl font-extrabold ${depleted ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-slate-50'}`}>
            {depleted ? '0' : liveBalance.toFixed(3)} <span className={`text-lg font-semibold ${depleted ? 'text-red-500/80 dark:text-red-400/80' : 'text-slate-600 dark:text-slate-300'}`}>kWh</span>
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-2 space-y-0.5">
            <div>
              {liveConsumption.totalKwh.toFixed(2)} kWh used today so far · burning {data.loadKw.toFixed(2)} kW now
            </div>
            <div className={`font-medium ${depleted ? 'text-red-600 dark:text-red-400 font-semibold' : 'text-slate-600 dark:text-slate-300'}`}>
              {depleted
                ? 'Energy depleted. Recharge to restore power.'
                : ttd.hoursRemaining !== null
                ? `Runs out in about ${
                    ttd.hoursRemaining >= 24
                      ? `${(ttd.hoursRemaining / 24).toFixed(1)} days`
                      : `${Math.floor(ttd.hoursRemaining)}h ${Math.round((ttd.hoursRemaining % 1) * 60)}m`
                  } at this rate (by ${ttdTimeLabel})`
                : 'Not depleting right now, every appliance is OFF'}
            </div>
          </div>
        </div>

        {/* Card 2: Average Daily Use */}
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">Average daily use</span>
            <TrendingUp className="h-4 w-4 text-sky-500 dark:text-sky-400" />
          </div>
          <div className="text-3xl font-extrabold text-slate-900 dark:text-slate-50">
            {data.averageEnergy.toFixed(2)} <span className="text-lg font-semibold text-slate-600 dark:text-slate-300">kWh</span>
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-2">
            {data.isApplianceEstimate
              ? 'estimated from appliance ratings'
              : `last ${data.chartData.length} recorded days`}
          </div>
        </div>

        {/* Card 3: Estimated Recharge Duration */}
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">Estimated recharge duration</span>
            <Clock className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="text-3xl font-extrabold text-slate-900 dark:text-slate-50">
            {formatDuration(liveDuration)}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-2">
            to projected depletion at current load
          </div>
        </div>

        {/* Card 4: Projected Depletion Date */}
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">Projected depletion date</span>
            <Calendar className="h-4 w-4 text-purple-500 dark:text-purple-400" />
          </div>
          <div className="text-2xl font-bold text-slate-900 dark:text-slate-50 mt-1">
            {formatDateDisplay(liveDepletionDate)}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-2">
            {data.loadKw > 0 ? `at current load of ${data.loadKw.toFixed(2)} kW` : `based on average of ${data.averageEnergy.toFixed(2)} kWh/day`}
          </div>
        </div>

        {/* Card 5: Estimated Load Now */}
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">Estimated load now</span>
            <Zap className="h-4 w-4 text-amber-500" />
          </div>
          <div className="text-3xl font-extrabold text-slate-900 dark:text-slate-50">
            {data.loadKw.toFixed(2)} <span className="text-lg font-semibold text-slate-600 dark:text-slate-300">kW</span>
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-2">
            {data.onAppliancesCount} {data.onAppliancesCount === 1 ? 'appliance' : 'appliances'} ON
          </div>
        </div>

        {/* Card 6: Estimated Daily Cost */}
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">Estimated daily cost</span>
            <Coins className="h-4 w-4 text-amber-600 dark:text-amber-400" />
          </div>
          <div className="text-3xl font-extrabold text-slate-900 dark:text-slate-50">
            {formatNaira(data.dailyCost)}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-2">
            {data.loadKw > 0
              ? `at current load of ${data.loadKw.toFixed(2)} kW, ${formatNaira(data.kwhCost)} per kWh`
              : `at ${formatNaira(data.kwhCost)} per kWh`}
          </div>
        </div>
      </div>

      {/* 3. Daily Consumption Chart (Last 7 days - Matching Figure 3.12) */}
      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-50 uppercase tracking-wider">
              Daily consumption, last 7 days (kWh)
            </h2>
          </div>
          <Link
            href="/analysis"
            className="text-xs text-amber-600 dark:text-amber-400 hover:text-amber-700 font-semibold"
          >
            Detailed Analysis →
          </Link>
        </div>

        {data.chartData.length === 0 ? (
          <div className="text-center py-12 text-slate-400 dark:text-slate-500 text-xs">
            No daily usage records available yet.
          </div>
        ) : (
          <div className="h-72 w-full pt-4">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.chartData} margin={{ top: 20, right: 20, left: 0, bottom: 20 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                <XAxis
                  dataKey="displayDate"
                  tickLine={false}
                  axisLine={{ stroke: '#cbd5e1' }}
                  tick={{ fill: '#64748b', fontSize: 12 }}
                />
                <YAxis
                  tickLine={false}
                  axisLine={{ stroke: '#cbd5e1' }}
                  tick={{ fill: '#64748b', fontSize: 12 }}
                  unit=" kWh"
                />
                <Tooltip
                  cursor={{ fill: '#f8fafc' }}
                  content={({ active, payload }) => {
                    if (active && payload && payload.length) {
                      return (
                        <div className="bg-slate-900 text-white text-xs px-3 py-2 rounded-lg shadow-lg">
                          <p className="font-semibold">{payload[0].payload.date}</p>
                          <p className="text-amber-400 font-bold mt-1">
                            {payload[0].value} kWh
                          </p>
                        </div>
                      );
                    }
                    return null;
                  }}
                />
                <Bar dataKey="energy" fill="#cbd5e1" radius={[4, 4, 0, 0]}>
                  {data.chartData.map((entry, index) => (
                    <Cell
                      key={`cell-${index}`}
                      fill={index === data.chartData.length - 1 ? '#f59e0b' : '#94a3b8'}
                    />
                  ))}
                  <LabelList
                    dataKey="energy"
                    position="top"
                    style={{ fill: '#475569', fontSize: 11, fontWeight: 600 }}
                  />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </div>
  );
}
