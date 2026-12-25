export interface FieldStopwatchRecord {
  id: string;
  routeLabel: string;
  timeSlotLabel: string;
  measuredSec: number;
  predictedSec: number;
  note: string;
}

/** 不参与预测误差统计的额外实地观察（不同路由，不与系统预测硬套）。 */
export interface FieldObservation {
  id: string;
  label: string;
  routeLabel: string;
  regularMeasuredSec: number;
  morningMeasuredSec: number;
  note: string;
}

/**
 * 线下实地秒表复核记录（同一个人、走楼梯、含 30 秒开箱停顿口径）。
 * 实测值与系统预测值均照实登记，不为了误差好看而调整预测值。
 */
export const FIELD_VALIDATION_RECORDS: FieldStopwatchRecord[] = [
  {
    id: "route1_regular",
    routeLabel: "2#教学楼 2F 中部教室门口 ↔ 1F 大厅 AED",
    timeSlotLabel: "课间常规（晴）",
    measuredSec: 88.24,
    predictedSec: 78.71,
    note: "测试者有长跑习惯，数值偏快，属体力上限区间。",
  },
  {
    id: "route1_morning",
    routeLabel: "2#教学楼 2F 中部教室门口 ↔ 1F 大厅 AED",
    timeSlotLabel: "早八高峰",
    measuredSec: 112.43,
    predictedSec: 99.16,
    note: "测试者有长跑习惯，数值偏快，属体力上限区间。",
  },
  {
    id: "route2_regular",
    routeLabel: "11 栋 6F 宿舍门口 ↔ 1F 宿管值班室",
    timeSlotLabel: "课间常规（晴）",
    measuredSec: 145.37,
    predictedSec: 174.33,
    note: "测试者有长跑习惯，数值偏快，属体力上限区间；宿管值班室有人值守、门半锁（夜间需值班员开门）。",
  },
  {
    id: "route2_morning",
    routeLabel: "11 栋 6F 宿舍门口 ↔ 1F 宿管值班室",
    timeSlotLabel: "早八高峰",
    measuredSec: 183.93,
    predictedSec: 215.82,
    note: "测试者有长跑习惯，数值偏快，属体力上限区间；宿管值班室有人值守、门半锁（夜间需值班员开门）。",
  },
];

export const FIELD_EXTRA_OBSERVATIONS: FieldObservation[] = [
  {
    id: "route3_playground_detour",
    label: "操场跑道内侧绕东门至最近教学楼折返",
    routeLabel: "操场跑道内侧 ↔ 绕东门至最近教学楼大门 ↔ 折返",
    regularMeasuredSec: 187.45,
    morningMeasuredSec: 255.11,
    note: "实测为实地自选绕行路线，不参与系统预测误差统计；早八实测超过 240 秒，验证绕围墙导致的超时。测试者有长跑习惯，数值偏快，属体力上限区间。",
  },
];
