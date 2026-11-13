// mockJob.js —— 模拟下载阶段机；可取消、可失败

import { updateProject } from './store.js';

const PHASES = [
  { key: 'queued',   label: '排队中',       spanMs: 600,  progRange: [0, 0.02] },
  { key: 'terrain',  label: '下载地形瓦片', spanMs: 2400, progRange: [0.02, 0.55] },
  { key: 'meshing',  label: '构网',         spanMs: 1200, progRange: [0.55, 0.75] },
  { key: 'packing',  label: '整理离线瓦片', spanMs: 1000, progRange: [0.75, 0.85] },
  { key: 'imagery',  label: '下载影像',     spanMs: 1600, progRange: [0.85, 0.98] },
  { key: 'ready',    label: '完成',         spanMs: 0,    progRange: [1.0, 1.0] },
];

const timers = new Map(); // id -> { tick, cancel }

export function subscribeJob(id, onUpdate, opts = {}) {
  const { forceFail = false, eventsPerPhase = 4 } = opts;
  let cancelled = false;
  let phaseIdx = 0;
  let phaseStart = Date.now();
  let phaseEventCount = 0;
  let rafId;

  const step = () => {
    if (cancelled) return;
    const phase = PHASES[phaseIdx];
    const elapsed = Date.now() - phaseStart;

    if (phase.spanMs === 0) {
      // ready 阶段
      updateProject(id, { status: 'ready', phase: 'ready', progress: 1, message: phase.label });
      onUpdate({ phase: 'ready', progress: 1, message: phase.label });
      timers.delete(id);
      return;
    }

    const t = Math.min(1, elapsed / phase.spanMs);
    const prog = phase.progRange[0] + (phase.progRange[1] - phase.progRange[0]) * t;
    const message = `${phase.label}（${Math.round(t * 100)}%）`;

    updateProject(id, { status: 'downloading', phase: phase.key, progress: prog, message });
    onUpdate({ phase: phase.key, progress: prog, message });

    // 每阶段周期性发事件（用于 UI 日志）
    const shouldEmit = Math.floor(t * eventsPerPhase) > phaseEventCount;
    if (shouldEmit) {
      phaseEventCount = Math.floor(t * eventsPerPhase);
      onUpdate({ phase: phase.key, progress: prog, message, event: message });
    }

    // 可选失败
    if (forceFail && phase.key === 'terrain' && t > 0.6) {
      updateProject(id, {
        status: 'failed', phase: 'failed', progress: prog,
        message: '模拟失败：瓦片下载超时',
        error: { code: 'TILE_FETCH_TIMEOUT', message: '模拟失败：瓦片下载超时' },
      });
      onUpdate({ phase: 'failed', progress: prog, message: '模拟失败' });
      timers.delete(id);
      return;
    }

    if (t >= 1) {
      phaseIdx++;
      phaseStart = Date.now();
      phaseEventCount = 0;
    }

    rafId = setTimeout(step, 60);
  };

  timers.set(id, {
    tick: () => step(),
    cancel: () => {
      cancelled = true;
      if (rafId) clearTimeout(rafId);
      timers.delete(id);
      updateProject(id, { status: 'cancelled', phase: 'cancelled', message: '已取消' });
      onUpdate({ phase: 'cancelled', message: '已取消' });
    },
  });

  step();

  return () => { cancelled = true; if (rafId) clearTimeout(rafId); timers.delete(id); };
}

export function cancelJob(id) {
  const t = timers.get(id);
  if (t) t.cancel();
}

export function isJobRunning(id) { return timers.has(id); }
