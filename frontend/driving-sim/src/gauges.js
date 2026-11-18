// gauges.js - Canvas 仪表盘（速度表 + 转速表）
export function setupGauge(canvas) {
  const ctx = canvas.getContext('2d');
  let dpr = Math.min(window.devicePixelRatio, 2);

  function resize() {
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  window.addEventListener('resize', resize);

  function draw(opts = {}) {
    const {
      value = 0,
      max = 220,
      min = 0,
      startAngle = Math.PI * 0.75,
      endAngle = Math.PI * 2.25,
      tickStep = 20,
      label = 'km/h',
      dangerZone = 0.85,   // max 的 85% 以上变红
      color = '#3ee6a0',
      dangerColor = '#ff6b6b'
    } = opts;

    const rect = canvas.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const r = Math.min(cx, cy) - 8;

    ctx.clearRect(0, 0, rect.width, rect.height);

    // 背景弧
    ctx.lineWidth = 10;
    ctx.strokeStyle = '#1a2230';
    ctx.beginPath();
    ctx.arc(cx, cy, r, startAngle, endAngle);
    ctx.stroke();

    // 危险区高亮弧
    const dangerStartVal = max * dangerZone;
    const dangerStart = startAngle + (endAngle - startAngle) * (dangerStartVal - min) / (max - min);
    ctx.strokeStyle = 'rgba(255, 107, 107, 0.25)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, dangerStart, endAngle);
    ctx.stroke();

    // 数值弧
    const pct = Math.max(0, Math.min(1, (value - min) / (max - min)));
    const angle = startAngle + (endAngle - startAngle) * pct;
    const isDanger = value >= dangerStartVal;
    ctx.strokeStyle = isDanger ? dangerColor : color;
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(cx, cy, r, startAngle, angle);
    ctx.stroke();

    // 刻度
    for (let v = min; v <= max; v += tickStep) {
      const a = startAngle + (endAngle - startAngle) * (v - min) / (max - min);
      const x1 = cx + Math.cos(a) * (r - 14);
      const y1 = cy + Math.sin(a) * (r - 14);
      const x2 = cx + Math.cos(a) * (r - 20);
      const y2 = cy + Math.sin(a) * (r - 20);
      ctx.strokeStyle = v >= dangerStartVal ? dangerColor : '#4a5568';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();

      if (v % (tickStep * 2) === 0) {
        const tx = cx + Math.cos(a) * (r - 34);
        const ty = cy + Math.sin(a) * (r - 34);
        ctx.fillStyle = '#a6b0bf';
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(v, tx, ty);
      }
    }

    // 指针
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle - Math.PI / 2);
    const grad = ctx.createLinearGradient(0, -r + 20, 0, r - 30);
    grad.addColorStop(0, isDanger ? dangerColor : color);
    grad.addColorStop(1, '#1a2230');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(-3, -r + 24);
    ctx.lineTo(3, -r + 24);
    ctx.lineTo(1.5, r - 30);
    ctx.lineTo(-1.5, r - 30);
    ctx.closePath();
    ctx.fill();

    // 圆心
    ctx.fillStyle = '#2c3644';
    ctx.beginPath(); ctx.arc(0, 0, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = isDanger ? dangerColor : color;
    ctx.beginPath(); ctx.arc(0, 0, 3, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    // 数字显示
    ctx.fillStyle = isDanger ? dangerColor : '#e7edf3';
    ctx.font = 'bold 22px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(Math.round(value), cx, cy + r * 0.1);

    // 标签
    ctx.fillStyle = '#7b8794';
    ctx.font = '9px sans-serif';
    ctx.fillText(label, cx, cy + r * 0.35);
  }

  return { draw, resize };
}
