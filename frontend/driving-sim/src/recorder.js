// recorder.js - 仿真数据记录 + CSV 导出
export class DataRecorder {
  constructor(maxPoints = 1200) {
    this.maxPoints = maxPoints;
    this.samples = [];      // 所有记录点
    this.events = [];       // 事件日志
    this.safetyScore = 100; // 初始满分
  }

  reset() {
    this.samples.length = 0;
    this.events.length = 0;
    this.safetyScore = 100;
  }

  push(sample) {
    // 滑动窗口
    this.samples.push({ ...sample });
    if (this.samples.length > this.maxPoints * 2) {
      this.samples.splice(0, this.samples.length - this.maxPoints * 2);
    }
  }

  logEvent(ts, level, text) {
    this.events.push({ ts, level, text });
    // 扣分
    if (level === 'danger') this.safetyScore = Math.max(0, this.safetyScore - 15);
    else if (level === 'warn') this.safetyScore = Math.max(0, this.safetyScore - 5);
  }

  /** 取最近 N 条点做图表 */
  tail(n) { return this.samples.slice(-n); }

  /** 导出 CSV */
  toCSV() {
    if (!this.samples.length) return '';
    const headers = Object.keys(this.samples[0]);
    const lines = [headers.join(',')];
    for (const s of this.samples) {
      lines.push(headers.map(h => {
        const v = s[h];
        return typeof v === 'string' ? `"${v.replace(/"/g, '""')}"` : v;
      }).join(','));
    }
    return lines.join('\n');
  }

  downloadCSV(filename = `driving-sim-${Date.now()}.csv`) {
    const csv = this.toCSV();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 500);
  }

  safetySummary() {
    let label, tone;
    if (this.safetyScore >= 90) { label = '完美 - 无危险事件'; tone = 'ok'; }
    else if (this.safetyScore >= 70) { label = '良好 - 少量预警'; tone = 'ok'; }
    else if (this.safetyScore >= 50) { label = '一般 - 需关注风险'; tone = 'warn'; }
    else { label = '危险 - 存在碰撞风险'; tone = 'danger'; }
    return { score: this.safetyScore, label, tone };
  }
}
