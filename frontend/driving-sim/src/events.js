// events.js - 轻量事件总线 + 事件类型常量

export const ADAS_EVENTS = {
  COLLISION_RISK: 'collision_risk',
  LANE_DEPARTURE: 'lane_departure',
  AEB_TRIGGERED: 'aeb_triggered',
  ACC_ACTIVE: 'acc_active',
  LKA_ACTIVE: 'lka_active',
  CUTIN: 'cutin',
  BRAKE_EVENT: 'brake_event',
  PEDESTRIAN: 'pedestrian',
  OBSTACLE: 'obstacle',
  CONSTRUCTION: 'construction'
};

export class EventBus {
  constructor() { this.handlers = {}; }
  on(event, fn) {
    (this.handlers[event] ||= []).push(fn);
    return () => this.off(event, fn);
  }
  off(event, fn) {
    const list = this.handlers[event];
    if (!list) return;
    this.handlers[event] = list.filter(h => h !== fn);
  }
  emit(event, payload) {
    const list = this.handlers[event] || [];
    list.forEach(h => { try { h(payload); } catch (e) { console.error(e); } });
  }
}
