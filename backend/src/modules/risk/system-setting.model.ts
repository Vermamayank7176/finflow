import { Schema, model, type Types } from 'mongoose';

export interface SystemSettingDoc {
  _id: string;
  value: Record<string, unknown>;
  version: number;
  updatedBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<SystemSettingDoc>(
  {
    _id: { type: String, required: true },
    value: { type: Schema.Types.Mixed, required: true },
    version: { type: Number, default: 0 },
    updatedBy: { type: Schema.Types.ObjectId, default: null },
  },
  { timestamps: true, collection: 'system_settings', versionKey: false, minimize: false },
);

export const SystemSettingModel = model<SystemSettingDoc>('SystemSetting', schema);
