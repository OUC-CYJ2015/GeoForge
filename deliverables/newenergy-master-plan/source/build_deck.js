const pptxgen = require('pptxgenjs')
const path = require('node:path')
const { autoFontSize, calcTextBoxHeightSimple } = require('./pptxgenjs_helpers/text.js')
const { imageSizingContain } = require('./pptxgenjs_helpers/image.js')
const { warnIfSlideHasOverlaps, warnIfSlideElementsOutOfBounds } = require('./pptxgenjs_helpers/layout.js')

// ============================================================
// SLIDE DIMENSIONS - DECLARE FIRST, USE EVERYWHERE
// ============================================================
const pres = new pptxgen()
pres.layout = 'LAYOUT_16x9'
const SLIDE_W = 10
const SLIDE_H = 5.625
const MARGIN = 0.5
const CONTENT_X = MARGIN
const CONTENT_Y = MARGIN
const CONTENT_W = SLIDE_W - 2 * MARGIN
const CONTENT_H = SLIDE_H - 2 * MARGIN
const BODY_Y = 1.25
const BODY_BOTTOM = 5.10
const BODY_H = BODY_BOTTOM - BODY_Y

// ============================================================
// CONTAINER SYSTEM WITH TEXT OVERFLOW PROTECTION - REQUIRED
// ============================================================
function parseImageDimensions(filePath) {
  const match = filePath.match(/_(\d+)x(\d+)\.(png|jpg|jpeg|gif|webp)$/i)
  if (match) return { width: parseInt(match[1]), height: parseInt(match[2]) }
  return null
}
function calculateScaledImageOpts(opts) {
  const { path: imagePath, w: targetW, h: targetH, x = 0, y = 0, ...rest } = opts
  if (!imagePath || !targetW || !targetH) return opts
  const dims = parseImageDimensions(imagePath)
  if (!dims) return opts
  const imgAspect = dims.width / dims.height
  const targetAspect = targetW / targetH
  let scaledW, scaledH, offsetX = 0, offsetY = 0
  if (imgAspect > targetAspect) {
    scaledW = targetW
    scaledH = targetW / imgAspect
    offsetY = (targetH - scaledH) / 2
  } else {
    scaledH = targetH
    scaledW = targetH * imgAspect
    offsetX = (targetW - scaledW) / 2
  }
  return { path: imagePath, x: x + offsetX, y: y + offsetY, w: scaledW, h: scaledH, ...rest }
}
function createVirtualNode(type, data, parentX = 0, parentY = 0) {
  const opts = data.opts || {}
  const node = { type, data, absX: parentX + (opts.x || 0), absY: parentY + (opts.y || 0), w: opts.w || 0, h: opts.h || 0, children: [] }
  node.addShape = function (shapeType, opts = {}) {
    const child = createVirtualNode('shape', { shapeType, opts }, node.absX, node.absY)
    node.children.push(child)
    return child
  }
  node.addText = function (text, opts = {}) {
    const safeOpts = { fit: 'shrink', ...opts }
    const bulletRe = /^(?:[\u2022\u2023\u25E6\u2043\u2219\u00B7\u25CF\u25CB\u2013\u2014]\s*|\-\s+)/
    if (Array.isArray(text)) {
      text = text.map(item => item && item.options && item.options.bullet && typeof item.text === 'string'
        ? { ...item, text: item.text.replace(bulletRe, '') } : item)
    }
    const child = createVirtualNode('text', { text, opts: safeOpts }, node.absX, node.absY)
    node.children.push(child)
    return child
  }
  node.addImage = function (opts = {}) {
    const scaledOpts = calculateScaledImageOpts(opts)
    const child = createVirtualNode('image', { opts: scaledOpts }, node.absX, node.absY)
    node.children.push(child)
    return child
  }
  node.addTable = function (tableData, opts = {}) {
    const child = createVirtualNode('table', { tableData, opts }, node.absX, node.absY)
    node.children.push(child)
    return child
  }
  return node
}
function flattenNode(node, realSlide) {
  const absOpts = { ...node.data.opts, x: node.absX, y: node.absY }
  if (node.type === 'shape') realSlide.addShape(node.data.shapeType, absOpts)
  else if (node.type === 'text') realSlide.addText(node.data.text, absOpts)
  else if (node.type === 'image') realSlide.addImage(absOpts)
  else if (node.type === 'table') realSlide.addTable(node.data.tableData, absOpts)
  node.children.forEach(child => flattenNode(child, realSlide))
}
const originalAddSlide = pres.addSlide.bind(pres)
pres.addSlide = function (options) {
  const realSlide = originalAddSlide(options)
  return {
    children: [],
    _realSlide: realSlide,
    set background(val) { realSlide.background = val },
    get background() { return realSlide.background },
    addShape(shapeType, opts = {}) {
      const node = createVirtualNode('shape', { shapeType, opts }, 0, 0)
      this.children.push(node)
      return node
    },
    addText(text, opts = {}) {
      const safeOpts = { fit: 'shrink', ...opts }
      const node = createVirtualNode('text', { text, opts: safeOpts }, 0, 0)
      this.children.push(node)
      return node
    },
    addImage(opts = {}) {
      const scaledOpts = calculateScaledImageOpts(opts)
      const node = createVirtualNode('image', { opts: scaledOpts }, 0, 0)
      this.children.push(node)
      return node
    },
    addTable(tableData, opts = {}) {
      const node = createVirtualNode('table', { tableData, opts }, 0, 0)
      this.children.push(node)
      return node
    },
    addChart(chartType, data, opts = {}) { realSlide.addChart(chartType, data, opts) },
    render() { this.children.forEach(child => flattenNode(child, realSlide)) },
  }
}

// ============================================================
// DESIGN SYSTEM
// ============================================================
const C = {
  deep: '0B2526', ink: '173333', teal: '0D6B61', teal2: '17877A', green: '4D9768',
  mint: 'DCEAE2', mint2: 'EBF2ED', amber: 'D59B3C', amber2: 'F2E5CA',
  paper: 'F6F3EC', white: 'FFFFFF', muted: '60716D', line: 'CBD6D0',
  blue: '4B7E91', blue2: 'DCE8ED', risk: 'A85649', soft: 'EEEAE1', darkPanel: '133536',
}
const FONT_TITLE = 'SimSun'
const FONT_BODY = 'Microsoft YaHei'
const FONT_MONO = 'Consolas'
pres.author = 'GeoForge'
pres.company = 'GeoForge'
pres.subject = '新能源总图设计系统技术方案'
pres.title = '新能源总图设计系统技术方案'
pres.lang = 'zh-CN'
pres.theme = { headFontFace: FONT_TITLE, bodyFontFace: FONT_BODY, lang: 'zh-CN' }
pres.defineSlideMaster({
  title: 'EMPTY',
  background: { color: C.paper },
  objects: [],
  slideNumber: { x: 9.45, y: 5.34, w: 0.1, h: 0.1, color: C.muted, fontFace: FONT_MONO, fontSize: 1, transparency: 100 },
})
const A = name => path.join(__dirname, 'assets', name)
const IMG = {
  overview: A('newenergy-overview_1600x900.png'),
  top: A('newenergy-top_1600x900.png'),
  schemes: A('newenergy-schemes_1600x900.png'),
  drawing: A('newenergy-drawing-recognition_1600x900.png'),
}
function cleanOpts(opts) {
  const out = { ...opts }
  delete out.measure
  delete out.minFontSize
  delete out.maxFontSize
  return out
}
function T(target, text, opts = {}) {
  const fontFace = opts.fontFace || FONT_BODY
  const fontSize = opts.fontSize || 11
  const base = { fontFace, fontSize, color: C.ink, margin: 0.02, breakLine: false, valign: 'top', fit: 'none', ...cleanOpts(opts) }
  if (opts.measure === false) return target.addText(text, base)
  try {
    const measured = autoFontSize(text, fontFace, {
      ...base, mode: 'auto', fontSize,
      minFontSize: opts.minFontSize || Math.max(7.5, fontSize - 1.5),
      maxFontSize: opts.maxFontSize || fontSize,
    })
    measured.fit = 'none'
    return target.addText(text, measured)
  } catch (_) {
    return target.addText(text, base)
  }
}
function token(target, text, opts = {}) {
  const fontSize = opts.fontSize || 9
  const w = opts.w || 1
  const minW = Math.max(0.12, String(text).length * fontSize / 72 * 0.62)
  if (w < minW * 0.72) console.warn(`Short token may be narrow: ${text} (${w.toFixed(2)}in)`)
  return target.addText(text, {
    fontFace: opts.fontFace || FONT_MONO, fontSize, bold: opts.bold || false,
    color: opts.color || C.muted, x: opts.x || 0, y: opts.y || 0, w, h: opts.h || 0.22,
    align: opts.align || 'left', valign: 'mid', margin: 0, wrap: false, vert: 'horz', fit: 'none',
    charSpacing: opts.charSpacing || 0, transparency: opts.transparency || 0,
  })
}
function rect(target, x, y, w, h, fill, line = fill, radius = 0) {
  return target.addShape(radius ? pres.shapes.ROUNDED_RECTANGLE : pres.shapes.RECTANGLE, {
    x, y, w, h, rectRadius: radius, fill: { color: fill }, line: { color: line, transparency: line === fill ? 100 : 0, width: 0.7 },
  })
}
function line(target, x, y, w, h = 0, color = C.line, width = 1, arrow = false, dash = 'solid') {
  return target.addShape(pres.shapes.LINE, {
    x, y, w, h, line: { color, width, dashType: dash, endArrowType: arrow ? 'triangle' : 'none' },
  })
}
function chip(target, text, x, y, w, color = C.teal, bg = C.mint2) {
  rect(target, x, y, w, 0.28, bg, bg, 0.04)
  token(target, text, { x: x + 0.05, y: y + 0.035, w: w - 0.1, h: 0.18, fontFace: FONT_BODY, fontSize: 8.2, bold: true, color, align: 'center' })
}
function sectionLabel(target, text, x, y, w = 2.0, color = C.teal) {
  token(target, text, { x, y, w, h: 0.19, fontFace: FONT_BODY, fontSize: 8.5, bold: true, color, charSpacing: 0.5 })
}
function title(slide, section, claim, subtitle = '') {
  slide.background = { color: C.paper }
  rect(slide, 0, 0, 0.10, SLIDE_H, C.teal)
  sectionLabel(slide, section, CONTENT_X, 0.29, 4.8)
  T(slide, claim, { x: CONTENT_X, y: 0.52, w: 8.75, h: 0.38, fontFace: FONT_TITLE, fontSize: 20, bold: true, color: C.ink, charSpacing: 0.6, measure: false })
  if (subtitle) T(slide, subtitle, { x: CONTENT_X, y: 0.98, w: 8.8, h: 0.20, fontSize: 8.8, color: C.muted, measure: false })
}
function footer(slide, num, source = '') {
  token(slide, 'GEOFORGE · NEW ENERGY MASTER PLAN', { x: CONTENT_X, y: 5.34, w: 3.2, h: 0.12, fontSize: 6.6, color: C.muted, charSpacing: 0.5 })
  if (source) T(slide, source, { x: 3.9, y: 5.30, w: 5.1, h: 0.18, fontSize: 6.6, color: C.muted, align: 'right', measure: false })
  token(slide, String(num).padStart(2, '0'), { x: 9.18, y: 5.30, w: 0.32, h: 0.18, fontSize: 7.5, bold: true, color: C.teal, align: 'right' })
}
function finish(slide) {
  slide.render()
  warnIfSlideHasOverlaps(slide._realSlide, pres, { ignoreLines: true, ignoreDecorativeShapes: true })
  warnIfSlideElementsOutOfBounds(slide._realSlide, pres)
}
function boxText(target, heading, body, x, y, w, h, accent = C.teal, fill = C.white) {
  rect(target, x, y, w, h, fill, C.line)
  rect(target, x, y, 0.06, h, accent)
  T(target, heading, { x: x + 0.18, y: y + 0.13, w: w - 0.32, h: 0.26, fontSize: 11.2, bold: true, color: accent })
  T(target, body, { x: x + 0.18, y: y + 0.47, w: w - 0.32, h: h - 0.58, fontSize: 9.2, color: C.ink, breakLine: false, valign: 'top', paraSpaceAfterPt: 4 })
}
function numberBadge(target, text, x, y, color = C.teal) {
  target.addShape(pres.shapes.OVAL, { x, y, w: 0.34, h: 0.34, fill: { color }, line: { color, transparency: 100 } })
  token(target, text, { x, y: y + 0.06, w: 0.34, h: 0.18, fontSize: 8, bold: true, color: C.white, align: 'center' })
}
function addImage(slide, imagePath, x, y, w, h) {
  slide.addImage({ path: imagePath, ...imageSizingContain(imagePath, x, y, w, h) })
}
function nodeIcon(target, kind, x, y, size = 0.52) {
  const meta = kind === 'pv' ? { c: C.blue, t: 'PV' } : kind === 'storage' ? { c: C.green, t: '储' } : { c: C.amber, t: '充' }
  target.addShape(pres.shapes.OVAL, { x, y, w: size, h: size, fill: { color: meta.c }, line: { color: meta.c, transparency: 100 } })
  token(target, meta.t, { x, y: y + size * 0.28, w: size, h: size * 0.30, fontFace: FONT_BODY, fontSize: kind === 'pv' ? 10 : 12, bold: true, color: C.white, align: 'center' })
}

// ============================================================
// 01 COVER
// ============================================================
{
  const slide = pres.addSlide()
  slide.background = { color: C.deep }
  addImage(slide, IMG.overview, 0, 0, SLIDE_W, SLIDE_H)
  rect(slide, 0, 0, SLIDE_W, SLIDE_H, C.deep).data.opts.fill.transparency = 12
  for (let i = 0; i < 11; i++) line(slide, 0.4 + i * 0.9, 0, 0, SLIDE_H, '4C6B68', 0.35)
  for (let i = 0; i < 7; i++) line(slide, 0, 0.35 + i * 0.82, SLIDE_W, 0, '4C6B68', 0.35)
  rect(slide, 0.52, 0.55, 0.09, 3.95, C.amber)
  sectionLabel(slide, 'GEOFORGE / TECHNICAL PROPOSAL', 0.82, 0.62, 4.8, 'B7D4CA')
  T(slide, '新能源总图设计系统\n技术方案', { x: 0.82, y: 1.20, w: 5.9, h: 1.40, fontFace: FONT_TITLE, fontSize: 31, bold: true, color: C.white, charSpacing: 1.2, breakLine: false, valign: 'mid', measure: false })
  T(slide, '面向光伏 · 储能 · 充电设施的智能化总图设计', { x: 0.84, y: 2.84, w: 5.8, h: 0.35, fontFace: FONT_TITLE, fontSize: 15, color: 'DCEAE2', charSpacing: 0.5 })
  T(slide, '需求响应  /  总体架构  /  核心算法  /  原型验证  /  实施验收', { x: 0.84, y: 3.40, w: 6.2, h: 0.28, fontSize: 9.5, color: 'B7D4CA', measure: false })
  const nx = [7.25, 8.10, 8.95]
  nodeIcon(slide, 'pv', nx[0], 1.12, 0.58)
  nodeIcon(slide, 'storage', nx[1], 1.12, 0.58)
  nodeIcon(slide, 'charger', nx[2], 1.12, 0.58)
  line(slide, 7.82, 1.41, 0.28, 0, 'B7D4CA', 1.2, true)
  line(slide, 8.67, 1.41, 0.28, 0, 'B7D4CA', 1.2, true)
  token(slide, 'MULTI-SOURCE  ·  3D  ·  OPTIMIZATION', { x: 7.22, y: 1.92, w: 2.35, h: 0.20, fontSize: 6.8, color: 'B7D4CA', align: 'center' })
  token(slide, '2026.11', { x: 0.84, y: 4.88, w: 1.0, h: 0.20, fontSize: 9, color: C.white })
  token(slide, 'V1.0', { x: 8.72, y: 4.88, w: 0.75, h: 0.20, fontSize: 9, color: C.white, align: 'right' })
  finish(slide)
}

// ============================================================
// 02 AGENDA
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, 'CONTENTS', '汇报内容', '以需求为起点，以可验证的技术闭环和交付验收为终点')
  const items = [
    ['01', '需求理解与技术响应', '建设目标｜八项需求响应矩阵', '03—04'],
    ['02', '总体架构与关键技术', '总体设计｜五层架构｜识别、建模、优化、动态调整、图纸识别', '05—11'],
    ['03', '原型验证与业务闭环', '真实系统截图｜现状边界｜端到端业务流程', '12—14'],
    ['04', '实施交付与验收保障', '阶段路径｜验收指标｜附录：研究计划与功能演进', '15—18'],
  ]
  items.forEach((it, i) => {
    const x = CONTENT_X + (i % 2) * 4.58
    const y = 1.38 + Math.floor(i / 2) * 1.78
    rect(slide, x, y, 4.42, 1.48, i === 0 ? C.deep : C.white, i === 0 ? C.deep : C.line)
    token(slide, it[0], { x: x + 0.22, y: y + 0.18, w: 0.62, h: 0.40, fontSize: 20, bold: true, color: i === 0 ? C.amber : C.teal })
    T(slide, it[1], { x: x + 0.96, y: y + 0.20, w: 2.85, h: 0.30, fontFace: FONT_TITLE, fontSize: 14, bold: true, color: i === 0 ? C.white : C.ink })
    T(slide, it[2], { x: x + 0.96, y: y + 0.65, w: 3.10, h: 0.50, fontSize: 9.2, color: i === 0 ? 'C7DDD4' : C.muted })
    token(slide, it[3], { x: x + 3.40, y: y + 1.18, w: 0.66, h: 0.16, fontSize: 7.5, color: i === 0 ? C.amber : C.teal, align: 'right' })
  })
  footer(slide, 2)
  finish(slide)
}

// ============================================================
// 03 REQUIREMENT UNDERSTANDING
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '01 需求理解与技术响应', '建设目标：形成“感知—决策—验证—调整”的智能总图闭环', '系统不仅展示设施位置，更要让识别结果可计算、布局方案可解释、设计变化可追溯')
  const stages = [
    ['01', '多源感知', '卫星 / 航拍 / 地面数据\n地形、建筑、遮挡与地类', C.blue],
    ['02', '智能决策', '目标权重 + 硬约束\n光伏、储能、充电设施布局', C.teal],
    ['03', '仿真验证', '三维空间 / 阴影 / 性能\n发电量、成本与稳定性', C.green],
    ['04', '动态调整', '环境或参数变化触发\n局部重算、比选与版本保存', C.amber],
  ]
  stages.forEach((s, i) => {
    const x = CONTENT_X + i * 2.27
    rect(slide, x, 1.44, 2.05, 1.65, C.white, C.line)
    numberBadge(slide, s[0], x + 0.16, 1.60, s[3])
    T(slide, s[1], { x: x + 0.60, y: 1.61, w: 1.22, h: 0.28, fontFace: FONT_TITLE, fontSize: 13, bold: true, color: s[3] })
    T(slide, s[2], { x: x + 0.16, y: 2.12, w: 1.72, h: 0.68, fontSize: 9.1, color: C.ink, align: 'center' })
    if (i < 3) line(slide, x + 2.05, 2.25, 0.22, 0, C.teal2, 1.2, true)
  })
  rect(slide, CONTENT_X, 3.38, CONTENT_W, 1.33, C.deep, C.deep)
  T(slide, '设计评价不只看“放得下”，还要回答“发电好不好、投资值不值、运行稳不稳”', { x: 0.76, y: 3.62, w: 8.48, h: 0.33, fontFace: FONT_TITLE, fontSize: 14, bold: true, color: C.white, align: 'center' })
  const objectives = ['能源利用效率', '系统成本', '稳定与可持续', '空间资源利用', '投资回报']
  objectives.forEach((o, i) => chip(slide, o, 0.74 + i * 1.72, 4.18, 1.52, i === 4 ? C.amber : 'C7DDD4', C.darkPanel))
  footer(slide, 3, '来源：用户需求图片归纳')
  finish(slide)
}

// ============================================================
// 04 REQUIREMENT RESPONSE MATRIX
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '01 需求理解与技术响应', '八项需求逐项响应：实现方法、系统输出与原型基础一一对应', '“完全响应”指本技术方案覆盖需求；原型已有能力与后续工程化建设分开标注')
  const cols = [0.46, 1.52, 4.06, 2.96]
  const xs = [CONTENT_X]
  cols.slice(0, -1).forEach(w => xs.push(xs[xs.length - 1] + w))
  const y0 = 1.25, hh = 0.36, rh = 0.425
  rect(slide, CONTENT_X, y0, CONTENT_W, hh, C.deep)
  const heads = ['编号', '需求主题', '技术响应', '系统输出 / 原型基础']
  heads.forEach((h, i) => T(slide, h, { x: xs[i] + 0.06, y: y0 + 0.09, w: cols[i] - 0.12, h: 0.17, fontSize: 8.6, bold: true, color: C.white, align: i === 0 ? 'center' : 'left', measure: false }))
  const rows = [
    ['R1', '三维布局与物理仿真', '参数化设施模型 + GIS/BIM空间关系 + 太阳阴影、空间占用和性能分析', '三维总图、校核结果｜原型：三维设施与阴影'],
    ['R2', '多目标智能优化', '硬约束过滤 + 参数化排布 + 多目标搜索，统筹效率、成本、稳定与ROI', '推荐/备选方案、指标对比｜原型：四套方案'],
    ['R3', '复杂环境精准识别', '多源影像语义识别、地物分类与适宜性评分，形成屋顶/地面/车棚/停车场候选区', '区域边界、评分、排除原因｜原型：四类区域'],
    ['R4', '多源数据自动分析', '卫星、航拍、地面点云与DEM配准融合，提取建筑、坡度、遮挡和停车资源', '环境因子与候选区｜原型：多源数据展示'],
    ['R5', '目标约束驱动设计', '将倾角、行距、坡度、并网、投资等转化为机器可执行规则并自动生成方案', '可解释约束、自动布局｜原型：目标/约束面板'],
    ['R6', '多站点定制部署', '站点模板管理地理、气象、负荷、电价与规范差异，独立计算并横向比选', '站点独立方案｜原型：站址切换与独立保存'],
    ['R7', '图纸设施自动识别', '矢量解析与视觉识别融合，识别光伏、储能、充电设施的位置、数量及置信度', '识别清单并写回总图｜原型：图纸识别弹窗'],
    ['R8', '动态调整与投资管理', '变化检测定位影响区，局部重算并联动三维/指标；以LCOE、IRR、回收期评价', '增量优化、版本留痕｜原型：实时联动与导出'],
  ]
  rows.forEach((r, ri) => {
    const y = y0 + hh + ri * rh
    rect(slide, CONTENT_X, y + 0.015, CONTENT_W, rh - 0.03, ri % 2 ? C.mint2 : C.white, C.line)
    r.forEach((txt, ci) => {
      if (ci === 0) token(slide, txt, { x: xs[ci] + 0.03, y: y + 0.13, w: cols[ci] - 0.06, h: 0.16, fontSize: 7.8, bold: true, color: C.teal, align: 'center' })
      else T(slide, txt, { x: xs[ci] + 0.06, y: y + 0.07, w: cols[ci] - 0.12, h: rh - 0.10, fontSize: ci === 1 ? 8.7 : 8.1, bold: ci === 1, color: ci === 1 ? C.ink : C.muted, minFontSize: 7.3 })
    })
  })
  footer(slide, 4, '响应结论：8 / 8 项需求均已纳入方案')
  finish(slide)
}

// ============================================================
// 05 1+4+1 OVERALL DESIGN
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '02 总体架构与关键技术', '总体设计：“1 个空间数据底座 + 4 类核心引擎 + 1 个动态优化闭环”', '用统一设施ID、空间坐标、约束规则和方案版本贯通全流程')
  rect(slide, CONTENT_X, 1.48, 1.82, 2.75, C.deep, C.deep)
  token(slide, '1', { x: 0.72, y: 1.70, w: 0.45, h: 0.42, fontSize: 22, bold: true, color: C.amber })
  T(slide, '空间数据底座', { x: 0.72, y: 2.20, w: 1.36, h: 0.32, fontFace: FONT_TITLE, fontSize: 13, bold: true, color: C.white })
  T(slide, '统一坐标与数据模型\n地形 / 影像 / 点云 / 图纸\n设施 / 区域 / 规则 / 指标', { x: 0.72, y: 2.73, w: 1.32, h: 0.94, fontSize: 8.9, color: 'C7DDD4', align: 'center' })
  line(slide, 2.32, 2.84, 0.30, 0, C.teal, 1.4, true)
  const engines = [
    ['01', '环境识别引擎', '多源融合、设施/地物识别\n候选区生成与适宜性评价', C.blue],
    ['02', '三维仿真引擎', '参数化建模、空间校核\n阴影、发电量与性能分析', C.green],
    ['03', '布局优化引擎', '目标约束建模、排布搜索\n储能/充电配置与经济评价', C.teal],
    ['04', '图纸识别引擎', '矢量/栅格图纸解析\n设施定位、复核与写回', C.amber],
  ]
  engines.forEach((e, i) => {
    const x = 2.64 + (i % 2) * 2.24
    const y = 1.48 + Math.floor(i / 2) * 1.45
    rect(slide, x, y, 2.08, 1.30, C.white, C.line)
    token(slide, e[0], { x: x + 0.14, y: y + 0.13, w: 0.34, h: 0.18, fontSize: 8, bold: true, color: e[3] })
    T(slide, e[1], { x: x + 0.54, y: y + 0.12, w: 1.38, h: 0.24, fontSize: 10.5, bold: true, color: e[3] })
    T(slide, e[2], { x: x + 0.14, y: y + 0.54, w: 1.80, h: 0.54, fontSize: 8.4, color: C.muted, align: 'center' })
  })
  line(slide, 7.00, 2.84, 0.30, 0, C.teal, 1.4, true)
  rect(slide, 7.32, 1.48, 2.18, 2.75, C.mint, C.teal)
  token(slide, '1', { x: 7.56, y: 1.70, w: 0.45, h: 0.42, fontSize: 22, bold: true, color: C.teal })
  T(slide, '动态优化闭环', { x: 7.56, y: 2.20, w: 1.62, h: 0.32, fontFace: FONT_TITLE, fontSize: 13, bold: true, color: C.teal })
  T(slide, '变化检测 → 影响区定位\n局部重算 → 仿真复核\n方案比选 → 版本保存\n三维与指标实时联动', { x: 7.56, y: 2.73, w: 1.62, h: 0.96, fontSize: 8.8, color: C.ink, align: 'center' })
  const unifies = ['统一空间数据模型', '统一约束规则库', '统一方案版本', '统一评价指标']
  unifies.forEach((u, i) => chip(slide, u, 0.64 + i * 2.23, 4.55, 1.96, C.teal, C.mint2))
  footer(slide, 5)
  finish(slide)
}

// ============================================================
// 06 ARCHITECTURE
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '02 总体架构与关键技术', '技术架构：五层解耦，识别、优化与仿真服务可独立演进', '保留现有Vue 3 + TypeScript + Three.js原型基础，通过RESTful API和异步任务接入工程化算法能力')
  const layers = [
    ['应用层', '环境识别｜候选区复核｜三维总图｜目标与约束｜方案比选｜图纸识别｜多站点管理', C.deep],
    ['服务层', '项目/站址服务｜识别任务服务｜布局方案服务｜仿真计算服务｜成果导出｜版本与审计', C.teal],
    ['算法层', '语义分割/目标检测｜适宜性评价｜参数化排布｜多目标优化｜阴影/发电/SOC仿真', C.teal2],
    ['数据层', '卫星/航拍/点云/DEM｜图纸与设备参数｜气象/负荷/电价｜区域/设施/方案/指标', C.green],
    ['基础设施', '私有化或本地部署｜空间数据存储｜异步计算资源｜备份恢复｜运行监控', C.blue],
  ]
  layers.forEach((l, i) => {
    const y = 1.32 + i * 0.69
    rect(slide, CONTENT_X, y, 1.16, 0.56, l[2], l[2])
    T(slide, l[0], { x: CONTENT_X, y: y + 0.17, w: 1.16, h: 0.22, fontSize: 10.5, bold: true, color: C.white, align: 'center', measure: false })
    rect(slide, 1.68, y, 7.04, 0.56, i % 2 ? C.mint2 : C.white, C.line)
    T(slide, l[1], { x: 1.84, y: y + 0.16, w: 6.68, h: 0.23, fontSize: 9.2, color: C.ink, align: 'center' })
  })
  rect(slide, 8.90, 1.32, 0.60, 3.32, C.amber2, C.amber)
  T(slide, '安\n全\n与\n运\n维', { x: 9.05, y: 1.68, w: 0.30, h: 1.70, fontSize: 11, bold: true, color: C.amber, align: 'center' })
  T(slide, '鉴权\n权限\n隔离\n审计', { x: 9.05, y: 3.46, w: 0.30, h: 0.85, fontSize: 7.8, color: C.muted, align: 'center' })
  rect(slide, CONTENT_X, 4.86, CONTENT_W, 0.25, C.soft, C.soft)
  T(slide, '工程化原则：硬约束规则可配置、算法服务可替换、计算任务可追踪、方案成果可复现', { x: 0.70, y: 4.92, w: 8.60, h: 0.13, fontSize: 8.1, bold: true, color: C.teal, align: 'center', measure: false })
  footer(slide, 6)
  finish(slide)
}

// ============================================================
// 07 ENVIRONMENT RECOGNITION
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '02 总体架构与关键技术', '多源环境识别：从卫星、航拍与地面数据生成可布置候选区', '先统一空间基准，再提取环境因子；适宜性评分用于排序，硬性排除条件用于守住可建边界')
  const sources = [['卫星影像', '地类 / 场地 / 大范围普查'], ['无人机航拍', '建筑轮廓 / 屋顶 / 车棚'], ['地面点云', '设施 / 停车位 / 局部障碍'], ['DEM / DSM', '坡度 / 高程 / 遮挡基础']]
  sources.forEach((s, i) => {
    const y = 1.36 + i * 0.78
    rect(slide, CONTENT_X, y, 1.62, 0.62, i % 2 ? C.mint2 : C.white, C.line)
    T(slide, s[0], { x: 0.62, y: y + 0.10, w: 1.38, h: 0.20, fontSize: 9.8, bold: true, color: C.teal, align: 'center' })
    T(slide, s[1], { x: 0.58, y: y + 0.36, w: 1.46, h: 0.15, fontSize: 6.9, color: C.muted, align: 'center' })
  })
  line(slide, 2.00, 2.45, 0.50, 0, C.teal, 1.4, true)
  rect(slide, 2.48, 1.72, 1.58, 2.20, C.deep, C.deep)
  T(slide, '预处理与融合', { x: 2.66, y: 1.96, w: 1.22, h: 0.28, fontFace: FONT_TITLE, fontSize: 12, bold: true, color: C.white, align: 'center' })
  T(slide, '正射校正\n坐标配准\n影像/点云融合\n质量与版本检查', { x: 2.73, y: 2.48, w: 1.08, h: 1.04, fontSize: 9, color: 'C7DDD4', align: 'center' })
  line(slide, 4.04, 2.84, 0.40, 0, C.teal, 1.4, true)
  rect(slide, 4.42, 1.48, 2.06, 2.68, C.white, C.line)
  T(slide, '环境因子提取', { x: 4.62, y: 1.70, w: 1.66, h: 0.26, fontFace: FONT_TITLE, fontSize: 12, bold: true, color: C.teal, align: 'center' })
  const factors = ['建筑轮廓与密度', '地类与可用面积', '坡度 / 坡向 / 高程', '建筑与阵列遮挡', '道路 / 车位 / 接入条件']
  factors.forEach((f, i) => {
    rect(slide, 4.65, 2.15 + i * 0.36, 0.07, 0.07, i === 4 ? C.amber : C.teal2)
    T(slide, f, { x: 4.82, y: 2.09 + i * 0.36, w: 1.45, h: 0.22, fontSize: 8.4, color: C.ink })
  })
  line(slide, 6.46, 2.84, 0.40, 0, C.teal, 1.4, true)
  rect(slide, 6.84, 1.36, 2.66, 2.92, C.mint, C.teal)
  T(slide, '候选布置区域', { x: 7.08, y: 1.58, w: 2.18, h: 0.28, fontFace: FONT_TITLE, fontSize: 13, bold: true, color: C.teal, align: 'center' })
  const zones = [['建筑屋顶', C.blue], ['地面场地', C.green], ['光伏车棚', C.amber], ['停车场', C.teal2]]
  zones.forEach((z, i) => chip(slide, z[0], 7.10 + (i % 2) * 1.08, 2.08 + Math.floor(i / 2) * 0.43, 0.98, z[1], C.white))
  T(slide, '输出：边界、类型、面积、坡度、遮挡率、来源、评分与排除原因', { x: 7.10, y: 3.08, w: 2.12, h: 0.56, fontSize: 8.6, color: C.ink, align: 'center' })
  rect(slide, CONTENT_X, 4.52, CONTENT_W, 0.52, C.amber2, C.amber2)
  T(slide, '适宜性 = f（面积、坡度、遮挡、建筑密度、地类、接入条件）；面积不足、坡度超限、遮挡过高及规范禁建区直接排除', { x: 0.72, y: 4.68, w: 8.56, h: 0.20, fontSize: 8.6, bold: true, color: C.ink, align: 'center' })
  footer(slide, 7)
  finish(slide)
}

// ============================================================
// 08 3D MODEL & SIMULATION
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '02 总体架构与关键技术', '三维建模与仿真：一套模型同时服务展示、空间校核与性能分析', '设施模型带有可计算属性，避免“只能看、不能算”；原型已有三维图层，工程化扩展物理与规范校核')
  const models = [
    ['参数化设施模型', '光伏：尺寸、倾角、朝向、行列距、容量\n储能：功率、容量、柜体尺寸、安全间距\n充电：功率、枪数、车位与占地关系', C.blue, 'PV / ESS / EVSE'],
    ['空间关系模型', '统一CGCS2000及项目局部米制坐标\n关联地形、建筑、道路、候选区与禁建区\n记录设施—区域—方案的归属和版本', C.teal, 'GIS + BIM'],
    ['仿真分析模型', '太阳位置与建筑/阵列阴影分析\n光伏发电、储能SOC与充电负荷时序\n空间碰撞、检修通道与技术规范校核', C.green, '3D + PHYSICS'],
  ]
  models.forEach((m, i) => {
    const x = CONTENT_X + i * 3.05
    rect(slide, x, 1.42, 2.86, 2.38, C.white, C.line)
    rect(slide, x, 1.42, 2.86, 0.09, m[2])
    token(slide, m[3], { x: x + 0.18, y: 1.69, w: 2.50, h: 0.17, fontSize: 7.2, bold: true, color: m[2], align: 'center' })
    T(slide, m[0], { x: x + 0.18, y: 2.00, w: 2.50, h: 0.32, fontFace: FONT_TITLE, fontSize: 13, bold: true, color: m[2], align: 'center' })
    T(slide, m[1], { x: x + 0.22, y: 2.54, w: 2.42, h: 0.98, fontSize: 8.5, color: C.ink, breakLine: false })
  })
  line(slide, 1.92, 3.80, 0, 0.32, C.teal, 1.1)
  line(slide, 4.97, 3.80, 0, 0.32, C.teal, 1.1)
  line(slide, 8.02, 3.80, 0, 0.32, C.teal, 1.1)
  rect(slide, CONTENT_X, 4.12, CONTENT_W, 0.48, C.deep, C.deep)
  T(slide, '统一设施ID + 空间坐标 + 方案版本  →  三维展示、阴影损失、空间冲突和性能指标共享同一数据源', { x: 0.74, y: 4.27, w: 8.52, h: 0.20, fontSize: 9.2, bold: true, color: C.white, align: 'center' })
  T(slide, '原型基础：光伏/储能/充电桩三维图层、太阳时间与阴影；工程化扩展：全年逐时、SOC、电气与规范校核', { x: 0.72, y: 4.80, w: 8.56, h: 0.20, fontSize: 8.2, color: C.muted, align: 'center' })
  footer(slide, 8)
  finish(slide)
}

// ============================================================
// 09 OPTIMIZATION
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '02 总体架构与关键技术', '智能布局优化：硬约束先行，多目标搜索输出可解释方案集', '优化变量覆盖区域选择、光伏阵列、储能配置和充电设施；所有推荐方案必须先通过硬约束复核')
  const steps = [
    ['01', '约束预处理', '禁建区与超限区域剔除'],
    ['02', '初始排布', '按区域朝向生成参数化阵列'],
    ['03', '多目标搜索', '效率 / 成本 / 稳定 / ROI'],
    ['04', '仿真复核', '阴影、空间、性能与并网'],
    ['05', '方案输出', 'Pareto方案集与推荐理由'],
  ]
  steps.forEach((s, i) => {
    const x = CONTENT_X + i * 1.82
    rect(slide, x, 1.38, 1.64, 1.12, i === 4 ? C.deep : C.white, i === 4 ? C.deep : C.line)
    token(slide, s[0], { x: x + 0.12, y: 1.51, w: 0.32, h: 0.18, fontSize: 7.5, bold: true, color: i === 4 ? C.amber : C.teal })
    T(slide, s[1], { x: x + 0.12, y: 1.82, w: 1.40, h: 0.22, fontSize: 9.5, bold: true, color: i === 4 ? C.white : C.ink, align: 'center' })
    T(slide, s[2], { x: x + 0.12, y: 2.12, w: 1.40, h: 0.20, fontSize: 7.2, color: i === 4 ? 'C7DDD4' : C.muted, align: 'center' })
    if (i < 4) line(slide, x + 1.64, 1.94, 0.18, 0, C.teal, 1.1, true)
  })
  rect(slide, CONTENT_X, 2.84, 4.40, 1.63, C.white, C.line)
  sectionLabel(slide, 'DESIGN VARIABLES & CONSTRAINTS', 0.70, 3.02, 3.8)
  T(slide, '变量：区域选择、行列数、倾角/朝向、储能柜数量与位置、充电桩数量/功率/位置', { x: 0.70, y: 3.34, w: 4.00, h: 0.38, fontSize: 8.8, color: C.ink })
  T(slide, '硬约束：可建面积、坡度、遮挡、安全间距、消防/检修通道、并网容量、投资上限、车位占比', { x: 0.70, y: 3.86, w: 4.00, h: 0.40, fontSize: 8.8, color: C.ink })
  rect(slide, 5.10, 2.84, 4.40, 1.63, C.mint, C.teal)
  sectionLabel(slide, 'OBJECTIVE & OUTPUT', 5.30, 3.02, 3.8)
  T(slide, 'max F = w₁·效率 + w₂·稳定 + w₃·ROI − w₄·成本 − w₅·阴影损失', { x: 5.30, y: 3.34, w: 4.00, h: 0.30, fontFace: 'Cambria', fontSize: 11.5, bold: true, color: C.teal, align: 'center' })
  T(slide, '输出均衡、效率、成本、稳定等策略方案；同步给出设施清单、约束满足情况、指标对比与推荐理由', { x: 5.30, y: 3.86, w: 4.00, h: 0.40, fontSize: 8.8, color: C.ink })
  rect(slide, CONTENT_X, 4.72, CONTENT_W, 0.32, C.amber2, C.amber2)
  T(slide, '关键原则：目标权重只影响“更优方案的选择”，不能抵消任何安全、空间或技术规范硬约束', { x: 0.72, y: 4.81, w: 8.56, h: 0.15, fontSize: 8.2, bold: true, color: C.risk, align: 'center', measure: false })
  footer(slide, 9)
  finish(slide)
}

// ============================================================
// 10 DYNAMIC & MULTI-SITE
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '02 总体架构与关键技术', '动态优化与多站点：参数或环境变化，只重算受影响区域', '既支持设计过程中的实时联动，也支持不同区域项目按模板独立计算、统一比较')
  sectionLabel(slide, 'A / INCREMENTAL RE-OPTIMIZATION', CONTENT_X, 1.34, 4.8)
  const events = ['环境数据更新', '目标约束调整', '图纸识别写回', '人工启停区域']
  events.forEach((e, i) => chip(slide, e, 0.50 + (i % 2) * 1.72, 1.70 + Math.floor(i / 2) * 0.42, 1.56, i === 0 ? C.amber : C.teal, i === 0 ? C.amber2 : C.mint2))
  const flow = ['变化检测', '影响区定位', '局部约束复核', '布局与指标重算', '三维更新 / 版本保存']
  flow.forEach((f, i) => {
    const y = 2.70 + i * 0.43
    numberBadge(slide, String(i + 1), 0.62, y, i === 4 ? C.amber : C.teal)
    T(slide, f, { x: 1.10, y: y + 0.06, w: 2.66, h: 0.22, fontSize: 9.3, bold: i === 4, color: i === 4 ? C.amber : C.ink })
    if (i < 4) line(slide, 0.79, y + 0.34, 0, 0.09, C.teal, 1, true)
  })
  rect(slide, 3.86, 2.66, 1.48, 2.12, C.deep, C.deep)
  T(slide, '局部增量\n而非全站重算', { x: 4.08, y: 3.02, w: 1.04, h: 0.64, fontFace: FONT_TITLE, fontSize: 13, bold: true, color: C.white, align: 'center' })
  T(slide, '保留未受影响区域\n记录前后方案差异\n支持撤销与版本对比', { x: 4.06, y: 3.88, w: 1.08, h: 0.60, fontSize: 7.8, color: 'C7DDD4', align: 'center' })
  line(slide, 5.62, 1.30, 0, 3.76, C.line, 0.8)
  sectionLabel(slide, 'B / SITE TEMPLATE & BATCH DESIGN', 5.92, 1.34, 3.58)
  rect(slide, 5.92, 1.70, 3.58, 2.10, C.white, C.line)
  const template = [['地理与地形', '经纬度 / 坡度 / 遮挡'], ['气象资源', '辐照 / 温度 / 典型日'], ['负荷与并网', '充电需求 / 并网容量'], ['经济与规范', '电价 / 成本 / 地方规则']]
  template.forEach((t, i) => {
    const x = 6.12 + (i % 2) * 1.62
    const y = 1.96 + Math.floor(i / 2) * 0.82
    T(slide, t[0], { x, y, w: 1.44, h: 0.22, fontSize: 9.2, bold: true, color: C.teal, align: 'center' })
    T(slide, t[1], { x, y: y + 0.32, w: 1.44, h: 0.20, fontSize: 7.4, color: C.muted, align: 'center' })
  })
  rect(slide, 5.92, 4.04, 3.58, 0.74, C.mint, C.teal)
  T(slide, '站点独立保存识别结果与布局方案\n批量生成后进行投资、效率与稳定性横向比选', { x: 6.14, y: 4.22, w: 3.14, h: 0.40, fontSize: 8.6, bold: true, color: C.teal, align: 'center' })
  footer(slide, 10, '原型基础：实时联动、站址切换、项目独立保存')
  finish(slide)
}

// ============================================================
// 11 DRAWING RECOGNITION
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '02 总体架构与关键技术', '图纸智能识别：矢量解析与视觉识别融合，结果复核后写回总图', '兼顾矢量图纸的结构化信息与扫描图纸的图像信息，统一输出设施类型、位置、数量、容量和置信度')
  rect(slide, CONTENT_X, 1.38, 1.34, 2.58, C.deep, C.deep)
  T(slide, '设计图纸', { x: 0.68, y: 1.66, w: 0.98, h: 0.28, fontFace: FONT_TITLE, fontSize: 13, bold: true, color: C.white, align: 'center' })
  T(slide, 'PDF\nDXF / DWG\n扫描图像\n既有总图成果', { x: 0.73, y: 2.24, w: 0.88, h: 1.10, fontSize: 9.2, color: 'C7DDD4', align: 'center' })
  line(slide, 1.82, 1.98, 0.36, 0, C.teal, 1.3, true)
  line(slide, 1.82, 3.36, 0.36, 0, C.teal, 1.3, true)
  rect(slide, 2.16, 1.38, 2.10, 1.20, C.blue2, C.blue)
  T(slide, '矢量解析通道', { x: 2.36, y: 1.58, w: 1.70, h: 0.25, fontSize: 10.8, bold: true, color: C.blue, align: 'center' })
  T(slide, '图层 / 图块 / 线型解析\n文字与设备标注提取', { x: 2.40, y: 2.00, w: 1.62, h: 0.40, fontSize: 8.4, color: C.ink, align: 'center' })
  rect(slide, 2.16, 2.76, 2.10, 1.20, C.mint2, C.teal)
  T(slide, '视觉识别通道', { x: 2.36, y: 2.96, w: 1.70, h: 0.25, fontSize: 10.8, bold: true, color: C.teal, align: 'center' })
  T(slide, '图像校正 / 目标检测\n符号识别与OCR', { x: 2.40, y: 3.38, w: 1.62, h: 0.40, fontSize: 8.4, color: C.ink, align: 'center' })
  line(slide, 4.24, 1.98, 0.36, 0, C.teal, 1.2, true)
  line(slide, 4.24, 3.36, 0.36, 0, C.teal, 1.2, true)
  rect(slide, 4.58, 1.38, 2.10, 2.58, C.white, C.line)
  T(slide, '融合与空间校准', { x: 4.80, y: 1.66, w: 1.66, h: 0.28, fontFace: FONT_TITLE, fontSize: 12.5, bold: true, color: C.teal, align: 'center' })
  T(slide, '设备符号库匹配\n比例尺与坐标校准\n跨通道结果去重\n置信度与冲突检测', { x: 4.90, y: 2.24, w: 1.46, h: 1.10, fontSize: 9, color: C.ink, align: 'center' })
  line(slide, 6.66, 2.66, 0.36, 0, C.teal, 1.3, true)
  rect(slide, 7.00, 1.38, 2.50, 2.58, C.mint, C.teal)
  T(slide, '可复核识别成果', { x: 7.24, y: 1.66, w: 2.02, h: 0.28, fontFace: FONT_TITLE, fontSize: 12.5, bold: true, color: C.teal, align: 'center' })
  const outs = ['光伏组件阵列', '储能电池柜', '直流充电桩']
  outs.forEach((o, i) => {
    nodeIcon(slide, i === 0 ? 'pv' : i === 1 ? 'storage' : 'charger', 7.32, 2.16 + i * 0.46, 0.30)
    T(slide, o, { x: 7.76, y: 2.22 + i * 0.46, w: 1.40, h: 0.20, fontSize: 8.8, bold: true, color: C.ink })
  })
  T(slide, '位置框 / 数量 / 容量 / 置信度\n人工确认后同步到三维总图', { x: 7.28, y: 3.52, w: 1.94, h: 0.32, fontSize: 7.8, color: C.muted, align: 'center' })
  rect(slide, CONTENT_X, 4.28, CONTENT_W, 0.68, C.amber2, C.amber2)
  T(slide, '管理闭环：识别设施 → 与现状/规划方案叠加 → 冲突检测 → 优化调整 → 版本留痕；低置信度结果必须人工复核', { x: 0.72, y: 4.50, w: 8.56, h: 0.24, fontSize: 8.8, bold: true, color: C.ink, align: 'center' })
  footer(slide, 11)
  finish(slide)
}

// ============================================================
// 12 PROTOTYPE OVERVIEW
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '03 原型验证与业务闭环', '现有原型已打通“识别—布局—三维—指标”演示链路', '真实系统界面：南京江宁·光储充微电网示范园区；演示数据仅用于流程验证')
  rect(slide, CONTENT_X, 1.30, 6.92, 3.90, C.deep, C.deep)
  addImage(slide, IMG.overview, 0.53, 1.33, 6.86, 3.84)
  const evidence = [
    ['01', '环境识别', '多源数据源、候选区域、坡度与遮挡等环境因子集中呈现'],
    ['02', '三维总图', '光伏、储能、充电桩、阴影及太阳时间联动展示'],
    ['03', '目标与约束', '效率、成本、稳定、投资回报及空间/并网/投资约束可配置'],
    ['04', '指标输出', '装机、储能、充电桩与综合评分在方案变化后同步更新'],
  ]
  evidence.forEach((e, i) => {
    const y = 1.32 + i * 0.96
    numberBadge(slide, e[0], 7.68, y, i === 3 ? C.amber : C.teal)
    T(slide, e[1], { x: 8.14, y: y + 0.01, w: 1.20, h: 0.22, fontSize: 9.6, bold: true, color: i === 3 ? C.amber : C.teal })
    T(slide, e[2], { x: 7.68, y: y + 0.35, w: 1.72, h: 0.48, fontSize: 7.7, color: C.muted })
  })
  footer(slide, 12, '来源：现有系统真实界面截图')
  finish(slide)
}

// ============================================================
// 13 PROTOTYPE DETAILS
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '03 原型验证与业务闭环', '图纸识别、方案比选与动态联动均已具备界面和交互基础', '从“能演示”走向“可生产”的关键，是替换真实样本识别模型、工程规则库和高保真仿真内核')
  sectionLabel(slide, 'A / DRAWING RECOGNITION', CONTENT_X, 1.30, 4.3)
  sectionLabel(slide, 'B / SCHEME COMPARISON', 5.08, 1.30, 4.3)
  rect(slide, CONTENT_X, 1.62, 4.34, 2.46, C.deep, C.deep)
  addImage(slide, IMG.drawing, 0.53, 1.65, 4.28, 2.40)
  rect(slide, 5.08, 1.62, 4.42, 2.46, C.deep, C.deep)
  addImage(slide, IMG.schemes, 5.11, 1.65, 4.36, 2.42)
  T(slide, '识别光伏、储能、充电设施；显示位置框、数量/容量与置信度，并支持选择性同步到总图方案。', { x: 0.56, y: 4.22, w: 4.20, h: 0.42, fontSize: 8.6, color: C.ink })
  T(slide, '内置均衡、效率、成本、稳定等策略；比选装机、储能、充电、投资、LCOE、IRR、回收期与ROI。', { x: 5.14, y: 4.22, w: 4.20, h: 0.42, fontSize: 8.6, color: C.ink })
  rect(slide, CONTENT_X, 4.80, CONTENT_W, 0.28, C.amber2, C.amber2)
  T(slide, '边界说明：当前识别与优化为可复现演示逻辑；生产级能力须以真实图纸样本、项目规则与标定设备参数进行工程化验证。', { x: 0.68, y: 4.87, w: 8.64, h: 0.15, fontSize: 7.8, bold: true, color: C.risk, align: 'center', measure: false })
  footer(slide, 13, '来源：现有系统真实界面截图，演示数据')
  finish(slide)
}

// ============================================================
// 14 BUSINESS LOOP
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '03 原型验证与业务闭环', '业务闭环：从设计目标输入到总图成果导出，全程留痕可回溯', '设计师始终保留候选区复核、参数调整、方案选择和识别结果确认权')
  const steps = [
    ['01', '目标输入', '效率 / 成本 / 稳定 / ROI'], ['02', '环境识别', '数据源与候选区域'],
    ['03', '人工复核', '启停区域 / 排除原因'], ['04', '方案生成', '约束排布 / 多策略比选'],
    ['05', '三维校核', '空间 / 阴影 / 性能'], ['06', '动态调整', '局部重算 / 版本对比'],
    ['07', '成果导出', '设施 / 指标 / 版本'],
  ]
  steps.forEach((s, i) => {
    const x = 0.46 + i * 1.30
    targetStep(slide, s, x, 1.52, i === 6)
    if (i < 6) line(slide, x + 1.16, 2.22, 0.14, 0, C.teal, 1, true)
  })
  rect(slide, CONTENT_X, 3.20, 5.72, 1.60, C.white, C.line)
  sectionLabel(slide, 'SCHEME DATA PACKAGE', 0.70, 3.40, 3.2)
  const packageItems = ['项目与站址信息', '目标权重与约束快照', '候选区及环境因子', '设施坐标/朝向/容量', '技术经济指标', '识别来源与方案版本']
  packageItems.forEach((p, i) => {
    const x = 0.72 + (i % 3) * 1.78
    const y = 3.82 + Math.floor(i / 3) * 0.43
    rect(slide, x, y + 0.05, 0.07, 0.07, i === 5 ? C.amber : C.teal)
    T(slide, p, { x: x + 0.16, y, w: 1.48, h: 0.22, fontSize: 8.3, color: C.ink })
  })
  rect(slide, 6.42, 3.20, 3.08, 1.60, C.deep, C.deep)
  sectionLabel(slide, 'DELIVERABLES', 6.66, 3.40, 2.5, C.amber)
  T(slide, '当前原型：总图方案 JSON\n工程化输出：CAD/PDF总图、设备清单、仿真计算书、方案比选表', { x: 6.66, y: 3.82, w: 2.60, h: 0.66, fontSize: 8.7, color: C.white })
  footer(slide, 14)
  finish(slide)
}
function targetStep(slide, s, x, y, last) {
  rect(slide, x, y, 1.16, 1.30, last ? C.deep : C.white, last ? C.deep : C.line)
  token(slide, s[0], { x: x + 0.10, y: y + 0.12, w: 0.30, h: 0.18, fontSize: 7.5, bold: true, color: last ? C.amber : C.teal })
  T(slide, s[1], { x: x + 0.10, y: y + 0.45, w: 0.96, h: 0.24, fontSize: 9.2, bold: true, color: last ? C.white : C.ink, align: 'center' })
  T(slide, s[2], { x: x + 0.08, y: y + 0.84, w: 1.00, h: 0.28, fontSize: 6.9, color: last ? 'C7DDD4' : C.muted, align: 'center' })
}

// ============================================================
// 15 IMPLEMENTATION
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '04 实施交付与验收保障', '实施路径：四个阶段逐步冻结数据、算法、接口与验收基线', '复用现有原型的交互与数据模型，优先替换演示识别和简化优化逻辑，再进行真实项目标定')
  const phases = [
    ['PHASE 01', '数据与规则底座', '确认站址样本、坐标基准、设备参数与规范清单\n建立数据质量、设施模型、约束规则和版本机制', '交付：数据字典 / 规则库 / 样本集 / 接口基线', C.blue],
    ['PHASE 02', '识别与三维建模', '接入多源数据预处理、候选区识别和图纸识别\n完善参数化设施、空间关系与三维联动', '交付：识别服务 / 候选区成果 / 三维模型库', C.teal],
    ['PHASE 03', '优化与仿真验证', '实现多目标布局、储能/充电配置与经济评价\n接入阴影、发电、SOC及规范校核并标定', '交付：优化引擎 / 仿真引擎 / 方案比选报告', C.green],
    ['PHASE 04', '集成试点与验收', '选择典型站点完成端到端试点和用户复核\n冻结性能基线，完成安全、运维和成果验收', '交付：部署包 / 测试报告 / 用户手册 / 验收成果', C.amber],
  ]
  phases.forEach((p, i) => {
    const x = CONTENT_X + i * 2.27
    rect(slide, x, 1.42, 2.06, 3.26, i === 3 ? C.deep : C.white, i === 3 ? C.deep : C.line)
    rect(slide, x, 1.42, 2.06, 0.10, p[4])
    token(slide, p[0], { x: x + 0.16, y: 1.70, w: 1.72, h: 0.18, fontSize: 7.5, bold: true, color: p[4] })
    T(slide, p[1], { x: x + 0.16, y: 2.06, w: 1.74, h: 0.48, fontFace: FONT_TITLE, fontSize: 12.2, bold: true, color: i === 3 ? C.white : C.ink, align: 'center' })
    T(slide, p[2], { x: x + 0.18, y: 2.76, w: 1.70, h: 0.90, fontSize: 8.1, color: i === 3 ? 'C7DDD4' : C.muted })
    rect(slide, x + 0.14, 3.90, 1.78, 0.54, i === 3 ? C.darkPanel : C.mint2, i === 3 ? C.darkPanel : C.mint2)
    T(slide, p[3], { x: x + 0.22, y: 4.02, w: 1.62, h: 0.32, fontSize: 7.3, bold: true, color: i === 3 ? C.amber : C.teal, align: 'center' })
    if (i < 3) line(slide, x + 2.06, 3.02, 0.21, 0, C.teal, 1.1, true)
  })
  footer(slide, 15, '阶段准入以交付物和验证结果为准')
  finish(slide)
}

// ============================================================
// 16 ACCEPTANCE & ASSURANCE
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '04 实施交付与验收保障', '验收与保障：以硬约束零违规为核心，建立功能、性能与安全验收', '识别准确率、算法耗时与三维性能阈值在样本集、典型站点和硬件基线确认后冻结，不预设失真的承诺值')
  sectionLabel(slide, 'A / ACCEPTANCE MATRIX', CONTENT_X, 1.32, 4.8)
  const accept = [
    ['功能完整性', '八项需求逐项执行用例；输入、过程、输出与版本记录可追溯'],
    ['约束正确性', '推荐方案硬约束违规 = 0；排除区域必须给出可解释原因'],
    ['识别有效性', '类型/位置/数量/置信度完整；准确率与召回率按确认样本集验收'],
    ['联动与性能', '局部调整只重算影响区；方案生成、联动和三维帧率按基线验收'],
    ['成果一致性', '设施坐标、方案指标、版本信息、导出文件与三维展示保持一致'],
  ]
  accept.forEach((a, i) => {
    const y = 1.68 + i * 0.62
    rect(slide, CONTENT_X, y, 5.34, 0.52, i % 2 ? C.mint2 : C.white, C.line)
    T(slide, a[0], { x: 0.66, y: y + 0.15, w: 1.00, h: 0.20, fontSize: 8.8, bold: true, color: i === 1 ? C.risk : C.teal })
    T(slide, a[1], { x: 1.78, y: y + 0.11, w: 3.88, h: 0.29, fontSize: 7.8, color: C.ink })
  })
  sectionLabel(slide, 'B / SECURITY & OPERATION', 6.10, 1.32, 3.4)
  const guards = [
    ['安全', '令牌鉴权、角色权限、工作区隔离、审计日志与成果备份'],
    ['算法治理', '样本/模型/规则版本化；低置信度识别与方案推荐支持人工复核'],
    ['运行保障', '异步任务状态追踪、异常日志、失败重试、资源配额与恢复机制'],
    ['风险控制', '数据缺失→补采；遮挡误差→现场校核；规范差异→站点规则模板'],
  ]
  guards.forEach((g, i) => {
    const y = 1.68 + i * 0.78
    rect(slide, 6.10, y, 3.40, 0.66, i === 3 ? C.amber2 : C.deep, i === 3 ? C.amber2 : C.deep)
    T(slide, g[0], { x: 6.28, y: y + 0.13, w: 0.70, h: 0.22, fontSize: 9.2, bold: true, color: i === 3 ? C.risk : C.amber })
    T(slide, g[1], { x: 7.08, y: y + 0.10, w: 2.20, h: 0.42, fontSize: 7.6, color: i === 3 ? C.ink : C.white })
  })
  footer(slide, 16)
  finish(slide)
}

// ============================================================
// 17 APPENDIX A - RESEARCH PLAN
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '附录 A / 关键技术研究计划', '关键技术研究计划：把演示逻辑升级为可验证的工程能力', '每项研究均定义输入、算法、验证方式与阶段产出，避免以界面效果替代工程结论')
  const columns = [
    {
      code: '阶段一', name: '数据与识别底座', color: C.blue, ink: C.white,
      items: [
        ['A1', '多源配准与融合', '影像 / 点云 / DEM / 图纸统一基准\n验证：检查点残差与配准精度'],
        ['A2', '复杂场景设施识别', '屋顶、车棚、停车位与组件阵列\n验证：准确率、召回率、跨区泛化'],
        ['A3', '图纸识别与坐标恢复', '符号库、OCR、比例尺与畸变校正\n验证：图元定位误差与复核一致性'],
      ],
    },
    {
      code: '阶段二', name: '仿真与优化内核', color: C.teal, ink: C.white,
      items: [
        ['B1', '遮挡与阴影高保真', '地形、建筑、植被与阵列互遮挡\n验证：与现场辐照、发电偏差'],
        ['B2', '光储充耦合仿真', '出力、SOC、充电负荷与需量时序\n验证：典型日与全年曲线误差'],
        ['B3', '多目标约束优化', '混合整数求解与启发式搜索结合\n验证：硬约束零违规与Pareto覆盖'],
      ],
    },
    {
      code: '阶段三', name: '工程化与规模化', color: C.amber, ink: C.ink,
      items: [
        ['C1', '规范知识库与规则引擎', '条文结构化、地区差异与版本管理\n验证：规则命中率与冲突检出'],
        ['C2', '增量重算与版本管理', '影响域分析、局部求解与方案差异\n验证：重算耗时与结果一致性'],
        ['C3', '三维性能与可信度', 'LOD、实例化渲染与置信度传播\n验证：帧率基线与方案可信度分级'],
      ],
    },
  ]
  columns.forEach((col, ci) => {
    const x = CONTENT_X + ci * 3.07
    rect(slide, x, 1.40, 2.86, 0.40, col.color, col.color)
    T(slide, `${col.code} · ${col.name}`, { x: x + 0.10, y: 1.50, w: 2.66, h: 0.20, fontSize: 9.0, bold: true, color: col.ink, align: 'center', measure: false })
    col.items.forEach((it, ii) => {
      const y = 1.90 + ii * 0.94
      rect(slide, x, y, 2.86, 0.86, C.white, C.line)
      rect(slide, x, y, 0.05, 0.86, col.color)
      token(slide, it[0], { x: x + 0.13, y: y + 0.08, w: 0.30, h: 0.16, fontSize: 7.2, bold: true, color: col.color })
      T(slide, it[1], { x: x + 0.45, y: y + 0.07, w: 2.30, h: 0.20, fontSize: 8.7, bold: true, color: C.ink })
      T(slide, it[2], { x: x + 0.13, y: y + 0.33, w: 2.62, h: 0.45, fontSize: 7.3, color: C.muted })
    })
  })
  rect(slide, CONTENT_X, 4.72, CONTENT_W, 0.36, C.mint, C.mint)
  T(slide, '研究治理：样本集冻结 → 指标基线 → 离线评测 → 现场标定 → 版本归档；未通过验证的能力不进入生产环境', { x: 0.68, y: 4.81, w: 8.64, h: 0.18, fontSize: 8.2, bold: true, color: C.teal, align: 'center', measure: false })
  footer(slide, 17)
  finish(slide)
}

// ============================================================
// 18 APPENDIX B - FUNCTION ROADMAP
// ============================================================
{
  const slide = pres.addSlide()
  title(slide, '附录 B / 业务功能演进', '业务功能演进：先补齐可交付闭环，再扩展多站协同与运营增值', '按“能出图、能校核、能协同、能运营”的成熟度推进，避免功能堆叠却无法交付')
  const lanes = [
    ['P0', '可交付闭环', '补齐从数据到出图的断点', C.deep, C.white, 'C7DDD4',
      ['数据接入与治理', '识别结果人工编辑', '方案手工调整与重算', '电气与并网校核', '经济性模型细化', 'CAD/PDF 成果出图'], C.mint2, C.teal],
    ['P1', '多站协同', '支撑多项目并行与评审', C.teal, C.white, 'DCEAE2',
      ['站点模板与批量设计', '多方案组合比选', '协同评审与审批', '项目级权限与审计', '异步任务中心', '模型与规则配置后台'], C.white, C.teal],
    ['P2', '运营增值', '连接设计与运行数据', C.amber, C.ink, C.ink,
      ['运行数据回流', '发电与负荷偏差诊断', '碳资产与绿电交易', '现场校核与移动端', '经营驾驶舱', '资产组合报表'], C.amber2, C.risk],
  ]
  lanes.forEach((l, li) => {
    const y = 1.42 + li * 1.12
    rect(slide, CONTENT_X, y, 1.44, 1.00, l[3], l[3])
    token(slide, l[0], { x: 0.64, y: y + 0.12, w: 0.36, h: 0.22, fontSize: 11, bold: true, color: l[4] })
    T(slide, l[1], { x: 0.62, y: y + 0.40, w: 1.16, h: 0.22, fontSize: 9.2, bold: true, color: l[4], align: 'center' })
    T(slide, l[2], { x: 0.62, y: y + 0.66, w: 1.16, h: 0.24, fontSize: 6.9, color: l[5], align: 'center' })
    l[6].forEach((item, i) => {
      const cx = 2.06 + (i % 3) * 2.54
      const cy = y + 0.12 + Math.floor(i / 3) * 0.40
      chip(slide, item, cx, cy, 2.36, l[8], l[7])
    })
  })
  rect(slide, CONTENT_X, 4.74, CONTENT_W, 0.32, C.amber2, C.amber2)
  T(slide, '演进门禁：每阶段通过功能、约束、性能与安全验收后，方可进入下一阶段', { x: 0.68, y: 4.82, w: 8.64, h: 0.16, fontSize: 8.2, bold: true, color: C.risk, align: 'center', measure: false })
  footer(slide, 18)
  finish(slide)
}

// ============================================================
// 19 CLOSING
// ============================================================
{
  const slide = pres.addSlide()
  slide.background = { color: C.deep }
  addImage(slide, IMG.top, 0, 0, SLIDE_W, SLIDE_H)
  rect(slide, 0, 0, SLIDE_W, SLIDE_H, C.deep).data.opts.fill.transparency = 8
  rect(slide, 0.58, 0.64, 0.09, 3.90, C.amber)
  sectionLabel(slide, 'CONCLUSION', 0.90, 0.72, 3.0, 'B7D4CA')
  T(slide, '以可解释的约束优化为核心\n让光储充总图设计形成智能闭环', { x: 0.90, y: 1.28, w: 7.50, h: 1.02, fontFace: FONT_TITLE, fontSize: 25, bold: true, color: C.white, charSpacing: 0.7 })
  T(slide, '多源识别提供真实环境边界，三维仿真验证空间与性能，多目标优化平衡效率、成本、稳定与投资回报。', { x: 0.92, y: 2.58, w: 7.58, h: 0.52, fontSize: 11, color: 'DCEAE2' })
  const values = ['设计更高效', '布局更合理', '方案可验证', '多站可复制']
  values.forEach((v, i) => chip(slide, v, 0.92 + i * 1.82, 3.46, 1.58, i === 3 ? C.amber : 'C7DDD4', C.darkPanel))
  T(slide, '建议下一步：确认样本集与技术规范基线，启动数据与规则底座建设', { x: 0.92, y: 4.18, w: 6.50, h: 0.28, fontSize: 10.2, bold: true, color: C.amber })
  token(slide, '谢谢 · 敬请审议', { x: 7.26, y: 4.76, w: 2.08, h: 0.28, fontFace: FONT_TITLE, fontSize: 13, bold: true, color: C.white, align: 'right' })
  token(slide, 'GEOFORGE · 2026.11', { x: 0.92, y: 5.12, w: 2.20, h: 0.18, fontSize: 7.2, color: 'B7D4CA' })
  finish(slide)
}

// Structural text-height reference; keeps helper available for layout audits.
if (calcTextBoxHeightSimple(10, 1, 1.15, 0.02) <= 0) throw new Error('Invalid text metrics')

const out = path.join(__dirname, '新能源总图设计系统技术方案.pptx')
pres.writeFile({ fileName: out }).then(() => console.log(`Wrote ${out}`))
