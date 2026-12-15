import { GameModel } from '../schema/games';
import type { GameDocument } from '../schema/games';

function stripMongoFields<T>(doc: unknown): T {
  const rest = { ...(doc as Record<string, unknown>) };
  delete rest._id;
  delete rest.__v;
  return rest as T;
}

export async function listGames(): Promise<GameDocument[]> {
  const docs = await GameModel.find().sort({ createdAt: -1 }).lean();
  return docs.map((doc) => stripMongoFields<GameDocument>(doc));
}

export async function upsertGame(game: GameDocument): Promise<GameDocument> {
  await GameModel.findOneAndUpdate({ id: game.id }, game, {
    upsert: true,
    returnDocument: 'after',
    setDefaultsOnInsert: true,
  }).lean();
  return game;
}

export async function deleteGameById(id: string): Promise<void> {
  await GameModel.deleteOne({ id });
}

export async function replaceAllGames(games: GameDocument[]): Promise<void> {
  await GameModel.deleteMany({});
  if (games.length > 0) {
    await GameModel.insertMany(games);
  }
}
