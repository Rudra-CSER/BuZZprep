import { Schema, model, type Types } from 'mongoose';

export const AI_USAGE_FEATURES = ['setup_chat', 'setup_suggest', 'plan_text'] as const;
export type AiUsageFeature = (typeof AI_USAGE_FEATURES)[number];

/**
 * One row per synchronous AI request a user makes (e.g. a setup chat turn), for per-user daily
 * limits. Holds no content. Rows expire on their own after two days.
 */
export interface IAiUsage {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  feature: AiUsageFeature;
  purgeAt: Date;
  createdAt: Date;
}

const aiUsageSchema = new Schema<IAiUsage>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    feature: { type: String, enum: AI_USAGE_FEATURES, required: true },
    purgeAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
aiUsageSchema.index({ userId: 1, feature: 1, createdAt: -1 });
aiUsageSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

export const AiUsage = model<IAiUsage>('AiUsage', aiUsageSchema);
