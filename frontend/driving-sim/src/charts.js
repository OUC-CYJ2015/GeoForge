// charts.js - ECharts 多图表
import * as echarts from 'echarts';
export { echarts };

const THEME = {
  text: '#a6b0bf',
  line1: '#3ee6a0',
  line2: '#1565c0',
  line3: '#ffd93d',
  danger: '#ff6b6b',
  axis: '#2c3644',
  gridLine: '#1a2230',
  bg: 'transparent'
};

export function setupCharts() {
  const containers = {
    speed: document.getElementById('chart-speed'),
    accel: document.getElementById('chart-accel'),
    fuel: document.getElementById('chart-fuel'),
    risk: document.getElementById('chart-risk')
  };
  const charts = {};
  for (const [key, el] of Object.entries(containers)) {
    if (!el) continue;
    charts[key] = echarts.init(el, null, { renderer: 'canvas' });
  }
  return charts;
}

const baseOption = (title, unit) => ({
  animation: false,
  grid: { top: 20, right: 10, bottom: 24, left: 46 },
  tooltip: {
    trigger: 'axis',
    backgroundColor: 'rgba(15,20,28,0.95)',
    borderColor: '#2c3644',
    textStyle: { color: '#e7edf3', fontSize: 11 }
  },
  xAxis: {
    type: 'value',
    axisLine: { lineStyle: { color: THEME.axis } },
    axisLabel: { color: THEME.text, fontSize: 10 },
    splitLine: { lineStyle: { color: THEME.gridLine } },
    name: 't [s]',
    nameTextStyle: { color: THEME.text, fontSize: 10 }
  },
  yAxis: {
    type: 'value',
    axisLine: { lineStyle: { color: THEME.axis } },
    axisLabel: { color: THEME.text, fontSize: 10 },
    splitLine: { lineStyle: { color: THEME.gridLine } },
    name: unit,
    nameTextStyle: { color: THEME.text, fontSize: 10 }
  }
});

export function updateSpeedChart(chart, data) {
  const xs = data.map(d => d.t);
  const ys = data.map(d => d.speedKmh);
  const speedLimit = data[0]?.speedLimit || 120;

  chart.setOption({
    ...baseOption('速度', 'km/h'),
    series: [
      {
        name: '车速',
        type: 'line',
        smooth: true,
        symbol: 'none',
        lineStyle: { width: 2, color: THEME.line1 },
        areaStyle: { color: 'rgba(62,230,160,0.12)' },
        data: xs.map((x, i) => [x, ys[i]])
      },
      {
        name: '限速',
        type: 'line',
        symbol: 'none',
        lineStyle: { width: 1, color: THEME.danger, type: 'dashed' },
        data: [[xs[0] || 0, speedLimit], [xs[xs.length - 1] || 1, speedLimit]]
      }
    ]
  }, true);
}

export function updateAccelChart(chart, data) {
  const xs = data.map(d => d.t);
  const ax = data.map(d => d.ax);
  const ay = data.map(d => d.ay);

  chart.setOption({
    ...baseOption('加速度', 'm/s²'),
    series: [
      { name: '纵向 ax', type: 'line', smooth: true, symbol: 'none', lineStyle: { width: 2, color: THEME.line2 }, data: xs.map((x,i)=>[x,ax[i]]) },
      { name: '横向 ay', type: 'line', smooth: true, symbol: 'none', lineStyle: { width: 2, color: THEME.line3 }, data: xs.map((x,i)=>[x,ay[i]]) }
    ]
  }, true);
}

export function updateFuelChart(chart, data) {
  const xs = data.map(d => d.t);
  const fc = data.map(d => d.fuelConsumption);
  const speed = data.map(d => d.speedKmh);

  chart.setOption({
    ...baseOption('油耗', 'L/100km'),
    yAxis: [
      { type: 'value', axisLine: { lineStyle: { color: THEME.axis } }, axisLabel: { color: THEME.text, fontSize: 10 }, splitLine: { lineStyle: { color: THEME.gridLine } }, name: 'L/100km', nameTextStyle: { color: THEME.text, fontSize: 10 } },
      { type: 'value', axisLine: { lineStyle: { color: THEME.axis } }, axisLabel: { color: THEME.text, fontSize: 10 }, splitLine: { show: false }, name: 'km/h', nameTextStyle: { color: THEME.text, fontSize: 10 } }
    ],
    series: [
      { name: '瞬时油耗', type: 'line', smooth: true, symbol: 'none', lineStyle: { width: 2, color: THEME.line3 }, areaStyle: { color: 'rgba(255,217,61,0.1)' }, data: xs.map((x,i)=>[x,fc[i]]) },
      { name: '车速', type: 'line', smooth: true, symbol: 'none', yAxisIndex: 1, lineStyle: { width: 1, color: THEME.line2, type: 'dashed' }, data: xs.map((x,i)=>[x,speed[i]]) }
    ]
  }, true);
}

export function updateRiskChart(chart, data) {
  const xs = data.map(d => d.t);
  // 风险指数：(加速度绝对值 + TTC 倒数 + 接近前车) 归一化
  const risk = data.map(d => {
    const ax = Math.abs(d.ax || 0);
    const ttcFactor = d.ttc && isFinite(d.ttc) && d.ttc > 0 ? Math.min(1, 2 / d.ttc) : 0;
    const brake = d.brake * 0.5;
    return Math.min(1, 0.2 * ax + 0.5 * ttcFactor + brake);
  });

  chart.setOption({
    ...baseOption('风险指数', '—'),
    yAxis: { type: 'value', min: 0, max: 1, axisLine: { lineStyle: { color: THEME.axis } }, axisLabel: { color: THEME.text, fontSize: 10, formatter: v => (v*100).toFixed(0)+'%' }, splitLine: { lineStyle: { color: THEME.gridLine } } },
    visualMap: {
      show: false,
      pieces: [
        { lte: 0.2, color: THEME.line1 },
        { gt: 0.2, lte: 0.5, color: THEME.line3 },
        { gt: 0.5, color: THEME.danger }
      ]
    },
    series: [
      {
        name: '风险',
        type: 'line',
        smooth: true,
        symbol: 'none',
        lineStyle: { width: 2 },
        areaStyle: { opacity: 0.35 },
        data: xs.map((x, i) => [x, risk[i]])
      }
    ]
  }, true);
}

// 图表切换按钮绑定
export function bindChartTabs(onChange) {
  const tabs = document.querySelectorAll('.chart-tab');
  const charts = document.querySelectorAll('.chart-container .chart');
  tabs.forEach(t => {
    t.addEventListener('click', () => {
      tabs.forEach(x => x.classList.remove('active'));
      charts.forEach(x => x.classList.remove('active'));
      t.classList.add('active');
      const key = t.dataset.tab;
      document.getElementById('chart-' + key).classList.add('active');
      onChange && onChange(key);
    });
  });
}
