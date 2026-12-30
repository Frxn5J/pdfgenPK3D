// Modelos publicados para ver en realidad aumentada. El id es el secreto del link.
import { db } from "./client";

export interface ArModelSummary {
  id: string;
  name: string;
  created_at: string;
}

export const listArModels = () =>
  db.query<ArModelSummary, []>("SELECT id, name, created_at FROM ar_models ORDER BY created_at DESC, rowid DESC").all();

export const getArModel = (id: string) =>
  db.query<ArModelSummary, [string]>("SELECT id, name, created_at FROM ar_models WHERE id = ?").get(id);

export const getArFile = (id: string) =>
  db.query<{ glb: Uint8Array }, [string]>("SELECT glb FROM ar_models WHERE id = ?").get(id)?.glb;

export const createArModel = (name: string, glb: Uint8Array) => {
  const id = crypto.randomUUID().replaceAll("-", "");
  db.run("INSERT INTO ar_models (id, name, glb) VALUES (?, ?, ?)", [id, name, glb]);
  return id;
};

export const deleteArModel = (id: string) => db.run("DELETE FROM ar_models WHERE id = ?", [id]).changes > 0;
