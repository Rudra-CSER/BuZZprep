import { SCHEDULE_MODES, type DayStudyPlan, type ScheduleMode } from '@buzzprep/shared';
import { Schema, model, type Types } from 'mongoose';

/** Schedule mode and study plan for one logical day (absent = normal, routine's study time). */
export interface IDayPlan {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  date: string;
  mode: ScheduleMode;
  note: string | null;
  /** The day's own study plan, chosen on the home screen. */
  study: DayStudyPlan | null;
  createdAt: Date;
  updatedAt: Date;
}

const dayPlanSchema = new Schema<IDayPlan>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true },
    mode: { type: String, enum: SCHEDULE_MODES, required: true },
    note: { type: String, default: null, maxlength: 500 },
    study: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true },
);
dayPlanSchema.index({ userId: 1, date: 1 }, { unique: true });

export const DayPlan = model<IDayPlan>('DayPlan', dayPlanSchema);
