import { parseSchedule, nextOccurrence, occursOn } from './schedule.js';
import { dayKey, dateForDay, DAY_KEYS } from './sync-model.js';
import { parseClassification, resolveClassification } from './classification.js';

export const REPEATS = { none:'不重复', daily:'每天', weekdays:'工作日', weekly:'每周', monthly:'每月' };
export function validatePlan(plan, today) {
  const {date, time, repeat, leadMinutes} = plan;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || nextOccurrence(date,'none',date) !== date) throw new Error('请选择有效日期');
  if (date < today) throw new Error('请选择今天或以后的日期');
  if (time != null && (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) throw new Error('时间格式应为 00:00 至 23:59');
  if (typeof repeat !== 'string' || !Object.hasOwn(REPEATS, repeat)) throw new Error('重复方式无效');
  if (!Number.isInteger(leadMinutes) || leadMinutes < 0 || leadMinutes > 1440) throw new Error('提前分钟数应为 0 到 1440');
  if (leadMinutes && !time) throw new Error('提前提醒需要指定时间');
}
export function parseEntry(text, today, fallback, overrides = {}) {
  if (typeof text !== 'string' || text.length > 4096) throw new Error('请提供 4096 字以内的待办文本');
  const {title, tokens} = parseClassification(text.trim());
  const p = parseSchedule(title, today, fallback);
  for (const field of ['date','time','repeat','leadMinutes']) {
    if (overrides[field] !== undefined) p[field] = overrides[field];
  }
  validatePlan(p, today);
  if (p.repeat === 'weekdays') p.date = nextOccurrence(p.date,p.repeat,p.date);
  return {...p, tokens};
}
export function createEntry(state, p, id = crypto.randomUUID()) {
  if (!p.title?.trim()) throw new Error('请填写任务标题');
  const t = {
    id, title:p.title.trim(), detail:'', time:p.time, scheduledDate:p.date,
    repeat:p.repeat, leadMinutes:p.leadMinutes, completed:false, notified:false,
    createdAt:Date.now(), ...resolveClassification(state,p.tokens),
  };
  if (p.repeat === 'none') {
    const day = dayKey(p.date,state.lastActiveDate);
    (state.itemsByDay[day] ??= []).unshift(t);
  } else {
    t.completedDates = []; t.streak = 0;
    state.recurringItems.unshift(t);
  }
  return t;
}
export const repeatingOn = (task,date) => occursOn(task.scheduledDate || '1970-01-01',task.repeat || 'daily',date);
export const completedOn = (task,date,today) => date === today ? task.completed : !!task.completedDates?.includes(date);
export function tasksForDate(state, date) {
  const today = state.lastActiveDate;
  const day = dayKey(date,today);
  const tasks = state.itemsByDay[day] || [];
  const recurring = state.recurringItems.filter(t=>repeatingOn(t,date));
  return [...tasks.map(t=>({...t,day,recurring:false})), ...recurring.map(t=>({
    ...t,day,recurring:true,completed:completedOn(t,date,today)
  }))];
}
export function upcoming(state) {
  const today = state.lastActiveDate;
  const dates = new Set([...DAY_KEYS,...Object.keys(state.itemsByDay)].map(day=>dateForDay(day,today)));
  for (const task of state.recurringItems) {
    const next = nextOccurrence(task.scheduledDate || today, task.repeat || 'daily',today);
    if (next) dates.add(next);
  }
  const seen = new Set();
  const rows = [];
  for (const date of [...dates].sort()) {
    for (const task of tasksForDate(state, date)) {
      if (task.completed || (task.recurring && !task.repeat && !task.time) || seen.has(task.id)) continue;
      seen.add(task.id);
      rows.push({...task,date});
      if (rows.length === 3) return rows;
    }
  }
  return rows;
}
export function reminderTasks(state) {
  return [...Object.values(state.itemsByDay).flat(),...state.recurringItems.map(t=>({
    ...t, repeat:t.repeat || 'daily', scheduledDate:t.scheduledDate || state.lastActiveDate,
  }))];
}
export function summarize(task, date = task.scheduledDate) {
  return {id:task.id,title:task.title,date,time:task.time || null,
    repeat:task.repeat || (task.kind === 'daily' ? 'daily' : 'none'),
    leadMinutes:task.leadMinutes || 0,completed:!!task.completed};
}
