import mongoose, { Schema } from 'mongoose';
import type { Model } from 'mongoose';

export interface GameDocument {
  id: string;
  name: string;
  engine: string;
  version: string;
  status: 'translated' | 'in-progress' | 'not-started';
  path: string;
  imageDataUrl?: string | null;
  platform?: 'Steam' | 'Epic Games' | 'Xbox / PC Game Pass' | 'Bản rời (DRM-Free)';
  installedPatchVersion?: string;
}

const gameSchema = new Schema<GameDocument>(
  {
    id: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true, trim: true },
    engine: { type: String, required: true, default: 'Khác' },
    version: { type: String, default: 'Chưa xác định' },
    status: {
      type: String,
      enum: ['translated', 'in-progress', 'not-started'],
      default: 'not-started',
    },
    path: { type: String, required: true },
    imageDataUrl: { type: String, default: null },
    platform: {
      type: String,
      enum: ['Steam', 'Epic Games', 'Xbox / PC Game Pass', 'Bản rời (DRM-Free)'],
      default: 'Bản rời (DRM-Free)',
    },
    installedPatchVersion: { type: String },
  },
  {
    timestamps: true,
    collection: 'games',
  },
);

export const GameModel: Model<GameDocument> =
  (mongoose.models.Game as Model<GameDocument> | undefined) ??
  mongoose.model<GameDocument>('Game', gameSchema);
